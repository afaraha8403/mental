import { openAccessRequest } from "./access";
import { type Ctx, clearedSessionCookie, okWithCookie, requireSession, shield } from "./auth";
import { newToken, sha256Hex } from "./crypto";
import { accountPro, ownerLapseStatement, teamPro } from "./entitlements";
import { ApiError, ok, readJson, readText, requireString } from "./http";
import { identityMeFields, liveDevicesAmong, parseAlso, revokeDevices } from "./identity";
import { RETIRED } from "./sync-space";
import { spaceStub } from "./spaces";
import type { DeleteOptions } from "./projects";
import { deleteTeamData } from "./teams";

/**
 * GET /v1/dash/me: the account, its addresses, entitlements and Pro state (`pro: { active, source, ends_at, grace_until }`).
 * `team_pro` lists the teams (`{ id, name }`) the account is an active member of that have active Pro, whether or not the account has Pro of its own.
 */
export async function dashMe(ctx: Ctx): Promise<Response> {
  const { accountId, sessionHash } = await requireSession(ctx);
  const [account, emails, entitlements] = await ctx.env.DB.batch([
    ctx.env.DB.prepare("SELECT id, display_name, github_login FROM accounts WHERE id = ?").bind(accountId),
    ctx.env.DB.prepare(
      "SELECT email_norm AS email, verified_at, is_primary FROM account_emails WHERE account_id = ? ORDER BY is_primary DESC, email_norm",
    ).bind(accountId),
    ctx.env.DB.prepare(
      "SELECT feature, source, starts_at, ends_at FROM entitlements WHERE owner_type = 'account' AND owner_id = ? ORDER BY starts_at",
    ).bind(accountId),
  ]);
  const { github_login: githubLogin, ...row } = account.results[0] as { id: string; display_name: string | null; github_login: string | null };
  const memberships = await ctx.env.DB.prepare(
    `SELECT t.id, t.name FROM team_members m JOIN teams t ON t.id = m.team_id
     WHERE m.account_id = ? AND m.status = 'active' ORDER BY t.created_at, t.id`,
  )
    .bind(accountId)
    .all<{ id: string; name: string }>();
  const teamsWithPro: { id: string; name: string }[] = [];
  for (const t of memberships.results) if ((await teamPro(ctx.env, t.id)).active) teamsWithPro.push(t);
  return ok({
    account: { ...row, emails: emails.results },
    github: githubLogin ? { login: githubLogin } : null,
    entitlements: entitlements.results,
    ...(await identityMeFields(ctx.env, accountId, sessionHash)),
    pro: await accountPro(ctx.env, accountId),
    team_pro: teamsWithPro,
    access_request: await openAccessRequest(ctx.env, accountId),
  });
}

const DISPLAY_NAME = /^[A-Za-z0-9 ._-]+$/;

/** POST /v1/dash/account/name: sets the display name that teammates see as the account's handle. */
export async function dashSetName(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const name = requireString((await readJson(ctx.request)).display_name, "display_name", 40);
  if (!DISPLAY_NAME.test(name)) {
    throw new ApiError(400, "bad_request", "display_name may only use letters, digits, spaces, dot, dash and underscore");
  }
  await ctx.env.DB.prepare("UPDATE accounts SET display_name = ? WHERE id = ?").bind(name, accountId).run();
  return ok({ display_name: name });
}

const LINK_TTL_MS = 15 * 60 * 1000;
const MAX_COPIED_LINKS = 5;

/**
 * POST /v1/dash/login-link: a one-time sign-in link for copying, the sign-in
 * path that needs no email. It signs in as the account's primary address. It
 * has no `rate_key`, so copying links never uses up the budget of sign-in mail.
 */
export async function dashLoginLink(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shield(ctx.env, `lnk:${accountId}`);
  const email = await ctx.env.DB.prepare(
    "SELECT email_norm FROM account_emails WHERE account_id = ? AND verified_at IS NOT NULL ORDER BY is_primary DESC, email_norm LIMIT 1",
  )
    .bind(accountId)
    .first<{ email_norm: string }>();
  if (!email) throw new ApiError(409, "conflict", "This account has no verified address");
  const now = Date.now();
  const token = newToken("mtl_lnk_");
  // Count and insert in one statement so parallel calls cannot pass the cap together.
  const res = await ctx.env.DB.prepare(
    `INSERT INTO login_links (token_hash, email_norm, purpose, expires_at, rate_key)
     SELECT ?1, ?2, 'login', ?3, NULL
     WHERE (SELECT COUNT(*) FROM login_links WHERE email_norm = ?2 AND rate_key IS NULL AND expires_at > ?4 AND used_at IS NULL) < ?5`,
  )
    .bind(await sha256Hex(token), email.email_norm, now + LINK_TTL_MS, now, MAX_COPIED_LINKS)
    .run();
  if (res.meta.changes !== 1) throw new ApiError(429, "rate_limited", "Too many unused sign-in links. Use or wait for one to expire.");
  return ok({ link: `${ctx.url.origin}/auth/verify?token=${token}`, expires_at: now + LINK_TTL_MS });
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
 */
export async function dashDevices(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT d.id, d.name, d.platform, d.created_at, d.revoked_at, d.cloned_at, d.approved_by_device_id, p.name AS approved_by_name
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
 * account and everything that cascades from it. A failure at any step unlocks
 * the account so the person can retry.
 */
export async function dashDeleteAccount(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request);
  // A merge moves rows into this account (or out of it): deleting now would delete what the merge is moving.
  const merging = await ctx.env.DB.prepare("SELECT 1 AS yes FROM account_merges WHERE from_account_id = ?1 OR into_account_id = ?1")
    .bind(accountId)
    .first();
  if (merging) throw new ApiError(409, "conflict", "An account merge is in progress. Try again when it is done.");
  if (body.confirm !== "DELETE") {
    throw new ApiError(400, "bad_request", 'Send { "confirm": "DELETE" } to delete the account');
  }
  // Owning a team only blocks deletion while other members still depend on it.
  const blocking = await ctx.env.DB.prepare(
    `SELECT t.id, t.name FROM team_members me JOIN teams t ON t.id = me.team_id
     WHERE me.account_id = ?1 AND me.role = 'owner' AND me.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM team_members o WHERE o.team_id = me.team_id AND o.role = 'owner' AND o.status = 'active' AND o.account_id != ?1)
       AND EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = me.team_id AND m.status = 'active' AND m.account_id != ?1)
     ORDER BY t.name`,
  )
    .bind(accountId)
    .all<{ id: string; name: string }>();
  if (blocking.results.length > 0) {
    throw new ApiError(
      409,
      "sole_owner",
      `Transfer ownership first. You are the only owner of: ${blocking.results.map((t) => t.name).join(", ")}`,
      { teams: blocking.results },
    );
  }

  try {
    await deleteAccountData(ctx.env, accountId);
  } catch (error) {
    await ctx.env.DB.prepare("UPDATE accounts SET deleted_at = NULL WHERE id = ?")
      .bind(accountId)
      .run();
    throw error;
  }
  return okWithCookie(clearedSessionCookie());
}

/**
 * Runs the lock, wipe and remove steps of an account delete. Also used by the
 * hourly cleanup for deletions that never finished.
 *
 * 1. Lock: `deleted_at` is set. Auth for sessions and devices refuses a deleted
 *    account, so nothing can push or create a project during the wipe.
 * 2. Wipe: each owned SyncSpace is retired, so a push that was authorized
 *    before the lock cannot recreate data.
 * 3. Remove: teams in which this account is the only active member are
 *    deleted with everything in them (a team nobody else uses must not make
 *    the account undeletable); then one D1 batch deletes the rows. Memberships
 *    in other teams cascade away, and `teams.created_by` is set to null. Before
 *    that batch, the account's records in every other team space it wrote to
 *    (also after being removed from it) are tombstoned, so peers drop them.
 *    The batch also revokes the invites the account sent and scrubs its
 *    addresses from audit detail.
 *
 * Never unlocks the account on failure; the caller decides. A team project it
 * deletes is unlocked on failure unless `unlockOnFailure` is false (the hourly
 * cleanup, which keeps every lock and retries).
 */
export async function deleteAccountData(env: Env, accountId: string, options: DeleteOptions = {}): Promise<void> {
  // One conditional UPDATE: it refuses while a merge involves the account, so a merge that locks
  // the account between the route's check and this lock cannot be deleted under. A lock that is
  // already set (the hourly retry) always passes. The merge lock refuses a deleting account too.
  const locked = await env.DB.prepare(
    `UPDATE accounts SET deleted_at = COALESCE(deleted_at, ?2) WHERE id = ?1
       AND (deleted_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM account_merges WHERE from_account_id = ?1 OR into_account_id = ?1))`,
  )
    .bind(accountId, Date.now())
    .run();
  if (locked.meta.changes !== 1) throw new ApiError(409, "conflict", "An account merge is in progress. Try again when it is done.");
  const owned = await env.DB.prepare(
    "SELECT id FROM projects WHERE owner_type = 'account' AND owner_id = ?",
  )
    .bind(accountId)
    .all<{ id: string }>();
  for (const { id } of owned.results) await spaceStub(env, id).retire();
  const lone = await env.DB.prepare(
    `SELECT me.team_id FROM team_members me WHERE me.account_id = ?1 AND me.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM team_members o WHERE o.team_id = me.team_id AND o.account_id != ?1 AND o.status = 'active')`,
  )
    .bind(accountId)
    .all<{ team_id: string }>();
  for (const { team_id } of lone.results) await deleteTeamData(env, team_id, options);

  // The account's records in the team spaces it wrote to (also after being removed
  // from them): tombstoned so peers drop them, then purged by the normal alarm.
  const written = await env.DB.prepare(
    `SELECT DISTINCT p.id FROM projects p JOIN project_members m ON m.project_id = p.id
     WHERE p.owner_type = 'team' AND m.account_id = ?`,
  )
    .bind(accountId)
    .all<{ id: string }>();
  for (const { id } of written.results) {
    try {
      await spaceStub(env, id).eraseAuthor(accountId);
    } catch (error) {
      if (!(error instanceof Error && error.message.includes(RETIRED))) throw error; // a deleted project has nothing left
    }
  }

  const emails = await env.DB.prepare("SELECT email_norm FROM account_emails WHERE account_id = ?")
    .bind(accountId)
    .all<{ email_norm: string }>();
  const ownedTeams = await env.DB.prepare("SELECT team_id FROM team_members WHERE account_id = ? AND role = 'owner' AND status = 'active'")
    .bind(accountId)
    .all<{ team_id: string }>();
  await env.DB.batch([
    // A team that lived on this owner's Pro gets its grace period; the rows are written before the entitlements go.
    ...ownedTeams.results.map((t) => ownerLapseStatement(env, t.team_id, accountId)),
    // Invites this account sent stop working, and its addresses leave the audit text of other people's invites.
    env.DB.prepare(
      "UPDATE invites SET revoked_at = ? WHERE invited_by = ? AND accepted_at IS NULL AND revoked_at IS NULL",
    ).bind(Date.now(), accountId),
    ...emails.results.map((e) =>
      env.DB.prepare(
        `UPDATE audit_log SET detail = REPLACE(detail, ?1, '[deleted address]') WHERE detail LIKE '%' || ?2 || '%' ESCAPE '\\'`,
      ).bind(e.email_norm, e.email_norm.replace(/[\\%_]/g, (c) => `\\${c}`)),
    ),
    env.DB.prepare("DELETE FROM projects WHERE owner_type = 'account' AND owner_id = ?").bind(accountId),
    env.DB.prepare("DELETE FROM entitlements WHERE owner_type = 'account' AND owner_id = ?").bind(accountId),
    ...emails.results.map((e) =>
      env.DB.prepare("DELETE FROM login_links WHERE email_norm = ?").bind(e.email_norm),
    ),
    env.DB.prepare("DELETE FROM accounts WHERE id = ?").bind(accountId),
  ]);
}
