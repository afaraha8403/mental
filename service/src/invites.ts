import { type Ctx, requireDevice, requireSession, shield } from "./auth";
import { isToken, newId, newToken, sha256Hex } from "./crypto";
import { ApiError, ipKey, ok, readJson, requireString } from "./http";
import { normalizeEmail, rateKey } from "./login";
import { sendMail } from "./mail";
import { allocateCode } from "./device";
import { requireActivePro, teamPro } from "./entitlements";
import { auditStatement, teamHandles, teamManager } from "./teams";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TICKET_TTL_MS = 30 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Most invites one team may create per hour. */
const MAX_INVITES_PER_TEAM_HOUR = 30;
/** Most invites one mailbox (the address without its `+tag`) may receive per day, across all teams. */
const MAX_INVITES_PER_ADDRESS_DAY = 5;
/** Most invites one account may create per day, across all its teams. */
const MAX_INVITES_PER_ACCOUNT_DAY = 50;
/** Shortest gap between two mails of the same invite. */
const RESEND_GAP_MS = 60 * 1000;
const MAX_INVITE_PROJECTS = 10;

type Status = "pending" | "accepted" | "expired" | "revoked";

interface InviteRow {
  id: string;
  team_id: string;
  email_norm: string;
  role: "admin" | "member";
  project_ids: string;
  invited_by: string | null;
  expires_at: number;
  accepted_at: number | null;
  accepted_by: string | null;
  revoked_at: number | null;
  created_at: number;
}

function statusOf(row: Pick<InviteRow, "accepted_at" | "revoked_at" | "expires_at">, now = Date.now()): Status {
  if (row.accepted_at !== null) return "accepted";
  if (row.revoked_at !== null) return "revoked";
  return row.expires_at <= now ? "expired" : "pending";
}

function maskEmail(email: string): string {
  return `${email.slice(0, 1)}***${email.slice(email.indexOf("@"))}`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function ids(row: Pick<InviteRow, "project_ids">): string[] {
  try {
    const value = JSON.parse(row.project_ids);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** The invite list of a team for owners and admins: newest first, never with codes. */
export async function inviteRows(env: Env, teamId: string, handles: Map<string, string>) {
  const { results } = await env.DB.prepare(
    `SELECT id, email_norm, role, project_ids, invited_by, expires_at, accepted_at, revoked_at, created_at
     FROM invites WHERE team_id = ? ORDER BY created_at DESC, id LIMIT 100`,
  )
    .bind(teamId)
    .all<InviteRow>();
  const now = Date.now();
  return results.map((r) => ({
    id: r.id,
    email: r.email_norm,
    role: r.role,
    project_ids: ids(r),
    status: statusOf(r, now),
    expires_at: r.expires_at,
    created_at: r.created_at,
    invited_by: r.invited_by,
    inviter_handle: r.invited_by ? (handles.get(r.invited_by) ?? null) : null,
  }));
}

/** GET /v1/dash/teams/:id/invites. */
export async function listInvites(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { teamId } = await teamManager(ctx.env, accountId, ctx.params.id);
  return ok({ invites: await inviteRows(ctx.env, teamId, await teamHandles(ctx.env, teamId)) });
}

/**
 * Mails an invite link. Returns false (never throws) when delivery fails, because the link is also shown in the dashboard.
 *
 * The subject is fixed and the body names neither the team nor the inviter: both are
 * chosen by the sender, and this mail comes from Mental's own address, so any text
 * of theirs would carry Mental's authority (phishing text, links, look-alike names).
 * The join page, on our own origin, shows the team and the inviter after the link is opened.
 */
async function mailInvite(env: Env, to: string, link: string): Promise<boolean> {
  const text =
    "You have been invited to join a team on Mental.\n\n" +
    `Open this link and sign in as ${to} to see the details and accept:\n\n${link}\n\n` +
    "The link works once and expires in 7 days. If you do not expect this invite, ignore this email.";
  const html =
    "<p>You have been invited to join a team on Mental.</p>" +
    `<p>Open this link and sign in as ${escapeHtml(to)} to see the details and accept:</p><p><a href="${link}">${link}</a></p>` +
    "<p>The link works once and expires in 7 days. If you do not expect this invite, ignore this email.</p>";
  try {
    await sendMail(env, { to, subject: "You've been invited to a team on Mental", text, html });
    return true;
  } catch (error) {
    // Log only the error class: a provider error message can echo the recipient address.
    console.error("invite mail failed", error instanceof Error ? error.name : typeof error);
    return false;
  }
}

async function teamName(env: Env, teamId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT name FROM teams WHERE id = ?").bind(teamId).first<{ name: string }>();
  return row?.name ?? "a team";
}

/**
 * POST /v1/dash/teams/:id/invites. The previous pending invites for the same
 * address in this team are revoked, so one address has one live link. The raw
 * link is returned once and stored only as a hash.
 */
export async function createInvite(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const actor = await teamManager(ctx.env, accountId, ctx.params.id);
  requireActivePro(await teamPro(ctx.env, actor.teamId), "This team has no active Pro entitlement");
  await shield(ctx.env, `invite:${accountId}`);
  const body = await readJson(ctx.request);
  const email = normalizeEmail(body.email);
  if (!email) throw new ApiError(400, "bad_request", "A valid email address is required");
  if (body.role !== "admin" && body.role !== "member") {
    throw new ApiError(400, "bad_request", "role must be admin or member");
  }
  const projectIds = body.project_ids ?? [];
  if (
    !Array.isArray(projectIds) ||
    projectIds.length > MAX_INVITE_PROJECTS ||
    projectIds.some((p) => typeof p !== "string")
  ) {
    throw new ApiError(400, "bad_request", `project_ids must be an array of at most ${MAX_INVITE_PROJECTS} project ids`);
  }
  const unique = [...new Set(projectIds as string[])];
  if (unique.length > 0) {
    const found = await ctx.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM projects WHERE owner_type = 'team' AND owner_id = ? AND deleted_at IS NULL AND id IN (${unique.map(() => "?").join(",")})`,
    )
      .bind(actor.teamId, ...unique)
      .first<{ n: number }>();
    if (found?.n !== unique.length) {
      throw new ApiError(400, "bad_request", "project_ids must name projects of this team");
    }
  }

  const now = Date.now();
  // The address cap counts the mailbox, so `a+1@x`, `a+2@x` ... share one budget.
  const mailbox = rateKey(email);
  const at = mailbox.indexOf("@");
  const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
  const variants = `${likeEscape(mailbox.slice(0, at))}+%${likeEscape(mailbox.slice(at))}`;
  const limits = await ctx.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM invites WHERE team_id = ?1 AND created_at > ?3) AS team_hour,
            (SELECT COUNT(*) FROM invites WHERE (email_norm = ?2 OR email_norm LIKE ?5 ESCAPE '\\') AND created_at > ?4) AS address_day,
            (SELECT COUNT(*) FROM invites WHERE invited_by = ?6 AND created_at > ?4) AS account_day`,
  )
    .bind(actor.teamId, mailbox, now - HOUR_MS, now - DAY_MS, variants, accountId)
    .first<{ team_hour: number; address_day: number; account_day: number }>();
  if (
    (limits?.team_hour ?? 0) >= MAX_INVITES_PER_TEAM_HOUR ||
    (limits?.address_day ?? 0) >= MAX_INVITES_PER_ADDRESS_DAY ||
    (limits?.account_day ?? 0) >= MAX_INVITES_PER_ACCOUNT_DAY
  ) {
    throw new ApiError(429, "rate_limited", "Too many invites. Try again later.");
  }

  const id = newId("inv_");
  const code = newToken("mtl_inv_");
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      "UPDATE invites SET revoked_at = ? WHERE team_id = ? AND email_norm = ? AND accepted_at IS NULL AND revoked_at IS NULL",
    ).bind(now, actor.teamId, email),
    ctx.env.DB.prepare(
      `INSERT INTO invites (id, team_id, email_norm, role, project_ids, code_hash, invited_by, expires_at, created_at, last_sent_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, actor.teamId, email, body.role, JSON.stringify(unique), await sha256Hex(code), accountId, now + INVITE_TTL_MS, now, now),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "invite.create",
      target: `invite:${id}`,
      teamId: actor.teamId,
      detail: `${email} ${body.role}`,
    }),
  ]);

  const link = `${ctx.url.origin}/join/${code}`;
  const mailed = await mailInvite(ctx.env, email, link);
  return ok({
    invite: { id, link, email, role: body.role, project_ids: unique, expires_at: now + INVITE_TTL_MS, mailed },
  });
}

/** Loads an invite for a manager of its team. @throws 403 for a missing invite or a non-manager. */
async function managedInvite(ctx: Ctx, accountId: string): Promise<InviteRow> {
  const row = await ctx.env.DB.prepare(
    `SELECT id, team_id, email_norm, role, project_ids, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at
     FROM invites WHERE id = ?`,
  )
    .bind(ctx.params.id)
    .first<InviteRow>();
  if (!row) throw new ApiError(403, "forbidden");
  await teamManager(ctx.env, accountId, row.team_id);
  return row;
}

/** POST /v1/dash/invites/:id/revoke. Idempotent; an accepted invite cannot be revoked (409). */
export async function revokeInvite(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const invite = await managedInvite(ctx, accountId);
  if (invite.accepted_at !== null) throw new ApiError(409, "conflict", "This invite was already accepted");
  if (invite.revoked_at !== null) return ok();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL AND accepted_at IS NULL").bind(
      Date.now(),
      invite.id,
    ),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "invite.revoke",
      target: `invite:${invite.id}`,
      teamId: invite.team_id,
      detail: invite.email_norm,
    }),
  ]);
  return ok();
}

/**
 * POST /v1/dash/invites/:id/resend. Rotates the code (the old link dies),
 * restarts the 7-day expiry and mails the new link.
 *
 * @throws 409 for an accepted or revoked invite, 429 when mailed less than a minute ago.
 */
export async function resendInvite(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const invite = await managedInvite(ctx, accountId);
  requireActivePro(await teamPro(ctx.env, invite.team_id), "This team has no active Pro entitlement");
  if (invite.accepted_at !== null || invite.revoked_at !== null) {
    throw new ApiError(409, "conflict", "Only a pending or expired invite can be resent");
  }
  const now = Date.now();
  const code = newToken("mtl_inv_");
  // The audit row rides in the same batch and is written only when the update matched.
  const [res] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `UPDATE invites SET code_hash = ?, expires_at = ?, last_sent_at = ?
       WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND last_sent_at <= ?`,
    ).bind(await sha256Hex(code), now + INVITE_TTL_MS, now, invite.id, now - RESEND_GAP_MS),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "invite.resend",
      target: `invite:${invite.id}`,
      teamId: invite.team_id,
      detail: invite.email_norm,
      onlyIf: "SELECT 1 WHERE changes() = 1",
    }),
  ]);
  if (res.meta.changes !== 1) throw new ApiError(429, "rate_limited", "This invite was mailed a moment ago. Wait a minute.");

  const link = `${ctx.url.origin}/join/${code}`;
  const mailed = await mailInvite(ctx.env, invite.email_norm, link);
  return ok({ invite: { id: invite.id, link, email: invite.email_norm, expires_at: now + INVITE_TTL_MS, mailed } });
}

/** SQL for the claim: the invite's sender is still an active owner or admin of its team. */
const MANAGER_INVITER = `EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = invites.team_id AND m.account_id = invites.invited_by
  AND m.status = 'active' AND m.role IN ('owner', 'admin'))`;

async function inviterIsManager(env: Env, invite: InviteRow): Promise<boolean> {
  if (!invite.invited_by) return false;
  const row = await env.DB.prepare(
    "SELECT 1 AS yes FROM team_members WHERE team_id = ? AND account_id = ? AND status = 'active' AND role IN ('owner', 'admin')",
  )
    .bind(invite.team_id, invite.invited_by)
    .first();
  return Boolean(row);
}

async function inviteByCode(ctx: Ctx, code: string): Promise<InviteRow> {
  if (!isToken(code, "mtl_inv_")) throw new ApiError(404, "not_found", "Unknown invite");
  const row = await ctx.env.DB.prepare(
    `SELECT id, team_id, email_norm, role, project_ids, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at
     FROM invites WHERE code_hash = ?`,
  )
    .bind(await sha256Hex(code))
    .first<InviteRow>();
  if (!row) throw new ApiError(404, "not_found", "Unknown invite");
  return row;
}

/**
 * GET /v1/invites/:code: the public summary the join page shows before
 * sign-in. Reveals only what the code's holder needs; project names only
 * while the invite is still pending.
 */
export async function inviteSummary(ctx: Ctx): Promise<Response> {
  await shield(ctx.env, `invinfo:${ipKey(ctx.request)}`);
  const invite = await inviteByCode(ctx, ctx.params.code);
  const status = statusOf(invite);
  const handles = await teamHandles(ctx.env, invite.team_id);
  const projectIds = status === "pending" ? ids(invite) : [];
  const names =
    projectIds.length === 0
      ? []
      : (
          await ctx.env.DB.prepare(
            `SELECT name FROM projects WHERE owner_type = 'team' AND owner_id = ? AND deleted_at IS NULL AND id IN (${projectIds.map(() => "?").join(",")}) ORDER BY created_at, id`,
          )
            .bind(invite.team_id, ...projectIds)
            .all<{ name: string }>()
        ).results.map((r) => r.name);
  return ok({
    invite: {
      team_name: await teamName(ctx.env, invite.team_id),
      inviter_handle: invite.invited_by ? (handles.get(invite.invited_by) ?? null) : null,
      email_masked: maskEmail(invite.email_norm),
      projects: names,
      status,
    },
  });
}

interface TicketedProject {
  id: string;
  name: string;
  origins: string[];
  join_ticket: string;
}

/** Loads the live projects of a team that an account actively belongs to, with origins. */
async function activeProjects(env: Env, teamId: string, accountId: string, wanted: string[]) {
  if (wanted.length === 0) return [];
  const marks = wanted.map(() => "?").join(",");
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.name FROM projects p
     WHERE p.owner_type = 'team' AND p.owner_id = ? AND p.deleted_at IS NULL AND p.id IN (${marks})
       AND EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.account_id = ? AND m.status = 'active')`,
  )
    .bind(teamId, ...wanted, accountId)
    .all<{ id: string; name: string }>();
  const byId = new Map(results.map((r) => [r.id, r]));
  return wanted.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

async function originsOf(env: Env, projectId: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT origin_norm FROM project_origins WHERE project_id = ? ORDER BY origin_norm")
    .bind(projectId)
    .all<{ origin_norm: string }>();
  return results.map((r) => r.origin_norm);
}

/** Mints one join ticket per project (statements to run, plus what to return). */
async function mintTickets(
  env: Env,
  accountId: string,
  projects: { id: string; name: string }[],
  guard: string | null,
  guardBinds: unknown[],
) {
  const now = Date.now();
  const statements: D1PreparedStatement[] = [];
  const out: TicketedProject[] = [];
  for (const p of projects) {
    const ticket = newToken("mtl_join_");
    const insert = `INSERT INTO join_tickets (id, account_id, project_id, code_hash, expires_at) SELECT ?, ?, ?, ?, ?${guard ? ` WHERE ${guard}` : ""}`;
    statements.push(
      env.DB.prepare(insert).bind(newId("jt_"), accountId, p.id, await sha256Hex(ticket), now + TICKET_TTL_MS, ...guardBinds),
    );
    out.push({ id: p.id, name: p.name, origins: await originsOf(env, p.id), join_ticket: ticket });
  }
  return { statements, out };
}

function acceptResponse(team: { id: string; name: string }, projects: TicketedProject[]): Response {
  return ok({
    join_ticket: projects[0]?.join_ticket ?? null,
    expires_at: projects.length > 0 ? Date.now() + TICKET_TTL_MS : null,
    team,
    projects,
  });
}

/**
 * POST /v1/dash/invites/:code/accept.
 *
 * - The caller needs a verified email equal to the invite's address (403 `email_mismatch`).
 * - Expired or revoked (or accepted by another account): 410 `gone`. So is an
 *   invite whose sender is no longer an active owner or admin of the team.
 * - The first accept claims the invite and, in one batch, creates the team
 *   membership, the listed project memberships, one join ticket per project and
 *   the audit rows. An existing active member keeps their role.
 * - A repeat accept by the same account changes nothing and returns fresh
 *   tickets for the projects they are still in (the ticket is shown once, so a
 *   closed tab needs a new one).
 */
export async function acceptInvite(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shield(ctx.env, `invacc:${ipKey(ctx.request)}`);
  const first = await inviteByCode(ctx, ctx.params.code);
  const mine = await ctx.env.DB.prepare(
    "SELECT 1 AS yes FROM account_emails WHERE account_id = ? AND email_norm = ? AND verified_at IS NOT NULL",
  )
    .bind(accountId, first.email_norm)
    .first();
  if (!mine) throw new ApiError(403, "email_mismatch", "This invite was sent to a different address");

  const team = { id: first.team_id, name: await teamName(ctx.env, first.team_id) };
  const gone = () => new ApiError(410, "gone", "This invite is no longer valid");
  let invite = first;
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = Date.now();
    if (invite.accepted_at !== null) {
      if (invite.accepted_by !== accountId) throw gone();
      return reAccept(ctx.env, invite, accountId, team);
    }
    if (invite.revoked_at !== null || invite.expires_at <= now) throw gone();
    // An invite carries its sender's authority only while the sender still holds it.
    if (!(await inviterIsManager(ctx.env, invite))) throw gone();

    const wanted = ids(invite);
    const live = wanted.length === 0 ? [] : (
      await ctx.env.DB.prepare(
        `SELECT id, name FROM projects WHERE owner_type = 'team' AND owner_id = ? AND deleted_at IS NULL AND id IN (${wanted.map(() => "?").join(",")})`,
      )
        .bind(invite.team_id, ...wanted)
        .all<{ id: string; name: string }>()
    ).results;
    const liveById = new Map(live.map((p) => [p.id, p]));
    const projects = wanted.flatMap((id) => (liveById.has(id) ? [liveById.get(id)!] : []));

    const beforeTeam = await ctx.env.DB.prepare("SELECT status FROM team_members WHERE team_id = ? AND account_id = ?")
      .bind(invite.team_id, accountId)
      .first<{ status: string }>();
    const beforeProjects = new Map(
      (
        await ctx.env.DB.prepare("SELECT project_id, status FROM project_members WHERE account_id = ?")
          .bind(accountId)
          .all<{ project_id: string; status: string }>()
      ).results.map((r) => [r.project_id, r.status]),
    );

    // Every statement after the claim is guarded by it, so a lost race writes nothing.
    // The nonce is per request: two parallel accepts by the same account in the same
    // millisecond write equal accepted_by and accepted_at, but only one writes this value.
    const nonce = newId("clm_");
    const claim = "EXISTS (SELECT 1 FROM invites WHERE id = ? AND claim_nonce = ?)";
    const claimBinds = [invite.id, nonce];
    const tickets = await mintTickets(ctx.env, accountId, projects, claim, claimBinds);
    const statements: D1PreparedStatement[] = [
      ctx.env.DB.prepare(
        `UPDATE invites SET accepted_at = ?, accepted_by = ?, claim_nonce = ?
         WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
           AND ${MANAGER_INVITER}`,
      ).bind(now, accountId, nonce, invite.id, now),
      ctx.env.DB.prepare(
        `INSERT INTO team_members (team_id, account_id, role, status, joined_at) SELECT ?, ?, ?, 'active', ? WHERE ${claim}
         ON CONFLICT (team_id, account_id) DO UPDATE SET status = 'active', role = excluded.role WHERE team_members.status = 'removed'`,
      ).bind(invite.team_id, accountId, invite.role, now, ...claimBinds),
    ];
    for (const p of projects) {
      statements.push(
        ctx.env.DB.prepare(
          `INSERT INTO project_members (project_id, account_id, role, status, added_by) SELECT ?, ?, 'member', 'active', ? WHERE ${claim}
           ON CONFLICT (project_id, account_id) DO UPDATE SET role = 'member', status = 'active', added_by = excluded.added_by WHERE project_members.status != 'active'`,
        ).bind(p.id, accountId, invite.invited_by, ...claimBinds),
      );
    }
    statements.push(...tickets.statements);
    if (beforeTeam?.status !== "active") {
      statements.push(
        auditStatement(ctx.env, {
          actor: accountId,
          action: "team.member.join",
          target: `account:${accountId}`,
          teamId: invite.team_id,
          detail: invite.role,
          onlyIf: `SELECT 1 FROM invites WHERE id = '${invite.id}' AND claim_nonce = '${nonce}'`,
        }),
      );
    }
    for (const p of projects) {
      if (beforeProjects.get(p.id) === "active") continue;
      statements.push(
        auditStatement(ctx.env, {
          actor: accountId,
          action: "project.member.add",
          target: `project:${p.id}`,
          teamId: invite.team_id,
          detail: `account:${accountId} member`,
          onlyIf: `SELECT 1 FROM invites WHERE id = '${invite.id}' AND claim_nonce = '${nonce}'`,
        }),
      );
    }
    statements.push(
      auditStatement(ctx.env, {
        actor: accountId,
        action: "invite.accept",
        target: `invite:${invite.id}`,
        teamId: invite.team_id,
        detail: invite.email_norm,
        onlyIf: `SELECT 1 FROM invites WHERE id = '${invite.id}' AND claim_nonce = '${nonce}'`,
      }),
    );

    const results = await ctx.env.DB.batch(statements);
    if (results[0].meta.changes === 1) return acceptResponse(team, tickets.out);
    // Lost the claim to a parallel request: reload and answer from the new state.
    invite = await inviteByCode(ctx, ctx.params.code);
  }
  throw gone();
}

async function reAccept(env: Env, invite: InviteRow, accountId: string, team: { id: string; name: string }): Promise<Response> {
  const inTeam = await env.DB.prepare(
    "SELECT 1 AS yes FROM team_members WHERE team_id = ? AND account_id = ? AND status = 'active'",
  )
    .bind(invite.team_id, accountId)
    .first();
  if (!inTeam) throw new ApiError(410, "gone", "This invite is no longer valid");
  const projects = await activeProjects(env, invite.team_id, accountId, ids(invite));
  const tickets = await mintTickets(env, accountId, projects, null, []);
  if (tickets.statements.length > 0) await env.DB.batch(tickets.statements);
  return acceptResponse(team, tickets.out);
}

/** Loads a join ticket and the project it opens. */
interface TicketRow {
  id: string;
  account_id: string;
  project_id: string;
  expires_at: number;
  used_at: number | null;
}

async function ticketByCode(env: Env, code: unknown): Promise<TicketRow | null> {
  if (!isToken(code, "mtl_join_")) return null;
  return env.DB.prepare("SELECT id, account_id, project_id, expires_at, used_at FROM join_tickets WHERE code_hash = ?")
    .bind(await sha256Hex(code))
    .first<TicketRow>();
}

/** Describes a ticket's project if the ticket's account is still admitted. */
async function ticketProject(env: Env, ticket: TicketRow) {
  const project = await env.DB.prepare(
    `SELECT p.id, p.name, p.kind, p.owner_type FROM projects p
     WHERE p.id = ?1 AND p.deleted_at IS NULL AND EXISTS (
       SELECT 1 FROM project_members m JOIN team_members t ON t.team_id = p.owner_id AND t.account_id = m.account_id AND t.status = 'active'
       WHERE m.project_id = p.id AND m.account_id = ?2 AND m.status = 'active')`,
  )
    .bind(ticket.project_id, ticket.account_id)
    .first<{ id: string; name: string; kind: string; owner_type: string }>();
  if (!project) return null;
  return { ...project, origins: await originsOf(env, project.id) };
}

/**
 * POST /v1/join/start: starts a device grant for `mental join` on a machine
 * with no credentials. The code is tied to the ticket's account, so only a
 * session (or paired device) of that account can approve it.
 *
 * @throws 404 for an unknown ticket, 410 for a used or expired one.
 */
export async function joinStart(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const name = requireString(body.name, "name", 64);
  const platform = body.platform === undefined || body.platform === null ? null : requireString(body.platform, "platform", 64);
  await shield(ctx.env, `joinstart:${ipKey(ctx.request)}`);
  const ticket = await ticketByCode(ctx.env, body.join_ticket);
  if (!ticket) throw new ApiError(404, "not_found", "Unknown join ticket");
  if (ticket.used_at !== null || ticket.expires_at <= Date.now()) {
    throw new ApiError(410, "gone", "This join ticket was used or has expired");
  }
  const project = await ticketProject(ctx.env, ticket);
  if (!project) throw new ApiError(410, "gone", "This join ticket is no longer valid");
  const code = await allocateCode(ctx, name, platform, ticket.id);
  return ok({ ...code, project: { id: project.id, name: project.name, origins: project.origins } });
}

/**
 * POST /v1/join/redeem: a paired device spends a join ticket and learns which
 * project to bind. The device must belong to the ticket's account.
 *
 * @throws 403 for an unknown ticket or one of another account, 410 for a used,
 * expired or no-longer-valid one.
 */
export async function joinRedeem(ctx: Ctx): Promise<Response> {
  const device = await requireDevice(ctx);
  const body = await readJson(ctx.request);
  const ticket = await ticketByCode(ctx.env, body.join_ticket);
  if (!ticket || ticket.account_id !== device.accountId) throw new ApiError(403, "forbidden");
  const project = await ticketProject(ctx.env, ticket);
  if (ticket.used_at !== null || ticket.expires_at <= Date.now() || !project) {
    throw new ApiError(410, "gone", "This join ticket was used or has expired");
  }
  const res = await ctx.env.DB.prepare(
    "UPDATE join_tickets SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?",
  )
    .bind(Date.now(), ticket.id, Date.now())
    .run();
  if (res.meta.changes !== 1) throw new ApiError(410, "gone", "This join ticket was used or has expired");
  return ok({ project });
}
