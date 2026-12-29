import { type Ctx, requireDevice } from "./auth";
import { newToken, sha256Hex } from "./crypto";
import { ApiError, ok } from "./http";
import { mailVerifiedEmails, noticeStatement } from "./identity";
import { appOrigin, formatMailTime, renderMailHtml } from "./mail-html";

/**
 * How long a retired token is answered with a plain 401 `token_rotated` before
 * its reuse counts as a copy. A long-running process (a large sync, a watcher)
 * may hold the old token for many minutes after the rotated token was first
 * used. Revoking the real owner for that would be a false alarm, so the window
 * is 30 minutes; the CLI also re-reads its profile token on `token_rotated`.
 */
export const RETIRED_GRACE_MS = 30 * 60 * 1000;

/**
 * Moves the previous token to the history table and clears it from the device.
 * Runs once per rotation, when the new token is first used. The guards make a
 * second, parallel first use a no-op.
 */
export async function retirePreviousToken(
  env: Env,
  deviceId: string,
  currentHash: string,
  previousHash: string,
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO device_token_history (token_hash, device_id, retired_at) SELECT ?1, id, ?4 FROM devices WHERE id = ?2 AND token_hash = ?3 AND prev_token_hash = ?1",
    ).bind(previousHash, deviceId, currentHash, Date.now()),
    env.DB.prepare(
      "UPDATE devices SET prev_token_hash = NULL WHERE id = ? AND token_hash = ? AND prev_token_hash = ?",
    ).bind(deviceId, currentHash, previousHash),
  ]);
}

/**
 * Explains why no live device holds this token hash. Only runs after the
 * single-query authorization found nothing, so the normal request never pays.
 *
 * @throws 401 `device_cloned` when the token is a retired one (the device is revoked and the account told, once) or belongs to a device already revoked as cloned;
 * 401 `token_rotated` for a retired token inside the grace window; 401 `unauthorized` otherwise.
 */
export async function rejectToken(env: Env, tokenHash: string): Promise<never> {
  const retired = await env.DB.prepare(
    `SELECT d.id, d.account_id, d.name, d.revoked_at, d.cloned_at, h.retired_at
     FROM device_token_history h
     JOIN devices d ON d.id = h.device_id
     JOIN accounts a ON a.id = d.account_id AND a.deleted_at IS NULL
     WHERE h.token_hash = ?`,
  )
    .bind(tokenHash)
    .first<{ id: string; account_id: string; name: string; revoked_at: number | null; cloned_at: number | null; retired_at: number }>();
  if (retired) {
    if (retired.cloned_at !== null) throw new ApiError(401, "device_cloned", "This device's credentials were copied and it was signed out");
    if (retired.revoked_at === null) {
      if (Date.now() - retired.retired_at < RETIRED_GRACE_MS) {
        throw new ApiError(401, "token_rotated", "This token was just replaced. Run the command again");
      }
      await markCloned(env, retired.id, retired.account_id, retired.name);
      throw new ApiError(401, "device_cloned", "This device's credentials were copied and it was signed out");
    }
  } else {
    const held = await env.DB.prepare(
      "SELECT 1 AS yes FROM devices WHERE (token_hash = ?1 OR prev_token_hash = ?1) AND cloned_at IS NOT NULL",
    )
      .bind(tokenHash)
      .first();
    if (held) throw new ApiError(401, "device_cloned", "This device's credentials were copied and it was signed out");
  }
  throw new ApiError(401, "unauthorized");
}

/** Revokes a device whose retired token was presented, records a notice and mails every verified address (no token in the mail). */
async function markCloned(env: Env, deviceId: string, accountId: string, name: string): Promise<void> {
  const now = Date.now();
  const [flip] = await env.DB.batch([
    env.DB.prepare("UPDATE devices SET cloned_at = ?1, revoked_at = COALESCE(revoked_at, ?1) WHERE id = ?2 AND cloned_at IS NULL").bind(now, deviceId),
    // An approved code whose token was not issued yet would otherwise mint a child of a copied device.
    env.DB.prepare("UPDATE device_codes SET status = 'expired' WHERE status = 'approved' AND approver_device_id = ?").bind(deviceId),
  ]);
  if (flip.meta.changes !== 1) return; // a parallel request already raised the alarm
  await noticeStatement(env, accountId, "device.cloned", { device_id: deviceId, device_name: name }).run();
  const when = new Date(now).toISOString();
  const dash = `${appOrigin(env)}/devices`;
  await mailVerifiedEmails(env, accountId, {
    subject: "A Mental device was signed out because its credentials were copied",
    text: `At ${when} an old sign-in of your device "${name}" was used after the device had already renewed it. That means its credentials were copied to another machine. Mental signed "${name}" out, so the copy and the original both stopped working.\n\nOn your own machine, run "mental login" to sign in again. If you did not copy those credentials, someone else may have had access to that machine: open the dashboard and review your devices.\n\n${dash}`,
    html: renderMailHtml({
      preheader: `Mental signed ${name} out because its credentials were copied.`,
      heading: "Device signed out",
      icon: "⚠️",
      paragraphs: [
        `An old sign-in of your device "${name}" was used after the device had already renewed it. That means its credentials were copied to another machine. Mental signed "${name}" out, so the copy and the original both stopped working.`,
        "On your own machine, run mental login to sign in again. If you did not copy those credentials, someone else may have had access to that machine: open the dashboard and review your devices.",
      ],
      facts: [
        { label: "Device", value: name },
        { label: "When", value: formatMailTime(when) },
      ],
      action: { label: "Open devices", href: dash },
    }),
  });
}

/**
 * POST /v1/device/rotate: issues a new device token (returned once).
 *
 * The old token stays valid until the new one is first used. A rotate sent
 * with the still-valid previous token (the CLI crashed before it saved the new
 * token) retires the unused token and returns a fresh one. It never revokes.
 *
 * @throws 401 for a bad token, 409 `conflict` when a parallel rotate won the race.
 */
export async function rotate(ctx: Ctx): Promise<Response> {
  const device = await requireDevice(ctx);
  const presented = device.tokenHash;
  const token = newToken("mtl_dev_");
  const newHash = await sha256Hex(token);
  const now = Date.now();
  let changed: number;
  if (!device.previous) {
    const res = await ctx.env.DB.prepare(
      "UPDATE devices SET prev_token_hash = ?1, token_hash = ?2, rotated_at = ?3 WHERE id = ?4 AND token_hash = ?1 AND revoked_at IS NULL",
    )
      .bind(presented, newHash, now, device.deviceId)
      .run();
    changed = res.meta.changes;
  } else {
    const [, res] = await ctx.env.DB.batch([
      ctx.env.DB.prepare(
        "INSERT OR IGNORE INTO device_token_history (token_hash, device_id, retired_at) SELECT token_hash, id, ?4 FROM devices WHERE id = ?1 AND token_hash = ?2 AND prev_token_hash = ?3",
      ).bind(device.deviceId, device.currentHash, presented, now),
      ctx.env.DB.prepare(
        "UPDATE devices SET token_hash = ?1, rotated_at = ?2 WHERE id = ?3 AND token_hash = ?4 AND prev_token_hash = ?5 AND revoked_at IS NULL",
      ).bind(newHash, now, device.deviceId, device.currentHash, presented),
    ]);
    changed = res.meta.changes;
  }
  if (changed !== 1) throw new ApiError(409, "conflict", "The token changed while rotating. Try again");
  return ok({ token, device_id: device.deviceId, rotated_at: now });
}
