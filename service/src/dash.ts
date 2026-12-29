import { openAccessRequest } from "./access";
import { type Ctx, clearedSessionCookie, okWithCookie, requireSession } from "./auth";
import { accountPro } from "./entitlements";
import { ApiError, ok, readJson, readText, requireString } from "./http";
import type { CodePlatform } from "./platform";
import { liveDevicesAmong, parseAlso, revokeDevices, unreadNotices } from "./identity";
import { spaceStub } from "./spaces";
import { withdrawAll } from "./team-sync";

/**
 * GET /v1/dash/me: the account, its addresses, entitlements and Pro state (`pro: { active, source, ends_at, grace_until }`).
 * `repository_pro` lists the repositories (`{ id, name }`) with an active plan of their own that the person can push to, as far as Mental knows now.
 */
export async function dashMe(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const { accountId, sessionHash } = await requireSession(ctx);
  const [account, emails, entitlements, repositories] = await ctx.env.DB.batch([
    ctx.env.DB.prepare("SELECT a.id, a.display_name, k.login, k.provider_user_id FROM accounts a LEFT JOIN connections k ON k.account_id = a.id AND k.provider = ?2 AND k.host = ?3 WHERE a.id = ?1").bind(accountId, platform.provider, platform.host),
    ctx.env.DB.prepare(
      "SELECT email_norm AS email, verified_at, is_primary FROM account_emails WHERE account_id = ? ORDER BY is_primary DESC, email_norm",
    ).bind(accountId),
    ctx.env.DB.prepare(
      "SELECT feature, source, starts_at, ends_at FROM entitlements WHERE owner_type = 'account' AND owner_id = ? ORDER BY starts_at",
    ).bind(accountId),
    ctx.env.DB.prepare(
      `SELECT r.id, r.full_name AS name FROM repo_access a JOIN repositories r ON r.id = a.repository_id
         JOIN installations i ON i.provider = r.provider AND i.installation_id = r.installation_id AND i.suspended_at IS NULL
       WHERE a.account_id = ?1 AND a.permission IN ('push', 'admin') AND a.checked_at > COALESCE(r.invalidated_at, 0)
         AND EXISTS (SELECT 1 FROM entitlements e WHERE e.owner_type = 'repository' AND e.owner_id = r.id AND e.feature = 'pro' AND e.starts_at <= ?2 AND (e.ends_at IS NULL OR e.ends_at > ?2))
       ORDER BY r.full_name`,
    ).bind(accountId, Date.now()),
  ]);
  const { login, provider_user_id: userId, ...row } = account.results[0] as { id: string; display_name: string | null; login: string | null; provider_user_id: string | null };
  return ok({
    account: { ...row, emails: emails.results },
    github: login && userId ? { login, avatar: platform.avatarUrl(userId) } : null,
    entitlements: entitlements.results,
    notices: await unreadNotices(ctx.env, accountId, sessionHash),
    pro: await accountPro(ctx.env, accountId),
    repository_pro: repositories.results,
    access_request: await openAccessRequest(ctx.env, accountId),
  });
}

const DISPLAY_NAME = /^[A-Za-z0-9 ._-]+$/;

/** POST /v1/dash/account/name: sets the name that teammates see next to the account's name on GitHub. */
export async function dashSetName(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const name = requireString((await readJson(ctx.request)).display_name, "display_name", 40);
  if (!DISPLAY_NAME.test(name)) {
    throw new ApiError(400, "bad_request", "display_name may only use letters, digits, spaces, dot, dash and underscore");
  }
  await ctx.env.DB.prepare("UPDATE accounts SET display_name = ? WHERE id = ?").bind(name, accountId).run();
  return ok({ display_name: name });
}

/** POST /v1/dash/sessions/revoke-all: signs the account out of every browser, this one included. */
export async function dashRevokeAllSessions(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await ctx.env.DB.prepare("DELETE FROM sessions WHERE account_id = ?").bind(accountId).run();
  return okWithCookie(clearedSessionCookie());
}

/**
 * GET /v1/dash/devices: every device of the account, revoked ones included,
 * with the device that approved it (`approved_by_device_id`, `approved_by_name`;
 * null for a browser approval), the ids of the devices it approved (`children`)
 * and `cloned_at` (set when a copy of its token was caught; null otherwise).
 * `last_seen_at` is when it last used its token, to within ten minutes, or null.
 */
export async function dashDevices(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT d.id, d.name, d.platform, d.created_at, d.revoked_at, d.cloned_at, d.last_seen_at, d.approved_by_device_id, p.name AS approved_by_name
     FROM devices d LEFT JOIN devices p ON p.id = d.approved_by_device_id
     WHERE d.account_id = ? ORDER BY d.created_at DESC, d.id`,
  )
    .bind(accountId)
    .all<{ id: string; approved_by_device_id: string | null }>();
  const children = new Map<string, string[]>();
  for (const d of results) {
    if (d.approved_by_device_id) children.set(d.approved_by_device_id, [...(children.get(d.approved_by_device_id) ?? []), d.id]);
  }
  return ok({ devices: results.map((d) => ({ ...d, children: children.get(d.id) ?? [] })) });
}

/**
 * POST /v1/dash/devices/:id/revoke, with an optional `{ also: [deviceIds] }`.
 * Revokes that device plus exactly the listed ones; nothing else, so a device's
 * children stay until the person picks them. Every listed device must be a live
 * device of this account, or nothing is revoked (400). A device of another
 * account in the URL is reported as not found.
 */
export async function dashRevoke(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const also = parseAlso(await readText(ctx.request, 64 * 1024));
  await ownedDevice(ctx, accountId);
  const extra = also.filter((id) => id !== ctx.params.id);
  const live = await liveDevicesAmong(ctx.env, accountId, extra);
  if (extra.some((id) => !live.has(id))) {
    throw new ApiError(400, "bad_request", "also must list live devices of this account");
  }
  return ok({ revoked: await revokeDevices(ctx.env, accountId, [ctx.params.id, ...extra]) });
}

/** POST /v1/dash/devices/:id/rename. */
export async function dashRename(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request);
  const name = requireString(body.name, "name", 64);
  await ownedDevice(ctx, accountId);
  await ctx.env.DB.prepare("UPDATE devices SET name = ? WHERE id = ? AND account_id = ?")
    .bind(name, ctx.params.id, accountId)
    .run();
  return ok();
}

async function ownedDevice(ctx: Ctx, accountId: string): Promise<void> {
  const row = await ctx.env.DB.prepare("SELECT 1 AS yes FROM devices WHERE id = ? AND account_id = ?")
    .bind(ctx.params.id, accountId)
    .first();
  if (!row) throw new ApiError(404, "not_found", "Device not found");
}

/**
 * POST /v1/dash/account/delete: retires every owned space, then deletes the
 * account and everything that cascades from it. The account is closed from the
 * first step on and never opens again, because its notes can be gone by then.
 * After a failure `finished` is false, and the hourly cleanup deletes the rest.
 */
export async function dashDeleteAccount(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request);
  if (body.confirm !== "DELETE") {
    throw new ApiError(400, "bad_request", 'Send { "confirm": "DELETE" } to delete the account');
  }
  await closeAccount(ctx.env, accountId);
  let finished = true;
  try {
    await deleteAccountData(ctx.env, accountId);
  } catch (error) {
    console.error("account delete broke off, the hourly cleanup finishes it", accountId, error);
    finished = false;
  }
  return okWithCookie(clearedSessionCookie(), { finished });
}

const closeAccount = (env: Env, accountId: string) => env.DB.prepare("UPDATE accounts SET deleted_at = COALESCE(deleted_at, ?) WHERE id = ?").bind(Date.now(), accountId).run();

/**
 * Runs the lock, wipe and remove steps of an account delete. Also used by the
 * hourly cleanup for deletions that never finished.
 *
 * 1. Lock: `deleted_at` is set. Auth for sessions and devices refuses a deleted
 *    account, so nothing can push or create a project during the wipe.
 * 2. Wipe: what the account shared is withdrawn, and each owned SyncSpace is retired, so a push that was authorized
 *    before the lock cannot recreate data.
 * 3. Remove: one D1 batch deletes the rows.
 *
 * Never unlocks the account on failure.
 */
export async function deleteAccountData(env: Env, accountId: string): Promise<void> {
  await closeAccount(env, accountId);
  const owned = await env.DB.prepare(
    "SELECT id FROM projects WHERE owner_type = 'account' AND owner_id = ?",
  )
    .bind(accountId)
    .all<{ id: string }>();
  await withdrawAll(env, accountId);
  for (const { id } of owned.results) await spaceStub(env, id).retire();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM projects WHERE owner_type = 'account' AND owner_id = ?").bind(accountId),
    env.DB.prepare("DELETE FROM entitlements WHERE owner_type = 'account' AND owner_id = ?").bind(accountId),
    env.DB.prepare("DELETE FROM accounts WHERE id = ?").bind(accountId),
  ]);
}
