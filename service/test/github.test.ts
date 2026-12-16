import { env as cfEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "../e2e/fake-github-core.mjs";
import {
  decryptToken,
  encryptToken,
  exchangeCode,
  getPrimaryEmail,
  getUser,
  githubBases,
  GitHubError,
  pkceChallenge,
  tokenUpsertStatement,
  userToken,
} from "../src/github";
import { ORIGIN, account, db, envWith } from "./helpers";
import { useFakeGitHub } from "./github-fake";

const env = cfEnv as Env;

let gh: FakeGitHub;
beforeEach(() => {
  gh = useFakeGitHub();
});
afterEach(() => vi.restoreAllMocks());

const CALLBACK = `${ORIGIN}/auth/github/callback`;

/** Runs the authorize + exchange steps against the fake and returns a fresh token pair. */
async function tokensFor(login: string) {
  const verifier = "v".repeat(64);
  const authorize = `${env.GITHUB_WEB_BASE}/login/oauth/authorize?client_id=${env.GITHUB_APP_CLIENT_ID}&redirect_uri=${encodeURIComponent(CALLBACK)}&state=s&code_challenge=${await pkceChallenge(verifier)}&code_challenge_method=S256`;
  const code = new URL(gh.approve(authorize, login)).searchParams.get("code")!;
  return exchangeCode(env, code, verifier, CALLBACK);
}

describe("GitHub client", () => {
  it("exchanges a code with PKCE and reads the user and primary verified email", async () => {
    const user = gh.addUser({ login: "octo-ada", email: "Ada@Example.com" });
    const set = await tokensFor("octo-ada");
    expect(set.access).toMatch(/^ghu_/);
    expect(set.refresh).toMatch(/^ghr_/);
    expect(set.accessExpiresAt).toBeGreaterThan(Date.now());
    expect(await getUser(env, set.access)).toEqual({ id: user.id, login: "octo-ada" });
    expect(await getPrimaryEmail(env, set.access)).toBe("Ada@Example.com");
    expect(gh.requests.filter((r) => r.api).map((r) => r.path)).toEqual(["/user", "/user/emails"]);
  });

  it("treats GitHub's HTTP 200 error answer as a failure (wrong PKCE verifier)", async () => {
    gh.addUser({ login: "octo-bad" });
    const authorize = `${env.GITHUB_WEB_BASE}/login/oauth/authorize?client_id=${env.GITHUB_APP_CLIENT_ID}&redirect_uri=${encodeURIComponent(CALLBACK)}&state=s&code_challenge=${await pkceChallenge("right".repeat(10))}&code_challenge_method=S256`;
    const code = new URL(gh.approve(authorize, "octo-bad")).searchParams.get("code")!;
    await expect(exchangeCode(env, code, "wrong".repeat(10), CALLBACK)).rejects.toBeInstanceOf(GitHubError);
  });

  it("returns no email for an unverified or noreply primary address", async () => {
    gh.addUser({ login: "octo-unv", email: "u@example.com", verified: false });
    expect(await getPrimaryEmail(env, (await tokensFor("octo-unv")).access)).toBeNull();
    gh.addUser({ login: "octo-nr", email: "1+octo-nr@users.noreply.github.com" });
    expect(await getPrimaryEmail(env, (await tokensFor("octo-nr")).access)).toBeNull();
  });

  it("honours the base URL overrides only in DEV_MODE", () => {
    expect(githubBases(env)).toEqual({ web: "https://github.test", api: "https://api.github.test" });
    expect(githubBases(envWith({ DEV_MODE: undefined }))).toEqual({ web: "https://github.com", api: "https://api.github.com" });
  });

  it("encrypts a token so another account, column or key cannot read it", async () => {
    const stored = await encryptToken(env, "acc_a", "access", "ghu_secret");
    expect(stored).toMatch(/^v1\./);
    expect(stored).not.toContain("ghu_secret");
    expect(await decryptToken(env, "acc_a", "access", stored)).toBe("ghu_secret");
    await expect(decryptToken(env, "acc_b", "access", stored)).rejects.toMatchObject({ code: "github_token_expired" });
    await expect(decryptToken(env, "acc_a", "refresh", stored)).rejects.toMatchObject({ code: "github_token_expired" });
    const otherKey = envWith({ GITHUB_TOKEN_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(9))) });
    await expect(decryptToken(otherKey, "acc_a", "access", stored)).rejects.toMatchObject({ code: "github_token_expired" });
    await expect(encryptToken(envWith({ GITHUB_TOKEN_KEY: "c2hvcnQ=" }), "acc_a", "access", "x")).rejects.toMatchObject({ status: 503 });
  });

  it("refreshes an expiring token, stores the rotated pair, and refuses a spent refresh token", async () => {
    const { session } = await account();
    gh.addUser({ login: "octo-ref" });
    gh.setAccessTtl(60);
    const first = await tokensFor("octo-ref");
    await (await tokenUpsertStatement(env, session.accountId, first)).run();

    const fresh = await userToken(env, session.accountId);
    expect(fresh).not.toBe(first.access);
    expect(fresh).toMatch(/^ghu_/);
    const row = await db().prepare("SELECT refresh_enc FROM github_tokens WHERE account_id = ?").bind(session.accountId).first<{ refresh_enc: string }>();
    expect(await decryptToken(env, session.accountId, "refresh", row!.refresh_enc)).not.toBe(first.refresh);

    // A row that still holds the spent refresh token cannot be refreshed: the person signs in again.
    await (await tokenUpsertStatement(env, session.accountId, { ...first, accessExpiresAt: 1 })).run();
    await expect(userToken(env, session.accountId)).rejects.toMatchObject({ code: "github_token_expired" });
    expect(await db().prepare("SELECT 1 FROM github_tokens WHERE account_id = ?").bind(session.accountId).first()).toBeNull();
  });

  it("keeps the stored token when GitHub is down during a refresh", async () => {
    const { session } = await account();
    gh.addUser({ login: "octo-down" });
    gh.setAccessTtl(60);
    await (await tokenUpsertStatement(env, session.accountId, await tokensFor("octo-down"))).run();
    gh.failNext("/login/oauth/access_token", 503);
    await expect(userToken(env, session.accountId)).rejects.toBeInstanceOf(GitHubError);
    expect(await db().prepare("SELECT 1 AS y FROM github_tokens WHERE account_id = ?").bind(session.accountId).first()).toEqual({ y: 1 });
  });

  it("puts no token, code or secret in an error", async () => {
    gh.failNext("/user", 500);
    const err = await getUser(env, "ghu_leaky").catch((e) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect(`${err.message} ${err.stack} ${JSON.stringify(err)}`).not.toContain("ghu_leaky");
  });
});
