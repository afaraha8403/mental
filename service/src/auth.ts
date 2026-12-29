import { isToken, newToken, sha256Hex } from "./crypto";
import { ApiError, clientIp, ipPrefix, ok } from "./http";
import { note } from "./log";
import { rejectToken, retirePreviousToken } from "./rotation";

/** Name of the dashboard session cookie. The `__Host-` prefix pins it to this host. */
export const SESSION_COOKIE = "__Host-mtl_ses";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Per-request context handed to every route handler. */
export interface Ctx {
  request: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
}

/** The verified identity of a dashboard session. */
export interface SessionPrincipal {
  accountId: string;
  sessionHash: string;
}

/** The verified identity of a paired device. */
export interface DevicePrincipal {
  accountId: string;
  deviceId: string;
  deviceName: string;
  /** Hash of the token this request presented. */
  tokenHash: string;
  /** True when the request used the previous token of a pending rotation. */
  previous: boolean;
  /** Hash of the device's current token (differs from `tokenHash` when `previous`). */
  currentHash: string;
}

/** Reads the session token out of the Cookie header, if present. */
export function readSessionCookie(request: Request): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=");
  }
  return null;
}

/** Builds the Set-Cookie value that stores a session token. */
export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`;
}

/** Builds the Set-Cookie value that clears the session cookie. */
export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

/**
 * Creates a session row for the account and returns its raw token. A cookie
 * presented with the request is deleted first, so every login rotates it.
 */
export async function createSession(ctx: Ctx, accountId: string): Promise<string> {
  const old = readSessionCookie(ctx.request);
  if (isToken(old, "mtl_ses_")) {
    await ctx.env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?")
      .bind(await sha256Hex(old))
      .run();
  }
  const token = newToken("mtl_ses_");
  const now = Date.now();
  await ctx.env.DB.prepare(
    "INSERT INTO sessions (id_hash, account_id, created_at, expires_at, ua, ip_prefix) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(
      await sha256Hex(token),
      accountId,
      now,
      now + SESSION_TTL_MS,
      (ctx.request.headers.get("User-Agent") ?? "").slice(0, 200),
      ipPrefix(clientIp(ctx.request)),
    )
    .run();
  return token;
}

/** Resolves the dashboard session cookie. @throws 401 when missing, unknown or expired. */
export async function requireSession(ctx: Ctx): Promise<SessionPrincipal> {
  const token = readSessionCookie(ctx.request);
  if (!isToken(token, "mtl_ses_")) throw new ApiError(401, "unauthorized");
  const sessionHash = await sha256Hex(token);
  const row = await ctx.env.DB.prepare(
    "SELECT s.account_id FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id_hash = ? AND s.expires_at > ? AND a.deleted_at IS NULL",
  )
    .bind(sessionHash, Date.now())
    .first<{ account_id: string }>();
  if (!row) throw new ApiError(401, "unauthorized");
  note({ account: row.account_id });
  return { accountId: row.account_id, sessionHash };
}

/** Reads and validates the Bearer device token without touching D1. */
export function readBearer(request: Request): string {
  const match = /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "");
  if (!match || !isToken(match[1], "mtl_dev_")) throw new ApiError(401, "unauthorized");
  return match[1];
}

/** A device writes down that it was here at most this often. */
export const SEEN_EVERY_MS = 10 * 60 * 1000;

/** Saves when a device used its token, for the list of devices. It is extra: a failure never stops the request. */
export async function markSeen(env: Env, deviceId: string, last: number | null): Promise<void> {
  const now = Date.now();
  if (last !== null && now - last < SEEN_EVERY_MS) return;
  await env.DB.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?")
    .bind(now, deviceId)
    .run()
    .catch(() => {});
}

/**
 * Resolves the Bearer device token with one D1 read. The current token and the
 * previous token of a pending rotation both match. The first use of a rotated
 * token retires the previous one (one write, once per rotation). See also {@link markSeen}.
 *
 * @throws 401 when missing, unknown or revoked; 401 `device_cloned` when a retired token is presented (see {@link rejectToken}).
 */
export async function requireDevice(ctx: Ctx): Promise<DevicePrincipal> {
  const hash = await sha256Hex(readBearer(ctx.request));
  const row = await ctx.env.DB.prepare(
    "SELECT d.id, d.account_id, d.name, d.token_hash, d.prev_token_hash, d.last_seen_at FROM devices d JOIN accounts a ON a.id = d.account_id WHERE (d.token_hash = ?1 OR d.prev_token_hash = ?1) AND d.revoked_at IS NULL AND a.deleted_at IS NULL",
  )
    .bind(hash)
    .first<{ id: string; account_id: string; name: string; token_hash: string; prev_token_hash: string | null; last_seen_at: number | null }>();
  if (!row) return rejectToken(ctx.env, hash);
  note({ account: row.account_id, device: row.id });
  const previous = row.token_hash !== hash;
  if (!previous && row.prev_token_hash) await retirePreviousToken(ctx.env, row.id, hash, row.prev_token_hash);
  await markSeen(ctx.env, row.id, row.last_seen_at);
  return { accountId: row.account_id, deviceId: row.id, deviceName: row.name, tokenHash: hash, previous, currentHash: row.token_hash };
}

/**
 * Cross-site request guard for browser routes: every request that is not GET
 * or HEAD must carry an Origin equal to the service origin.
 *
 * @throws 403 otherwise.
 */
export function checkOrigin(request: Request, url: URL): void {
  if (request.method === "GET" || request.method === "HEAD") return;
  if (request.headers.get("Origin") !== url.origin) {
    throw new ApiError(403, "forbidden", "Origin not allowed");
  }
}

/** Applies the coarse per-key abuse shield. @throws 429 when the key is over its limit. */
export async function shield(env: Env, key: string): Promise<void> {
  const { success } = await env.AUTH_LIMIT.limit({ key });
  if (!success) throw new ApiError(429, "rate_limited", "Too many requests");
}

/** Like {@link shield} for pages that a signed-in person reads, with room for every filter and every opened note. */
export async function shieldReads(env: Env, accountId: string): Promise<void> {
  const { success } = await env.READ_LIMIT.limit({ key: accountId });
  if (!success) throw new ApiError(429, "rate_limited", "Too many requests");
}

/** Shorthand for an `{ ok: true }` response that also sets a cookie. */
export function okWithCookie(cookie: string, fields: Record<string, unknown> = {}): Response {
  return ok(fields, { headers: { "Set-Cookie": cookie } });
}

/** POST /auth/logout: deletes the session row and clears the cookie. */
export async function logout(ctx: Ctx): Promise<Response> {
  const token = readSessionCookie(ctx.request);
  if (isToken(token, "mtl_ses_")) {
    await ctx.env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?")
      .bind(await sha256Hex(token))
      .run();
  }
  return okWithCookie(clearedSessionCookie());
}
