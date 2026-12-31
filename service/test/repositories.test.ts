import { env as cfEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "../e2e/fake-github-core.mjs";
import { userToken, withUserToken } from "../src/connections";
import { PlatformError } from "../src/platform";
import { github } from "../src/platform-github";
import { type RepositoryRow, saveList } from "../src/repositories";
import { useFakeGitHub } from "./github-fake";
import { call, db, envWith, grantPro, newProject, pairDevice, type Session, signIn, unique } from "./helpers";

const env = cfEnv as Env;
const MINUTE = 60_000;
let gh: FakeGitHub;
beforeEach(() => {
  gh = useFakeGitHub();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** A signed-in person with a repository that has the app. */
async function person(o: { repo?: string; level?: "read" | "write" | "admin" } = {}) {
  const session = await signIn();
  const { login } = (await call("/v1/dash/me", { cookie: session.cookie })).body.github;
  const owner = `org-${unique()}`;
  const name = `${owner}/${o.repo ?? "app"}`;
  const repo = gh.addRepo({ owner, name: o.repo ?? "app" });
  const installation = gh.install(owner);
  gh.setPermission(name, login, o.level ?? "write");
  const { id: userId } = gh.user(login)!;
  return { session, login, userId, owner, name, repo, installation };
}

const list = async (s: Session) => (await call("/v1/dash/repositories", { cookie: s.cookie })).body as { status: string; checked_at: number; truncated: boolean; problems: any[]; repositories: RepositoryRow[] };
const refresh = async (s: Session) => {
  await db().prepare("UPDATE connections SET repositories_at = repositories_at - 11000 WHERE account_id = ?").bind(s.accountId).run();
  return (await call("/v1/dash/repositories/refresh", { json: {}, cookie: s.cookie })).body as Awaited<ReturnType<typeof list>>;
};
const apiCalls = () => gh.requests.filter((r) => r.api && r.path.startsWith("/user/installations")).length;

async function sign(body: string, secret = env.GITHUB_WEBHOOK_SECRET!) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return `sha256=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
async function deliver(event: string, payload: unknown, signature?: string | null) {
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { "X-GitHub-Event": event, "Content-Type": "application/json" };
  const value = signature === undefined ? await sign(body) : signature;
  if (value !== null) headers["X-Hub-Signature-256"] = value;
  return call("/v1/webhooks/github", { rawBody: body, headers, origin: false });
}

/** Turns team sync on for a repository, as unit B3 will. */
async function teamSync(repo: { id: number }) {
  await db().prepare("INSERT INTO team_syncs (repository_id, enabled_at) SELECT id, 1 FROM repositories WHERE provider_repo_id = ?").bind(String(repo.id)).run();
}
const frozen = async (repo: { id: number }) =>
  (await db().prepare("SELECT frozen_reason FROM repositories WHERE provider_repo_id = ?").bind(String(repo.id)).first<{ frozen_reason: string | null }>())!.frozen_reason;
/** The rights that count now: the rule every later access check uses. */
const rights = async (accountId: string) =>
  (await db().prepare("SELECT a.permission FROM repo_access a JOIN repositories r ON r.id = a.repository_id WHERE a.account_id = ? AND a.checked_at > COALESCE(r.invalidated_at, 0)").bind(accountId).all<{ permission: string }>()).results.map((r) => r.permission);

describe("GET /v1/dash/repositories", () => {
  it("needs a session", async () => {
    expect((await call("/v1/dash/repositories")).status).toBe(401);
    expect((await call("/v1/dash/repositories/install")).status).toBe(401);
  });

  it("lists the repositories with the app and the person's right, and asks GitHub once in 10 minutes", async () => {
    const p = await person({ level: "admin" });
    const other = gh.addRepo({ owner: `x-${unique()}`, name: "private" });
    const first = await list(p.session);
    expect(first.status).toBe("current");
    expect(first.repositories).toEqual([
      { id: expect.stringMatching(/^repo_/), name: p.name, avatar: expect.stringMatching(/^https:\/\/avatars\.githubusercontent\.com\/u\/\d+\?/), icon: null, origin: `github.com/${p.name}`, app: "installed", permission: "admin", archived: false, frozen: null, team: null, project: null, take_back: null },
    ]);
    expect(JSON.stringify(first)).not.toContain(other.full_name);
    const calls = apiCalls();
    expect((await list(p.session)).repositories).toEqual(first.repositories);
    expect(apiCalls()).toBe(calls);

    await db().prepare("UPDATE connections SET repositories_at = ? WHERE account_id = ?").bind(Date.now() - 11 * MINUTE, p.session.accountId).run();
    await list(p.session);
    expect(apiCalls()).toBeGreaterThan(calls);
  });

  it("the refresh button asks again, but not twice within 10 seconds", async () => {
    const p = await person();
    await list(p.session);
    const calls = apiCalls();
    await call("/v1/dash/repositories/refresh", { json: {}, cookie: p.session.cookie });
    expect(apiCalls()).toBe(calls);
    gh.setPermission(p.name, p.login, "read");
    expect((await refresh(p.session)).repositories[0].permission).toBe("read");
  });

  it("reads every page of an owner with more than 100 repositories", async () => {
    const p = await person();
    for (let i = 0; i < 230; i++) {
      gh.addRepo({ owner: p.owner, name: `r${i}` });
      gh.setPermission(`${p.owner}/r${i}`, p.login, "read");
    }
    const all = await list(p.session);
    expect(all.repositories).toHaveLength(231);
    expect(new Set(all.repositories.map((r) => r.name)).size).toBe(231);
    expect(all.truncated).toBe(false);
  });

  it("reads at most 3,000 repositories, always the same ones, in few requests", async () => {
    const p = await person();
    const owners = [p.owner, ...Array.from({ length: 3 }, () => `org-${unique()}`)];
    for (const owner of owners) {
      for (let i = 0; i < 801; i++) {
        gh.addRepo({ owner, name: `r${i}` });
        gh.setPermission(`${owner}/r${i}`, p.login, "read");
      }
      if (owner !== p.owner) gh.install(owner);
    }
    // The first installation answers last.
    const original = gh.handle;
    gh.handle = async (req) => {
      if (req.url.includes(`/installations/${p.installation.id}/`)) await new Promise((r) => setTimeout(r, 20));
      return original(req);
    };
    const token = await userToken(env, github(env), p.session.accountId);
    const before = apiCalls();
    const all = await github(env).repositories(token);
    expect(apiCalls() - before).toBeLessThan(40);
    expect(all.truncated).toBe(true);
    expect(owners.map((o) => all.repositories.filter((r) => r.fullName.startsWith(`${o}/`)).length)).toEqual([802, 801, 801, 596]);
  });

  it("stores a list of 3,000 repositories fast", async () => {
    const p = await person();
    const ids = Array.from({ length: 3000 }, (_, i) => ({ id: `9${unique()}${i}`, fullName: `${p.owner}/big${i}`, ownerId: "1", installationId: String(p.installation.id), archived: false, permission: "push" as const }));
    const big = { installations: [], repositories: ids, truncated: false };
    await saveList(env, github(env), p.session.accountId, big, Date.now());
    const start = performance.now();
    await saveList(env, github(env), p.session.accountId, big, Date.now() + 5);
    // The slow plan reads the whole list again for each stored repository and takes seconds.
    expect(performance.now() - start).toBeLessThan(1500);
    expect(await rights(p.session.accountId)).toHaveLength(3000);
  });

  it("joins an own project to its repository, keeps the link after a rename, and lists projects without the app", async () => {
    const p = await person({ repo: "App" });
    const device = await pairDevice(p.session);
    const linked = await newProject(device.token, "repo", `github.com/${p.name}`);
    const noApp = await newProject(device.token, "repo", "github.com/someone/else");
    const elsewhere = await newProject(device.token, "repo", "git.example.com/team/tool");
    const byProject = (rows: RepositoryRow[]) => Object.fromEntries(rows.filter((r) => r.project).map((r) => [r.project!.id, [r.name, r.app]]));
    expect(byProject((await list(p.session)).repositories)).toEqual({
      [linked]: [p.name, "installed"],
      [noApp]: ["someone/else", "not_installed"],
      [elsewhere]: [expect.any(String), null],
    });
    gh.renameRepo(p.name, "renamed");
    const after = await refresh(p.session);
    expect(byProject(after.repositories)[linked]).toEqual([`${p.owner}/renamed`, "installed"]);
    expect(after.repositories).toHaveLength(3);
  });

  it("keeps a project on its repository when another one takes the old name", async () => {
    const p = await person();
    const project = await newProject((await pairDevice(p.session)).token, "repo", `github.com/${p.name}`);
    const first = (await list(p.session)).repositories.find((r) => r.project?.id === project)!;
    gh.renameRepo(p.name, "moved");
    gh.addRepo({ owner: p.owner, name: "app" });
    gh.setPermission(p.name, p.login, "write");
    const after = (await refresh(p.session)).repositories;
    expect(after.find((r) => r.project)).toMatchObject({ id: first.id, name: `${p.owner}/moved` });
    expect(after.find((r) => r.name === p.name)).toMatchObject({ project: null });
  });

  it("keeps a project on its renamed repository when another address of the project goes", async () => {
    const p = await person();
    const { token } = await pairDevice(p.session);
    const project = await newProject(token, "repo", `github.com/${p.name}`);
    const first = (await list(p.session)).repositories.find((r) => r.project)!;
    await call(`/v1/projects/${project}/origins`, { json: { origin: "git.example.com/mirror/app" }, bearer: token });
    gh.renameRepo(p.name, "moved");
    gh.addRepo({ owner: p.owner, name: "app" });
    gh.setPermission(p.name, p.login, "write");
    await refresh(p.session);
    await call(`/v1/projects/${project}/origins?origin=${encodeURIComponent("git.example.com/mirror/app")}`, { method: "DELETE", bearer: token });
    expect((await list(p.session)).repositories.find((r) => r.project)!.id).toBe(first.id);
  });

  it("does not guess when a project has the addresses of two repositories", async () => {
    const p = await person();
    gh.addRepo({ owner: p.owner, name: "second" });
    gh.setPermission(`${p.owner}/second`, p.login, "write");
    const { token } = await pairDevice(p.session);
    const project = await newProject(token, "repo", `github.com/${p.name}`);
    await call(`/v1/projects/${project}/origins`, { json: { origin: `github.com/${p.owner}/second` }, bearer: token });
    const rows = (await list(p.session)).repositories;
    expect(rows.find((r) => r.project)).toMatchObject({ id: null, project: { id: project } });
  });

  it("follows a project that is made, or loses its address, while the list is stored", async () => {
    const p = await person();
    await list(p.session);
    const calls = apiCalls();
    const { token } = await pairDevice(p.session);
    const project = await newProject(token, "repo", `github.com/${p.name}`);
    expect((await list(p.session)).repositories).toEqual([expect.objectContaining({ name: p.name, app: "installed", project: expect.objectContaining({ id: project }) })]);
    await call(`/v1/projects/${project}/origins?origin=${encodeURIComponent(`github.com/${p.name}`)}`, { method: "DELETE", bearer: token });
    const rows = (await list(p.session)).repositories;
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.name === p.name)).toMatchObject({ project: null });
    expect(apiCalls()).toBe(calls);
  });

  it("shows the notes that belong to no repository", async () => {
    const p = await person();
    const project = await newProject((await pairDevice(p.session)).token, "personal");
    expect((await list(p.session)).repositories.find((r) => r.project?.id === project)).toMatchObject({ id: null, app: null });
  });

  it("never shows one person's list or project to another", async () => {
    const a = await person();
    const b = await person();
    await newProject((await pairDevice(a.session)).token, "repo", `github.com/${a.name}`);
    await list(a.session);
    expect((await list(b.session)).repositories.map((r) => r.name)).toEqual([b.name]);
  });

  it("gives no right for a suspended app, although GitHub still lists its repositories", async () => {
    const p = await person({ level: "admin" });
    gh.suspend(p.owner);
    const fresh = await list(p.session);
    expect(fresh.repositories).toEqual([]);
    expect(fresh.problems).toEqual([{ owner: p.owner, reason: "suspended", url: null }]);
    expect(await rights(p.session.accountId)).toEqual([]);

    // Suspended after the list was read once: the line stays and says why.
    gh.suspend(p.owner, false);
    expect((await refresh(p.session)).repositories[0].app).toBe("installed");
    gh.suspend(p.owner);
    expect((await refresh(p.session)).repositories[0]).toMatchObject({ name: p.name, app: "suspended" });
    gh.suspend(p.owner, false);
    expect((await refresh(p.session)).repositories[0].app).toBe("installed");
  });

  it("sends a person whose organization wants a new single sign-on to its page and keeps the other repositories", async () => {
    const p = await person();
    const second = gh.addRepo({ owner: `free-${unique()}`, name: "tool" });
    gh.install(second.owner.login);
    gh.setPermission(second.full_name, p.login, "write");
    await list(p.session);
    gh.requireSso(p.owner);
    const answer = await refresh(p.session);
    expect(answer.status).toBe("current");
    expect(answer.problems).toEqual([{ owner: p.owner, reason: "sign_in", url: `https://github.test/orgs/${p.owner}/sso?authorization_request=fake` }]);
    expect(answer.repositories.map((r) => r.name).sort()).toEqual([p.name, second.full_name].sort());
  });

  it("keeps an installation whose session ends between two pages, and the others", async () => {
    const p = await person();
    for (let i = 0; i < 120; i++) {
      gh.addRepo({ owner: p.owner, name: `r${i}` });
      gh.setPermission(`${p.owner}/r${i}`, p.login, "read");
    }
    const second = gh.addRepo({ owner: `free-${unique()}`, name: "tool" });
    gh.install(second.owner.login);
    gh.setPermission(second.full_name, p.login, "write");
    await list(p.session);
    const original = gh.handle;
    gh.handle = async (req) => {
      const res = await original(req);
      if (/[?&]page=2\b/.test(req.url)) gh.requireSso(p.owner);
      return /[?&]page=2\b/.test(req.url) ? original(req) : res;
    };
    const answer = await refresh(p.session);
    expect(answer.status).toBe("current");
    expect(answer.problems).toMatchObject([{ owner: p.owner, reason: "sign_in" }]);
    expect(answer.repositories).toHaveLength(122);
  });

  it("does not give the room of an installation that failed to nobody", async () => {
    const p = await person();
    for (let i = 0; i < 3000; i++) gh.addRepo({ owner: p.owner, name: `r${i}` });
    for (let i = 0; i < 3000; i++) gh.setPermission(`${p.owner}/r${i}`, p.login, "read");
    const second = gh.addRepo({ owner: `free-${unique()}`, name: "tool" });
    gh.install(second.owner.login);
    gh.setPermission(second.full_name, p.login, "write");
    const original = gh.handle;
    gh.handle = async (req) => {
      if (/[?&]page=2\b/.test(req.url)) gh.requireSso(p.owner);
      return original(req);
    };
    const answer = await github(env).repositories(await userToken(env, github(env), p.session.accountId));
    expect(answer.repositories.map((r) => r.fullName)).toEqual([second.full_name]);
    expect(answer.truncated).toBe(true);
  });

  it("stores one of two lists that were read in the same millisecond", async () => {
    const p = await person();
    const platform = github(env);
    const one = await platform.repositories(await userToken(env, platform, p.session.accountId));
    const at = Date.now();
    await saveList(env, platform, p.session.accountId, one, at);
    await saveList(env, platform, p.session.accountId, { ...one, repositories: [{ ...one.repositories[0], id: "77", fullName: `${p.owner}/other` }] }, at);
    expect((await list(p.session)).repositories.map((r) => r.name)).toEqual([p.name]);
  });

  it("a list that was read before a new sign-in and arrives after it is not stored", async () => {
    const p = await person();
    const platform = github(env);
    const old = { ...(await platform.repositories(await userToken(env, platform, p.session.accountId))), repositories: [] };
    await signIn(p.session.email);
    // At the latest in the same millisecond.
    const { signed_in_at: at } = (await db().prepare("SELECT signed_in_at FROM connections WHERE account_id = ?").bind(p.session.accountId).first<{ signed_in_at: number }>())!;
    await saveList(env, platform, p.session.accountId, old, at);
    expect((await list(p.session)).repositories.map((r) => r.name)).toEqual([p.name]);
  });

  it("an older answer that arrives late changes nothing", async () => {
    const p = await person();
    const platform = github(env);
    const old = await platform.repositories(await userToken(env, platform, p.session.accountId));
    gh.renameRepo(p.name, "new-name");
    const now = await platform.repositories(await userToken(env, platform, p.session.accountId));
    const at = Date.now();
    await saveList(env, platform, p.session.accountId, now, at - 100);
    await saveList(env, platform, p.session.accountId, now, at);
    await saveList(env, platform, p.session.accountId, { ...old, truncated: true }, at - 50);
    const answer = await list(p.session);
    expect(answer).toMatchObject({ checked_at: at, truncated: false });
    expect(answer.repositories.map((r) => r.name)).toEqual([`${p.owner}/new-name`]);
  });

  it("drops a repository that was transferred without an event, and stops team sync when it comes back with a new owner", async () => {
    const p = await person({ level: "admin" });
    gh.addRepo({ owner: p.owner, name: "stays" });
    gh.setPermission(`${p.owner}/stays`, p.login, "write");
    await list(p.session);
    await teamSync(p.repo);

    gh.transferRepo(p.name, `new-${p.owner}`);
    expect((await refresh(p.session)).repositories.map((r) => r.name)).toEqual([`${p.owner}/stays`]);
    expect((await rights(p.session.accountId)).sort()).toEqual(["none", "push"]);

    gh.install(`new-${p.owner}`);
    const back = (await refresh(p.session)).repositories.find((r) => r.name === `new-${p.owner}/app`);
    expect(back).toMatchObject({ app: "installed", frozen: "new_owner" });
    expect((await refresh(p.session)).repositories.find((r) => r.id === back!.id)!.frozen).toBe("new_owner");
  });

  it("keeps the plan with the repository when it gets a new owner", async () => {
    const p = await person({ level: "admin" });
    const [before] = (await list(p.session)).repositories;
    await grantPro("repository", before!.id!);
    gh.transferRepo(p.name, `new-${p.owner}`);
    gh.install(`new-${p.owner}`);
    await refresh(p.session);
    const { repository_pro } = (await call("/v1/dash/me", { cookie: p.session.cookie })).body;
    expect(repository_pro).toEqual([{ id: before!.id, name: `new-${p.owner}/app` }]);
  });

  it("returns what it knew when GitHub is down or wants a new sign-in, with a 200 that keeps the session", async () => {
    const p = await person();
    const known = (await list(p.session)).repositories;
    gh.failNext("/user/installations", 502);
    expect(await refresh(p.session)).toMatchObject({ status: "unavailable", repositories: known });
    await db().prepare("UPDATE connections SET access_enc = NULL, repositories_at = NULL WHERE account_id = ?").bind(p.session.accountId).run();
    expect(await list(p.session)).toMatchObject({ status: "sign_in_again", repositories: known });
    expect((await call("/v1/dash/me", { cookie: p.session.cookie })).status).toBe(200);
  });

  it("uses the new token when another request refreshed the pair during the call", async () => {
    // A 401 for the token that is still the stored one is an answer, and that token is deleted.
    const refused = await person();
    gh.failNext("/user/installations", 401);
    expect((await list(refused.session)).status).toBe("sign_in_again");
    expect(await db().prepare("SELECT access_enc, refresh_enc FROM connections WHERE account_id = ?").bind(refused.session.accountId).first()).toEqual({ access_enc: null, refresh_enc: null });

    const p = await person();
    gh.failNext("/user/installations", 401);
    const original = gh.handle;
    let raced = false;
    gh.handle = async (req) => {
      const res = await original(req);
      if (res.status === 401 && !raced) {
        raced = true;
        await db().prepare("UPDATE connections SET access_expires_at = 1 WHERE account_id = ?").bind(p.session.accountId).run();
        await userToken(env, github(env), p.session.accountId);
      }
      return res;
    };
    expect((await list(p.session)).status).toBe("current");
    expect(raced).toBe(true);
  });

  it("does not delete a refused pair while another request refreshes it", async () => {
    const p = await person();
    const old = await userToken(env, github(env), p.session.accountId);
    let calls = 0;
    const answer = withUserToken(env, github(env), p.session.accountId, async (token) => {
      if (++calls > 1) return token;
      await db().prepare("UPDATE connections SET access_expires_at = 1 WHERE account_id = ?").bind(p.session.accountId).run();
      throw new PlatformError("repositories", 401);
    });
    expect(await answer).not.toBe(old);

    // The other request took the lease between the second look at the pair and the delete.
    const q = await person();
    let raced = false;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key !== "prepare") return Reflect.get(target, key).bind(target);
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (raced || !sql.includes("SET access_enc = NULL")) return statement;
          return {
            bind: (...values: unknown[]) => ({
              run: async () => {
                raced = true;
                await target.prepare("UPDATE connections SET refresh_lease_until = ? WHERE account_id = ?").bind(Date.now() + 300, q.session.accountId).run();
                return statement.bind(...values).run();
              },
            }),
          };
        };
      },
    });
    let refusals = 0;
    const refused = withUserToken({ ...env, DB } as Env, github(env), q.session.accountId, async () => {
      if (raced) return "never";
      refusals++;
      throw new PlatformError("repositories", 401);
    });
    const pair = () => db().prepare("SELECT access_enc IS NOT NULL AS kept FROM connections WHERE account_id = ?").bind(q.session.accountId).first();
    await vi.waitFor(() => expect(raced).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await pair()).toEqual({ kept: 1 });
    // The lease ended and the pair is still the refused one.
    await expect(refused).rejects.toMatchObject({ code: "platform_sign_in_again" });
    expect(await pair()).toEqual({ kept: 0 });
    expect(refusals).toBe(1);
  });

  it("uses the pair that another request stored just before the refused one is deleted", async () => {
    const p = await person();
    const good = await userToken(env, github(env), p.session.accountId);
    let raced = false;
    // The database of the request whose token is refused: a sign-in is stored right before its delete.
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key !== "prepare") return Reflect.get(target, key).bind(target);
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (raced || !sql.includes("SET access_enc = NULL")) return statement;
          return {
            bind: (...values: unknown[]) => ({
              run: async () => {
                raced = true;
                await target.prepare("UPDATE connections SET token_version = token_version + 1 WHERE account_id = ?").bind(p.session.accountId).run();
                return statement.bind(...values).run();
              },
            }),
          };
        };
      },
    });
    let calls = 0;
    const answer = withUserToken({ ...env, DB } as Env, github(env), p.session.accountId, async (token) => {
      if (++calls === 1) throw new PlatformError("repositories", 401);
      return token;
    });
    expect(await answer).toBe(good);
    expect(raced).toBe(true);
  });

  it("asks again when somebody else's newer answer says that a repository changed", async () => {
    const p = await person();
    const platform = github(env);
    await list(p.session);
    const old = await platform.repositories(await userToken(env, platform, p.session.accountId));
    const at = Date.now() + 5;
    p.repo.archived = true;
    await db().prepare("UPDATE repositories SET archived = 1, updated_at = ? WHERE provider_repo_id = ?").bind(at + 5, String(p.repo.id)).run();
    await saveList(env, platform, p.session.accountId, old, at);
    await new Promise((r) => setTimeout(r, 20));
    expect((await list(p.session)).repositories).toMatchObject([{ name: p.name, archived: true }]);
  });
});

describe("GET /v1/dash/repositories/:id", () => {
  it("gives the shared repository of an own project, and of a teammate's project when the person can see that repository", async () => {
    const ada = await person({ level: "admin" });
    const adaDevice = await pairDevice(ada.session);
    const { project: adaProject } = (await call("/v1/projects", { json: { name: "app", kind: "repo", origin: `github.com/${ada.name}` }, bearer: adaDevice.token })).body;
    const adaList = await list(ada.session);
    const repository = adaList.repositories[0]!.id;
    expect(repository).toMatch(/^repo_/);

    const benSession = await signIn();
    const { login: benLogin } = (await call("/v1/dash/me", { cookie: benSession.cookie })).body.github;
    gh.setPermission(ada.name, benLogin, "write");
    await list(benSession);

    const stranger = await signIn();
    await list(stranger);

    expect((await call(`/v1/dash/repositories/${adaProject.id}`, { cookie: ada.session.cookie })).body).toMatchObject({ repository, project: adaProject.id });
    expect((await call(`/v1/dash/repositories/${repository}`, { cookie: benSession.cookie })).body).toMatchObject({ repository, project: null });
    expect((await call(`/v1/dash/repositories/${adaProject.id}`, { cookie: benSession.cookie })).body).toMatchObject({ repository, project: null });
    expect((await call(`/v1/dash/repositories/${adaProject.id}`, { cookie: stranger.cookie })).status).toBe(404);
    expect((await call("/v1/dash/repositories/prj_missing", { cookie: ada.session.cookie })).status).toBe(404);
    expect((await call(`/v1/dash/repositories/${repository}`, { cookie: stranger.cookie })).status).toBe(404);
  });

  it("still finds the own notes behind a repository address after the person lost the repository", async () => {
    const ada = await person({ level: "admin" });
    const device = await pairDevice(ada.session);
    const { project } = (await call("/v1/projects", { json: { name: "app", kind: "repo", origin: `github.com/${ada.name}` }, bearer: device.token })).body;
    const repository = (await list(ada.session)).repositories[0]!.id!;
    gh.setPermission(ada.name, ada.login, "none");
    await refresh(ada.session);
    expect((await list(ada.session)).repositories).toMatchObject([{ id: null, project: { id: project.id } }]);

    expect((await call(`/v1/dash/repositories/${repository}`, { cookie: ada.session.cookie })).body).toMatchObject({ repository, project: project.id });
  });
});

describe("GET /v1/dash/repositories/install", () => {
  const target = async (s: Session, project?: string, e = env) =>
    new URL((await call(`/v1/dash/repositories/install${project ? `?project=${project}` : ""}`, { cookie: s.cookie, env: e })).headers.get("Location")!);

  it("selects only the repository of the project when GitHub shows it, and otherwise opens the plain page", async () => {
    const s = await signIn();
    const device = await pairDevice(s);
    const open = gh.addRepo({ owner: `o-${unique()}`, name: "open", private: false });
    const hidden = gh.addRepo({ owner: `o-${unique()}`, name: "hidden" });
    const url = await target(s, await newProject(device.token, "repo", `github.com/${open.full_name}`));
    expect(url.origin + url.pathname).toBe("https://github.test/apps/mental-test/installations/new/permissions");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      suggested_target_id: String(open.owner.id),
      target_id: String(open.owner.id),
      target_type: "Organization",
      "repository_ids[]": String(open.id),
    });
    const plain = "https://github.test/apps/mental-test/installations/new";
    expect((await target(s, await newProject(device.token, "repo", `github.com/${hidden.full_name}`))).toString()).toBe(plain);
    expect((await target(s)).toString()).toBe(plain);
    // Another person's project names nothing.
    const foreign = await newProject((await pairDevice(await signIn())).token, "repo", `github.com/${open.full_name}`);
    expect((await target(s, foreign)).toString()).toBe(plain);
  });

  it("still selects the repository when the token was refreshed during the call", async () => {
    const s = await signIn();
    const open = gh.addRepo({ owner: `o-${unique()}`, name: "open", private: false });
    const project = await newProject((await pairDevice(s)).token, "repo", `github.com/${open.full_name}`);
    const original = gh.handle;
    let raced = false;
    gh.handle = async (req) => {
      if (raced || !req.url.includes("/repos/")) return original(req);
      raced = true;
      await db().prepare("UPDATE connections SET access_expires_at = 1 WHERE account_id = ?").bind(s.accountId).run();
      await userToken(env, github(env), s.accountId);
      return original(req);
    };
    expect((await target(s, project)).searchParams.get("repository_ids[]")).toBe(String(open.id));
  });

  it("answers 503 when the app name is not configured", async () => {
    const s = await signIn();
    expect((await call("/v1/dash/repositories/install", { cookie: s.cookie, env: envWith({ GITHUB_APP_SLUG: undefined }) })).status).toBe(503);
  });
});

describe("POST /v1/webhooks/github", () => {
  it("a forged, unsigned or changed event changes nothing", async () => {
    const p = await person();
    await list(p.session);
    await teamSync(p.repo);
    const payload = { action: "deleted", installation: { id: p.installation.id } };
    const good = await sign(JSON.stringify(payload));
    for (const signature of [null, "", "sha256=00", `sha256=${"0".repeat(64)}`, good.slice(7), await sign(JSON.stringify(payload), "other"), await sign(`${JSON.stringify(payload)} `)]) {
      const res = await deliver("installation", payload, signature);
      expect(res.status, String(signature)).toBe(401);
    }
    expect((await call("/v1/webhooks/github", { rawBody: "{}", origin: false, env: envWith({ GITHUB_WEBHOOK_SECRET: undefined }) })).status).toBe(503);
    expect(await frozen(p.repo)).toBeNull();
    expect(await rights(p.session.accountId)).toEqual(["push"]);
    expect((await deliver("installation", payload, good)).status).toBe(200);
    expect(await rights(p.session.accountId)).toEqual([]);
  });

  it.each([
    ["the app is uninstalled", "installation", "app_removed", (p: any) => ({ action: "deleted", installation: { id: p.installation.id } })],
    ["the app loses the repository", "installation_repositories", "app_removed", (p: any) => ({ action: "removed", installation: { id: p.installation.id }, repositories_removed: [{ id: p.repo.id }] })],
    ["the repository is deleted", "repository", "deleted", (p: any) => ({ action: "deleted", repository: { id: p.repo.id }, installation: { id: p.installation.id } })],
    ["the repository gets a new owner", "repository", "new_owner", (p: any) => ({ action: "transferred", repository: { id: p.repo.id } })],
  ])("voids the rights at once and stops team sync when %s", async (_what, event, reason, payload) => {
    const p = await person();
    await list(p.session);
    await teamSync(p.repo);
    expect((await deliver(event, payload(p))).status).toBe(200);
    expect(await frozen(p.repo)).toBe(reason);
    expect(await rights(p.session.accountId)).toEqual([]);

    // GitHub still shows it, so the event was about something that is over. Only a new owner needs a person to confirm.
    const row = (await list(p.session)).repositories[0];
    expect(row).toMatchObject({ app: "installed", frozen: reason === "new_owner" ? "new_owner" : null });
    expect(await rights(p.session.accountId)).toEqual(["push"]);
  });

  it("a repository that was deleted and made again gets the project back", async () => {
    const p = await person();
    const project = await newProject((await pairDevice(p.session)).token, "repo", `github.com/${p.name}`);
    const first = (await list(p.session)).repositories[0];
    gh.renameRepo(p.name, "deleted");
    gh.setPermission(`${p.owner}/deleted`, p.login, "none");
    await deliver("repository", { action: "deleted", repository: { id: p.repo.id } });
    gh.addRepo({ owner: p.owner, name: "app" });
    gh.setPermission(p.name, p.login, "write");
    const row = (await list(p.session)).repositories.find((r) => r.project?.id === project)!;
    expect(row).toMatchObject({ name: p.name, app: "installed" });
    expect(row.id).not.toBe(first.id);
  });

  it("a list that was read before the event and saved after it gives no right back", async () => {
    const p = await person();
    await list(p.session);
    await teamSync(p.repo);
    const at = Date.now();
    const before = await github(env).repositories(await userToken(env, github(env), p.session.accountId));
    await new Promise((r) => setTimeout(r, 5));
    await deliver("installation", { action: "deleted", installation: { id: p.installation.id } });
    await saveList(env, github(env), p.session.accountId, before, at);
    expect(await rights(p.session.accountId)).toEqual([]);
    expect(await frozen(p.repo)).toBe("app_removed");
  });

  it("the first list of a person, read before the app was removed and saved after it, is not stored", async () => {
    const p = await person();
    const at = Date.now();
    const before = await github(env).repositories(await userToken(env, github(env), p.session.accountId));
    await new Promise((r) => setTimeout(r, 5));
    await deliver("installation", { action: "deleted", installation: { id: p.installation.id, account: { id: p.repo.owner.id, login: p.owner } } });
    await saveList(env, github(env), p.session.accountId, before, at);
    expect(await rights(p.session.accountId)).toEqual([]);
    expect(await db().prepare("SELECT repositories_at FROM connections WHERE account_id = ?").bind(p.session.accountId).first()).toEqual({ repositories_at: null });
  });

  it("the first list of a person, read before the repository was renamed and saved after it, is not stored", async () => {
    const other = await person();
    await list(other.session);
    const session = await signIn();
    const { login } = (await call("/v1/dash/me", { cookie: session.cookie })).body.github;
    gh.setPermission(other.name, login, "write");
    const at = Date.now();
    const before = await github(env).repositories(await userToken(env, github(env), session.accountId));
    await new Promise((r) => setTimeout(r, 5));
    gh.renameRepo(other.name, "renamed");
    await deliver("repository", { action: "renamed", repository: { id: other.repo.id }, installation: { id: other.installation.id } });
    await saveList(env, github(env), session.accountId, before, at);
    expect((await list(session)).repositories).toMatchObject([{ name: `${other.owner}/renamed` }]);
  });

  it("an own project still says why team sync stopped after the repository left the list", async () => {
    const p = await person();
    const project = await newProject((await pairDevice(p.session)).token, "repo", `github.com/${p.name}`);
    await list(p.session);
    await teamSync(p.repo);
    await deliver("installation", { action: "deleted", installation: { id: p.installation.id } });
    const token = await userToken(env, github(env), p.session.accountId);
    const now = await github(env).repositories(token);
    await new Promise((r) => setTimeout(r, 5));
    await saveList(env, github(env), p.session.accountId, { ...now, installations: [], repositories: [] }, Date.now());
    expect((await list(p.session)).repositories).toEqual([{ id: null, name: p.name, avatar: expect.stringContaining("avatars.githubusercontent.com"), icon: null, origin: `github.com/${p.name}`, app: "not_installed", permission: null, archived: false, frozen: "app_removed", team: null, project: { id: project, name: expect.any(String) }, take_back: null }]);
  });

  it("a suspension shows at once, and the end of it only after GitHub confirmed", async () => {
    const p = await person();
    await list(p.session);
    gh.suspend(p.owner);
    await deliver("installation", { action: "suspend", installation: { id: p.installation.id } });
    expect((await list(p.session)).repositories[0].app).toBe("suspended");
    await deliver("installation", { action: "unsuspend", installation: { id: p.installation.id } });
    expect((await list(p.session)).repositories[0].app).toBe("suspended");
    gh.suspend(p.owner, false);
    await deliver("installation", { action: "unsuspend", installation: { id: p.installation.id } });
    expect((await list(p.session)).repositories[0].app).toBe("installed");
  });

  it("a new installation loads the list of the person who made it again", async () => {
    const p = await person();
    await list(p.session);
    const extra = gh.addRepo({ owner: `n-${unique()}`, name: "extra" });
    gh.setPermission(extra.full_name, p.login, "write");
    const made = gh.install(extra.owner.login);
    await deliver("installation", { action: "created", installation: { id: made.id }, sender: { id: p.userId } });
    expect((await list(p.session)).repositories.map((r) => r.name)).toContain(extra.full_name);
  });

  it("a list that was on its way when the person got a new installation is loaded again", async () => {
    const p = await person();
    const at = Date.now();
    const before = await github(env).repositories(await userToken(env, github(env), p.session.accountId));
    await new Promise((r) => setTimeout(r, 5));
    const extra = gh.addRepo({ owner: `n-${unique()}`, name: "extra" });
    gh.setPermission(extra.full_name, p.login, "write");
    await deliver("installation", { action: "created", installation: { id: gh.install(extra.owner.login).id }, sender: { id: p.userId } });
    await saveList(env, github(env), p.session.accountId, before, at);
    expect((await list(p.session)).repositories.map((r) => r.name)).toContain(extra.full_name);
  });

  it("forgets the tokens and rights of a person who revoked the app, and of nobody else", async () => {
    const p = await person();
    const other = await person();
    await list(p.session);
    await list(other.session);
    await deliver("github_app_authorization", { action: "revoked", sender: { id: p.userId } });
    expect(await rights(p.session.accountId)).toEqual([]);
    expect((await list(p.session)).status).toBe("sign_in_again");
    expect(await rights(other.session.accountId)).toEqual(["push"]);
    expect((await list(other.session)).status).toBe("current");
  });

  it("ignores events and ids it does not know", async () => {
    for (const [event, payload] of [["ping", { zen: "x" }], ["repository", { action: "deleted" }], ["installation", { action: "deleted", installation: { id: "1 OR 1=1" } }], ["push", {}]] as const) {
      expect((await deliver(event, payload)).status, event).toBe(200);
    }
    expect((await deliver("push", null)).status).toBe(400);
  });
});
