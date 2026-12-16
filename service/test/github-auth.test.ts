import { env as cfEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "../e2e/fake-github-core.mjs";
import { decryptToken } from "../src/github";
import { call, db, envWith, lastMail, signIn, unique, type Session } from "./helpers";
import { setCookie, useFakeGitHub } from "./github-fake";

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

/** Starts a link from a signed-in session and finishes it on the fake GitHub. */
async function linkVia(session: Session, login: string) {
  const start = await call("/v1/dash/github/link", { json: {}, cookie: session.cookie, env });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const state = setCookie(start.headers, STATE)!;
  const back = new URL(gh.approve(start.body.url, login));
  return call(back.pathname + back.search, { cookie: `${state}; ${session.cookie}`, env });
}

const accountOf = (githubId: number) =>
  db().prepare("SELECT id, github_login FROM accounts WHERE github_user_id = ?").bind(githubId).first<{ id: string; github_login: string }>();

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
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil", "/settings/../x", "/projects"]) {
      const login = `rt-${unique()}`;
      gh.addUser({ login, email: `${login}@example.com` });
      const { cb } = await viaGitHub(login, { returnTo: bad });
      expect(cb.headers.get("Location"), bad).toBe("/");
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
    expect(acc?.github_login).toBe(login);
    const emails = (await db().prepare("SELECT email_norm, is_primary, verified_at IS NOT NULL AS verified FROM account_emails WHERE account_id = ?").bind(acc!.id).all()).results;
    expect(emails).toEqual([{ email_norm: `${login}@example.com`.toLowerCase(), is_primary: 1, verified: 1 }]);
    const tok = await db().prepare("SELECT access_enc FROM github_tokens WHERE account_id = ?").bind(acc!.id).first<{ access_enc: string }>();
    expect(await decryptToken(env, acc!.id, "access", tok!.access_enc)).toMatch(/^ghu_/);

    const me = await call("/v1/dash/me", { cookie: setCookie(cb.headers, SESSION) });
    expect(me.body.github).toEqual({ login });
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
    expect(await accountOf(user.id)).toEqual({ id: first!.id, github_login: `${login}-renamed` });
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
    await db().prepare("UPDATE github_auth_states SET expires_at = 1").run();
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

  it("refuses a new GitHub user without a usable verified email", async () => {
    const login = `unv-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com`, verified: false });
    const { cb } = await viaGitHub(login);
    expect(cb.headers.get("Location")).toBe("/auth/github/done?error=github_email_unverified");
    expect(await accountOf(user.id)).toBeNull();
  });

  it("never links by email: a new GitHub user whose email belongs to an account is refused, and the owner is told once", async () => {
    const owner = await signIn();
    const login = `clash-${unique()}`;
    const user = gh.addUser({ login, email: owner.email });
    for (let i = 0; i < 2; i++) {
      const { cb } = await viaGitHub(login);
      expect(cb.headers.get("Location")).toBe("/auth/github/done?error=email_in_use");
    }
    expect(await accountOf(user.id)).toBeNull();
    const notices = await db().prepare("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ? AND kind = 'email.claim_attempt'").bind(owner.accountId).first<{ n: number }>();
    expect(notices!.n).toBe(1);
  });

  it("refuses to create a second account for a signed-in person (use_link)", async () => {
    const session = await signIn();
    const login = `dup-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    const { cb } = await viaGitHub(login, { session: session.cookie });
    expect(cb.headers.get("Location")).toBe("/auth/github/done?error=use_link");
    expect(await accountOf(user.id)).toBeNull();
  });

  it("refuses a deleted account", async () => {
    const login = `gone-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    await viaGitHub(login);
    await db().prepare("UPDATE accounts SET deleted_at = 1 WHERE github_user_id = ?").bind(user.id).run();
    const { cb } = await viaGitHub(login);
    expect(cb.headers.get("Location")).toBe("/auth/github/done?error=account_unavailable");
  });

  it("refuses a start from another host than RP_ORIGIN", async () => {
    const res = await call("/auth/github/start", { env: envWith({ RP_ORIGIN: "https://elsewhere.example" }) });
    expect(res.status).toBe(400);
    expect(setCookie(res.headers, STATE)).toBeUndefined();
  });
});

describe("linking GitHub to an email account", () => {
  it("links from a fresh session, keeps the session, records a security notice and mails the owner", async () => {
    const session = await signIn();
    const login = `link-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    const cb = await linkVia(session, login);
    expect(cb.headers.get("Location")).toBe("/settings/security?github=linked");
    expect(setCookie(cb.headers, SESSION)).toBeUndefined();
    expect((await accountOf(user.id))?.id).toBe(session.accountId);
    const me = await call("/v1/dash/me", { cookie: session.cookie });
    expect(me.body.github).toEqual({ login });
    expect(me.body.notices.find((n: any) => n.kind === "github.linked")).toMatchObject({ by_this_session: true, detail: { login } });
    expect((await lastMail(session.email)).subject).toBe("GitHub was linked to your Mental account");

    // Afterwards, Sign in with GitHub reaches the same account.
    const { cb: again } = await viaGitHub(login);
    expect(again.headers.get("Location")).toBe("/");
    expect((await accountOf(user.id))?.id).toBe(session.accountId);
    assertNoLeak(cb.body, me.body);
  });

  it("needs a session, the dashboard Origin and a session younger than 15 minutes", async () => {
    expect((await call("/v1/dash/github/link", { json: {}, env })).status).toBe(401);
    const session = await signIn();
    expect((await call("/v1/dash/github/link", { json: {}, cookie: session.cookie, origin: "https://evil.example", env })).status).toBe(403);
    await db().prepare("UPDATE sessions SET created_at = 1 WHERE account_id = ?").bind(session.accountId).run();
    const stale = await call("/v1/dash/github/link", { json: {}, cookie: session.cookie, env });
    expect(stale.status).toBe(403);
    expect(stale.body.error.code).toBe("reauth_required");
  });

  it("refuses a GitHub user that already belongs to another account, and changes nothing", async () => {
    const login = `taken-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    await viaGitHub(login);
    const holder = await accountOf(user.id);
    const session = await signIn();
    const cb = await linkVia(session, login);
    const to = new URL(cb.headers.get("Location")!, "https://x");
    expect(to.searchParams.get("error")).toBe("github_in_use");
    expect(to.searchParams.get("other")).toMatch(/^.\*\*\*@example\.com$/);
    expect((await accountOf(user.id))?.id).toBe(holder!.id);
    const mine = await db().prepare("SELECT github_user_id FROM accounts WHERE id = ?").bind(session.accountId).first();
    expect(mine).toEqual({ github_user_id: null });
  });

  it("refuses a second link once the account has GitHub", async () => {
    const session = await signIn();
    const login = `one-${unique()}`;
    gh.addUser({ login, email: `${login}@example.com` });
    await linkVia(session, login);
    const again = await call("/v1/dash/github/link", { json: {}, cookie: session.cookie, env });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("already_linked");
  });

  it("refuses a link callback that arrives with a different session than the one that started it", async () => {
    const session = await signIn();
    const login = `sw-${unique()}`;
    const user = gh.addUser({ login, email: `${login}@example.com` });
    const start = await call("/v1/dash/github/link", { json: {}, cookie: session.cookie, env });
    const back = new URL(gh.approve(start.body.url, login));
    const otherSession = await signIn();
    const cb = await call(back.pathname + back.search, { cookie: `${setCookie(start.headers, STATE)}; ${otherSession.cookie}`, env });
    expect(cb.headers.get("Location")).toBe("/auth/github/done?error=link_session_changed");
    expect(await accountOf(user.id)).toBeNull();

    // A new session of the same account (for example after signing out and in) does not inherit the attempt.
    const restart = await call("/v1/dash/github/link", { json: {}, cookie: session.cookie, env });
    const back2 = new URL(gh.approve(restart.body.url, login));
    const sameAccount = await signIn(session.email);
    const cb2 = await call(back2.pathname + back2.search, { cookie: `${setCookie(restart.headers, STATE)}; ${sameAccount.cookie}`, env });
    expect(cb2.headers.get("Location")).toBe("/auth/github/done?error=link_session_changed");
    expect(await accountOf(user.id)).toBeNull();
  });

  it("refuses to merge away an account that signs in with GitHub", async () => {
    const linked = await signIn();
    const login = `mrg-${unique()}`;
    gh.addUser({ login, email: `${login}@example.com` });
    await linkVia(linked, login);
    const keeper = await signIn();
    const res = await call("/v1/dash/account/merge/start", { json: { email: linked.email }, cookie: keeper.cookie });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("merge_github_linked");
  });
});
