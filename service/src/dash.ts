import { type Ctx, clearedSessionCookie, okWithCookie, requireSession } from "./auth";
import { ApiError, ok, readJson, requireString } from "./http";
import { spaceStub } from "./spaces";

/** GET /v1/dash/me: the account, its addresses and entitlements. */
export async function dashMe(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const [account, emails, entitlements] = await ctx.env.DB.batch([
    ctx.env.DB.prepare("SELECT id, display_name FROM accounts WHERE id = ?").bind(accountId),
    ctx.env.DB.prepare(
      "SELECT email_norm AS email, verified_at, is_primary FROM account_emails WHERE account_id = ? ORDER BY is_primary DESC, email_norm",
    ).bind(accountId),
    ctx.env.DB.prepare(
      "SELECT feature, source, starts_at, ends_at FROM entitlements WHERE owner_type = 'account' AND owner_id = ? ORDER BY starts_at",
    ).bind(accountId),
  ]);
  const row = account.results[0] as { id: string; display_name: string | null };
  return ok({
    account: { ...row, emails: emails.results },
    entitlements: entitlements.results,
  });
}

/** POST /v1/dash/sessions/revoke-all: signs the account out of every browser, this one included. */
export async function dashRevokeAllSessions(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await ctx.env.DB.prepare("DELETE FROM sessions WHERE account_id = ?").bind(accountId).run();
  return okWithCookie(clearedSessionCookie());
}

/** GET /v1/dash/devices: every device of the account, revoked ones included. */
export async function dashDevices(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, name, platform, created_at, revoked_at FROM devices WHERE account_id = ? ORDER BY created_at DESC, id",
  )
    .bind(accountId)
    .all();
  return ok({ devices: results });
}

/** POST /v1/dash/devices/:id/revoke. A device of another account is reported as not found. */
export async function dashRevoke(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await ownedDevice(ctx, accountId);
  await ctx.env.DB.prepare(
    "UPDATE devices SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL",
  )
    .bind(Date.now(), ctx.params.id, accountId)
    .run();
  return ok();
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
 * POST /v1/dash/account/delete: wipes every owned space, then deletes the
 * account and everything that cascades from it.
 */
export async function dashDeleteAccount(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request);
  if (body.confirm !== "DELETE") {
    throw new ApiError(400, "bad_request", 'Send { "confirm": "DELETE" } to delete the account');
  }
  const teams = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM teams WHERE created_by = ?")
    .bind(accountId)
    .first<{ n: number }>();
  if ((teams?.n ?? 0) > 0) {
    throw new ApiError(409, "conflict", "Delete or hand over your teams first");
  }

  // Lock the account first. Auth for sessions and devices both refuse a
  // deleted account, so nothing can push or create a project while the spaces
  // are wiped below.
  await ctx.env.DB.prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?")
    .bind(Date.now(), accountId)
    .run();
  try {
    const owned = await ctx.env.DB.prepare(
      "SELECT id FROM projects WHERE owner_type = 'account' AND owner_id = ?",
    )
      .bind(accountId)
      .all<{ id: string }>();
    for (const { id } of owned.results) await spaceStub(ctx.env, id).deleteAll();
  } catch (error) {
    // A failed wipe leaves D1 rows intact, so unlock and let the person retry.
    await ctx.env.DB.prepare("UPDATE accounts SET deleted_at = NULL WHERE id = ?")
      .bind(accountId)
      .run();
    throw error;
  }

  const emails = await ctx.env.DB.prepare("SELECT email_norm FROM account_emails WHERE account_id = ?")
    .bind(accountId)
    .all<{ email_norm: string }>();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM projects WHERE owner_type = 'account' AND owner_id = ?").bind(
      accountId,
    ),
    ctx.env.DB.prepare(
      "DELETE FROM entitlements WHERE owner_type = 'account' AND owner_id = ?",
    ).bind(accountId),
    ...emails.results.map((e) =>
      ctx.env.DB.prepare("DELETE FROM login_links WHERE email_norm = ?").bind(e.email_norm),
    ),
    ctx.env.DB.prepare("DELETE FROM accounts WHERE id = ?").bind(accountId),
  ]);
  return okWithCookie(clearedSessionCookie());
}
