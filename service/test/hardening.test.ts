import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finishStuckAccountDeletes, finishStuckDeletes, runCleanup } from "../src/cleanup";
import worker from "../src/index";
import type { SyncSpace } from "../src/sync-space";
import { account, addToTeam, admit, call, change, createTeam, createTeamProject, db, envWith, newProject, push, unique } from "./helpers";

const namespace = env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>;
const spaceOf = (id: string) => namespace.get(namespace.idFromName(id));
const count = async (sql: string, ...args: unknown[]) =>
  (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;
const HOUR = 3_600_000;

/** Env whose SyncSpace stubs fail to retire: every one, or only the named projects. */
function failingWipe(only?: string[]): Env {
  const real = env.SYNC_SPACE;
  return envWith({
    SYNC_SPACE: {
      idFromName: (name: string) => real.idFromName(name),
      get: (id: DurableObjectId) => {
        const stub = real.get(id);
        const fails = !only || only.some((n) => id.equals(real.idFromName(n)));
        return {
          retire: async () => {
            if (fails) throw new Error("wipe failed");
            return stub.retire();
          },
        };
      },
    },
  });
}

/** Env whose D1 refuses to prepare any statement that matches `pattern`. */
function breaking(pattern: RegExp): Env {
  const real = env.DB;
  const proxy = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql: string) => {
          if (pattern.test(sql)) throw new Error(`forced failure: ${sql}`);
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return envWith({ DB: proxy });
}

afterEach(() => vi.restoreAllMocks());

describe("stuck deletes never resurrect a requested deletion", () => {
  it("keeps a locked project locked when the cron wipe fails, and logs a warning with the id", async () => {
    const { device } = await account();
    const id = await newProject(device.token);
    await push(device.token, id, [await change({ key: "a", body: "1" })]);
    await db().prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(Date.now() - 2 * HOUR, id).run();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await finishStuckDeletes(failingWipe());
    const row = await db().prepare("SELECT deleted_at FROM projects WHERE id = ?").bind(id).first<{ deleted_at: number | null }>();
    expect(row?.deleted_at).not.toBeNull();
    expect(warn.mock.calls.some((c) => c.includes(id))).toBe(true);
    expect((await call("/v1/projects", { bearer: device.token })).body.projects.map((p: { id: string }) => p.id)).not.toContain(id);

    // The next hour finishes it.
    await finishStuckDeletes(env as Env);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", id)).toBe(0);
  });

  it("keeps the account and a lone team's project locked when the cron account delete fails", async () => {
    const { session, device } = await account();
    const owned = await newProject(device.token);
    const teamId = await createTeam(session);
    const teamProject = await createTeamProject(session, teamId);
    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now() - 2 * HOUR, session.accountId).run();
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await finishStuckAccountDeletes(failingWipe([teamProject]));
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ? AND deleted_at IS NOT NULL", session.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", owned)).toBe(1);
    // The lone team's project was locked by this attempt and must stay locked.
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ? AND deleted_at IS NOT NULL", teamProject)).toBe(1);

    await finishStuckAccountDeletes(env as Env);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id IN (?, ?)", owned, teamProject)).toBe(0);
  });

  it("the request path still unlocks on failure so the person can retry", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    const name = (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(id).first<{ name: string }>())!.name;
    const res = await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: name }, cookie: session.cookie, env: failingWipe() });
    expect(res.status).toBe(500);
    expect(await db().prepare("SELECT deleted_at FROM projects WHERE id = ?").bind(id).first()).toEqual({ deleted_at: null });
  });

  it("a failed account delete request unlocks a lone team's project too", async () => {
    const { session } = await account();
    const teamId = await createTeam(session);
    const teamProject = await createTeamProject(session, teamId);
    const res = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie, env: failingWipe([teamProject]) });
    expect(res.status).toBe(500);
    expect(await db().prepare("SELECT deleted_at FROM projects WHERE id = ?").bind(teamProject).first()).toEqual({ deleted_at: null });
    expect(await db().prepare("SELECT deleted_at FROM accounts WHERE id = ?").bind(session.accountId).first()).toEqual({ deleted_at: null });
  });
});

describe("cleanup step isolation", () => {
  const steps: [string, RegExp][] = [
    ["purge expired rows", /device_codes WHERE expires_at/],
    ["failed_lookups purge", /DELETE FROM failed_lookups/],
    ["stuck project deletes", /FROM projects WHERE deleted_at IS NOT NULL/],
    ["stuck account deletes", /FROM accounts WHERE deleted_at IS NOT NULL/],
  ];

  for (const [label, pattern] of steps) {
    it(`a failing "${label}" step does not skip the others, and is logged`, async () => {
      const now = Date.now();
      const old = now - 3 * 24 * HOUR;
      const mark = unique();
      const victim = await account();
      const doomed = await account();
      const project = await newProject(victim.device.token);
      await db().batch([
        db().prepare("INSERT INTO device_codes (device_code_hash, user_code, status, expires_at) VALUES (?1, ?1, 'pending', ?2)").bind(`old-${mark}`, old),
        db().prepare("INSERT INTO failed_lookups (scope, at) VALUES (?, ?)").bind(`global-${mark}`, old),
        db().prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(now - 2 * HOUR, project),
        db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(now - 2 * HOUR, doomed.session.accountId),
      ]);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      await worker.scheduled!({ scheduledTime: now, cron: "17 * * * *", noRetry() {} } as ScheduledController, breaking(pattern));

      const done = {
        "purge expired rows": (await count("SELECT COUNT(*) AS n FROM device_codes WHERE device_code_hash = ?", `old-${mark}`)) === 0,
        "failed_lookups purge": (await count("SELECT COUNT(*) AS n FROM failed_lookups WHERE scope = ?", `global-${mark}`)) === 0,
        "stuck project deletes": (await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", project)) === 0,
        "stuck account deletes": (await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", doomed.session.accountId)) === 0,
      };
      for (const [name] of steps) expect(done[name as keyof typeof done], name).toBe(name !== label);
      expect(error.mock.calls.some((c) => String(c[0]).includes(label.split(" ")[0]) || String(c[0]).includes("cleanup step failed"))).toBe(true);
    });
  }

  it("runCleanup never rejects when a step fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(runCleanup(breaking(/device_codes WHERE expires_at/))).resolves.toBeUndefined();
  });
});

describe("export rate limit", () => {
  it("allows five exports an hour per account, then 429 rate_limited", async () => {
    const a = await account();
    const b = await account();
    for (let i = 0; i < 5; i++) expect((await call("/v1/dash/export", { cookie: a.session.cookie })).status).toBe(200);
    const sixth = await call("/v1/dash/export", { cookie: a.session.cookie });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe("rate_limited");
    // Another account has its own budget.
    expect((await call("/v1/dash/export", { cookie: b.session.cookie })).status).toBe(200);
  });

  it("counts only the last hour", async () => {
    const a = await account();
    for (let i = 0; i < 5; i++) {
      await db().prepare("INSERT INTO failed_lookups (scope, at) VALUES (?, ?)").bind(`export:${a.session.accountId}`, Date.now() - 2 * HOUR).run();
    }
    expect((await call("/v1/dash/export", { cookie: a.session.cookie })).status).toBe(200);
  });
});

describe("team project administration", () => {
  /** A team with an owner, an admin, a maintainer, a plain member, a removed member and a stranger, and one project. */
  async function setup() {
    const [owner, admin, maint, plain, removed, stranger] = [await account(), await account(), await account(), await account(), await account(), await account()];
    const teamId = await createTeam(owner.session);
    const projectId = await createTeamProject(owner.session, teamId, "api", "github.com/acme/api");
    await addToTeam(teamId, admin.session.accountId, "admin");
    await admit(teamId, projectId, maint.session.accountId, "maintainer");
    await admit(teamId, projectId, plain.session.accountId, "member");
    await admit(teamId, projectId, removed.session.accountId, "maintainer");
    await db().prepare("UPDATE team_members SET status = 'removed' WHERE team_id = ? AND account_id = ?").bind(teamId, removed.session.accountId).run();
    await db().prepare("UPDATE project_members SET status = 'removed' WHERE project_id = ? AND account_id = ?").bind(projectId, removed.session.accountId).run();
    return { owner, admin, maint, plain, removed, stranger, teamId, projectId };
  }
  const nameOf = async (id: string) => (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(id).first<{ name: string }>())?.name;
  const rename = (cookie: string, id: string, name: unknown) => call(`/v1/dash/projects/${id}/rename`, { json: { name }, cookie });
  const del = (cookie: string, id: string, confirm: unknown) => call(`/v1/dash/projects/${id}/delete`, { json: { confirm }, cookie });
  const audits = async (teamId: string) =>
    (await db().prepare("SELECT action, detail FROM audit_log WHERE team_id = ? ORDER BY rowid").bind(teamId).all<{ action: string; detail: string | null }>()).results;

  it("lets owners, admins and the project's maintainers rename; everyone else gets 403", async () => {
    const t = await setup();
    expect((await rename(t.owner.session.cookie, t.projectId, "one")).status).toBe(200);
    expect((await rename(t.admin.session.cookie, t.projectId, "two")).status).toBe(200);
    expect((await rename(t.maint.session.cookie, t.projectId, "three")).status).toBe(200);
    expect(await nameOf(t.projectId)).toBe("three");
    for (const who of [t.plain, t.removed, t.stranger]) {
      expect((await rename(who.session.cookie, t.projectId, "hijack")).status).toBe(403);
    }
    expect(await nameOf(t.projectId)).toBe("three");
    expect((await audits(t.teamId)).filter((a) => a.action === "team.project.rename").map((a) => a.detail)).toEqual(["api -> one", "one -> two", "two -> three"]);
  });

  it("validates the new name", async () => {
    const t = await setup();
    for (const bad of ["", "  ", "x".repeat(101), "a\nb", 5]) expect((await rename(t.admin.session.cookie, t.projectId, bad)).status, String(bad)).toBe(400);
  });

  it("lets only owners and admins delete, after confirm-by-name, and removes everything", async () => {
    const t = await setup();
    const name = (await nameOf(t.projectId))!;
    for (const who of [t.maint, t.plain, t.removed, t.stranger]) {
      expect((await del(who.session.cookie, t.projectId, name)).status).toBe(403);
    }
    expect(await nameOf(t.projectId)).toBe(name);
    expect((await del(t.admin.session.cookie, t.projectId, "wrong")).status).toBe(400);
    expect((await del(t.admin.session.cookie, t.projectId, undefined)).status).toBe(400);
    expect(await nameOf(t.projectId)).toBe(name);

    const res = await del(t.admin.session.cookie, t.projectId, name);
    expect(res.status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", t.projectId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM project_origins WHERE project_id = ?", t.projectId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?", t.projectId)).toBe(0);
    const retired = await runInDurableObject(spaceOf(t.projectId), (_i, state) => state.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'retired'").one().v);
    expect(retired).toBe("1");
    expect((await audits(t.teamId)).filter((a) => a.action === "team.project.delete")).toEqual([{ action: "team.project.delete", detail: name }]);
    expect((await del(t.admin.session.cookie, t.projectId, name)).status).toBe(403);
  });

  it("locks before the wipe and unlocks, with no audit row, when the wipe fails", async () => {
    const t = await setup();
    const name = (await nameOf(t.projectId))!;
    const res = await call(`/v1/dash/projects/${t.projectId}/delete`, { json: { confirm: name }, cookie: t.owner.session.cookie, env: failingWipe() });
    expect(res.status).toBe(500);
    expect(await db().prepare("SELECT deleted_at FROM projects WHERE id = ?").bind(t.projectId).first()).toEqual({ deleted_at: null });
    expect((await audits(t.teamId)).some((a) => a.action === "team.project.delete")).toBe(false);
    expect((await del(t.owner.session.cookie, t.projectId, name)).status).toBe(200);
  });

  it("lets owners, admins and maintainers manage origins on the device API; others get 403", async () => {
    const t = await setup();
    const add = (who: { device: { token: string } }, origin: string) => call(`/v1/projects/${t.projectId}/origins`, { json: { origin }, bearer: who.device.token });
    const remove = (who: { device: { token: string } }, origin: string) =>
      call(`/v1/projects/${t.projectId}/origins?origin=${encodeURIComponent(origin)}`, { method: "DELETE", bearer: who.device.token });
    expect((await add(t.owner, "github.com/acme/one")).status).toBe(200);
    expect((await add(t.admin, "github.com/acme/two")).status).toBe(200);
    expect((await add(t.maint, "github.com/acme/three")).status).toBe(200);
    expect((await add(t.maint, "github.com/acme/three")).status).toBe(200);
    expect((await remove(t.admin, "github.com/acme/one")).status).toBe(200);
    expect((await remove(t.maint, "github.com/acme/two")).status).toBe(200);
    const origins = async () => (await db().prepare("SELECT origin_norm FROM project_origins WHERE project_id = ? ORDER BY origin_norm").bind(t.projectId).all<{ origin_norm: string }>()).results.map((r) => r.origin_norm);
    expect(await origins()).toEqual(["github.com/acme/api", "github.com/acme/three"]);
    for (const who of [t.plain, t.removed, t.stranger]) {
      expect((await add(who, "github.com/evil/x")).status).toBe(403);
      expect((await remove(who, "github.com/acme/api")).status).toBe(403);
    }
    expect(await origins()).toEqual(["github.com/acme/api", "github.com/acme/three"]);
    expect((await add(t.owner, "https://bad")).status).toBe(400);
  });
});
