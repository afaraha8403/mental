import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { type Ctx, createSession, okWithCookie, requireSession, sessionCookie, shield } from "./auth";
import { newId } from "./crypto";
import { ApiError, ipKey, ok, readJson, requireString } from "./http";
import { announcePasskeyAdded, noticeStatement } from "./identity";

/** Challenges live this long. The hourly cleanup deletes the expired ones. */
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** Passkeys one account may hold. */
const MAX_PASSKEYS = 20;
/** COSE algorithm ids the service accepts: ES256 (-7) and EdDSA (-8). */
const ALGORITHMS = [-7, -8];
/** A WebAuthn response body is a few KiB; 32 KiB leaves room for large attestation objects. */
const MAX_BODY = 32 * 1024;

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/** Reads the relying-party settings. A deployment without them fails closed instead of guessing. */
function relyingParty(env: Env): { rpID: string; origin: string } {
  if (!env.RP_ID || !env.RP_ORIGIN) throw new ApiError(500, "internal_error", "Passkeys are not configured");
  return { rpID: env.RP_ID, origin: env.RP_ORIGIN };
}

function parseTransports(json: string | null): string[] | undefined {
  if (!json) return undefined;
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : undefined;
  } catch {
    return undefined;
  }
}

/** Looks at `response` just enough to refuse a body that is not a WebAuthn credential JSON object. */
function requireCredentialJson(value: unknown): { id: string } {
  const v = value as { id?: unknown; rawId?: unknown; type?: unknown; response?: unknown } | null;
  if (
    typeof v !== "object" || v === null ||
    typeof v.id !== "string" || v.id.length < 1 || v.id.length > 1024 ||
    typeof v.response !== "object" || v.response === null
  ) {
    throw new ApiError(400, "bad_request", "response must be a WebAuthn credential");
  }
  return { id: v.id };
}

/**
 * Consumes a challenge in one statement: the row is deleted whether or not the
 * caller then passes verification, so a challenge can be tried exactly once.
 * Returns null for an unknown, already-used or expired challenge.
 */
async function consumeChallenge(
  env: Env,
  where: { id: string } | { accountId: string },
  purpose: "register" | "login",
): Promise<string | null> {
  const row =
    "id" in where
      ? await env.DB.prepare("DELETE FROM webauthn_challenges WHERE id = ? AND purpose = ? RETURNING challenge, expires_at")
          .bind(where.id, purpose)
          .first<{ challenge: string; expires_at: number }>()
      : await env.DB.prepare(
          "DELETE FROM webauthn_challenges WHERE account_id = ? AND purpose = ? RETURNING challenge, expires_at",
        )
          .bind(where.accountId, purpose)
          .first<{ challenge: string; expires_at: number }>();
  return row && row.expires_at > Date.now() ? row.challenge : null;
}

/** POST /v1/dash/passkeys/register/options: registration options for a discoverable credential. */
export async function registerOptions(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { rpID } = relyingParty(ctx.env);
  const [account, existing, email] = await ctx.env.DB.batch([
    ctx.env.DB.prepare("SELECT display_name FROM accounts WHERE id = ?").bind(accountId),
    ctx.env.DB.prepare("SELECT id, transports FROM webauthn_credentials WHERE account_id = ?").bind(accountId),
    ctx.env.DB.prepare(
      "SELECT email_norm FROM account_emails WHERE account_id = ? AND verified_at IS NOT NULL ORDER BY is_primary DESC, email_norm LIMIT 1",
    ).bind(accountId),
  ]);
  const held = existing.results as { id: string; transports: string | null }[];
  if (held.length >= MAX_PASSKEYS) throw new ApiError(409, "conflict", `An account can hold at most ${MAX_PASSKEYS} passkeys`);
  const userName = (email.results[0] as { email_norm: string } | undefined)?.email_norm ?? accountId;
  const displayName = (account.results[0] as { display_name: string | null } | undefined)?.display_name ?? userName;

  const options = await generateRegistrationOptions({
    rpName: "Mental Pro",
    rpID,
    userName,
    userDisplayName: displayName,
    // The account id is the stable user handle: opaque, never an email address.
    userID: new Uint8Array(new TextEncoder().encode(accountId)),
    attestationType: "none",
    excludeCredentials: held.map((c) => ({ id: c.id, transports: parseTransports(c.transports) })),
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    supportedAlgorithmIDs: ALGORITHMS,
  });

  // One open registration per account: a new request replaces the previous challenge.
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM webauthn_challenges WHERE account_id = ? AND purpose = 'register'").bind(accountId),
    ctx.env.DB.prepare(
      "INSERT INTO webauthn_challenges (id, account_id, challenge, purpose, expires_at) VALUES (?, ?, ?, 'register', ?)",
    ).bind(newId("wch_"), accountId, options.challenge, Date.now() + CHALLENGE_TTL_MS),
  ]);
  return ok({ options });
}

/** POST /v1/dash/passkeys/register/verify: checks the attestation, stores the credential and writes a `passkey.added` notice. */
export async function registerVerify(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request, MAX_BODY);
  const name = requireString(body.name, "name", 64);
  requireCredentialJson(body.response);
  const { rpID, origin } = relyingParty(ctx.env);

  const challenge = await consumeChallenge(ctx.env, { accountId }, "register");
  if (!challenge) throw new ApiError(400, "bad_request", "The passkey request expired. Start again.");

  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response: body.response as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
      supportedAlgorithmIDs: ALGORITHMS,
    });
  } catch {
    throw new ApiError(400, "bad_request", "The passkey could not be verified");
  }
  if (!verified.verified || !verified.registrationInfo) throw new ApiError(400, "bad_request", "The passkey could not be verified");
  const { credential } = verified.registrationInfo;

  // Count and insert in one statement, so parallel registrations cannot pass the cap together.
  const now = Date.now();
  let inserted;
  try {
    inserted = await ctx.env.DB.prepare(
      `INSERT INTO webauthn_credentials (id, account_id, public_key, sign_count, transports, name, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE (SELECT COUNT(*) FROM webauthn_credentials WHERE account_id = ?2) < ?8`,
    )
      .bind(
        credential.id,
        accountId,
        toBase64Url(credential.publicKey),
        credential.counter,
        credential.transports ? JSON.stringify(credential.transports) : null,
        name,
        now,
        MAX_PASSKEYS,
      )
      .run();
  } catch {
    // The credential id is the primary key: this authenticator is already registered, here or on another account.
    throw new ApiError(409, "conflict", "That passkey is already registered");
  }
  if (inserted.meta.changes !== 1) throw new ApiError(409, "conflict", `An account can hold at most ${MAX_PASSKEYS} passkeys`);
  await noticeStatement(ctx.env, accountId, "passkey.added", { name }).run();
  await announcePasskeyAdded(ctx.env, accountId, name);
  return ok({ passkey: { id: credential.id, name, created_at: now, last_used_at: null } });
}

/** GET /v1/dash/passkeys: the account's passkeys, oldest first. The public key is never returned. */
export async function listPasskeys(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, name, created_at, last_used_at, transports FROM webauthn_credentials WHERE account_id = ? ORDER BY created_at, id",
  )
    .bind(accountId)
    .all<{ id: string; name: string; created_at: number; last_used_at: number | null; transports: string | null }>();
  return ok({
    passkeys: results.map((r) => ({
      id: r.id,
      name: r.name,
      created_at: r.created_at,
      last_used_at: r.last_used_at,
      transports: parseTransports(r.transports) ?? [],
    })),
  });
}

/** POST /v1/dash/passkeys/:id/rename. A passkey of another account is reported as not found. */
export async function renamePasskey(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const name = requireString((await readJson(ctx.request)).name, "name", 64);
  const res = await ctx.env.DB.prepare("UPDATE webauthn_credentials SET name = ? WHERE id = ? AND account_id = ?")
    .bind(name, ctx.params.id, accountId)
    .run();
  if (res.meta.changes !== 1) throw new ApiError(404, "not_found", "Passkey not found");
  return ok();
}

/** DELETE /v1/dash/passkeys/:id: removes it and writes a `passkey.removed` notice. A passkey of another account is reported as not found. */
export async function deletePasskey(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const row = await ctx.env.DB.prepare("DELETE FROM webauthn_credentials WHERE id = ? AND account_id = ? RETURNING name")
    .bind(ctx.params.id, accountId)
    .first<{ name: string }>();
  if (!row) throw new ApiError(404, "not_found", "Passkey not found");
  await noticeStatement(ctx.env, accountId, "passkey.removed", { name: row.name }).run();
  return ok();
}

/** POST /auth/passkey/options: usernameless sign-in options (no allow-list; the authenticator offers its resident credentials). */
export async function signInOptions(ctx: Ctx): Promise<Response> {
  await shield(ctx.env, `passkey:${ipKey(ctx.request)}`);
  const { rpID } = relyingParty(ctx.env);
  const options = await generateAuthenticationOptions({ rpID, userVerification: "preferred" });
  const challengeId = newId("wch_");
  await ctx.env.DB.prepare(
    "INSERT INTO webauthn_challenges (id, account_id, challenge, purpose, expires_at) VALUES (?, NULL, ?, 'login', ?)",
  )
    .bind(challengeId, options.challenge, Date.now() + CHALLENGE_TTL_MS)
    .run();
  return ok({ challengeId, options });
}

/**
 * POST /auth/passkey/verify: checks the assertion and starts a rotated session.
 *
 * Every refusal is the same 401, so the answer does not say whether a
 * credential exists. A non-zero sign count that does not grow is refused and
 * writes a `passkey.counter_regression` notice (a cloned authenticator).
 */
export async function signInVerify(ctx: Ctx): Promise<Response> {
  await shield(ctx.env, `passkeyv:${ipKey(ctx.request)}`);
  const body = await readJson(ctx.request, MAX_BODY);
  if (typeof body.challengeId !== "string" || body.challengeId.length > 64) {
    throw new ApiError(400, "bad_request", "challengeId is required");
  }
  const { id: credentialId } = requireCredentialJson(body.response);
  const { rpID, origin } = relyingParty(ctx.env);

  const challenge = await consumeChallenge(ctx.env, { id: body.challengeId }, "login");
  if (!challenge) throw new ApiError(401, "unauthorized");
  const stored = await ctx.env.DB.prepare(
    `SELECT c.id, c.account_id, c.public_key, c.sign_count, c.transports, c.name
     FROM webauthn_credentials c JOIN accounts a ON a.id = c.account_id
     WHERE c.id = ? AND a.deleted_at IS NULL AND a.merging_at IS NULL`,
  )
    .bind(credentialId)
    .first<{ id: string; account_id: string; public_key: string; sign_count: number; transports: string | null; name: string }>();
  if (!stored) throw new ApiError(401, "unauthorized");

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      // Counter 0 turns the library's own counter check off: the check below also writes the notice.
      credential: { id: stored.id, publicKey: fromBase64Url(stored.public_key), counter: 0, transports: parseTransports(stored.transports) as never },
      requireUserVerification: false,
    });
  } catch {
    throw new ApiError(401, "unauthorized");
  }
  if (!verification.verified) throw new ApiError(401, "unauthorized");

  const next = verification.authenticationInfo.newCounter;
  if ((next > 0 || stored.sign_count > 0) && next <= stored.sign_count) {
    await noticeStatement(ctx.env, stored.account_id, "passkey.counter_regression", { name: stored.name }).run();
    throw new ApiError(401, "unauthorized");
  }
  // Conditional on the counter still being the one we read: of two parallel replays of one assertion, only one wins.
  const advanced = await ctx.env.DB.prepare(
    "UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ? WHERE id = ? AND sign_count = ?",
  )
    .bind(next, Date.now(), stored.id, stored.sign_count)
    .run();
  if (advanced.meta.changes !== 1) throw new ApiError(401, "unauthorized");

  const session = await createSession(ctx, stored.account_id);
  const email = await ctx.env.DB.prepare(
    "SELECT email_norm FROM account_emails WHERE account_id = ? AND verified_at IS NOT NULL ORDER BY is_primary DESC, email_norm LIMIT 1",
  )
    .bind(stored.account_id)
    .first<{ email_norm: string }>();
  return okWithCookie(sessionCookie(session), { account: { id: stored.account_id, email: email?.email_norm ?? null, created: false } });
}
