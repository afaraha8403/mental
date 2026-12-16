import { ApiError } from "./http";
import { isDevMode } from "./mail";

const GITHUB_WEB = "https://github.com";
const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 10_000;
/** Refresh the access token when fewer than this many milliseconds remain. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * A failed GitHub call. It carries only the operation and the HTTP status (0 when the request did
 * not complete), never a body, URL, header or cause: the global error handler logs whole error
 * objects, and a GitHub response can echo a code or a token.
 */
export class GitHubError extends Error {
  constructor(
    readonly op: "exchange" | "refresh" | "user" | "emails" | "repo",
    readonly status: number,
  ) {
    super(`github ${op} ${status}`);
    this.name = "GitHubError";
  }
}

/** A GitHub user token pair as Mental stores it. Expiry and refresh fields are null for tokens that do not expire. */
export interface TokenSet {
  access: string;
  accessExpiresAt: number | null;
  refresh: string | null;
  refreshExpiresAt: number | null;
}

/** A GitHub user as Mental stores it. */
export interface GitHubUser {
  id: number;
  login: string;
}

/**
 * The GitHub web and API base URLs. `GITHUB_WEB_BASE` and `GITHUB_API_BASE` apply only in DEV_MODE,
 * so a wrong production variable can never send codes, secrets or tokens to another host.
 */
export function githubBases(env: Env): { web: string; api: string } {
  if (isDevMode(env)) return { web: env.GITHUB_WEB_BASE ?? GITHUB_WEB, api: env.GITHUB_API_BASE ?? GITHUB_API };
  return { web: GITHUB_WEB, api: GITHUB_API };
}

/** True when the GitHub App client id, client secret and token key are all set. */
export function githubConfigured(env: Env): boolean {
  return Boolean(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET && env.GITHUB_TOKEN_KEY);
}

/** Builds the GitHub authorize URL for the user-to-server web flow with PKCE (S256). */
export function authorizeUrl(env: Env, o: { state: string; challenge: string; redirectUri: string }): string {
  const url = new URL("/login/oauth/authorize", githubBases(env).web);
  url.searchParams.set("client_id", env.GITHUB_APP_CLIENT_ID ?? "");
  url.searchParams.set("redirect_uri", o.redirectUri);
  url.searchParams.set("state", o.state);
  url.searchParams.set("code_challenge", o.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

/** Returns base64url(SHA-256(verifier)), the PKCE S256 code challenge. */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

async function githubFetch(op: GitHubError["op"], url: string, init: RequestInit): Promise<Response> {
  try {
    // The global fetch is read at call time so tests can intercept it.
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GitHubError(op, 0);
  }
}

async function tokenRequest(env: Env, op: "exchange" | "refresh", fields: Record<string, string>): Promise<TokenSet> {
  const res = await githubFetch(op, new URL("/login/oauth/access_token", githubBases(env).web).toString(), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "mental-pro" },
    body: new URLSearchParams({
      client_id: env.GITHUB_APP_CLIENT_ID ?? "",
      client_secret: env.GITHUB_APP_CLIENT_SECRET ?? "",
      ...fields,
    }).toString(),
  });
  if (!res.ok) throw new GitHubError(op, res.status);
  // GitHub answers a bad code, verifier or refresh token with HTTP 200 and an `error` field.
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.access_token !== "string" || !body.access_token) throw new GitHubError(op, 400);
  const now = Date.now();
  const seconds = (v: unknown) => (typeof v === "number" && v > 0 ? now + v * 1000 : null);
  return {
    access: body.access_token,
    accessExpiresAt: seconds(body.expires_in),
    refresh: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : null,
    refreshExpiresAt: seconds(body.refresh_token_expires_in),
  };
}

/** Exchanges an authorization code for a user token pair. @throws GitHubError when GitHub refuses. */
export function exchangeCode(env: Env, code: string, verifier: string, redirectUri: string): Promise<TokenSet> {
  return tokenRequest(env, "exchange", { code, code_verifier: verifier, redirect_uri: redirectUri });
}

/** Trades a refresh token for a new pair. GitHub rotates refresh tokens, so the old one stops working. */
export function refreshTokens(env: Env, refresh: string): Promise<TokenSet> {
  return tokenRequest(env, "refresh", { grant_type: "refresh_token", refresh_token: refresh });
}

async function apiGet(env: Env, op: GitHubError["op"], path: string, token: string): Promise<unknown> {
  const res = await githubFetch(op, new URL(path, githubBases(env).api.replace(/\/?$/, "/")).toString(), {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "mental-pro",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!res.ok) throw new GitHubError(op, res.status);
  return res.json();
}

/** Reads the signed-in GitHub user. */
export async function getUser(env: Env, token: string): Promise<GitHubUser> {
  const body = (await apiGet(env, "user", "user", token)) as { id?: unknown; login?: unknown };
  if (typeof body.id !== "number" || typeof body.login !== "string") throw new GitHubError("user", 502);
  return { id: body.id, login: body.login };
}

/**
 * The user's primary email when GitHub marks it verified, or null. A `users.noreply.github.com`
 * address is null too: it cannot receive notices.
 */
export async function getPrimaryEmail(env: Env, token: string): Promise<string | null> {
  const body = await apiGet(env, "emails", "user/emails", token);
  if (!Array.isArray(body)) return null;
  const primary = body.find((e) => e && e.primary === true && e.verified === true && typeof e.email === "string");
  if (!primary || /@users\.noreply\.github\.com$/i.test(primary.email)) return null;
  return primary.email as string;
}

let cachedKey: { raw: string; key: Promise<CryptoKey> } | null = null;

function tokenKey(env: Env): Promise<CryptoKey> {
  const raw = env.GITHUB_TOKEN_KEY ?? "";
  if (cachedKey?.raw === raw) return cachedKey.key;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  } catch {
    bytes = new Uint8Array();
  }
  if (bytes.length !== 32) throw new ApiError(503, "github_not_configured", "Sign in with GitHub is not configured");
  const key = crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  cachedKey = { raw, key };
  return key;
}

/** The associated data binds a ciphertext to one account and one column, so a copied value fails to decrypt. */
const aad = (accountId: string, field: "access" | "refresh") => new TextEncoder().encode(`mtl-gh-v1|${accountId}|${field}`);

/** Encrypts a GitHub token for storage: `v1.` + base64url(iv || ciphertext). */
export async function encryptToken(env: Env, accountId: string, field: "access" | "refresh", token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(accountId, field) }, await tokenKey(env), new TextEncoder().encode(token)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return `v1.${base64url(out)}`;
}

/** Decrypts a stored GitHub token. @throws ApiError 401 `github_token_expired` when it cannot be read. */
export async function decryptToken(env: Env, accountId: string, field: "access" | "refresh", stored: string): Promise<string> {
  const key = await tokenKey(env);
  try {
    if (!stored.startsWith("v1.")) throw new Error("format");
    const bytes = fromBase64url(stored.slice(3));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: aad(accountId, field) },
      key,
      bytes.slice(12),
    );
    return new TextDecoder().decode(plain);
  } catch {
    // A lost or rotated key, or a tampered row: the person signs in with GitHub again.
    throw new ApiError(401, "github_token_expired", "Sign in with GitHub again");
  }
}

/** A prepared upsert of an account's token pair, to run in the same batch as the change it belongs to. */
export async function tokenUpsertStatement(env: Env, accountId: string, set: TokenSet, now = Date.now()): Promise<D1PreparedStatement> {
  return env.DB.prepare(
    `INSERT INTO github_tokens (account_id, access_enc, access_expires_at, refresh_enc, refresh_expires_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (account_id) DO UPDATE SET access_enc = ?2, access_expires_at = ?3, refresh_enc = ?4, refresh_expires_at = ?5, updated_at = ?6`,
  ).bind(
    accountId,
    await encryptToken(env, accountId, "access", set.access),
    set.accessExpiresAt,
    set.refresh ? await encryptToken(env, accountId, "refresh", set.refresh) : null,
    set.refreshExpiresAt,
    now,
  );
}

interface TokenRow {
  access_enc: string;
  access_expires_at: number | null;
  refresh_enc: string | null;
  refresh_expires_at: number | null;
  updated_at: number;
}

const readTokenRow = (env: Env, accountId: string) =>
  env.DB.prepare("SELECT access_enc, access_expires_at, refresh_enc, refresh_expires_at, updated_at FROM github_tokens WHERE account_id = ?")
    .bind(accountId)
    .first<TokenRow>();

/**
 * A usable GitHub access token for the account, refreshed when it is about to expire.
 *
 * Refresh tokens work once. When two requests refresh at the same time, the write is conditional on
 * `updated_at`, and the loser uses the winner's new token instead of failing.
 *
 * @throws ApiError 401 `github_unlinked` when the account has no token, `github_token_expired` when it cannot be refreshed.
 * @throws GitHubError when GitHub cannot be reached.
 */
export async function userToken(env: Env, accountId: string): Promise<string> {
  const row = await readTokenRow(env, accountId);
  if (!row) throw new ApiError(401, "github_unlinked", "Sign in with GitHub first");
  const now = Date.now();
  if (row.access_expires_at === null || row.access_expires_at - REFRESH_MARGIN_MS > now) {
    return decryptToken(env, accountId, "access", row.access_enc);
  }
  if (!row.refresh_enc || (row.refresh_expires_at !== null && row.refresh_expires_at <= now)) {
    throw new ApiError(401, "github_token_expired", "Sign in with GitHub again");
  }
  let set: TokenSet;
  try {
    set = await refreshTokens(env, await decryptToken(env, accountId, "refresh", row.refresh_enc));
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status === 0 || error.status >= 500) throw error;
    const latest = await readTokenRow(env, accountId);
    if (latest && latest.updated_at !== row.updated_at) return decryptToken(env, accountId, "access", latest.access_enc);
    await env.DB.prepare("DELETE FROM github_tokens WHERE account_id = ? AND updated_at = ?").bind(accountId, row.updated_at).run();
    throw new ApiError(401, "github_token_expired", "Sign in with GitHub again");
  }
  const written = await env.DB.prepare(
    `UPDATE github_tokens SET access_enc = ?, access_expires_at = ?, refresh_enc = ?, refresh_expires_at = ?, updated_at = ?
     WHERE account_id = ? AND updated_at = ?`,
  )
    .bind(
      await encryptToken(env, accountId, "access", set.access),
      set.accessExpiresAt,
      set.refresh ? await encryptToken(env, accountId, "refresh", set.refresh) : null,
      set.refreshExpiresAt,
      now,
      accountId,
      row.updated_at,
    )
    .run();
  if (written.meta.changes === 1) return set.access;
  const latest = await readTokenRow(env, accountId);
  if (!latest) throw new ApiError(401, "github_token_expired", "Sign in with GitHub again");
  return decryptToken(env, accountId, "access", latest.access_enc);
}

/** Encodes bytes as base64url without padding. */
export function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
