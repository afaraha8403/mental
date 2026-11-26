import {
  type Ctx,
  clearedSessionCookie,
  createSession,
  okWithCookie,
  readSessionCookie,
  sessionCookie,
  shield,
} from "./auth";
import { isToken, newId, newToken, sha256Hex } from "./crypto";
import { ApiError, clientIp, ok, readJson } from "./http";
import { sendMail } from "./mail";

const LINK_TTL_MS = 15 * 60 * 1000;
const MAX_LINKS_PER_WINDOW = 5;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lowercases and trims an address. Returns null when it is not a plausible email. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null;
}

/** POST /auth/login: mails a single-use sign-in link. Same answer whether or not the account exists. */
export async function login(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const email = normalizeEmail(body.email);
  if (!email) throw new ApiError(400, "bad_request", "A valid email address is required");
  await shield(ctx.env, `login:${clientIp(ctx.request)}`);

  // Links expire exactly 15 minutes after creation, so unexpired rows are the
  // ones created inside the rate-limit window.
  const now = Date.now();
  const recent = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM login_links WHERE email_norm = ? AND purpose = 'login' AND expires_at > ?",
  )
    .bind(email, now)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= MAX_LINKS_PER_WINDOW) {
    throw new ApiError(429, "rate_limited", "Too many sign-in links requested. Try again later.");
  }

  const token = newToken("mtl_lnk_");
  await ctx.env.DB.prepare(
    "INSERT INTO login_links (token_hash, email_norm, purpose, expires_at) VALUES (?, ?, 'login', ?)",
  )
    .bind(await sha256Hex(token), email, now + LINK_TTL_MS)
    .run();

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
    console.error("login mail failed", error);
  }
  return ok();
}

/** POST /auth/verify: spends the link, creates the account when new, and starts a rotated session. */
export async function verify(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  if (typeof body.token !== "string") throw new ApiError(400, "bad_request", "token is required");
  if (!isToken(body.token, "mtl_lnk_")) throw new ApiError(401, "unauthorized");

  const now = Date.now();
  const spent = await ctx.env.DB.prepare(
    "UPDATE login_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email_norm",
  )
    .bind(now, await sha256Hex(body.token), now)
    .first<{ email_norm: string }>();
  if (!spent) throw new ApiError(401, "unauthorized");

  const { accountId, created } = await findOrCreateAccount(ctx.env, spent.email_norm, now);
  const session = await createSession(ctx, accountId);
  return okWithCookie(sessionCookie(session), {
    account: { id: accountId, email: spent.email_norm, created },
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
): Promise<{ accountId: string; created: boolean }> {
  const find = () =>
    env.DB.prepare("SELECT account_id FROM account_emails WHERE email_norm = ?")
      .bind(email)
      .first<{ account_id: string }>();
  const existing = await find();
  if (existing) return { accountId: existing.account_id, created: false };

  const accountId = newId("acc_");
  const statements = [
    env.DB.prepare("INSERT INTO accounts (id, created_at) VALUES (?, ?)").bind(accountId, now),
    env.DB.prepare(
      "INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, ?, 1)",
    ).bind(email, accountId, now),
  ];
  if (env.PRO_DEFAULT_GRANT === "1") {
    statements.push(
      env.DB.prepare(
        "INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at, ends_at) VALUES ('account', ?, 'pro', 'grant', ?, NULL)",
      ).bind(accountId, now),
    );
  }
  try {
    await env.DB.batch(statements);
    return { accountId, created: true };
  } catch (error) {
    // Two links for one new address verified at once: the batch is atomic, so
    // the loser rolled back and the winner's account is the one to use.
    const winner = await find();
    if (winner) return { accountId: winner.account_id, created: false };
    throw error;
  }
}
