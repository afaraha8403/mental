import { env as cfEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "../e2e/fake-github-core.mjs";
import { userToken } from "../src/connections";
import { github } from "../src/platform-github";
import type { ProState } from "../src/entitlements";
import { planFor, type TeamAction, teamAccess } from "../src/repo-access";
import { saveList } from "../src/repositories";
import { useFakeGitHub } from "./github-fake";
import { call, change, db, grantPro, newProject, pairDevice, pull, push, signIn, unique } from "./helpers";

const env = cfEnv as Env;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
let gh: FakeGitHub;
beforeEach(() => {
  gh = useFakeGitHub();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const run = (sql: string, ...values: unknown[]) => db().prepare(sql).bind(...values).run();

/** A person who opened the dashboard, and a repository with the app. */
async function person(o: { level?: "read" | "write" | "admin"; private?: boolean } = {}) {
  const session = await signIn();
  const { login } = (await call("/v1/dash/me", { cookie: session.cookie })).body.github as { login: string };
  const owner = `org-${unique()}`;
  const name = `${owner}/app`;
  const repo = gh.addRepo({ owner, name: "app", private: o.private });
  gh.install(owner);
  gh.setPermission(name, login, o.level ?? "write");
  await call("/v1/dash/repositories", { cookie: session.cookie });
  const { id } = (await db().prepare("SELECT id FROM repositories WHERE provider_repo_id = ?").bind(String(repo.id)).first<{ id: string }>())!;
  gh.requests.length = 0;
  return { session, account: session.accountId, login, owner, name, repo, id };
}
type Person = Awaited<ReturnType<typeof person>>;

/** A person for whom every rule holds. */
async function member(o: Parameters<typeof person>[0] = {}) {
  const p = await person(o);
  await run("INSERT INTO team_syncs (repository_id, space_generation, enabled_at) VALUES (?, 3, 1)", p.id);
  await run("INSERT INTO memberships (repository_id, account_id, status, joined_at, generation) VALUES (?, ?, 'joined', 1, 5)", p.id, p.account);
  await grantPro("repository", p.id);
  return p;
}
const may = (p: Person, action: TeamAction = "read") => teamAccess(env, github(env), p.account, p.id, action);
const all = async (p: Person) => {
  const out: Record<string, string> = {};
  for (const action of ["read", "share", "export"] as const) {
    const a = await may(p, action);
    out[action] = a.allowed ? "yes" : `${a.reason}${a.purge ? " purge" : ""}`;
  }
  return out;
};
const every = (answer: string) => ({ read: answer, share: answer, export: answer });
const YES = every("yes");
/** Moves everything Mental learned from GitHub into the past. */
async function age(p: Person, ms: number) {
  await run("UPDATE repo_access SET checked_at = checked_at - ?1, tried_at = tried_at - ?1 WHERE repository_id = ?2", ms, p.id);
  await run("UPDATE repositories SET updated_at = updated_at - ?1, invalidated_at = invalidated_at - ?1 WHERE id = ?2", ms, p.id);
  await run("UPDATE installations SET updated_at = updated_at - ?1, void_at = void_at - ?1 WHERE owner_login = ?2", ms, p.owner);
  await run("UPDATE connections SET signed_in_at = signed_in_at - ?1 WHERE account_id = ?2", ms, p.account);
}
/** A finished new sign-in of the same person. */
const signInAgain = (p: Person) => signIn(p.session.email);
const asked = () => gh.requests.filter((r) => r.api && r.path.startsWith("/repositories/")).length;
const planEnds = (p: Person, daysAgo: number) => run("UPDATE entitlements SET ends_at = ? WHERE owner_type = 'repository' AND owner_id = ?", Date.now() - daysAgo * DAY, p.id);

describe("teamAccess", () => {
  it("allows a joined person who can push, without asking GitHub again within 10 minutes", async () => {
    const p = await member();
    expect(await may(p)).toEqual({ allowed: true, permission: "push", generation: 5, spaceGeneration: 3, writable: true });
    expect(await all(p)).toEqual(YES);
    expect(asked()).toBe(0);
  });

  const cases: [string, (p: Person) => Promise<unknown> | void, Record<string, string>][] = [
    ["team sync was never on", (p) => run("DELETE FROM team_syncs WHERE repository_id = ?", p.id), every("off purge")],
    ["team sync was turned off", (p) => run("UPDATE team_syncs SET disabled_at = 2, admin_lock = 1 WHERE repository_id = ?", p.id), every("off purge")],
    ["the person never joined", (p) => run("DELETE FROM memberships WHERE repository_id = ?", p.id), every("not_joined purge")],
    ["the person left", (p) => run("UPDATE memberships SET status = 'left' WHERE repository_id = ?", p.id), every("not_joined purge")],
    ["an admin removed the person", (p) => run("UPDATE memberships SET status = 'removed' WHERE repository_id = ?", p.id), every("removed purge")],
    ["there is no plan", (p) => run("DELETE FROM entitlements WHERE owner_id = ?", p.id), every("no_plan purge")],
    ["only the person has a plan", async (p) => (await run("DELETE FROM entitlements WHERE owner_id = ?", p.id), grantPro("account", p.account)), every("no_plan purge")],
    ["the plan ended 13 days ago", (p) => planEnds(p, 13), { read: "yes", share: "read_only", export: "yes" }],
    ["the plan ended 15 days ago", (p) => planEnds(p, 15), { read: "no_plan purge", share: "no_plan purge", export: "yes" }],
    ["the plan ended 45 days ago", (p) => planEnds(p, 45), every("no_plan purge")],
    ["the repository has a new owner", (p) => run("UPDATE repositories SET frozen_reason = 'new_owner' WHERE id = ?", p.id), every("frozen")],
    ["the repository is archived", (p) => void (p.repo.archived = true), { read: "yes", share: "archived", export: "yes" }],
    ["the person can only read", (p) => run("UPDATE repo_access SET permission = 'read' WHERE repository_id = ?", p.id), every("no_access purge")],
    ["the person's GitHub sign-in ended", (p) => run("UPDATE connections SET access_enc = NULL, refresh_enc = NULL WHERE account_id = ?", p.account), every("sign_in_again purge")],
    ["the account is being deleted", (p) => run("UPDATE accounts SET deleted_at = 1 WHERE id = ?", p.account), every("sign_in_again purge")],
    ["the owner paused the app", (p) => gh.suspend(p.owner), every("suspended")],
    ["the owner removed the app", (p) => gh.uninstall(p.owner), every("no_access purge")],
    ["GitHub took the push right away", (p) => gh.setPermission(p.name, p.login, "read"), every("no_access purge")],
    ["GitHub took all rights away", (p) => gh.setPermission(p.name, p.login, "none"), every("no_access purge")],
    ["the repository moved to an owner without the app", (p) => gh.transferRepo(p.name, `new-${unique()}`), every("no_access purge")],
  ];
  it.each(cases)("refuses when only this is wrong: %s", async (_, breakIt, expected) => {
    const p = await member();
    await breakIt(p);
    // What Mental changed itself counts at once. What only GitHub knows counts after 10 minutes.
    if ((await may(p)).allowed) await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(expected);
  });

  it("finds a move to another owner that has the app, although no event came, and stays stopped", async () => {
    const p = await member();
    const next = `next-${unique()}`;
    gh.addRepo({ owner: next, name: "other" });
    gh.install(next);
    gh.transferRepo(p.name, next);
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(every("frozen"));
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(every("frozen"));
  });

  it("asks GitHub once in 10 minutes, for a yes and for a no", async () => {
    const p = await member();
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(YES);
    expect(asked()).toBe(1);
    gh.setPermission(p.name, p.login, "none");
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(every("no_access purge"));
    expect(asked()).toBe(2);
    gh.setPermission(p.name, p.login, "admin");
    await age(p, 11 * MINUTE);
    expect(await may(p)).toMatchObject({ allowed: true, permission: "admin" });
  });

  it("does not ask GitHub about a person who may not anyway", async () => {
    const p = await member();
    await age(p, 11 * MINUTE);
    await run("UPDATE memberships SET status = 'removed' WHERE repository_id = ?", p.id);
    await may(p);
    expect(gh.requests.filter((r) => r.api)).toHaveLength(0);
  });

  it.each([
    ["an error", { status: 502 }],
    ["a timeout page", { status: 504 }],
  ])("GitHub answers with %s: the last yes counts for an hour, then the copy stays but nothing moves", async (_, answer) => {
    const p = await member();
    gh.setOutage(answer);
    await age(p, 30 * MINUTE);
    expect(await all(p)).toEqual(YES);
    expect(asked()).toBe(1);
    await age(p, 31 * MINUTE);
    expect(await all(p)).toEqual(every("unavailable"));
    expect(asked()).toBe(2);
    gh.setOutage(null);
    await age(p, 2 * MINUTE);
    expect(await all(p)).toEqual(YES);
  });

  it("an outage brings back no right that GitHub took away, and a removal in Mental counts during one", async () => {
    const p = await member();
    gh.setOutage({ status: 502 });
    await run("UPDATE repositories SET invalidated_at = ? WHERE id = ?", Date.now(), p.id);
    expect(await all(p)).toEqual(every("unavailable"));
    await run("UPDATE memberships SET status = 'removed' WHERE repository_id = ?", p.id);
    expect(await all(p)).toEqual(every("removed purge"));
  });

  it.each([
    ["used-up requests", { status: 403, headers: { "X-RateLimit-Remaining": "0" } }],
    ["a second limit", { status: 403, headers: { "Retry-After": "60" } }],
    ["too many requests", { status: 429 }],
  ])("%s pause at once: a person can use up their own requests, so that must not make a right last longer", async (_, answer) => {
    const p = await member();
    gh.setPermission(p.name, p.login, "none");
    gh.setOutage(answer);
    expect(await all(p)).toEqual(YES);
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(every("unavailable"));
    expect(asked()).toBe(1);
  });

  it("an outage does not bring back what GitHub refused before it", async () => {
    const p = await member();
    await age(p, 11 * MINUTE);
    gh.setOutage({ status: 429 });
    expect(await all(p)).toEqual(every("unavailable"));
    gh.setOutage({ status: 503 });
    await age(p, 2 * MINUTE);
    expect(await all(p)).toEqual(every("unavailable"));
    // A list that was read after that is a new answer, and an outage after it counts as one again.
    gh.setOutage(null);
    await call("/v1/dash/repositories/refresh", { json: {}, cookie: p.session.cookie });
    await run("UPDATE connections SET repositories_at = 1 WHERE account_id = ?", p.account);
    await call("/v1/dash/repositories", { cookie: p.session.cookie });
    await age(p, 11 * MINUTE);
    gh.setOutage({ status: 503 });
    expect(await all(p)).toEqual(YES);
  });

  it("a token that GitHub refuses ends every right at once, also for a list that was already on its way", async () => {
    const p = await member();
    // Another repository, for which this person's answer is still fresh.
    const other = await member();
    await run("INSERT INTO memberships (repository_id, account_id, status, joined_at, generation) VALUES (?, ?, 'joined', 1, 5)", other.id, p.account);
    await run("INSERT INTO repo_access (repository_id, account_id, permission, checked_at) VALUES (?, ?, 'push', ?)", other.id, p.account, Date.now());
    const onOther = () => teamAccess(env, github(env), p.account, other.id, "read");
    expect((await onOther()).allowed).toBe(true);

    await age(p, 11 * MINUTE);
    const platform = github(env);
    const list = await platform.repositories(await userToken(env, platform, p.account));
    const at = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 5));
    gh.setOutage({ status: 401 });
    expect(await all(p)).toEqual(every("sign_in_again purge"));
    expect(await onOther()).toMatchObject({ allowed: false, reason: "sign_in_again", purge: true });
    await saveList(env, platform, p.account, list, at);
    expect(await db().prepare("SELECT 1 FROM repo_access WHERE account_id = ? AND checked_at = ?").bind(p.account, at).first()).toBeNull();
  });

  it("a new sign-in brings back no right from before it, and ends the pause at once", async () => {
    const p = await member();
    gh.setOutage({ status: 401 });
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(every("sign_in_again purge"));
    gh.setOutage(null);
    await signInAgain(p);
    expect(await all(p)).toEqual(YES);

    // Fresh, but from the sign-in before.
    gh.setPermission(p.name, p.login, "none");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await signInAgain(p);
    expect(await all(p)).toEqual(every("no_access purge"));
  });

  it("an answer that was on its way during a new sign-in gives no right", async () => {
    const p = await member();
    await age(p, 11 * MINUTE);
    const hold = gh.holdNext(`/repositories/${p.repo.id}`);
    const slow = may(p);
    await hold.reached;
    await signInAgain(p);
    gh.setPermission(p.name, p.login, "none");
    hold.release();
    expect(await slow).toMatchObject({ allowed: false, purge: false });
    expect(await all(p)).toEqual(every("no_access purge"));
  });

  it("an outage after a new sign-in is an outage, not the refusal from before it", async () => {
    const p = await member();
    await age(p, 11 * MINUTE);
    gh.setOutage({ status: 401 });
    expect(await all(p)).toEqual(every("sign_in_again purge"));
    gh.setOutage(null);
    await signInAgain(p);
    gh.setOutage({ status: 503 });
    expect(await all(p)).toEqual(every("unavailable"));
  });

  it("a list that was read after a refusal ends it, also when an event voids the list again", async () => {
    const p = await member();
    await run("UPDATE repo_access SET tried_at = ?, problem = 'sign_in_again' WHERE repository_id = ?", Date.now(), p.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await run("UPDATE connections SET repositories_at = 1 WHERE account_id = ?", p.account);
    await call("/v1/dash/repositories", { cookie: p.session.cookie });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await run("UPDATE repositories SET invalidated_at = ? WHERE id = ?", Date.now(), p.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await all(p)).toEqual(YES);
  });

  it.each([
    ["a move to another owner", "frozen", (p: Person, next: string) => gh.transferRepo(p.name, next)],
    ["archiving", "archived", (p: Person) => void (p.repo.archived = true)],
  ])("does not lose %s that a slower check saw", async (_, reason, change) => {
    const p = await member();
    const next = `next-${unique()}`;
    gh.addRepo({ owner: next, name: "other" });
    gh.install(next);
    await age(p, 11 * MINUTE);
    change(p, next);
    // Another person's check began later and still saw the old state.
    await run("UPDATE repositories SET updated_at = ? WHERE id = ?", Date.now() + 200, p.id);
    expect((await may(p, "share")).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await may(p, "share")).toMatchObject({ allowed: false, reason });
  });

  it("many requests at the same time ask GitHub once", async () => {
    const p = await member({ private: false });
    gh.selectRepos(p.owner, ["app"]);
    await age(p, 11 * MINUTE);
    const answers = await Promise.all(Array.from({ length: 10 }, () => may(p)));
    expect(answers.every((a) => a.allowed)).toBe(true);
    expect(gh.requests.filter((r) => r.api)).toHaveLength(3);
  });

  it("a check that broke off does not block the next one", async () => {
    const p = await member();
    await age(p, 11 * MINUTE);
    await run("UPDATE repo_access SET lease_until = ? WHERE repository_id = ?", Date.now() + 300, p.id);
    expect(await all(p)).toEqual(YES);
  });

  it("a plain 403 is a no", async () => {
    const p = await member();
    await age(p, 11 * MINUTE);
    gh.failNext(`/repositories/${p.repo.id}`, 403);
    expect(await all(p)).toEqual(every("no_access purge"));
  });

  it("an organization that wants a new single sign-on only pauses, and names its page", async () => {
    const p = await member();
    gh.requireSso(p.owner);
    await age(p, 11 * MINUTE);
    const answer = await may(p);
    expect(answer).toMatchObject({ allowed: false, reason: "sign_in", purge: false });
    expect(answer).toHaveProperty("url", expect.stringContaining(`/orgs/${p.owner}/sso`));
    gh.requireSso(p.owner, false);
    await age(p, 2 * MINUTE);
    expect(await all(p)).toEqual(YES);
  });

  it("a public repository needs the app too: its answer is 200 for everyone", async () => {
    const p = await member({ private: false });
    gh.selectRepos(p.owner, ["app"]);
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(YES);
    gh.selectRepos(p.owner, ["another"]);
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(every("no_access purge"));
  });

  it("a single sign-on that only the list of selected repositories asks for pauses as well", async () => {
    const p = await member({ private: false });
    gh.selectRepos(p.owner, ["app"]);
    gh.requireSso(p.owner);
    await age(p, 11 * MINUTE);
    expect(await may(p)).toMatchObject({ allowed: false, reason: "sign_in", purge: false, url: expect.stringContaining("/sso") });
  });

  it("finds the installation and the repository on a later page", async () => {
    const p = await member({ private: false });
    for (let i = 0; i < 100; i++) {
      const owner = `a-${unique()}`;
      gh.addRepo({ owner, name: "x" });
      gh.setPermission(`${owner}/x`, p.login, "read");
      gh.install(owner);
    }
    const names = Array.from({ length: 100 }, (_, i) => `r${i}`);
    for (const name of names) {
      gh.addRepo({ owner: p.owner, name });
      gh.setPermission(`${p.owner}/${name}`, p.login, "read");
    }
    gh.reinstall(p.owner);
    gh.selectRepos(p.owner, [...names, "app"]);
    gh.moveToEnd(p.name);
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(YES);
  });

  it("a paused app that comes back without this repository, or is removed, is a no and not an endless question", async () => {
    for (const change of [(p: Person) => (gh.suspend(p.owner, false), gh.selectRepos(p.owner, ["another"])), (p: Person) => gh.uninstall(p.owner)]) {
      const p = await member();
      gh.suspend(p.owner);
      await age(p, 11 * MINUTE);
      expect(await all(p)).toEqual(every("suspended"));
      change(p);
      await age(p, 11 * MINUTE);
      const before = asked();
      expect(await all(p)).toEqual(every("no_access purge"));
      expect(asked() - before).toBe(1);
    }
  });

  it("a paused app does not hide that the person lost the push right on a public repository", async () => {
    const p = await member({ private: false });
    gh.suspend(p.owner);
    gh.setPermission(p.name, p.login, "read");
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(every("no_access purge"));
  });

  it("a paused app that was installed again is asked about once", async () => {
    const p = await member({ private: false });
    gh.uninstall(p.owner);
    gh.install(p.owner);
    gh.suspend(p.owner);
    await age(p, 11 * MINUTE);
    const seen = () => db().prepare("SELECT updated_at FROM repositories WHERE id = ?").bind(p.id).first();
    const before = await seen();
    expect(await all(p)).toEqual(every("suspended"));
    expect(asked()).toBe(1);
    // The name was not read again: whoever looks for the newest holder of a name must not get this one.
    expect(await seen()).toEqual(before);
  });

  it("the end of a pause and a new install are found without an event", async () => {
    const p = await member();
    gh.suspend(p.owner);
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(every("suspended"));
    expect(asked()).toBe(1);
    gh.suspend(p.owner, false);
    await age(p, 11 * MINUTE);
    expect(await all(p)).toEqual(YES);
    await run("UPDATE repositories SET frozen_reason = 'app_removed', installation_id = NULL, invalidated_at = ? WHERE id = ?", Date.now() - 1, p.id);
    expect(await all(p)).toEqual(YES);
  });

  it("what happens while GitHub answers wins over its answer", async () => {
    const p = await member();
    await age(p, 11 * MINUTE);
    const during = async (change: () => Promise<unknown>) => {
      const held = gh.holdNext(`/repositories/${p.repo.id}`);
      const answer = may(p);
      await held.reached;
      await change();
      held.release();
      return answer;
    };
    expect(await during(() => run("UPDATE repositories SET invalidated_at = ? WHERE id = ?", Date.now(), p.id))).toMatchObject({ allowed: false, reason: "unavailable" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await during(() => run("UPDATE memberships SET status = 'removed' WHERE repository_id = ?", p.id))).toMatchObject({ allowed: false, reason: "removed", purge: true });
  });

  it("an unknown repository is refused", async () => {
    const p = await member();
    expect(await teamAccess(env, github(env), p.account, "repo_unknown", "read")).toEqual({ allowed: false, reason: "off", purge: true });
  });
});

describe("the plan of a repository in private sync", () => {
  async function synced(p: Person, origin = `github.com/${p.name}`) {
    const device = await pairDevice(p.session);
    const project = await newProject(device.token, "repo", origin);
    const send = async () => (await push(device.token, project, [await change({ key: `k${unique()}`, body: "x" })])).status;
    return { send, read: () => pull(device.token, project) };
  }

  it("covers a person who can push, joined or not, and nobody else", async () => {
    const p = await person();
    const s = await synced(p);
    expect(await s.send()).toBe(402);
    await grantPro("repository", p.id);
    expect(await s.send()).toBe(200);
    expect((await s.read()).status).toBe(200);
    expect(asked()).toBe(0);

    const reader = await signIn();
    const { login } = (await call("/v1/dash/me", { cookie: reader.cookie })).body.github;
    gh.setPermission(p.name, login, "read");
    await call("/v1/dash/repositories", { cookie: reader.cookie });
    expect(await (await synced({ ...p, session: reader, account: reader.accountId })).send()).toBe(402);

    // The address alone proves nothing.
    const stranger = await signIn();
    expect(await (await synced({ ...p, session: stranger, account: stranger.accountId })).send()).toBe(402);
  });

  it("covers one project of a person, not every project that names the repository", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    const device = await pairDevice(p.session);
    const create = async (body: object) => (await call("/v1/projects", { json: body, bearer: device.token })).body.project.id as string;
    const personal = await create({ name: "Mine", kind: "personal" });
    const first = await create({ name: "app", kind: "repo" });
    const second = await create({ name: "other", kind: "repo" });
    for (const id of [personal, first, second]) await call(`/v1/projects/${id}/origins`, { json: { origin: `github.com/${p.name}` }, bearer: device.token });
    const status = async (id: string) => (await push(device.token, id, [await change({ key: "k", body: "x" })])).status;
    expect(await Promise.all([personal, first, second].map(status))).toEqual([402, 200, 402]);
  });

  it("covers a new repository that took over the name of one that is gone", async () => {
    const p = await person();
    await run("UPDATE repositories SET installation_id = NULL, frozen_reason = 'deleted' WHERE id = ?", p.id);
    await run("INSERT INTO repositories (id, provider, host, provider_repo_id, full_name, owner_id, installation_id, updated_at) SELECT 'repo_heir', provider, host, 'heir', full_name, owner_id, 'i', updated_at FROM repositories WHERE id = ?", p.id);
    await run("INSERT INTO repo_access (repository_id, account_id, permission, checked_at) VALUES ('repo_heir', ?, 'push', 1)", p.account);
    const device = await pairDevice(p.session);
    const { body } = await call("/v1/projects", { json: { name: "app", kind: "repo", origin: `github.com/${p.name}` }, bearer: device.token });
    expect(await db().prepare("SELECT repository_id FROM projects WHERE id = ?").bind(body.project.id).first()).toEqual({ repository_id: "repo_heir" });
  });

  it("covers a project that gets its address later", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    const device = await pairDevice(p.session);
    const project = await newProject(device.token);
    const added = await call(`/v1/projects/${project}/origins`, { json: { origin: `github.com/${p.name}` }, bearer: device.token });
    expect(added.status).toBe(200);
    expect((await push(device.token, project, [await change({ key: "k", body: "x" })])).status).toBe(200);
  });

  it("ends when GitHub takes the right away, and asks for another try while nobody can say", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    const s = await synced(p);
    gh.setOutage({ status: 502 });
    await age(p, 30 * MINUTE);
    expect(await s.send()).toBe(200);
    await age(p, 31 * MINUTE);
    expect(await s.send()).toBe(503);
    gh.setOutage(null);
    gh.setPermission(p.name, p.login, "none");
    await age(p, 2 * MINUTE);
    expect(await s.send()).toBe(402);
  });

  it("is read-only for 14 days after its end, and the person's own plan comes first", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    const s = await synced(p);
    await planEnds(p, 13);
    expect(await s.send()).toBe(402);
    expect((await s.read()).status).toBe(200);
    await planEnds(p, 15);
    expect((await s.read()).status).toBe(402);
    await grantPro("account", p.account);
    await age(p, 11 * MINUTE);
    expect(await s.send()).toBe(200);
    expect(asked()).toBe(0);
  });

  it("works again as soon as the token pair is back, also while GitHub is down", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    const s = await synced(p);
    await age(p, 11 * MINUTE);
    // The pair looks spent to this request, because the one that refreshed it has not saved the new one yet.
    await run("UPDATE connections SET access_expires_at = 1, refresh_expires_at = 1 WHERE account_id = ?", p.account);
    const { status, body } = await s.read();
    expect(status).toBe(402);
    expect(body.error).toMatchObject({ code: "pro_required", reason: "sign_in_again" });
    await run("UPDATE connections SET access_expires_at = NULL, refresh_expires_at = NULL WHERE account_id = ?", p.account);
    gh.setOutage({ status: 503 });
    expect(await s.send()).toBe(200);
  });

  it("says what to do when the person's own plan ended and the repository's cannot be confirmed", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    await grantPro("account", p.account);
    await run("UPDATE entitlements SET ends_at = ? WHERE owner_type = 'account' AND owner_id = ?", Date.now() - DAY, p.account);
    const s = await synced(p);
    await age(p, 61 * MINUTE);
    gh.setOutage({ status: 503 });
    expect((await s.read()).status).toBe(200);
    expect(await s.send()).toBe(503);
    gh.setOutage(null);
    await age(p, 2 * MINUTE);
    expect(await s.send()).toBe(200);
  });

  it("a list that leaves the repository out is a no, unless it was cut short", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    const s = await synced(p);
    const platform = github(env);
    const none = { ...(await platform.repositories(await userToken(env, platform, p.account))), repositories: [] };
    await age(p, 11 * MINUTE);
    await saveList(env, platform, p.account, { ...none, truncated: true }, Date.now());
    gh.setOutage({ status: 503 });
    expect(await s.send()).toBe(200);

    const now = Date.now();
    await run("UPDATE connections SET repositories_at = NULL WHERE account_id = ?", p.account);
    await run("UPDATE repo_access SET tried_at = ?1, problem = 'unavailable', lease_until = ?1 + 30000 WHERE repository_id = ?2", now + 1000, p.id);
    await saveList(env, platform, p.account, none, now);
    expect(await db().prepare("SELECT permission, checked_at, tried_at, problem, lease_until FROM repo_access WHERE repository_id = ?").bind(p.id).first())
      .toEqual({ permission: "none", checked_at: now, tried_at: now + 1000, problem: "unavailable", lease_until: now + 31000 });
    expect(await s.send()).toBe(402);
    expect(asked()).toBe(1);
  });

  it("a check that began before a list without the repository gives no right", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    const s = await synced(p);
    const platform = github(env);
    const none = { ...(await platform.repositories(await userToken(env, platform, p.account))), repositories: [] };
    await age(p, 11 * MINUTE);
    const hold = gh.holdNext(`/repositories/${p.repo.id}`);
    const slow = planFor(env, platform, p.account, p.id, { active: false, ends_at: null, grace_until: null } as ProState, true);
    await hold.reached;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await run("UPDATE connections SET repositories_at = NULL WHERE account_id = ?", p.account);
    await saveList(env, platform, p.account, none, Date.now());
    hold.release();
    expect((await slow).active).toBe(false);
    expect(await s.send()).toBe(402);
  });

  it("says why when the person must sign in to GitHub again", async () => {
    const p = await person();
    await grantPro("repository", p.id);
    const s = await synced(p);
    await run("UPDATE connections SET access_enc = NULL, refresh_enc = NULL WHERE account_id = ?", p.account);
    const { status, body } = await s.read();
    expect(status).toBe(402);
    expect(body.error).toMatchObject({ code: "pro_required", reason: "sign_in_again" });
  });
});
