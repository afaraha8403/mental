import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { finishStuckDeletes } from "../src/cleanup";
import { MAX_ORIGINS_PER_PROJECT, MAX_PROJECTS_PER_ACCOUNT } from "../src/projects";
import type { SyncSpace } from "../src/sync-space";
import { account, call, change, db, envWith, newProject, pull, push, unique, createTeam, createTeamProject } from "./helpers";

const namespace = env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>;
const spaceOf = (id: string) => namespace.get(namespace.idFromName(id));
const count = async (sql: string, ...args: unknown[]) =>
  (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;
const names = async (cookie: string) =>
  (await call("/v1/dash/projects", { cookie })).body.projects.map((p: { name: string }) => p.name);

/** A team-owned project with the given account as an active member. M3 builds the real flow; M2 only has to refuse it. */
async function teamProject(memberId: string): Promise<string> {
  const teamId = `team_${unique()}`;
  const projectId = `prj_${unique()}`;
  await db().batch([
    db().prepare("INSERT INTO teams (id, name, slug, created_by, created_at) VALUES (?, 'T', ?, ?, 1)").bind(teamId, teamId, memberId),
    db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at) VALUES (?, 'team', ?, 'team-app', 'repo', 1)").bind(projectId, teamId),
    db().prepare("INSERT INTO project_members (project_id, account_id, role, status) VALUES (?, ?, 'maintainer', 'active')").bind(projectId, memberId),
    db().prepare("INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at) VALUES ('team', ?, 'pro', 'grant', 1)").bind(teamId),
  ]);
  return projectId;
}

async function createDash(cookie: string, name: string, kind: "repo" | "personal" = "repo") {
  return call("/v1/dash/projects", { json: { name, kind }, cookie });
}

describe("POST /v1/dash/projects", () => {
  it("creates a project with the contract shape, owned by the session account", async () => {
    const { session } = await account();
    const res = await createDash(session.cookie, "  my app  ");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      project: { id: expect.stringMatching(/^prj_[A-Za-z0-9]{20}$/), name: "my app", kind: "repo", owner_type: "account" },
    });
    const row = await db().prepare("SELECT owner_type, owner_id, deleted_at FROM projects WHERE id = ?").bind(res.body.project.id).first<any>();
    expect(row).toEqual({ owner_type: "account", owner_id: session.accountId, deleted_at: null });
    expect(await names(session.cookie)).toEqual(["my app"]);
  });

  it("needs a session and the service Origin", async () => {
    const { session } = await account();
    expect((await call("/v1/dash/projects", { json: { name: "a", kind: "repo" } })).status).toBe(401);
    const noOrigin = await call("/v1/dash/projects", { json: { name: "a", kind: "repo" }, cookie: session.cookie, origin: false });
    expect(noOrigin.status).toBe(403);
    const evil = await call("/v1/dash/projects", { json: { name: "a", kind: "repo" }, cookie: session.cookie, origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    expect(await names(session.cookie)).toEqual([]);
  });

  it("validates name and kind", async () => {
    const { session } = await account();
    for (const json of [
      {},
      { name: "", kind: "repo" },
      { name: "   ", kind: "repo" },
      { name: "x".repeat(101), kind: "repo" },
      { name: 5, kind: "repo" },
      { name: "ok", kind: "team" },
      { name: "ok" },
    ]) {
      const res = await call("/v1/dash/projects", { json, cookie: session.cookie });
      expect(res.status, JSON.stringify(json)).toBe(400);
    }
    expect(await names(session.cookie)).toEqual([]);
  });

  it("allows one personal project, also against one made through the device API", async () => {
    const { session, device } = await account();
    expect((await createDash(session.cookie, "me", "personal")).status).toBe(200);
    const second = await createDash(session.cookie, "me2", "personal");
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("conflict");
    const viaDevice = await call("/v1/projects", { json: { name: "me3", kind: "personal" }, bearer: device.token });
    expect(viaDevice.status).toBe(409);
    expect((await createDash(session.cookie, "repo", "repo")).status).toBe(200);
  });

  it("lets only one of three parallel personal creates win", async () => {
    const { session } = await account();
    const rs = await Promise.all([1, 2, 3].map((i) => createDash(session.cookie, `p${i}`, "personal")));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  it(`stops at ${MAX_PROJECTS_PER_ACCOUNT} projects with project_limit`, async () => {
    const { session } = await account();
    const stmts = [];
    for (let i = 0; i < MAX_PROJECTS_PER_ACCOUNT - 1; i++) {
      stmts.push(db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at) VALUES (?, 'account', ?, 'bulk', 'repo', ?)").bind(`prj_bulk${unique()}`, session.accountId, i));
    }
    await db().batch(stmts);
    expect((await createDash(session.cookie, "the-50th")).status).toBe(200);
    const over = await createDash(session.cookie, "the-51st");
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("project_limit");
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?", session.accountId)).toBe(MAX_PROJECTS_PER_ACCOUNT);
  });

  it("a project made in the dashboard is usable by a device of the account", async () => {
    const { session, device } = await account();
    const id = (await createDash(session.cookie, "dash-made")).body.project.id;
    expect((await call("/v1/projects", { bearer: device.token })).body.projects.map((p: any) => p.id)).toContain(id);
    expect((await push(device.token, id, [await change({ key: "k", body: "v" })])).status).toBe(200);
  });
});

describe("POST /v1/dash/projects/:id/rename", () => {
  it("renames, trims and shows the new name", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    const res = await call(`/v1/dash/projects/${id}/rename`, { json: { name: "  fresh  " }, cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(await names(session.cookie)).toEqual(["fresh"]);
    expect((await call("/v1/projects", { bearer: device.token })).body.projects[0].name).toBe("fresh");
  });

  it("validates the name", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    for (const name of ["", "   ", "x".repeat(101), 7, undefined]) {
      expect((await call(`/v1/dash/projects/${id}/rename`, { json: { name }, cookie: session.cookie })).status, String(name)).toBe(400);
    }
  });

  it("refuses another account, a missing project, a team-owned project and no session", async () => {
    const owner = await account();
    const id = await newProject(owner.device.token);
    const other = await account();
    const team = await teamProject(other.session.accountId);
    const attempt = (cookie: string | undefined, project: string) =>
      call(`/v1/dash/projects/${project}/rename`, { json: { name: "hijack" }, cookie });
    expect((await attempt(other.session.cookie, id)).status).toBe(403);
    expect((await attempt(other.session.cookie, "prj_doesnotexist0000000")).status).toBe(403);
    expect((await attempt(other.session.cookie, team)).status).toBe(403);
    expect((await attempt(undefined, id)).status).toBe(401);
    const back = await call(`/v1/dash/projects/${id}/rename`, { json: { name: "x" }, cookie: owner.session.cookie, origin: false });
    expect(back.status).toBe(403);
    expect(await db().prepare("SELECT name FROM projects WHERE id = ?").bind(team).first()).toEqual({ name: "team-app" });
    expect((await names(owner.session.cookie))[0]).not.toBe("hijack");
  });
});

describe("a personal delete of a project that a team owns by now", () => {
  it("is refused and deletes nothing", async () => {
    const { session } = await account();
    const id = await createTeamProject(session, await createTeam(session), "shared");
    const res = await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: "shared", personal: true }, cookie: session.cookie });
    expect(res.status).toBe(403);
    expect((await call(`/v1/dash/projects/${id}`, { cookie: session.cookie })).status).toBe(200);
  });
});

describe("POST /v1/dash/projects/:id/delete", () => {
  async function seeded() {
    const a = await account();
    const id = await newProject(a.device.token, "repo", "github.com/acme/doomed");
    await push(a.device.token, id, [await change({ key: "one", body: "secret one" }), await change({ key: "two", body: "secret two" })]);
    const name = (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(id).first<{ name: string }>())!.name;
    return { ...a, id, name };
  }
  const del = (cookie: string, id: string, confirm: unknown) =>
    call(`/v1/dash/projects/${id}/delete`, { json: { confirm }, cookie });

  it("refuses every confirmation that is not the exact name, and deletes nothing", async () => {
    const { session, device, id, name } = await seeded();
    for (const confirm of [undefined, "", "DELETE", name.toUpperCase(), ` ${name}`, `${name} `, name.slice(1), 5, null, [name]]) {
      const res = await del(session.cookie, id, confirm);
      expect(res.status, JSON.stringify(confirm)).toBe(400);
    }
    expect(await names(session.cookie)).toEqual([name]);
    expect((await pull(device.token, id)).body.changes).toHaveLength(2);
  });

  it("wipes the space, the D1 rows and the origins, and the project id then answers 403", async () => {
    const { session, device, id, name } = await seeded();
    const res = await del(session.cookie, id, name);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM project_origins WHERE project_id = ?", id)).toBe(0);
    expect(await names(session.cookie)).toEqual([]);
    expect((await pull(device.token, id)).status).toBe(403);
    expect((await push(device.token, id, [await change({ key: "late", body: "x" })])).status).toBe(403);
    const left = await runInDurableObject(spaceOf(id), (_i, state) => ({
      records: state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM records").one().n,
      meta: state.storage.sql.exec<{ k: string; v: string }>("SELECT k, v FROM meta ORDER BY k").toArray().map((r) => `${r.k}=${r.v}`),
    }));
    expect(left.records).toBe(0);
    expect(left.meta).toContain("retired=1");
    expect(left.meta).toContain("stored_bytes=0");
  });

  it("refuses another account (403) and leaves the project intact", async () => {
    const { id, name, device } = await seeded();
    const other = await account();
    expect((await del(other.session.cookie, id, name)).status).toBe(403);
    expect((await del(other.session.cookie, "prj_doesnotexist0000000", name)).status).toBe(403);
    expect((await pull(device.token, id)).body.changes).toHaveLength(2);
  });

  it("refuses a team-owned project even for a member, and no session", async () => {
    const a = await account();
    const team = await teamProject(a.session.accountId);
    expect((await del(a.session.cookie, team, "team-app")).status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", team)).toBe(1);
    const { id, name } = await seeded();
    expect((await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: name } })).status).toBe(401);
    const noOrigin = await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: name }, cookie: a.session.cookie, origin: false });
    expect(noOrigin.status).toBe(403);
  });

  it("frees the personal slot and the cap, and leaves other projects alone", async () => {
    const { session, device } = await account();
    const personal = await newProject(device.token, "personal");
    const keep = await newProject(device.token);
    await push(device.token, keep, [await change({ key: "keep", body: "kept" })]);
    const personalName = (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(personal).first<{ name: string }>())!.name;
    expect((await createDash(session.cookie, "second-personal", "personal")).status).toBe(409);
    expect((await del(session.cookie, personal, personalName)).status).toBe(200);
    expect((await createDash(session.cookie, "second-personal", "personal")).status).toBe(200);
    expect((await pull(device.token, keep)).body.changes).toHaveLength(1);
  });

  it("is idempotent for a project that is already gone: 403", async () => {
    const { session, id, name } = await seeded();
    expect((await del(session.cookie, id, name)).status).toBe(200);
    expect((await del(session.cookie, id, name)).status).toBe(403);
  });
});

describe("project delete ordering", () => {
  /** Env whose SyncSpace stubs run `hook` before each real retire(). */
  function spying(hook: () => Promise<void>, fail = false): Env {
    const real = env.SYNC_SPACE;
    return envWith({
      SYNC_SPACE: {
        idFromName: (name: string) => real.idFromName(name),
        get: (id: DurableObjectId) => {
          const stub = real.get(id);
          return {
            retire: async () => {
              await hook();
              if (fail) throw new Error("wipe failed");
              return stub.retire();
            },
          };
        },
      },
    });
  }

  it("locks the project before it wipes the space, so nothing can start a push meanwhile", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    await push(device.token, id, [await change({ key: "a", body: "1" })]);
    const name = (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(id).first<{ name: string }>())!.name;
    const seen: Record<string, unknown>[] = [];
    const testEnv = spying(async () => {
      const row = await db().prepare("SELECT deleted_at FROM projects WHERE id = ?").bind(id).first<{ deleted_at: number | null }>();
      seen.push({
        lockedAt: row?.deleted_at,
        push: (await push(device.token, id, [await change({ key: "racing", body: "x" })])).status,
        pull: (await pull(device.token, id)).status,
        listed: (await call("/v1/projects", { bearer: device.token })).body.projects.length,
        dashListed: (await names(session.cookie)).length,
        rename: (await call(`/v1/dash/projects/${id}/rename`, { json: { name: "z" }, cookie: session.cookie })).status,
        origin: (await call(`/v1/projects/${id}/origins`, { json: { origin: "a.b/c" }, bearer: device.token })).status,
      });
    });
    const res = await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: name }, cookie: session.cookie, env: testEnv });
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].lockedAt).not.toBeNull();
    expect(seen[0]).toMatchObject({ push: 403, pull: 403, listed: 0, dashListed: 0, rename: 403, origin: 403 });
    // The racing push never reached the space.
    const keys = await runInDurableObject(spaceOf(id), (_i, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM records").one().n);
    expect(keys).toBe(0);
  });

  it("unlocks the project when the wipe fails, so it can be retried", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    await push(device.token, id, [await change({ key: "a", body: "1" })]);
    const name = (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(id).first<{ name: string }>())!.name;
    const res = await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: name }, cookie: session.cookie, env: spying(async () => {}, true) });
    expect(res.status).toBe(500);
    expect(await db().prepare("SELECT deleted_at FROM projects WHERE id = ?").bind(id).first()).toEqual({ deleted_at: null });
    expect((await pull(device.token, id)).body.changes).toHaveLength(1);
    expect((await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: name }, cookie: session.cookie })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", id)).toBe(0);
  });

  it("refuses a push that was authorized before the lock but reaches the space after the wipe", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    await push(device.token, id, [await change({ key: "a", body: "1" })]);
    const name = (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(id).first<{ name: string }>())!.name;

    // The push passes D1 authorization, then waits at the space until the delete is complete.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = env.SYNC_SPACE;
    const slow = envWith({
      SYNC_SPACE: {
        idFromName: (n: string) => real.idFromName(n),
        get: (sid: DurableObjectId) => {
          const stub = real.get(sid);
          return { push: async (...args: Parameters<typeof stub.push>) => { await gate; return stub.push(...args); } };
        },
      },
    });
    const inFlight = call(`/v1/spaces/${id}/push`, { json: { changes: [await change({ key: "late", body: "zombie" })] }, bearer: device.token, env: slow });
    await new Promise((r) => setTimeout(r, 50));
    expect((await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: name }, cookie: session.cookie })).status).toBe(200);
    release();
    const late = await inFlight;
    expect(late.status).toBe(403);
    const rows = await runInDurableObject(spaceOf(id), (_i, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM records").one().n);
    expect(rows).toBe(0);
  });

  it("the hourly cleanup finishes a delete that was locked and then abandoned", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token, "repo", "github.com/acme/stuck");
    await push(device.token, id, [await change({ key: "a", body: "left behind" })]);
    await db().prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(Date.now() - 2 * 3_600_000, id).run();
    const fresh = await newProject(device.token);
    await db().prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(Date.now() - 60_000, fresh).run();

    await finishStuckDeletes(env as Env);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM project_origins WHERE project_id = ?", id)).toBe(0);
    const rows = await runInDurableObject(spaceOf(id), (_i, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM records").one().n);
    expect(rows).toBe(0);
    // A lock younger than an hour belongs to a delete that may still be running.
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", fresh)).toBe(1);
    expect(await names(session.cookie)).toEqual([]);
  });
});

describe("account deletion still works with locked projects", () => {
  it("wipes a project that a delete had locked", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    await db().prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(Date.now(), id).run();
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", id)).toBe(0);
  });
});

describe("origins API", () => {
  const add = (token: string, id: string, origin: unknown, extra: object = {}) =>
    call(`/v1/projects/${id}/origins`, { json: { origin }, bearer: token, ...extra });
  const remove = (token: string, id: string, origin: string) =>
    call(`/v1/projects/${id}/origins?origin=${encodeURIComponent(origin)}`, { method: "DELETE", bearer: token });
  const originsOf = async (id: string) =>
    (await db().prepare("SELECT origin_norm FROM project_origins WHERE project_id = ? ORDER BY origin_norm").bind(id).all<{ origin_norm: string }>()).results.map((r) => r.origin_norm);

  it("adds an origin that then finds the project, and removes it again", async () => {
    const { device, session } = await account();
    const id = await newProject(device.token);
    const o = `github.com/acme/${unique()}`;
    expect((await call(`/v1/projects?origin=${encodeURIComponent(o)}`, { bearer: device.token })).body.projects).toEqual([]);
    const res = await add(device.token, id, o);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect((await call(`/v1/projects?origin=${encodeURIComponent(o)}`, { bearer: device.token })).body.projects.map((p: any) => p.id)).toEqual([id]);
    expect((await call("/v1/dash/projects", { cookie: session.cookie })).body.projects[0].origins).toEqual([o]);
    expect((await remove(device.token, id, o)).status).toBe(200);
    expect(await originsOf(id)).toEqual([]);
    expect((await call(`/v1/projects?origin=${encodeURIComponent(o)}`, { bearer: device.token })).body.projects).toEqual([]);
  });

  it("is idempotent both ways", async () => {
    const { device } = await account();
    const id = await newProject(device.token);
    expect((await add(device.token, id, "gitlab.com/a/b")).status).toBe(200);
    expect((await add(device.token, id, "gitlab.com/a/b")).status).toBe(200);
    expect(await originsOf(id)).toEqual(["gitlab.com/a/b"]);
    expect((await remove(device.token, id, "gitlab.com/a/b")).status).toBe(200);
    expect((await remove(device.token, id, "gitlab.com/a/b")).status).toBe(200);
  });

  it("rejects userinfo, schemes, whitespace, control characters and bad lengths", async () => {
    const { device } = await account();
    const id = await newProject(device.token);
    const bad: unknown[] = [
      "user@github.com/acme/app",
      "user:token@github.com/acme/app",
      "https://github.com/acme/app",
      "ssh://git@github.com/acme/app",
      "github.com/acme/ app",
      "github.com/acme\napp",
      "github.com/\u0000acme",
      "",
      "   ",
      "a".repeat(513),
      undefined,
      42,
      null,
    ];
    for (const origin of bad) {
      const res = await add(device.token, id, origin);
      expect(res.status, JSON.stringify(origin)?.slice(0, 40)).toBe(400);
    }
    expect(await originsOf(id)).toEqual([]);
    // An @ later in the path is not userinfo.
    expect((await add(device.token, id, "github.com/acme/app@v2")).status).toBe(200);
    expect((await add(device.token, id, "h/" + "a".repeat(510))).status).toBe(200);
  });

  it("the device create route applies the same origin rules", async () => {
    const { device } = await account();
    const res = await call("/v1/projects", { json: { name: "x", kind: "repo", origin: "tok:en@github.com/a/b" }, bearer: device.token });
    expect(res.status).toBe(400);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE name = 'x' AND created_at > ?", Date.now() - 60_000)).toBe(0);
  });

  it("requires origin on delete", async () => {
    const { device } = await account();
    const id = await newProject(device.token);
    expect((await call(`/v1/projects/${id}/origins`, { method: "DELETE", bearer: device.token })).status).toBe(400);
  });

  it(`caps a project at ${MAX_ORIGINS_PER_PROJECT} origins but still accepts a repeat`, async () => {
    const { device } = await account();
    const id = await newProject(device.token);
    for (let i = 0; i < MAX_ORIGINS_PER_PROJECT; i++) expect((await add(device.token, id, `h.example/r${i}`)).status).toBe(200);
    const over = await add(device.token, id, "h.example/one-too-many");
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("conflict");
    expect((await add(device.token, id, "h.example/r0")).status).toBe(200);
    expect(await originsOf(id)).toHaveLength(MAX_ORIGINS_PER_PROJECT);
  });

  it("is owner only: other accounts, missing and team-owned projects get 403", async () => {
    const owner = await account();
    const id = await newProject(owner.device.token, "repo", "github.com/acme/mine");
    const other = await account();
    const team = await teamProject(other.session.accountId);
    expect((await add(other.device.token, id, "github.com/evil/x")).status).toBe(403);
    expect((await remove(other.device.token, id, "github.com/acme/mine")).status).toBe(403);
    expect((await add(other.device.token, "prj_doesnotexist0000000", "a.b/c")).status).toBe(403);
    expect((await add(other.device.token, team, "a.b/c")).status).toBe(403);
    expect((await remove(other.device.token, team, "a.b/c")).status).toBe(403);
    expect(await originsOf(id)).toEqual(["github.com/acme/mine"]);
  });

  it("needs a valid device token and the protocol header", async () => {
    const { device } = await account();
    const id = await newProject(device.token);
    expect((await call(`/v1/projects/${id}/origins`, { json: { origin: "a.b/c" } })).status).toBe(401);
    expect((await add("mtl_dev_" + "z".repeat(32), id, "a.b/c")).status).toBe(401);
    expect((await add(device.token, id, "a.b/c", { protocol: null })).status).toBe(426);
    expect((await call(`/v1/projects/${id}/origins?origin=a.b%2Fc`, { method: "DELETE", bearer: device.token, protocol: null })).status).toBe(426);
    expect((await add(device.token, id, "a.b/c", { protocol: "99" })).status).toBe(426);
    expect(await originsOf(id)).toEqual([]);
  });
});
