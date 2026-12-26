import { env as cfEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "../e2e/fake-github-core.mjs";
import { connectionStatement, decryptToken, encryptToken, userToken } from "../src/connections";
import { type CodePlatform, PlatformError, type Tokens } from "../src/platform";
import { github, githubBases } from "../src/platform-github";
import { pkceChallenge } from "../src/sign-in";
import { account, db, envWith } from "./helpers";
import { useFakeGitHub } from "./github-fake";

const env = cfEnv as Env;
const TOKEN_PATH = "/login/oauth/access_token";

let gh: FakeGitHub;
let platform: CodePlatform;
beforeEach(() => {
  gh = useFakeGitHub();
  platform = github(env);
});
afterEach(() => vi.restoreAllMocks());

/** Runs the whole web flow against the fake GitHub. */
async function finish(login: string, verifier = "v".repeat(64), spent = verifier) {
  const code = new URL(gh.approve(platform.startSignIn("s", await pkceChallenge(verifier)).toString(), login)).searchParams.get("code")!;
  return platform.finishSignIn(code, spent);
}

/** An account whose stored access token is about to expire, so the next use refreshes it. */
async function dueForRefresh(login: string) {
  const { session } = await account();
  gh.addUser({ login });
  gh.setAccessTtl(60);
  const signedIn = await finish(login);
  gh.setAccessTtl(28_800);
  const store = async (tokens: Tokens) => (await connectionStatement(env, platform, session.accountId, signedIn.user, tokens)).run();
  await db().prepare("DELETE FROM connections WHERE account_id = ?").bind(session.accountId).run();
  await store(signedIn.tokens);
  const before = tokenCalls();
  return { id: session.accountId, ...signedIn, store, refreshes: () => tokenCalls() - before };
}

/** The real database, with a hook that runs before each statement and can throw. */
const brokenDb = (before: (sql: string) => void) =>
  new Proxy(env.DB, {
    get(target, name) {
      if (name !== "prepare") return Reflect.get(target, name).bind(target);
      return (sql: string) => {
        const statement = target.prepare(sql);
        return new Proxy(statement, {
          get(st, method) {
            if (method !== "bind") return Reflect.get(st, method).bind(st);
            return (...values: unknown[]) => {
              const bound = st.bind(...values);
              return new Proxy(bound, {
                get(b, call) {
                  const fn = Reflect.get(b, call);
                  if (call !== "run") return typeof fn === "function" ? fn.bind(b) : fn;
                  return async () => {
                    before(sql);
                    return b.run();
                  };
                },
              });
            };
          },
        });
      };
    },
  });

const stored = (accountId: string) =>
  db().prepare("SELECT login, access_enc, refresh_enc, refresh_lease_until FROM connections WHERE account_id = ?").bind(accountId)
    .first<{ login: string; access_enc: string | null; refresh_enc: string | null; refresh_lease_until: number | null }>();
const tokenCalls = () => gh.requests.filter((r) => r.path === TOKEN_PATH).length;

describe("GitHub platform", () => {
  it("finishes a sign-in with PKCE and reads the user and primary verified email", async () => {
    const user = gh.addUser({ login: "octo-ada", email: "Ada@Example.com" });
    const done = await finish("octo-ada");
    expect(done.tokens.access).toMatch(/^ghu_/);
    expect(done.tokens.refresh).toMatch(/^ghr_/);
    expect(done.tokens.accessExpiresAt).toBeGreaterThan(Date.now());
    expect(done.user).toEqual({ id: String(user.id), login: "octo-ada", email: "Ada@Example.com" });
  });

  it("treats GitHub's HTTP 200 error answer as a failure (wrong PKCE verifier)", async () => {
    gh.addUser({ login: "octo-bad" });
    await expect(finish("octo-bad", "right".repeat(10), "wrong".repeat(10))).rejects.toBeInstanceOf(PlatformError);
  });

  it("tells a person without a usable address from an address GitHub did not return", async () => {
    gh.addUser({ login: "octo-unv", email: "u@example.com", verified: false });
    expect((await finish("octo-unv")).user.email).toBeNull();
    gh.addUser({ login: "octo-nr", email: "1+octo-nr@users.noreply.github.com" });
    expect((await finish("octo-nr")).user.email).toBeNull();
    gh.failNext("/user/emails", 403);
    expect((await finish("octo-nr")).user.email).toBeUndefined();
  });

  it("honours the base URL overrides only in DEV_MODE", () => {
    expect(githubBases(env)).toEqual({ web: "https://github.test", api: "https://api.github.test" });
    expect(githubBases(envWith({ DEV_MODE: undefined }))).toEqual({ web: "https://github.com", api: "https://api.github.com" });
  });

  it("puts no token, code or secret in an error", async () => {
    gh.addUser({ login: "octo-leak" });
    gh.failNext("/user", 500);
    const err = await finish("octo-leak").catch((e) => e);
    expect(err).toBeInstanceOf(PlatformError);
    for (const token of gh.tokens()) expect(`${err.message} ${err.stack} ${JSON.stringify(err)}`).not.toContain(token);
  });
});

describe("stored tokens", () => {
  it("encrypts a token so another account, host, column or key cannot read it", async () => {
    const key = { accountId: "acc_a", provider: "github", host: "github.com" } as const;
    const sealed = await encryptToken(env, key, "access", "ghu_secret");
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain("ghu_secret");
    expect(await decryptToken(env, key, "access", sealed)).toBe("ghu_secret");
    const refused = { code: "platform_sign_in_again" };
    await expect(decryptToken(env, { ...key, accountId: "acc_b" }, "access", sealed)).rejects.toMatchObject(refused);
    await expect(decryptToken(env, { ...key, host: "elsewhere.example" }, "access", sealed)).rejects.toMatchObject(refused);
    await expect(decryptToken(env, key, "refresh", sealed)).rejects.toMatchObject(refused);
    const otherKey = envWith({ GITHUB_TOKEN_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(9))) });
    await expect(decryptToken(otherKey, key, "access", sealed)).rejects.toMatchObject(refused);
    await expect(encryptToken(envWith({ GITHUB_TOKEN_KEY: "c2hvcnQ=" }), key, "access", "x")).rejects.toMatchObject({ status: 503 });
  });

  it("refreshes an expiring token once and then reuses the stored pair", async () => {
    const p = await dueForRefresh("octo-ref");
    const fresh = await userToken(env, platform, p.id);
    expect(fresh).toMatch(/^ghu_/);
    expect(fresh).not.toBe(p.tokens.access);
    expect(await userToken(env, platform, p.id)).toBe(fresh);
    expect(p.refreshes()).toBe(1);
  });

  it("two requests at once: one refresh reaches GitHub, and both get the new token", async () => {
    const p = await dueForRefresh("octo-race");
    const hold = gh.holdNext(TOKEN_PATH);
    const first = userToken(env, platform, p.id);
    // GitHub has already ended the old pair here, and the new one is not saved yet.
    await hold.reached;
    const second = userToken(env, platform, p.id);
    await new Promise((resolve) => setTimeout(resolve, 400));
    hold.release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toMatch(/^ghu_/);
    expect(b).toBe(a);
    expect(p.refreshes()).toBe(1);
    expect((await stored(p.id))!.refresh_lease_until).toBeNull();
  });

  it("asks for a new sign-in after GitHub refused the refresh token, and keeps the identity", async () => {
    const p = await dueForRefresh("octo-spent");
    await userToken(env, platform, p.id);
    await p.store({ ...p.tokens, accessExpiresAt: 1 });
    await db().prepare("UPDATE connections SET repositories_at = ? WHERE account_id = ?").bind(Date.now(), p.id).run();
    await expect(userToken(env, platform, p.id)).rejects.toMatchObject({ status: 403, code: "platform_sign_in_again" });
    // The repository list says so too, and one that is on its way is not stored.
    expect(await db().prepare("SELECT repositories_at, repositories_void_at > 0 AS void FROM connections WHERE account_id = ?").bind(p.id).first()).toEqual({ repositories_at: null, void: 1 });
    expect(await stored(p.id)).toEqual({ login: "octo-spent", access_enc: null, refresh_enc: null, refresh_lease_until: null });
    const before = gh.requests.length;
    await expect(userToken(env, platform, p.id)).rejects.toMatchObject({ code: "platform_sign_in_again" });
    expect(gh.requests).toHaveLength(before);
  });

  it("keeps the pair and frees it for the next request when GitHub is down or our client secret is wrong", async () => {
    const p = await dueForRefresh("octo-down");
    gh.failNext(TOKEN_PATH, 503);
    await expect(userToken(env, platform, p.id)).rejects.toBeInstanceOf(PlatformError);
    await expect(userToken(env, github(envWith({ GITHUB_APP_CLIENT_SECRET: "wrong" })), p.id)).rejects.toBeInstanceOf(PlatformError);
    expect(await userToken(env, platform, p.id)).toMatch(/^ghu_/);
  });

  it("waits for a refresh that another machine started, also when its own clock says the pair is still good", async () => {
    const p = await dueForRefresh("octo-skew");
    await p.store({ ...p.tokens, accessExpiresAt: Date.now() + 5 * 60_000 + 10_000 });
    await db().prepare("UPDATE connections SET refresh_lease_until = ? WHERE account_id = ?").bind(Date.now() + 5000, p.id).run();
    let writes = 0;
    const DB = brokenDb(() => void writes++);
    const waiting = userToken(envWith({ DB }), platform, p.id);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const { tokens } = await finish("octo-skew");
    await p.store(tokens);
    expect(await waiting).toBe(tokens.access);
    expect(writes).toBe(0);
  });

  it("gives up when the database stays too slow to start a refresh", async () => {
    const p = await dueForRefresh("octo-crawl");
    const realNow = Date.now.bind(Date);
    let claims = 0;
    const DB = brokenDb((sql) => {
      if (!sql.includes("SET refresh_lease_until = ? WHERE")) return;
      if (++claims > 5) throw new Error("never gives up");
    });
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + claims * 25_000);
    await expect(userToken(envWith({ DB }), platform, p.id)).rejects.toBeInstanceOf(PlatformError);
    expect(p.refreshes()).toBe(0);
  });

  it("says that GitHub is down, also when the lease cannot be given back", async () => {
    const p = await dueForRefresh("octo-both");
    gh.failNext(TOKEN_PATH, 503);
    const DB = brokenDb((sql) => {
      if (sql.includes("SET refresh_lease_until = NULL WHERE")) throw new Error("D1_ERROR: storage reset");
    });
    await expect(userToken(envWith({ DB }), platform, p.id)).rejects.toMatchObject({ name: "PlatformError", status: 503 });
  });

  it.each(["<html>Unicorn!</html>", "null"])("reads the answer %s to a refresh as an outage, not as a refusal", async (body) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(body));
    await expect(platform.refresh("ghr_x")).rejects.toMatchObject({ name: "PlatformError", status: 502, tokenRefused: false });
  });

  it("takes over a lease whose holder died", async () => {
    const p = await dueForRefresh("octo-dead");
    await db().prepare("UPDATE connections SET refresh_lease_until = ? WHERE account_id = ?").bind(Date.now() + 300, p.id).run();
    expect(await userToken(env, platform, p.id)).toMatch(/^ghu_/);
  });

  it("keeps the new pair when another request took over the lease before it was saved", async () => {
    const p = await dueForRefresh("octo-late");
    const hold = gh.holdNext(TOKEN_PATH);
    const slow = userToken(env, platform, p.id);
    await hold.reached;
    await db().prepare("UPDATE connections SET refresh_lease_until = 1 WHERE account_id = ?").bind(p.id).run();
    await expect(userToken(env, platform, p.id)).rejects.toMatchObject({ code: "platform_sign_in_again" });
    hold.release();
    const fresh = await slow;
    expect(await userToken(env, platform, p.id)).toBe(fresh);
  });

  it("does not start a refresh when claiming the lease used up its time", async () => {
    const p = await dueForRefresh("octo-slow");
    let claims = 0;
    const DB = brokenDb((sql) => {
      if (!sql.includes("SET refresh_lease_until = ? WHERE") || claims++ > 0) return;
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValueOnce(now + 25_000);
    });
    expect(await userToken(envWith({ DB }), platform, p.id)).toMatch(/^ghu_/);
    expect(claims).toBe(2);
    expect(p.refreshes()).toBe(1);
  });

  it("saves the new pair again when the database fails once", async () => {
    const p = await dueForRefresh("octo-db");
    let failures = 0;
    const DB = brokenDb((sql) => {
      if (sql.includes("SET access_enc = ?") && failures++ === 0) throw new Error("D1_ERROR: storage reset");
    });
    const fresh = await userToken(envWith({ DB }), platform, p.id);
    expect(failures).toBe(2);
    expect(await userToken(env, platform, p.id)).toBe(fresh);
    expect(p.refreshes()).toBe(1);
  });

  it("gives no token for an account that is being deleted", async () => {
    const p = await dueForRefresh("octo-gone");
    await db().prepare("UPDATE accounts SET deleted_at = 1 WHERE id = ?").bind(p.id).run();
    await expect(userToken(env, platform, p.id)).rejects.toMatchObject({ code: "platform_not_connected" });
    expect(p.refreshes()).toBe(0);
  });

  it("a sign-in during a refresh wins over the refreshed pair", async () => {
    const p = await dueForRefresh("octo-again");
    const hold = gh.holdNext(TOKEN_PATH);
    const refreshing = userToken(env, platform, p.id);
    await hold.reached;
    const again = await finish("octo-again");
    await p.store(again.tokens);
    hold.release();
    expect(await refreshing).toBe(again.tokens.access);
  });

  it("reports an account without a connection", async () => {
    await expect(userToken(env, platform, "acc_none")).rejects.toMatchObject({ status: 403, code: "platform_not_connected" });
  });
});
