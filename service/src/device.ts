import { type Ctx, requireDevice, requireSession, shield } from "./auth";
import { hasActivePro } from "./entitlements";
import { isToken, newId, newToken, newUserCode, normalizeUserCode, sha256Hex } from "./crypto";
import { ApiError, clientIp, ipPrefix, ok, readJson, requireString } from "./http";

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
  const ip = clientIp(ctx.request);
  await shield(ctx.env, `code:${ip}`);

  const deviceCode = newToken("mtl_dvc_");
  const hash = await sha256Hex(deviceCode);
  const now = Date.now();
  const country = typeof ctx.request.cf?.country === "string" ? ctx.request.cf.country : null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const userCode = newUserCode();
    try {
      await ctx.env.DB.prepare(
        "INSERT INTO device_codes (device_code_hash, user_code, status, requested_name, requested_platform, ip_prefix, country, expires_at) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?)",
      )
        .bind(hash, userCode, name, platform, ipPrefix(ip), country, now + CODE_TTL_MS)
        .run();
      return ok({
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: `${ctx.url.origin}/device`,
        expires_in: CODE_TTL_MS / 1000,
        interval: POLL_INTERVAL_S,
      });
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
    "UPDATE device_codes SET status = 'used' WHERE device_code_hash = ? AND status = 'approved' RETURNING account_id",
  )
    .bind(hash)
    .first<{ account_id: string }>();
  if (!claimed) throw expired;

  const token = newToken("mtl_dev_");
  const deviceId = newId("dev_");
  await ctx.env.DB.prepare(
    "INSERT INTO devices (id, account_id, name, platform, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(
      deviceId,
      claimed.account_id,
      row.requested_name ?? "Unnamed device",
      row.requested_platform,
      await sha256Hex(token),
      now,
    )
    .run();
  return ok({ token, device_id: deviceId, account_id: claimed.account_id });
}

function userCodeFrom(input: unknown): string {
  const code = normalizeUserCode(input);
  if (!code) throw new ApiError(400, "bad_request", "user_code is not a valid code");
  return code;
}

/** Looks up a live request for the approval page. @throws 404 when unknown or expired. */
async function pendingRequest(ctx: Ctx, userCode: string) {
  const row = await ctx.env.DB.prepare(
    "SELECT requested_name AS name, requested_platform AS platform, ip_prefix, country, expires_at, status FROM device_codes WHERE user_code = ? AND expires_at > ?",
  )
    .bind(userCode, Date.now())
    .first<{
      name: string;
      platform: string | null;
      ip_prefix: string | null;
      country: string | null;
      expires_at: number;
      status: string;
    }>();
  if (!row) throw new ApiError(404, "not_found", "Unknown or expired code");
  return row;
}

/** GET /v1/dash/device: describes a device request so the person can confirm it. */
export async function dashDevice(ctx: Ctx): Promise<Response> {
  const session = await requireSession(ctx);
  await shield(ctx.env, `uc:${session.accountId}`);
  const code = userCodeFrom(ctx.url.searchParams.get("user_code"));
  const row = await pendingRequest(ctx, code);
  return ok({ request: { ...row, created_at: row.expires_at - CODE_TTL_MS } });
}

async function decide(
  ctx: Ctx,
  accountId: string,
  input: unknown,
  status: "approved" | "denied",
): Promise<Response> {
  await shield(ctx.env, `uc:${accountId}`);
  const code = userCodeFrom(input);
  await pendingRequest(ctx, code);
  const result = await ctx.env.DB.prepare(
    "UPDATE device_codes SET status = ?, account_id = ? WHERE user_code = ? AND status = 'pending' AND expires_at > ?",
  )
    .bind(status, accountId, code, Date.now())
    .run();
  if (result.meta.changes !== 1) {
    throw new ApiError(409, "conflict", "This request was already handled");
  }
  return ok();
}

/** POST /v1/dash/device/approve: approves a pending request for the signed-in account. */
export async function dashApprove(ctx: Ctx): Promise<Response> {
  const session = await requireSession(ctx);
  const body = await readJson(ctx.request);
  return decide(ctx, session.accountId, body.user_code, "approved");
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
  return decide(ctx, device.accountId, body.user_code, "approved");
}

/** GET /v1/me: who the calling device belongs to and whether Pro is active. */
export async function me(ctx: Ctx): Promise<Response> {
  const device = await requireDevice(ctx);
  const pro = await hasActivePro(ctx.env, "account", device.accountId);
  return ok({
    account: { id: device.accountId },
    device: { id: device.deviceId, name: device.deviceName },
    pro,
  });
}

/** DELETE /v1/device: revokes the calling device. */
export async function deleteSelf(ctx: Ctx): Promise<Response> {
  const device = await requireDevice(ctx);
  await ctx.env.DB.prepare("UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .bind(Date.now(), device.deviceId)
    .run();
  return ok();
}
