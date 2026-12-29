import { type Ctx, requireDevice, requireSession } from "./auth";
import { newId } from "./crypto";
import { ApiError, ok } from "./http";
import { sendMail } from "./mail";
import { appOrigin, formatMailTime, renderMailHtml } from "./mail-html";

/** Notice kinds an account can receive (Appendix F3). `detail_json` never holds a token. */
export type NoticeKind =
  | "device.approved_by_device"
  | "device.approved_in_browser"
  | "device.revoked_all"
  | "pro.lapsed"
  | "device.cloned"
  | "team.on"
  | "team.removed";

/**
 * Notice kinds that mean a credential may be in the wrong hands. The dashboard
 * lists them first, and the hourly cleanup keeps them until they are read.
 */
export const SECURITY_NOTICE_KINDS: readonly NoticeKind[] = [
  "device.cloned",
  "device.approved_by_device",
  "device.approved_in_browser",
];
/** The kinds above as a SQL list. Fixed literals, never user input. */
export const SECURITY_KINDS_SQL = SECURITY_NOTICE_KINDS.map((k) => `'${k}'`).join(", ");

const MAX_NOTICES_SHOWN = 50;
const MAX_ALSO = 50;

/** A prepared `account_notices` insert, to run in the same batch as the change it records. `sessionHash` names the dashboard session that caused it, if a browser did. `only`: a condition in SQL, without which nothing is written. */
export function noticeStatement(
  env: Env,
  accountId: string,
  kind: NoticeKind,
  detail: Record<string, unknown> = {},
  sessionHash: string | null = null,
  only: { sql: string; values: unknown[] } = { sql: "1", values: [] },
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO account_notices (id, account_id, kind, detail_json, created_at, session_hash) SELECT ?, ?, ?, ?, ?, ? WHERE ${only.sql}`,
  ).bind(newId("ntc_"), accountId, kind, JSON.stringify(detail), Date.now(), sessionHash, ...only.values);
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

/**
 * The unread notices of an account for GET /v1/dash/me: security kinds first, then newest first. `by_this_session` tells the caller's own browser that it caused a notice; the stored hash is never sent.
 */
export async function unreadNotices(env: Env, accountId: string, sessionHash: string) {
  const { results } = await env.DB.prepare(
    `SELECT id, kind, created_at, detail_json, session_hash FROM account_notices WHERE account_id = ? AND read_at IS NULL ORDER BY kind IN (${SECURITY_KINDS_SQL}) DESC, created_at DESC, id LIMIT ?`,
  )
    .bind(accountId, MAX_NOTICES_SHOWN)
    .all<{ id: string; kind: string; created_at: number; detail_json: string; session_hash: string | null }>();
  return results.map((n) => ({
    id: n.id,
    kind: n.kind,
    at: n.created_at,
    detail: parseDetail(n.detail_json),
    by_this_session: n.session_hash !== null && n.session_hash === sessionHash,
  }));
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
  "If this was not you, open the dashboard now: revoke the device you do not know and sign out every browser. Then check your GitHub account, because it signs in to Mental.";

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
  const dash = `${appOrigin(env)}/devices`;
  await mailVerifiedEmails(env, accountId, {
    subject: "A new device was approved for your Mental account",
    text: `${via}, at ${when}.${from}\n\n${approver ? "If this was you, no action is needed. " : ""}${IF_NOT_YOU}\n\n${dash}`,
    html: renderMailHtml({
      preheader: `A new device, ${requested.name}, was approved for your Mental account.`,
      heading: "New device approved",
      icon: "💻",
      paragraphs: [
        `${via}.`,
        approver ? `If this was you, no action is needed. ${IF_NOT_YOU}` : IF_NOT_YOU,
      ],
      facts: [
        { label: "Device", value: requested.name },
        { label: "Platform", value: requested.platform ?? "" },
        { label: "When", value: formatMailTime(when) },
        { label: "Approved by", value: approver ? approver.name : "a signed-in browser" },
        { label: "Network", value: !approver && where.network ? where.network : "" },
        { label: "Country", value: !approver && where.country ? where.country : "" },
      ],
      action: { label: "Open devices", href: dash },
      note: "Check your GitHub account as well, because it signs in to Mental.",
    }),
  });
}

