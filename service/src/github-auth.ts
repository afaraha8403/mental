import { type Ctx, createSession, sessionCookie, shield } from "./auth";
import { isToken, newId, newToken, randomString, sha256Hex } from "./crypto";
import {
  authorizeUrl,
  exchangeCode,
  getPrimaryEmail,
  getUser,
  GitHubError,
  githubConfigured,
  pkceChallenge,
  tokenUpsertStatement,
} from "./github";
import { normalizeEmail } from "./email";
import { ApiError, ipKey } from "./http";

/** Name of the cookie that binds a GitHub sign-in attempt to the browser that started it. */
export const STATE_COOKIE = "__Host-mtl_ghs";
const STATE_TTL_MS = 10 * 60 * 1000;
const VERIFIER_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
const HOUR_MS = 60 * 60 * 1000;
const JOIN_PATH = /^\/join\/mtl_inv_[A-Za-z0-9]{1,64}$/;

/** Error codes the callback sends to `/auth/github/done?error=`. The dashboard maps each to its own text. */
export type GitHubAuthError =
  | "github_unavailable"
  | "state_invalid"
  | "denied"
  | "github_email_unverified"
  | "email_in_use"
  | "account_unavailable";

/**
 * The only paths a sign-in may return to. The check runs when the attempt starts, and the callback
 * uses the stored value only, so the callback URL can never choose a redirect target.
 */
export function safeReturnTo(value: string | null): string {
  if (value === "/" || value === "/device") return value;
  return value !== null && JOIN_PATH.test(value) ? value : "/";
}

// SameSite=Lax, not Strict: the callback is a cross-site top-level navigation from github.com,
// and a Strict cookie would not be sent with it.
const stateCookie = (state: string) => `${STATE_COOKIE}=${state}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${STATE_TTL_MS / 1000}`;
const clearedStateCookie = () => `${STATE_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;

function readStateCookie(request: Request): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === STATE_COOKIE) return rest.join("=");
  }
  return null;
}

const callbackUrl = (env: Env) => `${env.APP_ORIGIN}/auth/github/callback`;

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

const fail = (code: GitHubAuthError) => redirect(`/auth/github/done?error=${code}`, [clearedStateCookie()]);

/** Stores one sign-in attempt and returns the GitHub authorize URL plus the state cookie. */
async function beginAttempt(ctx: Ctx, returnTo: string): Promise<{ url: string; cookie: string }> {
  // The redirect URI GitHub sends the code to must be the registered one, never a preview host.
  if (ctx.url.origin !== ctx.env.APP_ORIGIN) throw new ApiError(400, "bad_request", "Sign in from the dashboard address");
  const state = newToken("mtl_ghs_");
  const verifier = randomString(64, VERIFIER_ALPHABET);
  await ctx.env.DB.prepare(
    "INSERT INTO github_auth_states (state_hash, verifier, return_to, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(await sha256Hex(state), verifier, returnTo, Date.now() + STATE_TTL_MS)
    .run();
  const url = authorizeUrl(ctx.env, { state, challenge: await pkceChallenge(verifier), redirectUri: callbackUrl(ctx.env) });
  return { url, cookie: stateCookie(state) };
}

/**
 * GET /auth/github/start?return_to=: starts Sign in with GitHub. A cross-site page can start this,
 * but the state cookie then binds the attempt to the victim's own browser and GitHub account.
 */
export async function githubStart(ctx: Ctx): Promise<Response> {
  await shield(ctx.env, `ghstart:${ipKey(ctx.request)}`);
  if (!githubConfigured(ctx.env)) return fail("github_unavailable");
  const { url, cookie } = await beginAttempt(ctx, safeReturnTo(ctx.url.searchParams.get("return_to")));
  return new Response(null, { status: 302, headers: { Location: url, "Set-Cookie": cookie, "Cache-Control": "no-store" } });
}

interface Attempt {
  verifier: string;
  return_to: string;
}

/**
 * GET /auth/github/callback: finishes a sign-in attempt and redirects (303) to its return
 * path, or to `/auth/github/done?error=<code>`. The state must match the browser's state cookie and
 * is spent before anything else, so a callback URL works at most once and only in the browser that
 * started it. GitHub's own error text is never shown.
 */
export async function githubCallback(ctx: Ctx): Promise<Response> {
  await shield(ctx.env, `ghcb:${ipKey(ctx.request)}`);
  const state = ctx.url.searchParams.get("state");
  const cookieState = readStateCookie(ctx.request);
  if (!isToken(state, "mtl_ghs_") || state !== cookieState) return fail("state_invalid");
  const attempt = await ctx.env.DB.prepare(
    "DELETE FROM github_auth_states WHERE state_hash = ? AND expires_at > ? RETURNING verifier, return_to",
  )
    .bind(await sha256Hex(state), Date.now())
    .first<Attempt>();
  if (!attempt) return fail("state_invalid");
  if (ctx.url.searchParams.has("error")) return fail("denied");
  const code = ctx.url.searchParams.get("code");
  if (!code) return fail("state_invalid");

  try {
    const tokens = await exchangeCode(ctx.env, code, attempt.verifier, callbackUrl(ctx.env));
    const user = await getUser(ctx.env, tokens.access);
    return await finishLogin(ctx, attempt, user, tokens);
  } catch (error) {
    if (error instanceof GitHubError) {
      // Only the operation and status: never a body, which could echo a code or token.
      console.error("github sign-in failed", error.op, error.status);
      return fail("github_unavailable");
    }
    throw error;
  }
}

type Tokens = Awaited<ReturnType<typeof exchangeCode>>;
type User = Awaited<ReturnType<typeof getUser>>;

async function finishLogin(ctx: Ctx, attempt: Attempt, user: User, tokens: Tokens): Promise<Response> {
  const env = ctx.env;
  const find = () =>
    env.DB.prepare("SELECT id, deleted_at FROM accounts WHERE github_user_id = ?")
      .bind(user.id)
      .first<{ id: string; deleted_at: number | null }>();
  let account = await find();
  if (account && account.deleted_at !== null) return fail("account_unavailable");

  if (!account) {
    const raw = await getPrimaryEmail(env, tokens.access);
    const email = raw ? normalizeEmail(raw) : null;
    if (!email) return fail("github_email_unverified");
    const now = Date.now();
    const owner = await env.DB.prepare("SELECT account_id FROM account_emails WHERE email_norm = ? AND verified_at IS NOT NULL")
      .bind(email)
      .first<{ account_id: string }>();
    if (owner) {
      // Never link by email: an old GitHub address can still read "verified".
      // One unread notice per address per hour.
      await env.DB.prepare(
        `INSERT INTO account_notices (id, account_id, kind, detail_json, created_at)
         SELECT ?1, ?2, 'email.claim_attempt', ?3, ?4
         WHERE NOT EXISTS (SELECT 1 FROM account_notices WHERE account_id = ?2 AND kind = 'email.claim_attempt' AND read_at IS NULL AND detail_json = ?3 AND created_at > ?5)`,
      )
        .bind(newId("ntc_"), owner.account_id, JSON.stringify({ email }), now, now - HOUR_MS)
        .run();
      return fail("email_in_use");
    }
    const accountId = newId("acc_");
    try {
      await env.DB.batch([
        // GitHub just proved control of the address, so another account's pending claim on it is dropped.
        env.DB.prepare("DELETE FROM account_emails WHERE email_norm = ? AND verified_at IS NULL").bind(email),
        env.DB.prepare("INSERT INTO accounts (id, created_at, github_user_id, github_login) VALUES (?, ?, ?, ?)").bind(accountId, now, user.id, user.login),
        env.DB.prepare("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, ?, 1)").bind(email, accountId, now),
        await tokenUpsertStatement(env, accountId, tokens, now),
      ]);
    } catch (error) {
      // Two callbacks for one new GitHub user at once: the batch is atomic, so the winner's account is the one to use.
      account = await find();
      if (!account) throw error;
    }
    account ??= { id: accountId, deleted_at: null };
  } else {
    await env.DB.batch([
      env.DB.prepare("UPDATE accounts SET github_login = ? WHERE id = ?").bind(user.login, account.id),
      await tokenUpsertStatement(env, account.id, tokens),
    ]);
  }
  const session = await createSession(ctx, account.id);
  return redirect(attempt.return_to, [sessionCookie(session), clearedStateCookie()]);
}

