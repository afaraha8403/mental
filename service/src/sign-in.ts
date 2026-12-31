import { type Ctx, createSession, sessionCookie, shield } from "./auth";
import { base64url, connectionStatement } from "./connections";
import { isToken, newId, newToken, randomString, sha256Hex } from "./crypto";
import { normalizeEmail } from "./email";
import { ApiError, ipKey } from "./http";
import { note } from "./log";
import { type CodePlatform, PlatformError, type PlatformUser, type Tokens } from "./platform";

/** Name of the cookie that binds a sign-in attempt to the browser that started it. */
export const STATE_COOKIE = "__Host-mtl_ghs";
const STATE_TTL_MS = 10 * 60 * 1000;
const VERIFIER_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
/**
 * A page that a link can name: all notes, the repositories, or one of them with its tab, each with the query that
 * the dashboard writes. The query allows no "/" or "\\": the dashboard encodes them, and a plain one is not needed.
 */
const LINKED_PAGE = /^\/(?:notes|repositories(?:\/(?:repo|prj)_[A-Za-z0-9]{1,64}(?:\/(?:notes|team|plan|settings))?)?)(?:\?[A-Za-z0-9_.~%*+=&:,-]{0,2000})?$/;

/** Error codes the callback sends to `/auth/github/done?error=`. The dashboard maps each to its own text. */
export type SignInError =
  | "github_unavailable"
  | "state_invalid"
  | "denied"
  | "account_unavailable";

/**
 * The only paths a sign-in may return to. The check runs when the attempt starts, and the callback
 * uses the stored value only, so the callback URL can never choose a redirect target.
 */
export function safeReturnTo(value: string | null): string {
  if (value === "/" || value === "/device") return value;
  return value !== null && LINKED_PAGE.test(value) ? value : "/";
}

// SameSite=Lax, not Strict: the callback is a cross-site top-level navigation from the platform,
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

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

const fail = (code: SignInError) => {
  note({ code });
  return redirect(`/auth/github/done?error=${code}`, [clearedStateCookie()]);
};

/** The PKCE S256 code challenge: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

/**
 * GET /auth/github/start?return_to=: starts a sign-in on `platform`. A cross-site page can start this,
 * but the state cookie then binds the attempt to the victim's own browser and platform account.
 */
export async function startSignIn(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  await shield(ctx.env, `ghstart:${ipKey(ctx.request)}`);
  if (!platform.configured) return fail("github_unavailable");
  // The platform sends the code to the registered address only, never to a preview host.
  if (ctx.url.origin !== ctx.env.APP_ORIGIN) throw new ApiError(400, "bad_request", "Sign in from the dashboard address");
  const state = newToken("mtl_ghs_");
  const verifier = randomString(64, VERIFIER_ALPHABET);
  await ctx.env.DB.prepare("INSERT INTO sign_in_states (state_hash, provider, host, verifier, return_to, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(await sha256Hex(state), platform.provider, platform.host, verifier, safeReturnTo(ctx.url.searchParams.get("return_to")), Date.now() + STATE_TTL_MS)
    .run();
  const url = platform.startSignIn(state, await pkceChallenge(verifier));
  return new Response(null, { status: 302, headers: { Location: url.toString(), "Set-Cookie": stateCookie(state), "Cache-Control": "no-store" } });
}

interface Attempt {
  verifier: string;
  return_to: string;
}

/**
 * GET /auth/github/callback: finishes a sign-in attempt and redirects (303) to its return
 * path, or to `/auth/github/done?error=<code>`. The state must match the browser's state cookie and
 * is spent before anything else, so a callback URL works at most once and only in the browser that
 * started it. The platform's own error text is never shown.
 */
export async function finishSignIn(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  await shield(ctx.env, `ghcb:${ipKey(ctx.request)}`);
  const state = ctx.url.searchParams.get("state");
  const cookieState = readStateCookie(ctx.request);
  if (!isToken(state, "mtl_ghs_") || state !== cookieState) return fail("state_invalid");
  const attempt = await ctx.env.DB.prepare(
    "DELETE FROM sign_in_states WHERE state_hash = ? AND provider = ? AND host = ? AND expires_at > ? RETURNING verifier, return_to",
  )
    .bind(await sha256Hex(state), platform.provider, platform.host, Date.now())
    .first<Attempt>();
  if (!attempt) return fail("state_invalid");
  if (ctx.url.searchParams.has("error")) return fail("denied");
  const code = ctx.url.searchParams.get("code");
  if (!code) return fail("state_invalid");

  try {
    const { user, tokens } = await platform.finishSignIn(code, attempt.verifier);
    const accountId = await accountFor(ctx.env, platform, user, tokens);
    if (!accountId) return fail("account_unavailable");
    note({ account: accountId });
    return redirect(attempt.return_to, [sessionCookie(await createSession(ctx, accountId)), clearedStateCookie()]);
  } catch (error) {
    if (error instanceof PlatformError) {
      // Only the operation and status: never a body, which could echo a code or token.
      console.error("sign-in failed", platform.provider, error.op, error.status);
      note({ platform_failed: error.op, platform_status: error.status });
      return fail("github_unavailable");
    }
    throw error;
  }
}

/**
 * The statements that make the account's address the one the platform reports. An address belongs to
 * the account with the newest proof: it only receives notices, it never signs
 * anyone in, so taking it over gives no access to the account that had it before.
 */
function emailStatements(env: Env, accountId: string, email: string | null): D1PreparedStatement[] {
  const alive = "EXISTS (SELECT 1 FROM accounts WHERE id = ?1 AND deleted_at IS NULL)";
  const drop = env.DB.prepare(`DELETE FROM account_emails WHERE account_id = ?1 AND email_norm IS NOT ?2 AND ${alive}`).bind(accountId, email);
  if (email === null) return [drop];
  return [
    drop,
    env.DB.prepare(
      `INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) SELECT ?2, ?1, ?3, 1 WHERE ${alive}
       ON CONFLICT (email_norm) DO UPDATE SET account_id = ?1, verified_at = ?3, is_primary = 1`,
    ).bind(accountId, email, Date.now()),
  ];
}

/** The account of a platform user, created on the first sign-in, with its login, tokens and address brought up to date. Null when it is being deleted. */
async function accountFor(env: Env, platform: CodePlatform, user: PlatformUser, tokens: Tokens): Promise<string | null> {
  const find = () =>
    env.DB.prepare(
      "SELECT account_id AS id FROM connections WHERE provider = ? AND host = ? AND provider_user_id = ?",
    )
      .bind(platform.provider, platform.host, user.id)
      .first<{ id: string }>();
  /** Returns false when the deletion of the account has started, also between the lookup and this write. */
  const save = async (accountId: string, before: D1PreparedStatement[]) => {
    const results = await env.DB.batch([
      ...before,
      await connectionStatement(env, platform, accountId, user, tokens),
      ...(user.email === undefined ? [] : emailStatements(env, accountId, user.email && normalizeEmail(user.email))),
    ]);
    return results[before.length].meta.changes > 0;
  };

  let known = await find();
  if (!known) {
    const id = newId("acc_");
    try {
      await save(id, [env.DB.prepare("INSERT INTO accounts (id, created_at) VALUES (?, ?)").bind(id, Date.now())]);
      return id;
    } catch (error) {
      // Two first sign-ins of one person at once: the batch is atomic, so the winner's account is the one to use.
      known = await find();
      if (!known) throw error;
    }
  }
  return (await save(known.id, [])) ? known.id : null;
}
