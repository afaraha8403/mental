import { type Ctx, requireSession, shield } from "./auth";
import { isToken, newId, newToken, sha256Hex } from "./crypto";
import { ApiError, ok, readJson } from "./http";
import { mailVerifiedEmails } from "./identity";
import { normalizeEmail, rateKey } from "./login";
import { sendMail } from "./mail";
import { spaceStub } from "./spaces";
import { auditStatement } from "./teams";

const LINK_TTL_MS = 15 * 60 * 1000;
const MAX_LINKS_PER_WINDOW = 5;
const HOUR_MS = 60 * 60 * 1000;
/** A merge idle this long is finished or unwound by the hourly cleanup. */
export const STUCK_MERGE_MS = 15 * 60 * 1000;
/** A request may take over a merge only when it made no progress for this long, so a double click never runs two copies. */
const TAKEOVER_MS = 60 * 1000;
const ACCOUNT_ID = /^acc_[A-Za-z0-9]{20}$/;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function mask(email: string): string {
  return `${email.slice(0, 1)}***${email.slice(email.indexOf("@"))}`;
}

/** A row of `account_merges`: one merge of `from` (B) into `into` (A) in flight. */
export interface MergeRow {
  id: string;
  from: string;
  into: string;
  linkHash: string;
  state: "locked" | "moved";
  touchedAt: number;
  summary: MergeSummary;
}

/** What a merge moves, as stored for the notice and the mail. */
export interface MergeSummary {
  emails: string[];
  devices: number;
  projects: number;
  teams: number;
}

function toRow(r: Record<string, unknown>): MergeRow {
  let summary: MergeSummary = { emails: [], devices: 0, projects: 0, teams: 0 };
  try {
    summary = { ...summary, ...(JSON.parse(String(r.summary_json)) as Partial<MergeSummary>) };
  } catch {
    // an unreadable summary only shortens the notice
  }
  return {
    id: String(r.id),
    from: String(r.from_account_id),
    into: String(r.into_account_id),
    linkHash: String(r.link_hash),
    state: r.state === "moved" ? "moved" : "locked",
    touchedAt: Number(r.touched_at),
    summary,
  };
}

/**
 * A merge deletes the other account, and with it the GitHub sign-in it holds. Until GitHub sign-in
 * replaces merge, an account linked to GitHub cannot be merged away.
 *
 * @throws 409 `merge_github_linked`.
 */
async function refuseGitHubLinked(env: Env, accountId: string): Promise<void> {
  const row = await env.DB.prepare("SELECT 1 AS y FROM accounts WHERE id = ? AND github_user_id IS NOT NULL").bind(accountId).first();
  if (row) throw new ApiError(409, "merge_github_linked", "That account signs in with GitHub, so it cannot be merged into this one");
}

/**
 * POST /v1/dash/account/merge/start: mails a merge link to an address that belongs to another
 * account. The answer is the same `{ ok: true }` whether the address is unknown, unverified,
 * the caller's own, held by an account that is being deleted or merged, or rate-limited, so the
 * call is no oracle for who has an account. Only a verified address of a different, live
 * account gets a link and a notice.
 */
export async function startMerge(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const email = normalizeEmail((await readJson(ctx.request)).email);
  if (!email) throw new ApiError(400, "bad_request", "A valid email address is required");
  await shield(ctx.env, `merge:${accountId}`);

  const target = await ctx.env.DB.prepare(
    `SELECT e.account_id FROM account_emails e JOIN accounts a ON a.id = e.account_id
     WHERE e.email_norm = ? AND e.verified_at IS NOT NULL AND e.account_id != ?
       AND a.deleted_at IS NULL AND a.merging_at IS NULL`,
  )
    .bind(email, accountId)
    .first<{ account_id: string }>();
  if (!target) return ok();
  await refuseGitHubLinked(ctx.env, target.account_id);

  const now = Date.now();
  const token = newToken("mtl_lnk_");
  // Counted per address, whoever asks, so nobody can flood the owner's inbox. Past the cap the
  // answer stays 200 and nothing is sent.
  const created = await ctx.env.DB.prepare(
    `INSERT INTO login_links (token_hash, email_norm, purpose, expires_at, rate_key, account_id, target_account_id)
     SELECT ?1, ?2, 'merge', ?3, ?6, ?7, ?8
     WHERE (SELECT COUNT(*) FROM login_links WHERE rate_key = ?6 AND purpose = 'merge' AND expires_at > ?4) < ?5`,
  )
    .bind(await sha256Hex(token), email, now + LINK_TTL_MS, now, MAX_LINKS_PER_WINDOW, rateKey(email), accountId, target.account_id)
    .run();
  if (created.meta.changes !== 1) return ok();

  const requester = await ctx.env.DB.prepare(
    "SELECT email_norm FROM account_emails WHERE account_id = ? AND verified_at IS NOT NULL ORDER BY is_primary DESC, email_norm LIMIT 1",
  )
    .bind(accountId)
    .first<{ email_norm: string }>();
  const who = requester ? mask(requester.email_norm) : "another Mental account";
  // One unread request notice per requesting account per hour; `requester_ref` tells requesters apart without naming an account id.
  const requesterRef = (await sha256Hex(accountId)).slice(0, 16);
  await ctx.env.DB.prepare(
    `INSERT INTO account_notices (id, account_id, kind, detail_json, created_at)
     SELECT ?1, ?2, 'account.merge_requested', ?3, ?4
     WHERE NOT EXISTS (SELECT 1 FROM account_notices WHERE account_id = ?2 AND kind = 'account.merge_requested' AND read_at IS NULL
       AND created_at > ?5 AND json_extract(detail_json, '$.requester_ref') = ?6)`,
  )
    .bind(newId("ntc_"), target.account_id, JSON.stringify({ requested_by: who, requester_ref: requesterRef }), now, now - HOUR_MS, requesterRef)
    .run();

  const link = `${ctx.url.origin}/merge?token=${token}`;
  try {
    await sendMail(ctx.env, {
      to: email,
      subject: "Merge a Mental account",
      text: `The Mental account ${who} asked to merge this account into it. If that was you, open the link, check what moves and confirm:\n\n${link}\n\nThe link works for 15 minutes. Merging moves every device, project, team membership and address of this account into the other one, and the other account stays. If you did not ask for it, ignore this email: nothing changes until the link is confirmed.`,
      html: `<p>The Mental account ${escapeHtml(who)} asked to merge this account into it. If that was you, open the link, check what moves and confirm:</p><p><a href="${link}">${link}</a></p><p>The link works for 15 minutes. Merging moves every device, project, team membership and address of this account into the other one, and the other account stays. If you did not ask for it, ignore this email: nothing changes until the link is confirmed.</p>`,
    });
  } catch (error) {
    console.error("merge mail failed", error instanceof Error ? error.name : typeof error);
  }
  return ok();
}

interface Resolved {
  into: string;
  from: string;
  linkHash: string;
  merge: MergeRow | null;
}

/**
 * Checks a merge link against the signed-in account and finds the account that would be merged
 * away. A link whose merge already started (it failed midway) resolves through its merge row,
 * because by then the address belongs to the surviving account.
 *
 * @throws 401 without a session; 410 `gone` for an unknown, expired or used link, or when the
 * address no longer belongs to another account; 403 when the link was requested by another account.
 */
async function resolveLink(ctx: Ctx, token: unknown): Promise<Resolved> {
  const { accountId } = await requireSession(ctx);
  const dead = () => new ApiError(410, "gone", "This merge link is invalid, expired or already used. Ask for a new one.");
  if (!isToken(token, "mtl_lnk_")) throw dead();
  const linkHash = await sha256Hex(token);
  const link = await ctx.env.DB.prepare(
    "SELECT email_norm, account_id, target_account_id FROM login_links WHERE token_hash = ? AND purpose = 'merge' AND used_at IS NULL AND expires_at > ?",
  )
    .bind(linkHash, Date.now())
    .first<{ email_norm: string; account_id: string | null; target_account_id: string | null }>();
  if (!link) throw dead();
  if (link.account_id !== accountId) {
    throw new ApiError(403, "forbidden", "This merge link was requested by a different account. Sign in to the account that asked for it, or ask for a new link.");
  }
  const row = await ctx.env.DB.prepare("SELECT * FROM account_merges WHERE link_hash = ?").bind(linkHash).first<Record<string, unknown>>();
  if (row) {
    const merge = toRow(row);
    return { into: accountId, from: merge.from, linkHash, merge };
  }
  // The address must still belong to the account the link was made for.
  const other = await ctx.env.DB.prepare(
    `SELECT e.account_id FROM account_emails e JOIN accounts a ON a.id = e.account_id
     WHERE e.email_norm = ? AND e.account_id = ? AND e.verified_at IS NOT NULL AND e.account_id != ? AND a.deleted_at IS NULL AND a.merging_at IS NULL`,
  )
    .bind(link.email_norm, link.target_account_id, accountId)
    .first<{ account_id: string }>();
  if (!other) throw dead();
  return { into: accountId, from: other.account_id, linkHash, merge: null };
}

const RANK: Record<string, number> = { owner: 3, admin: 2, member: 1 };

/** What a merge would move, for the confirmation page and for the stored summary. */
async function describe(env: Env, from: string, into: string) {
  const [emails, devices, projects, teamsB, teamsA, entitlements, invites, intoEmails, account] = await env.DB.batch([
    env.DB.prepare("SELECT email_norm AS email, verified_at FROM account_emails WHERE account_id = ? ORDER BY email_norm").bind(from),
    env.DB.prepare("SELECT id, name, platform, revoked_at FROM devices WHERE account_id = ? ORDER BY created_at, id").bind(from),
    env.DB.prepare(
      "SELECT id, name, kind FROM projects WHERE owner_type = 'account' AND owner_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
    ).bind(from),
    env.DB.prepare(
      `SELECT t.id, t.name, m.role, m.status FROM team_members m JOIN teams t ON t.id = m.team_id
       WHERE m.account_id = ? AND m.status = 'active' ORDER BY t.name`,
    ).bind(from),
    env.DB.prepare("SELECT team_id, role, status FROM team_members WHERE account_id = ?").bind(into),
    env.DB.prepare(
      "SELECT feature, ends_at FROM entitlements WHERE owner_type = 'account' AND owner_id = ? ORDER BY starts_at",
    ).bind(from),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM invites WHERE accepted_at IS NULL AND revoked_at IS NULL
         AND (invited_by = ?1 OR email_norm IN (SELECT email_norm FROM account_emails WHERE account_id = ?1))`,
    ).bind(from),
    env.DB.prepare(
      "SELECT email_norm AS email FROM account_emails WHERE account_id = ? AND verified_at IS NOT NULL ORDER BY is_primary DESC, email_norm",
    ).bind(into),
    env.DB.prepare("SELECT display_name FROM accounts WHERE id = ?").bind(from),
  ]);
  const mineByTeam = new Map((teamsA.results as { team_id: string; role: string; status: string }[]).map((t) => [t.team_id, t]));
  const teams = (teamsB.results as { id: string; name: string; role: string }[]).map((t) => {
    const mine = mineByTeam.get(t.id);
    // The same rule the move applies: both active, the higher role stays; otherwise the active side decides.
    const role = !mine || mine.status !== "active" ? t.role : (RANK[mine.role] ?? 1) >= (RANK[t.role] ?? 1) ? mine.role : t.role;
    return { id: t.id, name: t.name, role: t.role, becomes: role, already_member: mine?.status === "active" };
  });
  return {
    emails: emails.results as { email: string; verified_at: number | null }[],
    devices: (devices.results as { id: string; name: string; platform: string | null; revoked_at: number | null }[]).map((d) => ({
      id: d.id,
      name: d.name,
      platform: d.platform,
      revoked: d.revoked_at !== null,
    })),
    projects: projects.results as { id: string; name: string; kind: string }[],
    teams,
    entitlements: (entitlements.results as { feature: string; ends_at: number | null }[]).length,
    invites_revoked: (invites.results[0] as { n: number }).n,
    display_name: (account.results[0] as { display_name: string | null } | undefined)?.display_name ?? null,
    keeps: (intoEmails.results as { email: string }[]).map((e) => e.email),
  };
}

/**
 * GET /v1/dash/account/merge/preview?token=: exactly what the merge would move, for the
 * confirmation page. Needs the session of the account that asked for the link.
 */
export async function previewMerge(ctx: Ctx): Promise<Response> {
  const { into, from, merge } = await resolveLink(ctx, ctx.url.searchParams.get("token"));
  const detail = await describe(ctx.env, from, into);
  return ok({
    from: {
      emails: detail.emails,
      devices: detail.devices,
      projects: detail.projects,
      teams: detail.teams,
      entitlements: detail.entitlements,
      invites_revoked: detail.invites_revoked,
      display_name: detail.display_name,
    },
    into: { emails: detail.keeps },
    resumable: merge !== null,
  });
}

/**
 * POST /auth/merge/confirm: runs the merge (Appendix F9). Needs the session of the account that
 * asked for the link. See {@link runMerge} for the order and the retry rules. A merge that stopped
 * midway is finished by confirming again with the same link, or by the hourly cleanup.
 *
 * @throws 409 `conflict` when either account is in another merge, or this merge is still running.
 */
export async function confirmMerge(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const { into, from, linkHash, merge: existing } = await resolveLink(ctx, body.token);
  await shield(ctx.env, `mergeconfirm:${into}`);
  const now = Date.now();
  let merge = existing;
  if (merge) {
    if (now - merge.touchedAt < TAKEOVER_MS) throw new ApiError(409, "conflict", "This merge is already running. Wait a minute and check the dashboard.");
  } else {
    await refuseGitHubLinked(ctx.env, from);
    merge = await lockMerge(ctx.env, from, into, linkHash, now);
  }
  try {
    await runMerge(ctx.env, merge);
  } catch (error) {
    // Before the D1 batch ran nothing moved, so B is unlocked and the same link can be used again.
    // After it, the rows are A's and the merge only has the spaces left to rewrite: it stays
    // locked, and confirming again (or the hourly cleanup) finishes it.
    await unwindIfUnmoved(ctx.env, merge.id).catch(() => undefined);
    // This request is over, so a retry (or the hourly cleanup) may take the merge over at once.
    await ctx.env.DB.prepare("UPDATE account_merges SET touched_at = 0 WHERE id = ?").bind(merge.id).run().catch(() => undefined);
    throw error;
  }
  return ok({
    account: { id: into },
    merged: { emails: merge.summary.emails, devices: merge.summary.devices, projects: merge.summary.projects, teams: merge.summary.teams },
  });
}

/**
 * Step 1: locks B and records the merge, in one batch. `merging_at` makes B's sessions and
 * device requests answer 401. The insert is guarded, so neither account can be in two merges.
 *
 * @throws 409 `conflict` when an account is gone, locked, or already in a merge.
 */
async function lockMerge(env: Env, from: string, into: string, linkHash: string, now: number): Promise<MergeRow> {
  const detail = await describe(env, from, into);
  const summary: MergeSummary = {
    emails: detail.emails.map((e) => e.email),
    devices: detail.devices.filter((d) => !d.revoked).length,
    projects: detail.projects.length,
    teams: detail.teams.length,
  };
  const id = newId("mrg_");
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO account_merges (id, from_account_id, into_account_id, link_hash, state, summary_json, started_at, touched_at)
       SELECT ?1, ?2, ?3, ?4, 'locked', ?5, ?6, ?6
       WHERE NOT EXISTS (SELECT 1 FROM account_merges WHERE from_account_id IN (?2, ?3) OR into_account_id IN (?2, ?3))
         AND EXISTS (SELECT 1 FROM accounts WHERE id = ?2 AND deleted_at IS NULL AND merging_at IS NULL)
         AND EXISTS (SELECT 1 FROM accounts WHERE id = ?3 AND deleted_at IS NULL)`,
    ).bind(id, from, into, linkHash, JSON.stringify(summary), now),
    env.DB.prepare(
      "UPDATE accounts SET merging_at = ?2 WHERE id = ?1 AND deleted_at IS NULL AND merging_at IS NULL AND EXISTS (SELECT 1 FROM account_merges WHERE id = ?3)",
    ).bind(from, now, id),
  ]);
  if (inserted.meta.changes !== 1) throw new ApiError(409, "conflict", "One of the accounts is in another merge or is being deleted. Try again later.");
  return { id, from, into, linkHash, state: "locked", touchedAt: now, summary };
}

async function unwindIfUnmoved(env: Env, mergeId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT from_account_id FROM account_merges WHERE id = ? AND state = 'locked'")
    .bind(mergeId)
    .first<{ from_account_id: string }>();
  if (!row) return false;
  await env.DB.batch([
    env.DB.prepare("UPDATE accounts SET merging_at = NULL WHERE id = ? AND merging_at IS NOT NULL").bind(row.from_account_id),
    env.DB.prepare("DELETE FROM account_merges WHERE id = ? AND state = 'locked'").bind(mergeId),
  ]);
  return true;
}

/**
 * Steps 2 to 4 of a merge of `from` (B) into `into` (A). The caller did step 1 (the lock).
 *
 * 2. One D1 batch moves B's rows to A and flips the merge row to `moved`: addresses, devices
 *    (their tokens stay valid and now act as A), projects, entitlements, team and project
 *    memberships (both in one: the higher role and the more active status stay, so an owner stays
 *    an owner), pending invites to or from B are revoked, B's sessions are deleted. The same batch
 *    lists the spaces that may hold B's records. Skipped when the merge row already says `moved`.
 * 3. Every listed space rewrites B's records as A's ({@link SyncSpace.rewriteAuthor}); the entry is
 *    removed once its space is done. A deleted project's space is skipped.
 * 4. One batch writes the audit row `account.merge` and A's `account.merged` notice, spends the link
 *    and deletes B.
 *
 * Every step is safe to repeat: step 2 only moves rows that are still B's, step 3 only finds
 * records that are still B's, and step 4 writes its rows only while B exists.
 */
export async function runMerge(env: Env, merge: MergeRow): Promise<void> {
  const { id, from, into } = merge;
  if (!ACCOUNT_ID.test(from) || !ACCOUNT_ID.test(into)) throw new Error("malformed account id");
  if (merge.state === "locked") {
    await env.DB.batch(await moveStatements(env, merge, Date.now()));
  }
  const spaces = await env.DB.prepare("SELECT project_id FROM account_merge_spaces WHERE merge_id = ? ORDER BY project_id")
    .bind(id)
    .all<{ project_id: string }>();
  for (const { project_id } of spaces.results) {
    await spaceStub(env, project_id).rewriteAuthor(from, into);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM account_merge_spaces WHERE merge_id = ? AND project_id = ?").bind(id, project_id),
      env.DB.prepare("UPDATE account_merges SET touched_at = ? WHERE id = ?").bind(Date.now(), id),
    ]);
  }
  const alive = await env.DB.prepare("SELECT 1 AS yes FROM accounts WHERE id = ?").bind(from).first();
  await env.DB.batch([
    auditStatement(env, { actor: into, action: "account.merge", target: `account:${into}`, teamId: null, detail: `merged account:${from}`, onlyIf: `SELECT 1 FROM accounts WHERE id = '${from}'` }),
    env.DB.prepare(
      `INSERT INTO account_notices (id, account_id, kind, detail_json, created_at)
       SELECT ?1, ?2, 'account.merged', ?3, ?4 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ?5)`,
    ).bind(newId("ntc_"), into, JSON.stringify({ merged_account_id: from, ...merge.summary }), Date.now(), from),
    env.DB.prepare("UPDATE login_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL").bind(Date.now(), merge.linkHash),
    env.DB.prepare("DELETE FROM account_merge_spaces WHERE merge_id = ?").bind(id),
    env.DB.prepare("DELETE FROM account_merges WHERE id = ?").bind(id),
    env.DB.prepare("DELETE FROM accounts WHERE id = ?").bind(from),
  ]);
  if (alive) await announceMerge(env, merge);
}

/** Mails every verified address of the surviving account, B's former addresses included. */
async function announceMerge(env: Env, merge: MergeRow): Promise<void> {
  const former = merge.summary.emails;
  const list = former.length ? former.join(", ") : "the other account";
  const when = new Date().toISOString();
  await mailVerifiedEmails(env, merge.into, {
    subject: "Two Mental accounts were merged",
    text: `At ${when} two Mental accounts became one. The account that used ${list} was merged into this account. Its devices, projects, teams and addresses now belong here, signing in with any of those addresses opens this account, and the recovery code of the merged-away account no longer works.\n\nIf this was not you, sign in, sign out every browser, review your devices and passkeys and revoke any you do not know, and make a new recovery code in the dashboard.`,
    html: `<p>At ${when} two Mental accounts became one. The account that used ${escapeHtml(list)} was merged into this account. Its devices, projects, teams and addresses now belong here, signing in with any of those addresses opens this account, and the recovery code of the merged-away account no longer works.</p><p>If this was not you, sign in, sign out every browser, review your devices and passkeys and revoke any you do not know, and make a new recovery code in the dashboard.</p>`,
  });
}

/** Step 2's statements. All of them touch only rows that are still B's, so running them again changes nothing. */
async function moveStatements(env: Env, merge: MergeRow, now: number): Promise<D1PreparedStatement[]> {
  const q = (sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args);
  const b = merge.from;
  const a = merge.into;
  const passkeys = await env.DB.prepare("SELECT 1 AS yes FROM sqlite_master WHERE type = 'table' AND name = 'webauthn_credentials'").first();
  const teamRank = (col: string) => `CASE ${col} WHEN 'owner' THEN 3 WHEN 'admin' THEN 2 ELSE 1 END`;
  const statusRank = (col: string) => `CASE ${col} WHEN 'active' THEN 3 WHEN 'requested' THEN 2 ELSE 1 END`;
  return [
    // The spaces to rewrite are listed from the same tables, in the same transaction, as the moves.
    q(
      `INSERT OR IGNORE INTO account_merge_spaces (merge_id, project_id)
       SELECT ?1, id FROM projects WHERE owner_type = 'account' AND owner_id = ?2
       UNION SELECT ?1, project_id FROM project_members WHERE account_id = ?2`,
      merge.id,
      b,
    ),
    q(
      `UPDATE invites SET revoked_at = ?2 WHERE accepted_at IS NULL AND revoked_at IS NULL
         AND (invited_by = ?1 OR email_norm IN (SELECT email_norm FROM account_emails WHERE account_id = ?1))`,
      b,
      now,
    ),
    q("UPDATE invites SET invited_by = ?2 WHERE invited_by = ?1", b, a),
    q("UPDATE invites SET accepted_by = ?2 WHERE accepted_by = ?1", b, a),
    q("UPDATE accounts SET display_name = (SELECT display_name FROM accounts WHERE id = ?1) WHERE id = ?2 AND display_name IS NULL", b, a),
    // Addresses: A keeps its primary, so B's are demoted.
    q("UPDATE account_emails SET account_id = ?2, is_primary = 0 WHERE account_id = ?1", b, a),
    q("UPDATE devices SET account_id = ?2 WHERE account_id = ?1", b, a),
    q("UPDATE device_codes SET account_id = ?2 WHERE account_id = ?1", b, a),
    q("UPDATE join_tickets SET account_id = ?2 WHERE account_id = ?1", b, a),
    q("UPDATE account_notices SET account_id = ?2 WHERE account_id = ?1", b, a),
    ...(passkeys
      ? [
          q("UPDATE webauthn_credentials SET account_id = ?2 WHERE account_id = ?1", b, a),
          q("DELETE FROM webauthn_challenges WHERE account_id = ?1", b),
        ]
      : []),
    // Two personal projects cannot both be A's (one per account): B's becomes a plain project.
    q(
      `UPDATE projects SET kind = 'repo', name = substr(name, 1, 88) || ' (merged)'
       WHERE owner_type = 'account' AND owner_id = ?1 AND kind = 'personal'
         AND EXISTS (SELECT 1 FROM projects WHERE owner_type = 'account' AND owner_id = ?2 AND kind = 'personal')`,
      b,
      a,
    ),
    q("UPDATE projects SET owner_id = ?2 WHERE owner_type = 'account' AND owner_id = ?1", b, a),
    q("UPDATE entitlements SET owner_id = ?2 WHERE owner_type = 'account' AND owner_id = ?1", b, a),
    q("UPDATE teams SET created_by = ?2 WHERE created_by = ?1", b, a),
    q("UPDATE audit_log SET actor_account_id = ?2 WHERE actor_account_id = ?1", b, a),
    // Team roles: in a team both belong to, the higher role stays and an active row beats a removed one.
    q(
      `UPDATE team_members SET
         role = CASE
           WHEN team_members.status = 'active' AND b.status = 'active'
             THEN CASE WHEN ${teamRank("b.role")} > ${teamRank("team_members.role")} THEN b.role ELSE team_members.role END
           WHEN team_members.status != 'active' AND b.status = 'active' THEN b.role
           ELSE team_members.role END,
         status = CASE WHEN team_members.status = 'active' OR b.status = 'active' THEN 'active' ELSE 'removed' END,
         joined_at = MIN(team_members.joined_at, b.joined_at)
       FROM team_members AS b
       WHERE team_members.account_id = ?2 AND b.account_id = ?1 AND b.team_id = team_members.team_id`,
      b,
      a,
    ),
    q("DELETE FROM team_members WHERE account_id = ?1 AND team_id IN (SELECT team_id FROM team_members WHERE account_id = ?2)", b, a),
    q("UPDATE team_members SET account_id = ?2 WHERE account_id = ?1", b, a),
    // Project roles: the more active status stays; between two active rows a maintainer beats a member.
    q(
      `UPDATE project_members SET
         role = CASE
           WHEN ${statusRank("b.status")} > ${statusRank("project_members.status")} THEN b.role
           WHEN b.status = 'active' AND project_members.status = 'active' AND b.role = 'maintainer' THEN 'maintainer'
           ELSE project_members.role END,
         status = CASE WHEN ${statusRank("b.status")} > ${statusRank("project_members.status")} THEN b.status ELSE project_members.status END,
         had_access = MAX(project_members.had_access, b.had_access)
       FROM project_members AS b
       WHERE project_members.account_id = ?2 AND b.account_id = ?1 AND b.project_id = project_members.project_id`,
      b,
      a,
    ),
    q("DELETE FROM project_members WHERE account_id = ?1 AND project_id IN (SELECT project_id FROM project_members WHERE account_id = ?2)", b, a),
    q("UPDATE project_members SET account_id = ?2 WHERE account_id = ?1", b, a),
    q("UPDATE project_members SET added_by = ?2 WHERE added_by = ?1", b, a),
    q("DELETE FROM sessions WHERE account_id = ?1", b),
    // Last, so the flip and the moves commit together or not at all.
    q("UPDATE account_merges SET state = 'moved', touched_at = ?2 WHERE id = ?1", merge.id, now),
  ];
}

/**
 * Hourly cleanup: a merge idle for {@link STUCK_MERGE_MS} is finished when its rows already moved
 * (the person confirmed it, and undoing a half-rewritten set of spaces would be riskier than
 * finishing), or unwound (B unlocked) when nothing moved. A failure is logged and retried next hour.
 */
export async function finishStuckMerges(env: Env, now = Date.now()): Promise<void> {
  const { results } = await env.DB.prepare("SELECT * FROM account_merges WHERE touched_at < ? LIMIT 20")
    .bind(now - STUCK_MERGE_MS)
    .all<Record<string, unknown>>();
  for (const raw of results) {
    const merge = toRow(raw);
    try {
      if (merge.state === "locked") await unwindIfUnmoved(env, merge.id);
      else await runMerge(env, merge);
    } catch (error) {
      console.warn("stuck merge not finished; retrying next hour", merge.id, error);
    }
  }
}
