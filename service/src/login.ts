import {
  type Ctx,
  clearedSessionCookie,
  createSession,
  okWithCookie,
  optionalSession,
  readSessionCookie,
  sessionCookie,
  shield,
} from "./auth";
import { isToken, newId, newToken, sha256Hex } from "./crypto";
import { ApiError, ipKey, ok, readJson } from "./http";
import { sendMail } from "./mail";

const LINK_TTL_MS = 15 * 60 * 1000;
const MAX_LINKS_PER_WINDOW = 5;
// Rejects whitespace, control characters and the characters that let one string
// name several recipients or smuggle markup (, ; < > " ' \) into a header or mail.
const EMAIL_PATTERN = /^[^\s@,;<>"'\\\u0000-\u001f\u007f]+@[^\s@,;<>"'\\\u0000-\u001f\u007f]+\.[^\s@,;<>"'\\\u0000-\u001f\u007f]+$/;
const MAX_LOCAL_PART = 64;

/** Lowercases and trims an address. Returns null when it is not a plausible email. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return null;
  return email.indexOf("@") <= MAX_LOCAL_PART ? email : null;
}

/**
 * Key for the per-address mail limit: the address without a `+tag` in the
 * local part. Only the limit uses it; the account identity stays the full address.
 */
export function rateKey(email: string): string {
  const at = email.indexOf("@");
  const plus = email.indexOf("+");
  return plus > 0 && plus < at ? email.slice(0, plus) + email.slice(at) : email;
}

/** POST /auth/login: mails a single-use sign-in link. Same answer whether or not the account exists. */
export async function login(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const email = normalizeEmail(body.email);
  if (!email) throw new ApiError(400, "bad_request", "A valid email address is required");
  await shield(ctx.env, `login:${ipKey(ctx.request)}`);

  // Links expire exactly 15 minutes after creation, so unexpired rows are the
  // ones created inside the rate-limit window. Counting and inserting in one
  // statement keeps parallel requests from slipping past the cap. Past the cap
  // the answer stays 200 and nothing is sent: a 429 would let anyone lock the
  // owner out of their own sign-in, and mailing on every call would let anyone
  // flood the owner's inbox.
  const now = Date.now();
  const token = newToken("mtl_lnk_");
  const created = await ctx.env.DB.prepare(
    `INSERT INTO login_links (token_hash, email_norm, purpose, expires_at, rate_key)
     SELECT ?1, ?2, 'login', ?3, ?6
     WHERE (SELECT COUNT(*) FROM login_links WHERE rate_key = ?6 AND purpose = 'login' AND expires_at > ?4) < ?5`,
  )
    .bind(await sha256Hex(token), email, now + LINK_TTL_MS, now, MAX_LINKS_PER_WINDOW, rateKey(email))
    .run();
  if (created.meta.changes !== 1) return ok();

  const link = `${ctx.url.origin}/auth/verify?token=${token}`;
  try {
    await sendMail(ctx.env, {
      to: email,
      subject: "Your Mental sign-in link",
      text: `Sign in to Mental:\n\n${link}\n\nThe link works once and expires in 15 minutes. If you did not ask for it, ignore this email.`,
      html: `<p>Sign in to Mental:</p><p><a href="${link}">${link}</a></p><p>The link works once and expires in 15 minutes. If you did not ask for it, ignore this email.</p>`,
    });
  } catch (error) {
    // A delivery failure must not change the answer: it would reveal nothing
    // about the address, but the caller cannot act on it either.
    // Log only the error class: a provider error message can echo the recipient address.
    console.error("login mail failed", error instanceof Error ? error.name : typeof error);
  }
  return ok();
}

/** Masks an address for display: first character, `***`, then the domain. */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/**
 * GET /auth/link-info?token=: tells the verify page which address a link
 * signs in as, so a person who was sent an attacker's link can see that it is
 * not their account. Does not use the link up. Answers 401 for anything that
 * `verify` would refuse.
 */
export async function linkInfo(ctx: Ctx): Promise<Response> {
  await shield(ctx.env, `linkinfo:${ipKey(ctx.request)}`);
  const token = ctx.url.searchParams.get("token");
  if (!isToken(token, "mtl_lnk_")) throw new ApiError(401, "unauthorized");
  const row = await ctx.env.DB.prepare(
    "SELECT email_norm FROM login_links WHERE token_hash = ? AND purpose IN ('login', 'invite') AND used_at IS NULL AND expires_at > ?",
  )
    .bind(await sha256Hex(token), Date.now())
    .first<{ email_norm: string }>();
  if (!row) throw new ApiError(401, "unauthorized");
  // Computed here so the page never compares masked strings. Null without a valid session.
  const viewer = await optionalSession(ctx);
  let sameAccount: boolean | null = null;
  if (viewer) {
    const mine = await ctx.env.DB.prepare(
      "SELECT 1 AS yes FROM account_emails WHERE account_id = ? AND email_norm = ? AND verified_at IS NOT NULL",
    )
      .bind(viewer.accountId, row.email_norm)
      .first();
    sameAccount = mine !== null;
  }
  return ok({ email_masked: maskEmail(row.email_norm), same_account: sameAccount });
}

/** POST /auth/verify: spends the link, creates the account when new, and starts a rotated session. */
export async function verify(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  if (typeof body.token !== "string") throw new ApiError(400, "bad_request", "token is required");
  if (!isToken(body.token, "mtl_lnk_")) throw new ApiError(401, "unauthorized");

  const now = Date.now();
  const spent = await ctx.env.DB.prepare(
    "UPDATE login_links SET used_at = ? WHERE token_hash = ? AND purpose IN ('login', 'invite') AND used_at IS NULL AND expires_at > ? RETURNING email_norm",
  )
    .bind(now, await sha256Hex(body.token), now)
    .first<{ email_norm: string }>();
  if (!spent) throw new ApiError(401, "unauthorized");

  const { accountId, created, recoveryCode } = await findOrCreateAccount(ctx.env, spent.email_norm, now);
  const session = await createSession(ctx, accountId);
  return okWithCookie(sessionCookie(session), {
    account: { id: accountId, email: spent.email_norm, created },
    // Shown exactly once: only the hash is stored, and only account creation returns it.
    ...(recoveryCode ? { recovery_code: recoveryCode } : {}),
  });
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

async function findOrCreateAccount(
  env: Env,
  email: string,
  now: number,
): Promise<{ accountId: string; created: boolean; recoveryCode?: string }> {
  // Only a verified row proves who holds the address. An unverified row is another
  // account's pending claim and must never sign this person in to that account.
  const find = () =>
    env.DB.prepare("SELECT account_id FROM account_emails WHERE email_norm = ? AND verified_at IS NOT NULL")
      .bind(email)
      .first<{ account_id: string }>();
  const existing = await find();
  if (existing) return { accountId: existing.account_id, created: false };

  const accountId = newId("acc_");
  const recoveryCode = newToken("mtl_rec_");
  const statements = [
    // The link just proved control of the address, so a pending claim on it by another account is dropped.
    env.DB.prepare("DELETE FROM account_emails WHERE email_norm = ? AND verified_at IS NULL").bind(email),
    env.DB.prepare("INSERT INTO accounts (id, created_at, recovery_hash) VALUES (?, ?, ?)").bind(
      accountId,
      now,
      await sha256Hex(recoveryCode),
    ),
    env.DB.prepare(
      "INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, ?, 1)",
    ).bind(email, accountId, now),
  ];
  try {
    await env.DB.batch(statements);
    return { accountId, created: true, recoveryCode };
  } catch (error) {
    // Two links for one new address verified at once: the batch is atomic, so
    // the loser rolled back and the winner's account is the one to use.
    const winner = await find();
    if (winner) return { accountId: winner.account_id, created: false };
    throw error;
  }
}
