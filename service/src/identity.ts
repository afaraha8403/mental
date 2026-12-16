import { type Ctx, createSession, okWithCookie, requireDevice, requireSession, sessionCookie, shield } from "./auth";
import { isToken, newId, newToken, sha256Hex } from "./crypto";
import { ApiError, ipKey, ipPrefix, clientIp, ok, readJson } from "./http";
import { normalizeEmail, rateKey } from "./login";
import { sendMail } from "./mail";
import { auditStatement } from "./teams";

/** Notice kinds an account can receive (Appendix F3). `detail_json` never holds a token. */
export type NoticeKind =
  | "device.approved_by_device"
  | "device.approved_in_browser"
  | "device.revoked_all"
  | "account.recovered"
  | "email.added"
  | "email.claim_attempt"
  | "pro.lapsed"
  | "device.cloned"
  | "passkey.added"
  | "passkey.removed"
  | "passkey.counter_regression"
  | "account.merge_requested"
  | "account.merged"
  | "github.linked";

/**
 * Notice kinds that mean a credential may be in the wrong hands. The dashboard
 * lists them first, and the hourly cleanup keeps them until they are read.
 */
export const SECURITY_NOTICE_KINDS: readonly NoticeKind[] = [
  "device.cloned",
  "account.recovered",
  "device.approved_by_device",
  "device.approved_in_browser",
  "passkey.counter_regression",
  "github.linked",
];
/** The kinds above as a SQL list. Fixed literals, never user input. */
export const SECURITY_KINDS_SQL = SECURITY_NOTICE_KINDS.map((k) => `'${k}'`).join(", ");

const LINK_TTL_MS = 15 * 60 * 1000;
const MAX_LINKS_PER_WINDOW = 5;
/** Addresses (verified or not) one account may hold. */
const MAX_EMAILS = 10;
const MAX_NOTICES_SHOWN = 50;
const MAX_ALSO = 50;
const HOUR_MS = 60 * 60 * 1000;

/** Failed recovery attempts allowed per network in the window. */
const MAX_RECOVER_FAILED_PER_NETWORK = 10;
/**
 * Failed recovery attempts across all callers in the window. A code carries
 * 190 bits, so guessing is hopeless; the cap only bounds database load.
 */
const MAX_RECOVER_FAILED_GLOBAL = 300;
const RECOVER_WINDOW_MS = 10 * 60 * 1000;

/** Escapes text for an HTML mail body. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A prepared `account_notices` insert, to run in the same batch as the change it records. `sessionHash` names the dashboard session that caused it, if a browser did. */
export function noticeStatement(
  env: Env,
  accountId: string,
  kind: NoticeKind,
  detail: Record<string, unknown> = {},
  sessionHash: string | null = null,
): D1PreparedStatement {
  return env.DB.prepare(
    "INSERT INTO account_notices (id, account_id, kind, detail_json, created_at, session_hash) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(newId("ntc_"), accountId, kind, JSON.stringify(detail), Date.now(), sessionHash);
}

/** Mails every verified address of an account. A delivery failure is logged by class only and never thrown. */
export async function mailVerifiedEmails(
  env: Env,
  accountId: string,
  mail: { subject: string; text: string; html: string },
): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT email_norm FROM account_emails WHERE account_id = ? AND verified_at IS NOT NULL ORDER BY email_norm",
  )
    .bind(accountId)
    .all<{ email_norm: string }>();
  const sent = await Promise.allSettled(results.map((r) => sendMail(env, { ...mail, to: r.email_norm })));
  for (const outcome of sent) {
    // A provider error message can echo the recipient address, so log the class only.
    if (outcome.status === "rejected") console.error("account mail failed", outcome.reason instanceof Error ? outcome.reason.name : typeof outcome.reason);
  }
}

async function primaryEmail(env: Env, accountId: string): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT email_norm FROM account_emails WHERE account_id = ? AND verified_at IS NOT NULL ORDER BY is_primary DESC, email_norm LIMIT 1",
  )
    .bind(accountId)
    .first<{ email_norm: string }>();
  return row?.email_norm ?? null;
}

/**
 * The `has_recovery_code` and `notices` fields of GET /v1/dash/me. Notices are the unread ones, newest
 * first. `by_this_session` tells the caller's own browser that it caused a notice; the stored hash is never sent.
 */
export async function identityMeFields(env: Env, accountId: string, sessionHash: string) {
  const [account, notices] = await env.DB.batch([
    env.DB.prepare("SELECT recovery_hash IS NOT NULL AS has FROM accounts WHERE id = ?").bind(accountId),
    env.DB.prepare(
      `SELECT id, kind, created_at, detail_json, session_hash FROM account_notices WHERE account_id = ? AND read_at IS NULL ORDER BY kind IN (${SECURITY_KINDS_SQL}) DESC, created_at DESC, id LIMIT ?`,
    ).bind(accountId, MAX_NOTICES_SHOWN),
  ]);
  return {
    has_recovery_code: (account.results[0] as { has: number } | undefined)?.has === 1,
    notices: (notices.results as { id: string; kind: string; created_at: number; detail_json: string; session_hash: string | null }[]).map((n) => ({
      id: n.id,
      kind: n.kind,
      at: n.created_at,
      detail: parseDetail(n.detail_json),
      by_this_session: n.session_hash !== null && n.session_hash === sessionHash,
    })),
  };
}

function parseDetail(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** POST /v1/dash/notices/:id/read: marks one notice read. Idempotent. A notice of another account is reported as not found. */
export async function markNoticeRead(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const row = await ctx.env.DB.prepare("SELECT 1 AS yes FROM account_notices WHERE id = ? AND account_id = ?")
    .bind(ctx.params.id, accountId)
    .first();
  if (!row) throw new ApiError(404, "not_found", "Notice not found");
  await ctx.env.DB.prepare("UPDATE account_notices SET read_at = COALESCE(read_at, ?) WHERE id = ? AND account_id = ?")
    .bind(Date.now(), ctx.params.id, accountId)
    .run();
  return ok();
}

/**
 * POST /v1/dash/account/emails: adds an unverified address and mails it a
 * verification link. The answer is the same 200 whatever the address's state
 * (new, already yours, held by another account), so the call is no oracle for
 * who has an account. An address another account has verified is never linked;
 * that account's owner gets a notice instead.
 */
export async function addEmail(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const email = normalizeEmail((await readJson(ctx.request)).email);
  if (!email) throw new ApiError(400, "bad_request", "A valid email address is required");
  await shield(ctx.env, `addemail:${accountId}`);

  const existing = await ctx.env.DB.prepare("SELECT account_id, verified_at FROM account_emails WHERE email_norm = ?")
    .bind(email)
    .first<{ account_id: string; verified_at: number | null }>();
  const now = Date.now();

  if (existing && existing.account_id !== accountId && existing.verified_at !== null) {
    // At most one unread notice per address per hour, so nobody can flood the owner's dashboard.
    await ctx.env.DB.prepare(
      `INSERT INTO account_notices (id, account_id, kind, detail_json, created_at)
       SELECT ?1, ?2, 'email.claim_attempt', ?3, ?4
       WHERE NOT EXISTS (SELECT 1 FROM account_notices WHERE account_id = ?2 AND kind = 'email.claim_attempt' AND read_at IS NULL AND detail_json = ?3 AND created_at > ?5)`,
    )
      .bind(newId("ntc_"), existing.account_id, JSON.stringify({ email }), now, now - HOUR_MS)
      .run();
    return ok();
  }
  if (existing && existing.account_id === accountId && existing.verified_at !== null) return ok();

  if (!existing || existing.account_id !== accountId) {
    const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM account_emails WHERE account_id = ?")
      .bind(accountId)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_EMAILS) {
      throw new ApiError(409, "conflict", `An account holds at most ${MAX_EMAILS} addresses`);
    }
    try {
      // An unverified row of another account is only a pending claim: the address is free to take.
      await ctx.env.DB.batch([
        ctx.env.DB.prepare("DELETE FROM account_emails WHERE email_norm = ? AND verified_at IS NULL").bind(email),
        ctx.env.DB.prepare("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, NULL, 0)").bind(
          email,
          accountId,
        ),
      ]);
    } catch (error) {
      // Another account verified the address between the read and the insert: same answer as above.
      if (String(error).includes("UNIQUE") || String(error).includes("constraint")) return ok();
      throw error;
    }
  }

  const token = newToken("mtl_lnk_");
  const created = await ctx.env.DB.prepare(
    `INSERT INTO login_links (token_hash, email_norm, purpose, expires_at, rate_key, account_id)
     SELECT ?1, ?2, 'verify_email', ?3, ?6, ?7
     WHERE (SELECT COUNT(*) FROM login_links WHERE rate_key = ?6 AND purpose = 'verify_email' AND expires_at > ?4) < ?5`,
  )
    .bind(await sha256Hex(token), email, now + LINK_TTL_MS, now, MAX_LINKS_PER_WINDOW, rateKey(email), accountId)
    .run();
  if (created.meta.changes !== 1) return ok();

  const requester = await primaryEmail(ctx.env, accountId);
  const who = requester ? `${requester.slice(0, 1)}***${requester.slice(requester.indexOf("@"))}` : "a Mental account";
  const link = `${ctx.url.origin}/auth/verify-email?token=${token}`;
  try {
    await sendMail(ctx.env, {
      to: email,
      subject: "Verify this address for Mental",
      text: `The Mental account ${who} asked to add this address.\n\nIf that was you, confirm it:\n\n${link}\n\nThe link works once and expires in 15 minutes. If you did not ask for it, ignore this email: nothing is linked until you confirm.`,
      html: `<p>The Mental account ${escapeHtml(who)} asked to add this address.</p><p>If that was you, confirm it:</p><p><a href="${link}">${link}</a></p><p>The link works once and expires in 15 minutes. If you did not ask for it, ignore this email: nothing is linked until you confirm.</p>`,
    });
  } catch (error) {
    console.error("verify-email mail failed", error instanceof Error ? error.name : typeof error);
  }
  return ok();
}

/**
 * POST /auth/verify-email: spends a verification link and marks its address
 * verified on the account the link was made for. Needs no session. A GET
 * never gets here, so a mail scanner's prefetch cannot verify an address.
 * When another account has since replaced the pending claim, the link fails
 * and nothing is verified: a link never verifies an address for an account
 * that did not ask for it.
 */
export async function verifyEmail(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  if (typeof body.token !== "string") throw new ApiError(400, "bad_request", "token is required");
  await shield(ctx.env, `verifyemail:${ipKey(ctx.request)}`);
  if (!isToken(body.token, "mtl_lnk_")) throw new ApiError(401, "unauthorized");

  const now = Date.now();
  const spent = await ctx.env.DB.prepare(
    "UPDATE login_links SET used_at = ? WHERE token_hash = ? AND purpose = 'verify_email' AND used_at IS NULL AND expires_at > ? RETURNING email_norm, account_id",
  )
    .bind(now, await sha256Hex(body.token), now)
    .first<{ email_norm: string; account_id: string | null }>();
  if (!spent) throw new ApiError(401, "unauthorized");

  const row = await ctx.env.DB.prepare(
    "UPDATE account_emails SET verified_at = ? WHERE email_norm = ? AND account_id = ? AND verified_at IS NULL RETURNING account_id",
  )
    .bind(now, spent.email_norm, spent.account_id)
    .first<{ account_id: string }>();
  // The pending row is gone, or now belongs to another account (removed, replaced, or taken by an account that signed in with this address).
  if (!row) throw new ApiError(401, "unauthorized");
  await noticeStatement(ctx.env, row.account_id, "email.added", { email: spent.email_norm }).run();
  return ok({ email: spent.email_norm });
}

/** POST /v1/dash/account/emails/primary: makes a verified address of the account primary. */
export async function setPrimaryEmail(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const email = normalizeEmail((await readJson(ctx.request)).email);
  if (!email) throw new ApiError(400, "bad_request", "A valid email address is required");
  const row = await ctx.env.DB.prepare("SELECT verified_at FROM account_emails WHERE email_norm = ? AND account_id = ?")
    .bind(email, accountId)
    .first<{ verified_at: number | null }>();
  if (!row) throw new ApiError(404, "not_found", "Address not found");
  if (row.verified_at === null) throw new ApiError(409, "conflict", "Verify this address first");
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE account_emails SET is_primary = 0 WHERE account_id = ? AND email_norm != ?").bind(accountId, email),
    ctx.env.DB.prepare("UPDATE account_emails SET is_primary = 1 WHERE account_id = ? AND email_norm = ?").bind(accountId, email),
  ]);
  return ok();
}

/**
 * DELETE /v1/dash/account/emails?email=: removes an address. The last verified
 * address cannot go (409 `last_email`): it would leave the account with no
 * way to sign in by mail. Removing the primary promotes another verified address.
 */
export async function deleteEmail(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const email = normalizeEmail(ctx.url.searchParams.get("email"));
  if (!email) throw new ApiError(400, "bad_request", "A valid email address is required");
  const row = await ctx.env.DB.prepare("SELECT 1 AS yes FROM account_emails WHERE email_norm = ? AND account_id = ?")
    .bind(email, accountId)
    .first();
  if (!row) throw new ApiError(404, "not_found", "Address not found");
  // The guard rides in the DELETE, so two parallel removals cannot both pass it.
  const [removed] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `DELETE FROM account_emails WHERE email_norm = ?1 AND account_id = ?2
         AND (verified_at IS NULL OR EXISTS (SELECT 1 FROM account_emails o WHERE o.account_id = ?2 AND o.verified_at IS NOT NULL AND o.email_norm != ?1))`,
    ).bind(email, accountId),
    ctx.env.DB.prepare(
      `UPDATE account_emails SET is_primary = 1
       WHERE email_norm = (SELECT email_norm FROM account_emails WHERE account_id = ?1 AND verified_at IS NOT NULL ORDER BY email_norm LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM account_emails WHERE account_id = ?1 AND is_primary = 1)`,
    ).bind(accountId),
  ]);
  if (removed.meta.changes !== 1) throw new ApiError(409, "last_email", "An account needs at least one verified address");
  return ok();
}

/** POST /v1/dash/account/recovery-code: replaces the recovery code and returns the new one once. The old one stops working. */
export async function regenerateRecoveryCode(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shield(ctx.env, `recgen:${accountId}`);
  const code = newToken("mtl_rec_");
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE accounts SET recovery_hash = ? WHERE id = ?").bind(await sha256Hex(code), accountId),
    auditStatement(ctx.env, { actor: accountId, action: "account.recovery_regenerate", target: `account:${accountId}`, teamId: null }),
  ]);
  return ok({ recovery_code: code });
}

/** Throws 429 when this network has used its budget of failed recovery attempts; warns above the service-wide level. */
async function checkRecoverBudget(env: Env, scope: string, now: number): Promise<void> {
  const counts = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM failed_lookups WHERE scope = ?1 AND at > ?2) AS network, (SELECT COUNT(*) FROM failed_lookups WHERE scope = 'rec:global' AND at > ?2) AS total",
  )
    .bind(scope, now - RECOVER_WINDOW_MS)
    .first<{ network: number; total: number }>();
  if ((counts?.network ?? 0) >= MAX_RECOVER_FAILED_PER_NETWORK) {
    throw new ApiError(429, "rate_limited", "Too many recovery attempts. Try again later.");
  }
  // A global block would let one attacker stop every recovery, and a 190-bit
  // code cannot be guessed, so the service-wide count only raises a warning.
  if ((counts?.total ?? 0) >= MAX_RECOVER_FAILED_GLOBAL) {
    console.warn("recovery failures above the global warning level", counts?.total);
  }
}

/**
 * POST /auth/recover: signs in with a recovery code. The code is consumed in
 * the same statement that checks it, and a new one is returned, so the
 * account always holds exactly one. Every verified address is mailed, the
 * audit log records it and the dashboard shows a notice.
 */
export async function recover(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  if (typeof body.code !== "string") throw new ApiError(400, "bad_request", "code is required");
  await shield(ctx.env, `recover:${ipKey(ctx.request)}`);
  const now = Date.now();
  const scope = `rec:${ipKey(ctx.request)}`;
  await checkRecoverBudget(ctx.env, scope, now);

  const fail = async (): Promise<never> => {
    await ctx.env.DB.batch(
      [scope, "rec:global"].map((s) => ctx.env.DB.prepare("INSERT INTO failed_lookups (scope, at) VALUES (?, ?)").bind(s, now)),
    );
    throw new ApiError(401, "unauthorized");
  };
  const code = body.code.trim();
  if (!isToken(code, "mtl_rec_")) return fail();

  const next = newToken("mtl_rec_");
  const row = await ctx.env.DB.prepare(
    "UPDATE accounts SET recovery_hash = ? WHERE recovery_hash = ? AND deleted_at IS NULL AND merging_at IS NULL RETURNING id",
  )
    .bind(await sha256Hex(next), await sha256Hex(code))
    .first<{ id: string }>();
  if (!row) return fail();

  const session = await createSession(ctx, row.id);
  const network = ipPrefix(clientIp(ctx.request));
  const country = typeof ctx.request.cf?.country === "string" ? ctx.request.cf.country : null;
  await ctx.env.DB.batch([
    auditStatement(ctx.env, { actor: row.id, action: "account.recover", target: `account:${row.id}`, teamId: null }),
    noticeStatement(ctx.env, row.id, "account.recovered", { network, country }),
  ]);
  const when = new Date(now).toISOString();
  await mailVerifiedEmails(ctx.env, row.id, {
    subject: "Your Mental account was signed in with the recovery code",
    text: `Someone signed in to your Mental account with your recovery code at ${when} (network ${network}${country ? `, ${country}` : ""}).\n\nA new recovery code was issued, and the old one no longer works. If this was not you, sign in, sign out every browser, review your devices and passkeys and revoke any you do not know, and make a new recovery code in the dashboard.`,
    html: `<p>Someone signed in to your Mental account with your recovery code at ${when} (network ${escapeHtml(network)}${country ? `, ${escapeHtml(country)}` : ""}).</p><p>A new recovery code was issued, and the old one no longer works. If this was not you, sign in, sign out every browser, review your devices and passkeys and revoke any you do not know, and make a new recovery code in the dashboard.</p>`,
  });
  return okWithCookie(sessionCookie(session), {
    account: { id: row.id, email: await primaryEmail(ctx.env, row.id), created: false },
    recovery_code: next,
  });
}

/**
 * Revokes the listed devices of one account and expires any device code they
 * approved but whose token was not issued yet, so a revoked device cannot
 * still mint a child. Returns the ids that were live and are now revoked.
 */
export async function revokeDevices(env: Env, accountId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const marks = ids.map(() => "?").join(", ");
  const live = await env.DB.prepare(
    `SELECT id FROM devices WHERE account_id = ? AND revoked_at IS NULL AND id IN (${marks})`,
  )
    .bind(accountId, ...ids)
    .all<{ id: string }>();
  await env.DB.batch([
    env.DB.prepare(`UPDATE devices SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL AND id IN (${marks})`).bind(
      Date.now(),
      accountId,
      ...ids,
    ),
    env.DB.prepare(`UPDATE device_codes SET status = 'expired' WHERE status = 'approved' AND approver_device_id IN (${marks})`).bind(...ids),
  ]);
  return live.results.map((r) => r.id);
}

/** Lists the live devices among `ids` that belong to the account; used to validate a revoke's `also` list. */
export async function liveDevicesAmong(env: Env, accountId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { results } = await env.DB.prepare(
    `SELECT id FROM devices WHERE account_id = ? AND revoked_at IS NULL AND id IN (${ids.map(() => "?").join(", ")})`,
  )
    .bind(accountId, ...ids)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

/**
 * Parses the body of a device revoke: empty, or a JSON object whose optional
 * `also` is an array of at most 50 device ids. Returns the distinct ids.
 */
export function parseAlso(text: string): string[] {
  if (text.trim() === "") return [];
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, "bad_request", "Body must be JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError(400, "bad_request", "Body must be a JSON object");
  }
  const also = (body as Record<string, unknown>).also ?? [];
  if (!Array.isArray(also) || also.length > MAX_ALSO || also.some((id) => typeof id !== "string" || id.length === 0 || id.length > 64)) {
    throw new ApiError(400, "bad_request", `also must be an array of at most ${MAX_ALSO} device ids`);
  }
  return [...new Set(also as string[])];
}

async function revokeAll(env: Env, accountId: string, via: "dashboard" | "device", deviceId?: string): Promise<number> {
  const now = Date.now();
  const [revoked] = await env.DB.batch([
    env.DB.prepare("UPDATE devices SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL").bind(now, accountId),
    // Approved codes whose token was not issued yet would otherwise mint a fresh device after the revoke.
    env.DB.prepare("UPDATE device_codes SET status = 'expired' WHERE account_id = ? AND status = 'approved'").bind(accountId),
  ]);
  const count = revoked.meta.changes;
  await noticeStatement(env, accountId, "device.revoked_all", { count, via, ...(deviceId ? { device_id: deviceId } : {}) }).run();
  return count;
}

/** POST /v1/dash/devices/revoke-all: revokes every device of the account. Browser sessions are not touched. */
export async function dashRevokeAllDevices(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  return ok({ revoked: await revokeAll(ctx.env, accountId, "dashboard") });
}

/** POST /v1/devices/revoke-all (Bearer): revokes every device of the account, the caller included (`mental logout --all`). */
export async function deviceRevokeAll(ctx: Ctx): Promise<Response> {
  const device = await requireDevice(ctx);
  return ok({ revoked: await revokeAll(ctx.env, device.accountId, "device", device.deviceId) });
}

/** The steps every "if this wasn't you" mail ends with. */
const IF_NOT_YOU =
  "If this was not you, open the dashboard now: revoke the device or passkey you do not know, sign out every browser, and make a new recovery code.";

/**
 * Records a new device: a dashboard notice and a mail to every verified
 * address. `approver` is the device that vouched for it, or null when the
 * person approved it in a browser session, whose hash is `sessionHash`. The mail never carries a token.
 */
export async function announceNewDevice(
  env: Env,
  accountId: string,
  approver: { deviceId: string; name: string } | null,
  requested: { name: string; platform: string | null },
  where: { network: string | null; country: string | null } = { network: null, country: null },
  sessionHash: string | null = null,
): Promise<void> {
  const when = new Date().toISOString();
  const platform = requested.platform ? ` (${requested.platform})` : "";
  const via = approver
    ? `Your device "${approver.name}" approved a new device, "${requested.name}"${platform}`
    : `A browser signed in to your account approved a new device, "${requested.name}"${platform}`;
  const from = !approver && where.network ? ` The browser was on network ${where.network}${where.country ? ` (${where.country})` : ""}.` : "";
  await noticeStatement(
    env,
    accountId,
    approver ? "device.approved_by_device" : "device.approved_in_browser",
    approver
      ? {
          device_name: requested.name,
          platform: requested.platform,
          approved_by_device_id: approver.deviceId,
          approved_by_name: approver.name,
        }
      : { device_name: requested.name, platform: requested.platform, network: where.network, country: where.country },
    approver ? null : sessionHash,
  ).run();
  await mailVerifiedEmails(env, accountId, {
    subject: "A new device was approved for your Mental account",
    text: `${via}, at ${when}.${from}\n\n${approver ? "If this was you, no action is needed. " : ""}${IF_NOT_YOU}`,
    html: `<p>${escapeHtml(via)}, at ${when}.${escapeHtml(from)}</p><p>${approver ? "If this was you, no action is needed. " : ""}${escapeHtml(IF_NOT_YOU)}</p>`,
  });
}

/** Mails every verified address that a passkey was added. The mail never carries a credential. */
export async function announcePasskeyAdded(env: Env, accountId: string, name: string): Promise<void> {
  const when = new Date().toISOString();
  const line = `A passkey named "${name}" was added to your Mental account at ${when}. A passkey signs in to your account without an email.`;
  await mailVerifiedEmails(env, accountId, {
    subject: "A passkey was added to your Mental account",
    text: `${line}\n\nIf this was you, no action is needed. ${IF_NOT_YOU}`,
    html: `<p>${escapeHtml(line)}</p><p>If this was you, no action is needed. ${escapeHtml(IF_NOT_YOU)}</p>`,
  });
}
