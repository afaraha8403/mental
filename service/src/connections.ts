import { waitUntil } from "cloudflare:workers";
import { ApiError } from "./http";
import { type CodePlatform, PlatformError, type PlatformUser, type Tokens } from "./platform";

/** Refresh the access token when fewer than this many milliseconds remain. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const LEASE_MS = 30_000;
/** A refresh starts only with this much of the lease left: longer than the platform call and the save can take. */
const REFRESH_MS = 20_000;
/** Pauses before the save of a refreshed pair is tried again. */
const SAVE_RETRY_MS = [100, 500, 1500];
/** How long a request waits for another request's refresh. */
const WAIT_MS = 15_000;
const POLL_MS = 150;
/** How many tokens of one person a platform call is tried with, when each was replaced in the meantime. */
const MAX_CALLS = 3;

type Field = "access" | "refresh";
/** Identifies one stored connection. */
type Key = { accountId: string } & Pick<CodePlatform, "provider" | "host">;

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
  if (bytes.length !== 32) throw new ApiError(503, "platform_not_configured", "Sign-in is not configured");
  const key = crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  cachedKey = { raw, key };
  return key;
}

const signInAgain = () => new ApiError(403, "platform_sign_in_again", "Sign in again to refresh access to your repositories");

/** The associated data binds a ciphertext to one connection and one column, so a copied value fails to decrypt. */
const aad = (k: Key, field: Field) => new TextEncoder().encode(`mtl-conn-v1|${k.accountId}|${k.provider}|${k.host}|${field}`);

/** Encrypts a platform token for storage: `v1.` + base64url(iv || ciphertext). */
export async function encryptToken(env: Env, key: Key, field: Field, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(key, field) }, await tokenKey(env), new TextEncoder().encode(token)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return `v1.${base64url(out)}`;
}

/** Decrypts a stored platform token. @throws ApiError 403 `platform_sign_in_again` when it cannot be read. */
export async function decryptToken(env: Env, key: Key, field: Field, stored: string): Promise<string> {
  const secret = await tokenKey(env);
  try {
    if (!stored.startsWith("v1.")) throw new Error("format");
    const bytes = fromBase64url(stored.slice(3));
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: aad(key, field) }, secret, bytes.slice(12));
    return new TextDecoder().decode(plain);
  } catch {
    // A lost or rotated key, or a tampered row.
    throw signInAgain();
  }
}

/** The four token columns in the order access_enc, access_expires_at, refresh_enc, refresh_expires_at. */
async function sealed(env: Env, key: Key, t: Tokens) {
  return [
    await encryptToken(env, key, "access", t.access),
    t.accessExpiresAt,
    t.refresh ? await encryptToken(env, key, "refresh", t.refresh) : null,
    t.refreshExpiresAt,
  ] as const;
}

/**
 * A prepared write of what a finished sign-in proved: the login and a new token pair. It adds the
 * connection when the account has none on this platform, and changes no row when the account is being deleted.
 */
export async function connectionStatement(env: Env, platform: CodePlatform, accountId: string, user: PlatformUser, tokens: Tokens): Promise<D1PreparedStatement> {
  const { provider, host } = platform;
  return env.DB.prepare(
    `INSERT INTO connections (account_id, provider, host, provider_user_id, login, access_enc, access_expires_at, refresh_enc, refresh_expires_at, signed_in_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ?1 AND deleted_at IS NULL)
     ON CONFLICT (account_id, provider, host) DO UPDATE SET login = ?5, access_enc = ?6, access_expires_at = ?7, refresh_enc = ?8, refresh_expires_at = ?9,
       token_version = token_version + 1, refresh_lease_until = NULL, repositories_at = NULL, signed_in_at = ?10, updated_at = ?10`,
  ).bind(accountId, provider, host, user.id, user.login, ...(await sealed(env, { accountId, provider, host }, tokens)), Date.now());
}

interface TokenRow {
  access_enc: string | null;
  access_expires_at: number | null;
  refresh_enc: string | null;
  refresh_expires_at: number | null;
  token_version: number;
  refresh_lease_until: number | null;
}

/**
 * A usable access token for the account, refreshed when it is about to expire.
 *
 * A refresh makes both old tokens invalid at once, so only one request may refresh. It takes a short
 * lease on the row; the others wait and then use the pair it stored. A pair that a sign-in stored in
 * the meantime always wins.
 *
 * @throws ApiError 403 `platform_not_connected` when the account has no connection to this platform or is being deleted.
 * @throws ApiError 403 `platform_sign_in_again` when only a new sign-in can give a token.
 * @throws PlatformError when the platform cannot be reached. The stored pair is kept.
 */
export async function userToken(env: Env, platform: CodePlatform, accountId: string): Promise<string> {
  return (await currentToken(env, platform, accountId)).token;
}

/** {@link userToken} with the `token_version` of its pair. */
async function currentToken(env: Env, platform: CodePlatform, accountId: string): Promise<{ token: string; version: number }> {
  const { provider, host } = platform;
  const key: Key = { accountId, provider, host };
  const giveUpAt = Date.now() + WAIT_MS;
  for (;;) {
    const row = await env.DB.prepare(
      `SELECT access_enc, access_expires_at, refresh_enc, refresh_expires_at, token_version, refresh_lease_until
       FROM connections WHERE account_id = ? AND provider = ? AND host = ?
         AND EXISTS (SELECT 1 FROM accounts WHERE id = account_id AND deleted_at IS NULL)`,
    )
      .bind(accountId, provider, host)
      .first<TokenRow>();
    if (!row) throw new ApiError(403, "platform_not_connected", "Sign in with your code platform first");
    if (!row.access_enc) throw signInAgain();
    const now = Date.now();
    // While another request refreshes, the stored pair can be dead already. The clocks of two machines
    // differ, so its expiry does not show that.
    if (row.refresh_lease_until !== null && row.refresh_lease_until > now) {
      if (now >= giveUpAt) throw new PlatformError("refresh", 0);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      continue;
    }
    if (row.access_expires_at === null || row.access_expires_at - REFRESH_MARGIN_MS > now) {
      return { token: await decryptToken(env, key, "access", row.access_enc), version: row.token_version };
    }
    if (!row.refresh_enc || (row.refresh_expires_at !== null && row.refresh_expires_at <= now)) throw signInAgain();

    const lease = now + LEASE_MS;
    const claim = await env.DB.prepare(
      `UPDATE connections SET refresh_lease_until = ? WHERE account_id = ? AND provider = ? AND host = ? AND token_version = ? AND refresh_enc IS NOT NULL
         AND (refresh_lease_until IS NULL OR refresh_lease_until <= ?)`,
    )
      .bind(lease, accountId, provider, host, row.token_version, now)
      .run();
    if (claim.meta.changes === 1 && lease - Date.now() < REFRESH_MS) {
      await releaseLease(env, key, lease);
      if (Date.now() >= giveUpAt) throw new PlatformError("refresh", 0);
    } else if (claim.meta.changes === 1) {
      const job = refreshUnderLease(env, platform, key, row.refresh_enc, row.token_version, lease);
      // The old pair is dead once the platform answers, so the save must finish even when the caller goes away.
      waitUntil(job.catch(() => {}));
      const fresh = await job;
      if (fresh !== null) return { token: fresh, version: row.token_version + 1 };
    } else if (now >= giveUpAt) {
      throw new PlatformError("refresh", 0);
    } else {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }
}

/**
 * Runs a platform call with the account's token. A 401 can also mean that another request replaced the
 * pair while this call was on its way, so the call runs again when the stored token has changed.
 *
 * A refused token is deleted: it ends every right of the person at once, and a list that is still on
 * its way is not stored.
 *
 * @throws ApiError 403 `platform_sign_in_again` when the platform refuses the token that is stored now.
 * @throws PlatformError 401 when each of a few tokens was replaced before it could be deleted.
 * @throws ApiError, PlatformError as {@link userToken} and `call` do.
 */
export async function withUserToken<T>(env: Env, platform: CodePlatform, accountId: string, call: (token: string) => Promise<T>): Promise<T> {
  let refused: number | null = null;
  for (let calls = 1; ; ) {
    const { token, version } = await currentToken(env, platform, accountId);
    if (version === refused) {
      const now = Date.now();
      // Not while another request refreshes the pair: the next round waits for what it stores.
      const deleted = await env.DB.prepare(
        `UPDATE connections SET access_enc = NULL, access_expires_at = NULL, refresh_enc = NULL, refresh_expires_at = NULL,
           repositories_at = NULL, repositories_void_at = ?1, updated_at = ?1 WHERE account_id = ?2 AND provider = ?3 AND host = ?4 AND token_version = ?5
           AND (refresh_lease_until IS NULL OR refresh_lease_until <= ?1)`,
      )
        .bind(now, accountId, platform.provider, platform.host, version)
        .run();
      if (deleted.meta.changes === 1) throw signInAgain();
      continue;
    }
    try {
      return await call(token);
    } catch (error) {
      if (!(error instanceof PlatformError && error.status === 401) || calls++ === MAX_CALLS) throw error;
      refused = version;
    }
  }
}

async function releaseLease(env: Env, { accountId, provider, host }: Key, lease: number): Promise<void> {
  await env.DB.prepare("UPDATE connections SET refresh_lease_until = NULL WHERE account_id = ? AND provider = ? AND host = ? AND refresh_lease_until = ?")
    .bind(accountId, provider, host, lease)
    .run();
}

/** Runs a guarded save until the database answers. A save that did go through changes no row the second time. */
async function persist(save: D1PreparedStatement): Promise<D1Result> {
  for (const pause of SAVE_RETRY_MS) {
    try {
      return await save.run();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return save.run();
}

/** Refreshes and stores the pair. Returns the new access token, or null when a sign-in replaced the pair in the meantime. */
async function refreshUnderLease(env: Env, platform: CodePlatform, key: Key, refreshEnc: string, version: number, lease: number): Promise<string | null> {
  const { accountId, provider, host } = key;
  const row = [accountId, provider, host, version] as const;
  const where = "WHERE account_id = ? AND provider = ? AND host = ? AND token_version = ?";
  try {
    const tokens = await platform.refresh(await decryptToken(env, key, "refresh", refreshEnc));
    // The platform has ended the old pair, so losing this save would sign the person out.
    const saved = await persist(
      env.DB.prepare(
        `UPDATE connections SET access_enc = ?, access_expires_at = ?, refresh_enc = ?, refresh_expires_at = ?,
           token_version = token_version + 1, refresh_lease_until = NULL, updated_at = ? ${where}`,
      ).bind(...(await sealed(env, key, tokens)), Date.now(), ...row),
    );
    return saved.meta.changes === 1 ? tokens.access : null;
  } catch (error) {
    if (error instanceof PlatformError && error.tokenRefused) {
      // token_version stays: when a slow holder of an earlier lease is what spent the token, its save still goes through.
      const cleared = await env.DB.prepare(
        `UPDATE connections SET access_enc = NULL, access_expires_at = NULL, refresh_enc = NULL, refresh_expires_at = NULL,
           refresh_lease_until = NULL, repositories_at = NULL, repositories_void_at = ?, updated_at = ? ${where}`,
      )
        .bind(Date.now(), Date.now(), ...row)
        .run();
      if (cleared.meta.changes === 1) throw signInAgain();
      return null;
    }
    // The lease ends by itself. The caller must hear about the platform, not about this write.
    await releaseLease(env, key, lease).catch(() => {});
    throw error;
  }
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
