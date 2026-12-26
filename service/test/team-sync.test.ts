import { runInDurableObject } from "cloudflare:test";
import { env as cfEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "../e2e/fake-github-core.mjs";
import { runCleanup } from "../src/cleanup";
import type { SharedCopy } from "../src/sync-space";
import { teamSpace } from "../src/team-sync";
import { useFakeGitHub } from "./github-fake";
import { call, db, grantPro, type Session, sha256, signIn, unique } from "./helpers";

const env = cfEnv as Env;
const DAY = 24 * 60 * 60_000;
let gh: FakeGitHub;
beforeEach(() => {
  gh = useFakeGitHub();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const run = (sql: string, ...values: unknown[]) => db().prepare(sql).bind(...values).run();

interface Person {
  session: Session;
  id: string;
  login: string;
}

/** A repository with the app and a plan, its admin Ada, and Ben who can push. Both opened their list. */
async function team(o: { plan?: boolean } = {}) {
  const owner = `org-${unique()}`;
  const name = `${owner}/app`;
  const repo = gh.addRepo({ owner, name: "app" });
  gh.install(owner);
  const person = async (level: "read" | "write" | "admin", at = name): Promise<Person> => {
    const session = await signIn();
    const { login } = (await call("/v1/dash/me", { cookie: session.cookie })).body.github as { login: string };
    gh.setPermission(at, login, level);
    await call("/v1/dash/repositories", { cookie: session.cookie });
    return { session, id: session.accountId, login };
  };
  const ada = await person("admin");
  const ben = await person("write");
  const { id } = (await db().prepare("SELECT id FROM repositories WHERE provider_repo_id = ?").bind(String(repo.id)).first<{ id: string }>())!;
  if (o.plan !== false) await grantPro("repository", id);
  const act = (p: Person, action: string, json: object = {}) => call(`/v1/dash/repositories/${id}/team/${action}`, { json, cookie: p.session.cookie });
  const state = async (p: Person) => (await call(`/v1/dash/repositories/${id}/team`, { cookie: p.session.cookie })).body.team;
  return { id, name, owner, ada, ben, person, act, state };
}
type Team = Awaited<ReturnType<typeof team>>;

/** A team with sync on, where Ada and Ben joined. */
async function joined() {
  const t = await team();
  for (const [p, action] of [[t.ben, "on"], [t.ben, "join"], [t.ada, "join"]] as const) expect((await t.act(p, action)).status).toBe(200);
  return t;
}

const membership = (t: Team, p: Person) => db().prepare("SELECT status, generation FROM memberships WHERE repository_id = ? AND account_id = ?").bind(t.id, p.id).first<{ status: string; generation: number }>();
const note = async (key: string, body: string, seq: number): Promise<SharedCopy> => ({ key, kind: "note", hash: await sha256(body), body, seq });
const copy = (t: Team, p: Person, generation: number, copies: SharedCopy[], space = 1) => teamSpace(env, t.id, space).copyIn({ accountId: p.id, deviceId: "dev_1" }, generation, copies);
/** What somebody who shared nothing finds in the team space: `body` of every live note by its key. */
async function notes(t: Team, space = 1) {
  const page = await teamSpace(env, t.id, space).teamChanges("acc_reader", 0, 100, 1_000_000, true);
  return Object.fromEntries(page.changes.map((c) => [c.key, c.deleted ? null : c.body]));
}
/** What a late copy gets from a team space. Runs inside the object, because vitest reports an error that crosses to it as unhandled. */
const lateCopy = async (t: Team, p: Person, space = 1) => {
  const late = await note("notes/late.md", "late", 9);
  return runInDurableObject(teamSpace(env, t.id, space), async (i) => {
    try {
      return await i.copyIn({ accountId: p.id, deviceId: "dev_1" }, 1, [late]);
    } catch (error) {
      return (error as Error).message;
    }
  });
};
const code = (r: { status: number; body: any }) => `${r.status} ${r.body.error?.code ?? "ok"}`;
const noticesOf = async (p: Person) => (await call("/v1/dash/me", { cookie: p.session.cookie })).body.notices.map((n: { kind: string; detail: object }) => ({ kind: n.kind, ...n.detail }));
const listed = async (t: Team, p: Person) => (await call("/v1/dash/repositories", { cookie: p.session.cookie })).body.repositories.find((r: { id: string }) => r.id === t.id).team;

describe("turning team sync on", () => {
  it("works for a person who can push, joins nobody, and tells the admins", async () => {
    const t = await team();
    expect(await listed(t, t.ben)).toBeNull();
    const on = await t.act(t.ben, "on");
    expect(on.status).toBe(200);
    expect(on.body.team).toMatchObject({ on: true, frozen: null, admin_lock: false, permission: "push", status: null, people: [], enabled: { by: t.ben.login } });
    expect(await listed(t, t.ben)).toBe("on");
    expect(await noticesOf(t.ada)).toEqual([{ kind: "team.on", repository: t.name, repository_id: t.id }]);
    expect(await noticesOf(t.ben)).toEqual([]);
    // A second click changes nothing and tells nobody.
    await t.act(t.ada, "on");
    expect((await t.state(t.ada)).enabled.by).toBe(t.ben.login);
    expect(await noticesOf(t.ada)).toHaveLength(1);
  });

  it.each<[string, (t: Team) => Promise<unknown> | void, string]>([
    ["the person can only read", (t) => run("UPDATE repo_access SET permission = 'read' WHERE account_id = ?", t.ben.id), "403 team_no_access"],
    ["the repository has no plan", (t) => run("DELETE FROM entitlements WHERE owner_id = ?", t.id), "402 team_no_plan"],
    ["the plan ended", (t) => run("UPDATE entitlements SET ends_at = ? WHERE owner_id = ?", Date.now() - DAY, t.id), "402 team_no_plan"],
    ["the repository is archived", (t) => run("UPDATE repositories SET archived = 1 WHERE id = ?", t.id), "403 team_archived"],
  ])("is refused when %s", async (_, breakIt, expected) => {
    const t = await team();
    await breakIt(t);
    expect(code(await t.act(t.ben, "on"))).toBe(expected);
    expect(await db().prepare("SELECT 1 FROM team_syncs WHERE repository_id = ?").bind(t.id).first()).toBeNull();
  });

  it("does not tell a stranger whether a repository exists", async () => {
    const t = await joined();
    const stranger = await signIn();
    for (const id of [t.id, "repo_unknown"]) {
      expect(code(await call(`/v1/dash/repositories/${id}/team`, { cookie: stranger.cookie }))).toBe("403 team_no_access");
      expect(code(await call(`/v1/dash/repositories/${id}/team/join`, { json: {}, cookie: stranger.cookie }))).toMatch(/^403 team_(no_access|off)$/);
    }
  });

  it("needs a session and the own origin", async () => {
    const t = await team();
    expect((await call(`/v1/dash/repositories/${t.id}/team/on`, { json: {} })).status).toBe(401);
    expect((await call(`/v1/dash/repositories/${t.id}/team/on`, { json: {}, cookie: t.ada.session.cookie, origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("joining and leaving", () => {
  it("lists the people who joined, and their right to join comes from GitHub", async () => {
    const t = await team();
    const eve = await t.person("read");
    expect(code(await t.act(t.ada, "join"))).toBe("403 team_off");
    await t.act(t.ada, "on");
    expect(code(await t.act(eve, "join"))).toBe("403 team_no_access");
    const answer = await t.act(t.ben, "join");
    expect(answer.body.team).toMatchObject({ status: "joined", people: [{ id: t.ben.id, name: t.ben.login, login: t.ben.login, status: "joined", me: true }] });
    expect(await listed(t, t.ben)).toBe("joined");
    // A second click is not a new join.
    await t.act(t.ben, "join");
    expect(await membership(t, t.ben)).toEqual({ status: "joined", generation: 1 });
  });

  it("refuses a copy of an earlier join after leaving, before and after a new join", async () => {
    const t = await joined();
    expect(await copy(t, t.ben, 1, [await note("notes/a.md", "a", 1)])).toEqual(["ok"]);
    expect((await t.act(t.ben, "leave")).status).toBe(200);
    expect(await copy(t, t.ben, 1, [await note("notes/late.md", "late", 2)])).toEqual(["late"]);
    // What was shared stays for the others.
    expect(await notes(t)).toEqual({ "notes/a.md": "a" });

    await t.act(t.ben, "join");
    expect(await membership(t, t.ben)).toEqual({ status: "joined", generation: 3 });
    expect(await copy(t, t.ben, 1, [await note("notes/late.md", "late", 2)])).toEqual(["late"]);
    expect(await copy(t, t.ben, 3, [await note("notes/new.md", "new", 3)])).toEqual(["ok"]);
    expect(await notes(t)).toEqual({ "notes/a.md": "a", "notes/new.md": "new" });
  });

  it("takes the person's notes back when they ask for it, also after they lost their access", async () => {
    const t = await joined();
    await copy(t, t.ben, 1, [await note("notes/ben.md", "ben", 1)]);
    await copy(t, t.ada, 1, [await note("notes/ada.md", "ada", 1)]);
    gh.setPermission(t.name, t.ben.login, "none");
    await run("UPDATE repo_access SET permission = 'none' WHERE account_id = ?", t.ben.id);
    await t.act(t.ben, "leave");
    expect((await t.act(t.ben, "leave", { withdraw: true })).status).toBe(200);
    expect(await notes(t)).toEqual({ "notes/ben.md": null, "notes/ada.md": "ada" });
  });

  it("has room for 50 people", async () => {
    const t = await joined();
    const now = Date.now();
    for (let i = 0; i < 48; i++) {
      await run("INSERT INTO accounts (id, created_at) VALUES (?, ?)", `acc_${t.id}_${i}`, now);
      await run("INSERT INTO memberships (repository_id, account_id, status, joined_at) VALUES (?, ?, 'joined', ?)", t.id, `acc_${t.id}_${i}`, now);
    }
    const cy = await t.person("write");
    expect(code(await t.act(cy, "join"))).toBe("409 team_full");
    await t.act(t.ben, "leave");
    expect(code(await t.act(cy, "join"))).toBe("200 ok");
    expect(code(await t.act(t.ben, "join"))).toBe("409 team_full");
  });
});

describe("what an admin does", () => {
  it("asks GitHub now, not a stored answer", async () => {
    const t = await joined();
    gh.setPermission(t.name, t.ada.login, "write");
    for (const action of ["off", `people/${t.ben.id}/remove`, `people/${t.ben.id}/let-back`, "confirm"]) expect(code(await t.act(t.ada, action))).toBe("403 admin_required");
    gh.setPermission(t.name, t.ada.login, "admin");
    gh.setOutage({ status: 502 });
    expect(code(await t.act(t.ada, "off"))).toBe("503 team_unavailable");
    gh.setOutage(null);
    expect(await t.state(t.ben)).toMatchObject({ on: true, status: "joined" });
  });

  it("never removes a person without telling them", async () => {
    const t = await joined();
    let broken = true;
    const noNotices = new Proxy(env.DB, {
      get(d, p) {
        if (p === "prepare") return (sql: string) => d.prepare(broken ? sql.replace("INTO account_notices", "INTO no_such_table") : sql);
        const v = Reflect.get(d, p, d);
        return typeof v === "function" ? v.bind(d) : v;
      },
    });
    const remove = () => call(`/v1/dash/repositories/${t.id}/team/people/${t.ben.id}/remove`, { json: {}, cookie: t.ada.session.cookie, env: { ...env, DB: noNotices } as Env });
    expect((await remove()).status).toBe(500);
    broken = false;
    for (let i = 0; i < 2; i++) expect((await remove()).status).toBe(200);
    expect(await noticesOf(t.ben)).toEqual([{ kind: "team.removed", repository: t.name, repository_id: t.id }]);
  });

  it("removes a person, who cannot join again until an admin lets them back", async () => {
    const t = await joined();
    await copy(t, t.ben, 1, [await note("notes/ben.md", "ben", 1)]);
    const removed = await t.act(t.ada, `people/${t.ben.id}/remove`);
    expect(removed.body.team.people).toMatchObject([{ id: t.ada.id, status: "joined" }, { id: t.ben.id, status: "removed" }]);
    expect(await copy(t, t.ben, 1, [await note("notes/late.md", "late", 2)])).toEqual(["late"]);
    expect(await notes(t)).toEqual({ "notes/ben.md": "ben" });
    expect(code(await t.act(t.ben, "join"))).toBe("403 team_removed");
    // Leaving is no way around it.
    await t.act(t.ben, "leave");
    expect(code(await t.act(t.ben, "join"))).toBe("403 team_removed");
    expect(await noticesOf(t.ben)).toEqual([{ kind: "team.removed", repository: t.name, repository_id: t.id }]);
    // Only an admin sees who was removed.
    const cy = await t.person("write");
    expect((await t.state(cy)).people).toHaveLength(1);

    await t.act(t.ada, `people/${t.ben.id}/remove`, { delete_notes: true });
    expect(await notes(t)).toEqual({ "notes/ben.md": null });
    expect(await noticesOf(t.ben)).toHaveLength(1);

    await t.act(t.ada, `people/${t.ben.id}/let-back`);
    expect(await membership(t, t.ben)).toMatchObject({ status: "left" });
    expect(code(await t.act(t.ben, "join"))).toBe("200 ok");
  });

  it("cannot remove themselves or a person who never joined", async () => {
    const t = await joined();
    expect(code(await t.act(t.ada, `people/${t.ada.id}/remove`))).toBe("400 bad_request");
    expect(code(await t.act(t.ada, "people/acc_nobody/remove"))).toBe("404 not_found");
  });

  it("turns team sync off for everyone, and only an admin turns it on again. The people stay joined", async () => {
    const t = await joined();
    expect(code(await t.act(t.ben, "off"))).toBe("403 admin_required");
    expect((await t.act(t.ada, "off")).body.team).toMatchObject({ on: false, admin_lock: true, disabled: { by: t.ada.login } });
    expect(code(await t.act(t.ben, "on"))).toBe("403 admin_required");
    expect(code(await t.act(t.ada, "on"))).toBe("200 ok");
    expect(await t.state(t.ben)).toMatchObject({ on: true, admin_lock: false, status: "joined" });
  });

  it("deletes the team notes: everyone joins again, and a late copy finds no space", async () => {
    const t = await joined();
    await copy(t, t.ben, 1, [await note("notes/ben.md", "ben", 1)]);
    await t.act(t.ada, "off", { delete_notes: true });
    await t.act(t.ada, "on");
    expect((await t.state(t.ben)).status).toBe("left");
    expect(await lateCopy(t, t.ben)).toBe("space_retired");
    expect(await copy(t, t.ben, 1, [await note("notes/late.md", "late", 2)], 2)).toEqual(["ok"]);
  });

  it("finishes a wipe that broke off in the hourly job", async () => {
    const t = await joined();
    await copy(t, t.ben, 1, [await note("notes/ben.md", "ben", 1)]);
    await run("UPDATE team_syncs SET space_generation = 2 WHERE repository_id = ?", t.id);
    await runCleanup(env);
    expect(await lateCopy(t, t.ben)).toBe("space_retired");
    expect(await db().prepare("SELECT wiped_generation AS w FROM team_syncs WHERE repository_id = ?").bind(t.id).first()).toEqual({ w: 1 });
  });
});

describe("after the repository got a new owner", () => {
  async function moved() {
    const t = await joined();
    await copy(t, t.ben, 1, [await note("notes/ben.md", "ben", 1)]);
    const next = `next-${unique()}`;
    gh.addRepo({ owner: next, name: "other" });
    gh.install(next);
    gh.transferRepo(t.name, next);
    await run("UPDATE repo_access SET checked_at = 1");
    await run("UPDATE repositories SET updated_at = 1 WHERE id = ?", t.id);
    expect(await t.state(t.ben)).toMatchObject({ frozen: "new_owner" });
    return { ...t, name: `${next}/app` };
  }

  it("continues when an admin who had joined confirms it", async () => {
    const t = await moved();
    expect(code(await t.act(t.ben, "confirm"))).toBe("403 admin_required");
    expect((await t.act(t.ada, "confirm")).body.team).toMatchObject({ on: true, frozen: null, status: "joined" });
    expect(await notes(t)).toEqual({ "notes/ben.md": "ben" });
  });

  it("lets a new admin start only with an empty team space", async () => {
    const t = await moved();
    const cy = await t.person("admin", t.name);
    expect(code(await t.act(cy, "confirm"))).toBe("409 start_empty");
    expect((await t.act(cy, "confirm", { start_empty: true })).body.team).toMatchObject({ on: true, frozen: null, people: [] });
    expect((await t.state(t.ben)).status).toBe("left");
    expect(await lateCopy(t, t.ben)).toBe("space_retired");
  });
});

describe("a copy in the team space", () => {
  it("never replaces a newer one, also after a delete", async () => {
    const t = await joined();
    await copy(t, t.ben, 1, [await note("notes/a.md", "two", 2)]);
    expect(await copy(t, t.ben, 1, [await note("notes/a.md", "one", 1)])).toEqual(["ok"]);
    expect(await notes(t)).toEqual({ "notes/a.md": "two" });
    expect(await copy(t, t.ben, 1, [{ key: "notes/a.md", kind: "note", hash: "-", deleted: true, seq: 3 }])).toEqual(["ok"]);
    await copy(t, t.ben, 1, [await note("notes/a.md", "two", 2)]);
    expect(await notes(t)).toEqual({ "notes/a.md": null });
    await copy(t, t.ben, 1, [await note("notes/a.md", "four", 4)]);
    expect(await notes(t)).toEqual({ "notes/a.md": "four" });
  });

  it("is checked like any other record, and one bad copy does not stop the rest", async () => {
    const t = await joined();
    expect(await copy(t, t.ben, 1, [{ key: "notes/a.md", kind: "note", hash: "0".repeat(64), body: "x", seq: 1 }, await note("notes/b.md", "b", 2)])).toEqual(["bad_request", "ok"]);
    expect(await notes(t)).toEqual({ "notes/b.md": "b" });
  });
});
