import { env as cfEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "../e2e/fake-github-core.mjs";
import { decryptToken } from "../src/connections";
import { call, db, envWith, setCookie, signIn, unique } from "./helpers";
import { useFakeGitHub } from "./github-fake";

const env = cfEnv as Env;
let gh: FakeGitHub;
let logs: string[];
beforeEach(() => {
  gh = useFakeGitHub();
  logs = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(" "));
    });
  }
});
afterEach(() => vi.restoreAllMocks());

const STATE = "__Host-mtl_ghs";
const SESSION = "__Host-mtl_ses";

/** Starts a sign-in, approves it on the fake GitHub as `login`, and calls the callback with the browser's cookies. */
async function viaGitHub(login: string, o: { session?: string; returnTo?: string; e?: Env } = {}) {
  const e = o.e ?? env;
  const start = await call(`/auth/github/start${o.returnTo ? `?return_to=${encodeURIComponent(o.returnTo)}` : ""}`, { cookie: o.session, env: e });
  expect(start.status).toBe(302);
  const state = setCookie(start.headers, STATE)!;
  const back = new URL(gh.approve(start.headers.get("Location")!, login));
  const cookie = [state, o.session].filter(Boolean).join("; ");
  const cb = await call(back.pathname + back.search, { cookie, env: e });
  return { start, cb, back, cookie };
}

const accountOf = (githubId: number) =>
  db().prepare("SELECT account_id AS id, login FROM connections WHERE provider = 'github' AND host = 'github.com' AND provider_user_id = ?").bind(String(githubId))
    .first<{ id: string; login: string }>();
const emailsOf = async (accountId: string) =>
  (await db().prepare("SELECT email_norm FROM account_emails WHERE account_id = ? ORDER BY email_norm").bind(accountId).all<{ email_norm: string }>()).results.map((r) => r.email_norm);

function assertNoLeak(...bodies: unknown[]) {
  const haystack = [...logs, ...bodies.map((b) => JSON.stringify(b))].join("\n");
  for (const t of gh.tokens()) expect(haystack).not.toContain(t);
  expect(haystack).not.toContain(env.GITHUB_APP_CLIENT_SECRET!);
}

describe("GET /auth/github/start", () => {
  it("redirects to GitHub with PKCE S256 and a state bound to a Lax __Host- cookie", async () => {
    const res = await call("/auth/github/start?return_to=/device", { env });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("Location")!);
    expect(`${to.origin}${to.pathname}`).toBe("https://github.test/login/oauth/authorize");
    expect(to.searchParams.get("client_id")).toBe("Iv1.test");
    expect(to.searchParams.get("redirect_uri")).toBe("https://app.getmental.dev/auth/github/callback");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${STATE}=`))!;
    expect(raw).toMatch(/; Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=600$/);
    expect(raw.split(";")[0]).toBe(`${STATE}=${to.searchParams.get("state")}`);
  });

  it("stores only an allowed return path", async () => {
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil", "/settings/../x", "/projects", "/repositories/repo_a/../x", "/repositories//evil.com", "/repositories/repo_a/people", "/repositories/repo_a?x=//evil.com", "/repositories/repo_a?x=a b", "/repositories/repo_a?x=\r\nSet-Cookie:a=1", `/notes?q=${"a".repeat(3000)}`, "/notes/../x"]) {
      const login = `rt-${unique()}`;
      gh.addUser({ login, email: `${login}@example.com` });
      const { cb } = await viaGitHub(login, { returnTo: bad });
      expect(cb.headers.get("Location"), bad).toBe("/");
    }
  });

  it("returns to the page that a link named, with its tab and its query", async () => {
    const note = "?note=team%3Arepo_abc%3Aacc_abc%3Anotes%2Fa+b.md";
    for (const good of ["/repositories/repo_abc", "/repositories/prj_abc/settings", "/repositories/repo_abc/notes?view=board", `/repositories/repo_abc/notes${note}`, "/notes?kind=decision%2Chop&q=a:b"]) {
      const login = `rt-${unique()}`;
      gh.addUser({ login, email: `${login}@example.com` });
      expect((await viaGitHub(login, { returnTo: good })).cb.headers.get("Location")).toBe(good);
    }
  });

  it("answers github_unavailable when the app is not configured", async () => {
    const res = await call("/auth/github/start", { env: envWith({ GITHUB_APP_CLIENT_ID: undefined }) });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/auth/github/done?error=github_unavailable");
  });
});

describe("GET /auth/github/callback: sign in", () => {
  it("creates an account keyed by the GitHub id, with one verified primary email, stored tokens and a session", async () => {
    const login = `octo-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@Example.com` });
    const { cb } = await viaGitHub(login, { returnTo: "/device" });
    expect(cb.status).toBe(303);
    expect(cb.headers.get("Location")).toBe("/device");
    expect(cb.headers.get("Cache-Control")).toBe("no-store");
    expect(setCookie(cb.headers, SESSION)).toMatch(/^__Host-mtl_ses=mtl_ses_/);
    expect(setCookie(cb.headers, STATE)).toBe(`${STATE}=`);
    const acc = await accountOf(user.id);
    expect(acc?.login).toBe(login);
    const emails = (await db().prepare("SELECT email_norm, is_primary, verified_at IS NOT NULL AS verified FROM account_emails WHERE account_id = ?").bind(acc!.id).all()).results;
    expect(emails).toEqual([{ email_norm: `${login}@example.com`.toLowerCase(), is_primary: 1, verified: 1 }]);
    const tok = await db().prepare("SELECT access_enc FROM connections WHERE account_id = ?").bind(acc!.id).first<{ access_enc: string }>();
    expect(await decryptToken(env, { accountId: acc!.id, provider: "github", host: "github.com" }, "access", tok!.access_enc)).toMatch(/^ghu_/);

    const me = await call("/v1/dash/me", { cookie: setCookie(cb.headers, SESSION) });
    expect(me.body.github).toEqual({ login, avatar: `https://avatars.githubusercontent.com/u/${user.id}?s=96&v=4` });
    assertNoLeak(cb.body, me.body, cb.headers.get("Location"), tok);
  });

  it("signs a returning user in to the same account and follows a renamed login", async () => {
    const login = `ret-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    await viaGitHub(login);
    const first = await accountOf(user.id);
    gh.renameUser(user.id, `${login}-renamed`);
    const { cb } = await viaGitHub(`${login}-renamed`);
    expect(cb.headers.get("Location")).toBe("/");
    expect(await accountOf(user.id)).toEqual({ id: first!.id, login: `${login}-renamed` });
    expect((await db().prepare("SELECT COUNT(*) AS n FROM account_emails WHERE account_id = ?").bind(first!.id).first<{ n: number }>())!.n).toBe(1);
  });

  it("spends the state once: a replayed callback is refused and GitHub sees one exchange", async () => {
    const login = `rep-${unique()}`;
    gh.addUser({ login, email: `${login}@example.com` });
    const { back, cookie } = await viaGitHub(login);
    const again = await call(back.pathname + back.search, { cookie, env });
    expect(again.headers.get("Location")).toBe("/auth/github/done?error=state_invalid");
    expect(setCookie(again.headers, SESSION)).toBeUndefined();
    expect(gh.requests.filter((r) => r.path === "/login/oauth/access_token")).toHaveLength(1);
  });

  it("refuses a callback in a browser without the state cookie (login CSRF), with a different cookie, or after expiry", async () => {
    const login = `csrf-${unique()}`;
    gh.addUser({ login, email: `${login}@example.com` });
    const start = await call("/auth/github/start", { env });
    const back = new URL(gh.approve(start.headers.get("Location")!, login));
    const other = await call("/auth/github/start", { env });

    for (const cookie of [undefined, setCookie(other.headers, STATE)]) {
      const res = await call(back.pathname + back.search, { cookie, env });
      expect(res.headers.get("Location")).toBe("/auth/github/done?error=state_invalid");
    }
    await db().prepare("UPDATE sign_in_states SET expires_at = 1").run();
    const late = await call(back.pathname + back.search, { cookie: setCookie(start.headers, STATE), env });
    expect(late.headers.get("Location")).toBe("/auth/github/done?error=state_invalid");
    expect(gh.requests.some((r) => r.path === "/login/oauth/access_token")).toBe(false);
  });

  it("maps a denial on GitHub to `denied` without echoing GitHub's text, and spends the state", async () => {
    const start = await call("/auth/github/start", { env });
    const back = new URL(gh.approve(start.headers.get("Location")!, "nobody-here"));
    back.searchParams.set("error_description", "<script>alert(1)</script>");
    const res = await call(back.pathname + back.search, { cookie: setCookie(start.headers, STATE), env });
    expect(res.headers.get("Location")).toBe("/auth/github/done?error=denied");
    expect(res.headers.get("Location")).not.toContain("script");
    const again = await call(back.pathname + back.search, { cookie: setCookie(start.headers, STATE), env });
    expect(again.headers.get("Location")).toBe("/auth/github/done?error=state_invalid");
  });

  it("answers github_unavailable when the code exchange fails or GitHub is down", async () => {
    const login = `down-${unique()}`;
    gh.addUser({ login, email: `${login}@example.com` });
    gh.failNext("/user", 502);
    const { cb } = await viaGitHub(login);
    expect(cb.headers.get("Location")).toBe("/auth/github/done?error=github_unavailable");
    expect(setCookie(cb.headers, SESSION)).toBeUndefined();
    assertNoLeak(cb.body);
  });

  it("signs in a GitHub user without a usable email address", async () => {
    const login = `unv-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com`, verified: false });
    const { cb } = await viaGitHub(login);
    expect(cb.headers.get("Location")).toBe("/");
    expect(await emailsOf((await accountOf(user.id))!.id)).toEqual([]);
    const me = await call("/v1/dash/me", { cookie: setCookie(cb.headers, SESSION) });
    expect(me.body.account.emails).toEqual([]);
    expect(me.body.github).toEqual({ login, avatar: `https://avatars.githubusercontent.com/u/${user.id}?s=96&v=4` });
  });

  it("follows the address on GitHub, and keeps the old one when GitHub does not answer", async () => {
    const login = `addr-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    const signInWith = async (email: string, verified: boolean) => {
      gh.setEmails(user.id, [{ email, primary: true, verified }]);
      await viaGitHub(login);
      return emailsOf((await accountOf(user.id))!.id);
    };
    expect(await signInWith(`${login}@example.com`, true)).toEqual([`${login}@example.com`]);
    expect(await signInWith(`${login}@new.example`, true)).toEqual([`${login}@new.example`]);
    gh.failNext("/user/emails", 502);
    expect(await signInWith(`${login}@later.example`, true)).toEqual([`${login}@new.example`]);
    expect(await signInWith(`${login}@later.example`, false)).toEqual([]);
  });

  it("gives an address to the newest proof without giving access to the account that had it", async () => {
    const before = await signIn();
    const login = `clash-${unique()}`;
    const user = gh.addUser({ login, email: before.email });
    const { cb } = await viaGitHub(login);
    expect(cb.headers.get("Location")).toBe("/");
    const acc = (await accountOf(user.id))!;
    expect(acc.id).not.toBe(before.accountId);
    expect(await emailsOf(acc.id)).toEqual([before.email]);
    expect(await emailsOf(before.accountId)).toEqual([]);
    expect((await call("/v1/dash/me", { cookie: before.cookie })).body.account.id).toBe(before.accountId);
  });

  it("opens one account when a new person signs in twice at once", async () => {
    const login = `twice-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    const done = await Promise.all([viaGitHub(login), viaGitHub(login)]);
    const ids = await Promise.all(done.map(async ({ cb }) => (await call("/v1/dash/me", { cookie: setCookie(cb.headers, SESSION) })).body.account.id));
    expect(ids).toEqual([(await accountOf(user.id))!.id, ids[0]]);
  });

  it("signs a signed-in person who picks another GitHub user in to that user's own account", async () => {
    const session = await signIn();
    const login = `other-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    const { cb } = await viaGitHub(login, { session: session.cookie });
    expect(cb.headers.get("Location")).toBe("/");
    expect((await accountOf(user.id))!.id).not.toBe(session.accountId);
    expect((await call("/v1/dash/me", { cookie: session.cookie })).status).toBe(401);
  });

  it("refuses a deleted account", async () => {
    const login = `gone-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    await viaGitHub(login);
    await db().prepare("UPDATE accounts SET deleted_at = 1 WHERE id = ?").bind((await accountOf(user.id))!.id).run();
    const { cb } = await viaGitHub(login);
    expect(cb.headers.get("Location")).toBe("/auth/github/done?error=account_unavailable");
  });

  it("changes nothing when the deletion of the account starts during the sign-in", async () => {
    const login = `mid-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    await viaGitHub(login);
    const { id } = (await accountOf(user.id))!;
    gh.setEmails(user.id, [{ email: `${login}@new.example`, primary: true, verified: true }]);
    const DB = new Proxy(env.DB, {
      get(target, name) {
        if (name !== "batch") return Reflect.get(target, name).bind(target);
        return async (statements: D1PreparedStatement[]) => {
          await target.prepare("UPDATE accounts SET deleted_at = 1 WHERE id = ?").bind(id).run();
          return target.batch(statements);
        };
      },
    });
    const { cb } = await viaGitHub(login, { e: envWith({ DB }) });
    expect(cb.headers.get("Location")).toBe("/auth/github/done?error=account_unavailable");
    expect(setCookie(cb.headers, SESSION)).toBeUndefined();
    expect(await emailsOf(id)).toEqual([`${login}@example.com`]);
  });

  it("refuses a start from another host than APP_ORIGIN", async () => {
    const res = await call("/auth/github/start", { env: envWith({ APP_ORIGIN: "https://elsewhere.example" }) });
    expect(res.status).toBe(400);
    expect(setCookie(res.headers, STATE)).toBeUndefined();
  });
});
