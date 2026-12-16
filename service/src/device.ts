import { type Ctx, requireDevice, requireSession, shield } from "./auth";
import { accountPro } from "./entitlements";
import { isToken, newId, newToken, newUserCode, normalizeUserCode, sha256Hex } from "./crypto";
import { announceNewDevice, revokeDevices } from "./identity";
import { ApiError, clientIp, ipKey, ipKey48, ipPrefix, ok, readJson, requireString } from "./http";

const CODE_TTL_MS = 10 * 60 * 1000;
const POLL_INTERVAL_S = 5;

/** POST /v1/device/code: starts an RFC 8628 grant. Never returns `verification_uri_complete`. */
export async function issueCode(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const name = requireString(body.name, "name", 64);
  const platform =
    body.platform === undefined || body.platform === null
      ? null
      : requireString(body.platform, "platform", 64);
  await shield(ctx.env, `code:${ipKey(ctx.request)}`);
  return ok(await allocateCode(ctx, name, platform, null));
}

/**
 * Inserts a pending device code and returns the response fields of
 * `/v1/device/code`. `joinTicketId` ties the code to an invite ticket, so only
 * that ticket's account can approve it.
 */
export async function allocateCode(
  ctx: Ctx,
  name: string,
  platform: string | null,
  joinTicketId: string | null,
): Promise<Record<string, unknown>> {
  const ip = clientIp(ctx.request);
  const deviceCode = newToken("mtl_dvc_");
  const hash = await sha256Hex(deviceCode);
  const now = Date.now();
  const country = typeof ctx.request.cf?.country === "string" ? ctx.request.cf.country : null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const userCode = newUserCode();
    try {
      await ctx.env.DB.prepare(
        "INSERT INTO device_codes (device_code_hash, user_code, status, requested_name, requested_platform, ip_prefix, country, expires_at, join_ticket_id) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?)",
      )
        .bind(hash, userCode, name, platform, ipPrefix(ip), country, now + CODE_TTL_MS, joinTicketId)
        .run();
      return {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: `${ctx.url.origin}/device`,
        expires_in: CODE_TTL_MS / 1000,
        interval: POLL_INTERVAL_S,
      };
    } catch (error) {
      if (!String(error).includes("UNIQUE")) throw error; // retry only a user_code collision
    }
  }
  throw new ApiError(429, "rate_limited", "Could not allocate a code. Try again.");
}

/** POST /v1/device/token: polls the grant; hands out the device token exactly once. */
export async function pollToken(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  if (typeof body.device_code !== "string") {
    throw new ApiError(400, "bad_request", "device_code is required");
  }
  const expired = new ApiError(400, "expired_token", "The device code expired or was already used");
  if (!isToken(body.device_code, "mtl_dvc_")) throw expired;

  const hash = await sha256Hex(body.device_code);
  const now = Date.now();
  const row = await ctx.env.DB.prepare(
    "SELECT status, account_id, requested_name, requested_platform, expires_at, last_polled_at FROM device_codes WHERE device_code_hash = ?",
  )
    .bind(hash)
    .first<{
      status: string;
      account_id: string | null;
      requested_name: string | null;
      requested_platform: string | null;
      expires_at: number;
      last_polled_at: number | null;
    }>();
  if (!row || row.status === "used" || row.status === "expired" || row.expires_at <= now) {
    throw expired;
  }
  if (row.status === "denied") throw new ApiError(400, "access_denied", "The request was denied");

  if (row.status === "pending") {
    await ctx.env.DB.prepare("UPDATE device_codes SET last_polled_at = ? WHERE device_code_hash = ?")
      .bind(now, hash)
      .run();
    if (row.last_polled_at !== null && now - row.last_polled_at < POLL_INTERVAL_S * 1000) {
      throw new ApiError(400, "slow_down", "Polling too fast. Wait longer between requests.");
    }
    throw new ApiError(400, "authorization_pending", "Waiting for approval");
  }

  // Approved: the status flip is the single-use gate, so a parallel poll gets nothing.
  const claimed = await ctx.env.DB.prepare(
    // A locked account (being merged away or deleted) gets no new device from a code approved before the lock.
    `UPDATE device_codes SET status = 'used' WHERE device_code_hash = ?1 AND status = 'approved'
       AND EXISTS (SELECT 1 FROM accounts a WHERE a.id = device_codes.account_id AND a.deleted_at IS NULL AND a.merging_at IS NULL)
     RETURNING account_id, join_ticket_id, approver_device_id`,
  )
    .bind(hash)
    .first<{ account_id: string; join_ticket_id: string | null; approver_device_id: string | null }>();
  if (!claimed) throw expired;

  const token = newToken("mtl_dev_");
  const deviceId = newId("dev_");
  const insertDevice = ctx.env.DB.prepare(
    "INSERT INTO devices (id, account_id, name, platform, token_hash, created_at, approved_by_device_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    deviceId,
    claimed.account_id,
    row.requested_name ?? "Unnamed device",
    row.requested_platform,
    await sha256Hex(token),
    now,
    claimed.approver_device_id,
  );
  // A join ticket is spent the moment its device grant issues a token (Appendix C addendum 4).
  await ctx.env.DB.batch(
    claimed.join_ticket_id
      ? [
          insertDevice,
          ctx.env.DB.prepare("UPDATE join_tickets SET used_at = COALESCE(used_at, ?) WHERE id = ?").bind(now, claimed.join_ticket_id),
        ]
      : [insertDevice],
  );
  return ok({ token, device_id: deviceId, account_id: claimed.account_id });
}

function userCodeFrom(input: unknown): string {
  const code = normalizeUserCode(input);
  if (!code) throw new ApiError(400, "bad_request", "user_code is not a valid code");
  return code;
}

/** Failed user-code lookups allowed per network (IPv4 address or IPv6 /64) in the window. */
const MAX_FAILED_PER_NETWORK = 10;
/** Failed lookups allowed per IPv6 /48 in the window, so one subscriber cannot spread guesses over many /64s. */
const MAX_FAILED_PER_PREFIX48 = 50;
/**
 * Failures across all callers in the window above which a warning is logged.
 * Never a block: a global cap would let one attacker lock every person out of
 * approving a device.
 */
const WARN_FAILED_GLOBAL = 2000;
const FAILED_WINDOW_MS = 10 * 60 * 1000;

/**
 * Looks up a live request for the approval page. Guessing a user code is the
 * only way to hijack a pairing, and accounts are free, so failures are limited
 * by network (and IPv6 /48) rather than by account.
 *
 * @throws 404 when unknown or expired, 429 when the failure budget is spent.
 */
async function pendingRequest(ctx: Ctx, userCode: string, viewerAccountId: string) {
  const now = Date.now();
  const scope = `net:${ipKey(ctx.request)}`;
  const prefix = ipKey48(ctx.request);
  const scope48 = prefix ? `net48:${prefix}` : null;
  const counts = await ctx.env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM failed_lookups WHERE scope = ?1 AND at > ?3) AS network, (SELECT COUNT(*) FROM failed_lookups WHERE scope = ?2 AND at > ?3) AS prefix",
  )
    .bind(scope, scope48, now - FAILED_WINDOW_MS)
    .first<{ network: number; prefix: number }>();
  if ((counts?.network ?? 0) >= MAX_FAILED_PER_NETWORK || (counts?.prefix ?? 0) >= MAX_FAILED_PER_PREFIX48) {
    throw new ApiError(429, "rate_limited", "Too many unknown codes. Try again later.");
  }
  const row = await ctx.env.DB.prepare(
    `SELECT d.requested_name AS name, d.requested_platform AS platform, d.ip_prefix, d.country, d.expires_at, d.status,
            t.account_id AS ticket_account, p.id AS project_id, p.name AS project_name
     FROM device_codes d
     LEFT JOIN join_tickets t ON t.id = d.join_ticket_id
     LEFT JOIN projects p ON p.id = t.project_id
     WHERE d.user_code = ? AND d.expires_at > ?`,
  )
    .bind(userCode, now)
    .first<{
      name: string;
      platform: string | null;
      ip_prefix: string | null;
      country: string | null;
      expires_at: number;
      status: string;
      ticket_account: string | null;
      project_id: string | null;
      project_name: string | null;
    }>();
  if (!row) {
    const inserts = [scope, ...(scope48 ? [scope48] : [])].map((s) =>
      ctx.env.DB.prepare("INSERT INTO failed_lookups (scope, at) VALUES (?, ?)").bind(s, now),
    );
    await ctx.env.DB.batch(inserts);
    await warnOnFailureSpike(ctx.env, now);
    throw new ApiError(404, "not_found", "Unknown or expired code");
  }
  // A code started by `mental join` belongs to the ticket's account. Nobody
  // else may see, approve or deny it.
  if (row.ticket_account && row.ticket_account !== viewerAccountId) {
    throw new ApiError(403, "forbidden", "This request belongs to another account");
  }
  return row;
}

/** Logs (never blocks) when failures across every network in the window pass the warning level. */
async function warnOnFailureSpike(env: Env, now: number): Promise<void> {
  try {
    // One row per failure carries the `net:` scope, so this counts each failure once.
    const total = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM failed_lookups WHERE scope >= 'net:' AND scope < 'net;' AND at > ?",
    )
      .bind(now - FAILED_WINDOW_MS)
      .first<{ n: number }>();
    if ((total?.n ?? 0) > WARN_FAILED_GLOBAL) {
      console.warn(`device user-code guessing: ${total?.n} failed lookups in 10 minutes`);
    }
  } catch (error) {
    console.error("failed-lookup spike check failed", error);
  }
}

/** GET /v1/dash/device: describes a device request so the person can confirm it. */
export async function dashDevice(ctx: Ctx): Promise<Response> {
  const session = await requireSession(ctx);
  await shield(ctx.env, `uc:${session.accountId}`);
  const code = userCodeFrom(ctx.url.searchParams.get("user_code"));
  const row = await pendingRequest(ctx, code, session.accountId);
  // The country of this browser, so the page can flag a request that came from
  // somewhere else. Null when Cloudflare did not report one.
  const viewerCountry = typeof ctx.request.cf?.country === "string" ? ctx.request.cf.country : null;
  const { ticket_account, project_id, project_name, ...shown } = row;
  void ticket_account;
  const request = {
    ...shown,
    created_at: row.expires_at - CODE_TTL_MS,
    ...(project_id ? { project: { id: project_id, name: project_name } } : {}),
  };
  return ok({ request, viewer_country: viewerCountry });
}

async function decide(
  ctx: Ctx,
  accountId: string,
  input: unknown,
  status: "approved" | "denied",
  approver: { deviceId: string; name: string } | null = null,
  sessionHash: string | null = null,
): Promise<Response> {
  await shield(ctx.env, `uc:${accountId}`);
  const code = userCodeFrom(input);
  const request = await pendingRequest(ctx, code, accountId);
  const result = await ctx.env.DB.prepare(
    "UPDATE device_codes SET status = ?, account_id = ?, approver_device_id = ? WHERE user_code = ? AND status = 'pending' AND expires_at > ?",
  )
    .bind(status, accountId, status === "approved" ? (approver?.deviceId ?? null) : null, code, Date.now())
    .run();
  if (result.meta.changes !== 1) {
    throw new ApiError(409, "conflict", "This request was already handled");
  }
  // Every new device is announced: a device vouching for another is the path a stolen token would
  // use to clone itself, and a stolen browser session can approve one just as silently.
  if (status === "approved") {
    const country = typeof ctx.request.cf?.country === "string" ? ctx.request.cf.country : null;
    await announceNewDevice(ctx.env, accountId, approver, { name: request.name, platform: request.platform }, {
      network: approver ? null : ipPrefix(clientIp(ctx.request)),
      country,
    }, sessionHash);
  }
  return ok();
}

/** POST /v1/dash/device/approve: approves a pending request for the signed-in account. */
export async function dashApprove(ctx: Ctx): Promise<Response> {
  const session = await requireSession(ctx);
  const body = await readJson(ctx.request);
  return decide(ctx, session.accountId, body.user_code, "approved", null, session.sessionHash);
}

/** POST /v1/dash/device/deny: denies a pending request. */
export async function dashDeny(ctx: Ctx): Promise<Response> {
  const session = await requireSession(ctx);
  const body = await readJson(ctx.request);
  return decide(ctx, session.accountId, body.user_code, "denied");
}

/** POST /v1/device/approve: lets a paired device approve another (`mental login --approve`). */
export async function deviceApprove(ctx: Ctx): Promise<Response> {
  const device = await requireDevice(ctx);
  const body = await readJson(ctx.request);
  return decide(ctx, device.accountId, body.user_code, "approved", { deviceId: device.deviceId, name: device.deviceName });
}

/** GET /v1/me: who the calling device belongs to and the account's Pro state (`pro: { active, source, ends_at, grace_until }`). */
export async function me(ctx: Ctx): Promise<Response> {
  const device = await requireDevice(ctx);
  const pro = await accountPro(ctx.env, device.accountId);
  return ok({
    account: { id: device.accountId },
    device: { id: device.deviceId, name: device.deviceName },
    pro,
  });
}

/** DELETE /v1/device: revokes the calling device. */
export async function deleteSelf(ctx: Ctx): Promise<Response> {
  const device = await requireDevice(ctx);
  await revokeDevices(ctx.env, device.accountId, [device.deviceId]);
  return ok();
}
