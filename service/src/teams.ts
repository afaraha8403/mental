import { type Ctx, requireSession, shield } from "./auth";
import { newId } from "./crypto";
import { accountPro, ownerLapseStatement, requireActivePro, teamPro } from "./entitlements";
import { ApiError, ok, readJson, requireString } from "./http";
import { type DeleteOptions, deleteProjectData, ownedProject, validOrigin } from "./projects";
import { inviteRows } from "./invites";
import { liveSpace, spaceStub } from "./spaces";

/** Roles a team member can hold. */
export type TeamRole = "owner" | "admin" | "member";
const TEAM_ROLES: readonly string[] = ["owner", "admin", "member"];

/** Most teams one account may own at once. */
export const MAX_TEAMS_OWNED = 10;
/** Most live projects one team may hold. */
export const MAX_PROJECTS_PER_TEAM = 50;
const MAX_NAME = 100;
// A team or project name goes into mail subjects, so no control characters.
const CONTROL = /[\x00-\x1f\x7f]/;

/** Reads a 1-100 character name without control characters. @throws 400 otherwise. */
export function readName(value: unknown, field = "name"): string {
  const name = requireString(value, field, MAX_NAME);
  if (CONTROL.test(name)) throw new ApiError(400, "bad_request", `${field} must not contain control characters`);
  return name;
}

/** A prepared audit_log insert, to run inside the same batch as the change it records. */
export function auditStatement(
  env: Env,
  e: {
    actor: string | null;
    action: string;
    target: string;
    teamId: string | null;
    detail?: string;
    /** Writes the row only when this guard SQL returns a row (it takes no parameters). */
    onlyIf?: string;
  },
): D1PreparedStatement {
  const columns = "(id, actor_account_id, action, target, at, team_id, detail)";
  const sql = e.onlyIf
    ? `INSERT INTO audit_log ${columns} SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (${e.onlyIf})`
    : `INSERT INTO audit_log ${columns} VALUES (?, ?, ?, ?, ?, ?, ?)`;
  return env.DB.prepare(sql).bind(newId("aud_"), e.actor, e.action, e.target, Date.now(), e.teamId, e.detail ?? null);
}

/**
 * Computes the handle of every account that ever belonged to the team
 * (removed members included, so a handle never shifts when someone leaves).
 *
 * A handle is the account display name, the local part of the primary
 * email, or the login on the code platform. It is unique within the team, case-insensitively: the member who
 * joined first keeps the plain handle and later ones get `-2`, `-3`, ...
 */
export async function teamHandles(env: Env, teamId: string): Promise<Map<string, string>> {
  const { results } = await env.DB.prepare(
    `SELECT tm.account_id, a.display_name,
       (SELECT e.email_norm FROM account_emails e WHERE e.account_id = tm.account_id ORDER BY e.is_primary DESC, e.email_norm LIMIT 1) AS email,
       (SELECT c.login FROM connections c WHERE c.account_id = tm.account_id ORDER BY c.provider LIMIT 1) AS login
     FROM team_members tm JOIN accounts a ON a.id = tm.account_id
     WHERE tm.team_id = ? ORDER BY tm.joined_at, tm.account_id`,
  )
    .bind(teamId)
    .all<{ account_id: string; display_name: string | null; email: string | null; login: string | null }>();
  const taken = new Set<string>();
  const out = new Map<string, string>();
  for (const row of results) {
    const base = row.display_name || row.email?.split("@")[0] || row.login || "member";
    let handle = base;
    for (let n = 2; taken.has(handle.toLowerCase()); n++) handle = `${base}-${n}`;
    taken.add(handle.toLowerCase());
    out.set(row.account_id, handle);
  }
  return out;
}

/** The viewer's active team membership. */
export interface TeamAccess {
  teamId: string;
  role: TeamRole;
}

/**
 * Loads the caller's active membership of a team.
 *
 * @throws 403 for a missing team, a non-member and a removed member (the three look the same).
 */
export async function teamAccess(env: Env, accountId: string, teamId: string): Promise<TeamAccess> {
  const row = await env.DB.prepare(
    "SELECT role FROM team_members WHERE team_id = ? AND account_id = ? AND status = 'active'",
  )
    .bind(teamId, accountId)
    .first<{ role: TeamRole }>();
  if (!row) throw new ApiError(403, "forbidden");
  return { teamId, role: row.role };
}

/** Like {@link teamAccess}, but only owners and admins pass. @throws 403 for a plain member. */
export async function teamManager(env: Env, accountId: string, teamId: string): Promise<TeamAccess> {
  const access = await teamAccess(env, accountId, teamId);
  if (access.role === "member") throw new ApiError(403, "forbidden");
  return access;
}

/** Slug for a team name: lowercase letters and digits separated by single dashes. */
function slugOf(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return base || "team";
}

/** POST /v1/dash/teams: creates a team; the caller becomes its owner. */
export async function createTeam(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shield(ctx.env, `team:${accountId}`);
  const name = readName((await readJson(ctx.request)).name);
  requireActivePro(await accountPro(ctx.env, accountId), "Pro is required to create a team");
  const owned = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM team_members WHERE account_id = ? AND role = 'owner' AND status = 'active'",
  )
    .bind(accountId)
    .first<{ n: number }>();
  if ((owned?.n ?? 0) >= MAX_TEAMS_OWNED) {
    throw new ApiError(409, "team_limit", `An account can own at most ${MAX_TEAMS_OWNED} teams`);
  }
  const id = newId("team_");
  const now = Date.now();
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = attempt === 0 ? slugOf(name) : `${slugOf(name)}-${id.slice(5, 9).toLowerCase()}${attempt > 1 ? attempt : ""}`;
    const statements = [
      ctx.env.DB.prepare("INSERT INTO teams (id, name, slug, created_by, created_at) VALUES (?, ?, ?, ?, ?)").bind(
        id,
        name,
        slug,
        accountId,
        now,
      ),
      ctx.env.DB.prepare(
        "INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES (?, ?, 'owner', 'active', ?)",
      ).bind(id, accountId, now),
      auditStatement(ctx.env, { actor: accountId, action: "team.create", target: `team:${id}`, teamId: id }),
    ];
    try {
      await ctx.env.DB.batch(statements);
      return ok({ team: { id, name, slug, role: "owner" } });
    } catch (error) {
      if (!String(error).includes("UNIQUE")) throw error; // retry only a slug collision
    }
  }
  throw new ApiError(409, "conflict", "Could not allocate a team slug. Try another name.");
}

/** GET /v1/dash/teams: the teams the caller is an active member of. */
export async function listTeams(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT t.id, t.name, t.slug, m.role FROM team_members m JOIN teams t ON t.id = m.team_id
     WHERE m.account_id = ? AND m.status = 'active' ORDER BY t.created_at, t.id`,
  )
    .bind(accountId)
    .all();
  return ok({ teams: results });
}

interface ProjectMemberRow {
  project_id: string;
  account_id: string;
  role: string;
  status: string;
}

/** GET /v1/dash/teams/:id: the team page for a member, with owner/admin-only parts left out for plain members. */
export async function getTeam(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { teamId, role } = await teamAccess(ctx.env, accountId, ctx.params.id);
  const manager = role !== "member";
  const [team, members, projects, origins, projectMembers, pro] = await Promise.all([
    ctx.env.DB.prepare("SELECT id, name, slug FROM teams WHERE id = ?").bind(teamId).first<{ id: string; name: string; slug: string }>(),
    ctx.env.DB.prepare(
      `SELECT tm.account_id, tm.role, tm.status,
         (SELECT e.email_norm FROM account_emails e WHERE e.account_id = tm.account_id ORDER BY e.is_primary DESC, e.email_norm LIMIT 1) AS email
       FROM team_members tm WHERE tm.team_id = ? ORDER BY tm.joined_at, tm.account_id`,
    )
      .bind(teamId)
      .all<{ account_id: string; role: TeamRole; status: string; email: string | null }>(),
    ctx.env.DB.prepare(
      "SELECT id, name, join_policy, created_at FROM projects WHERE owner_type = 'team' AND owner_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
    )
      .bind(teamId)
      .all<{ id: string; name: string; join_policy: string; created_at: number }>(),
    ctx.env.DB.prepare(
      `SELECT o.project_id, o.origin_norm FROM project_origins o JOIN projects p ON p.id = o.project_id
       WHERE p.owner_type = 'team' AND p.owner_id = ? AND p.deleted_at IS NULL ORDER BY o.origin_norm`,
    )
      .bind(teamId)
      .all<{ project_id: string; origin_norm: string }>(),
    ctx.env.DB.prepare(
      `SELECT m.project_id, m.account_id, m.role, m.status FROM project_members m JOIN projects p ON p.id = m.project_id
       WHERE p.owner_type = 'team' AND p.owner_id = ? AND p.deleted_at IS NULL ORDER BY m.account_id`,
    )
      .bind(teamId)
      .all<ProjectMemberRow>(),
    teamPro(ctx.env, teamId),
  ]);
  const handles = await teamHandles(ctx.env, teamId);

  const projectOut = projects.results.map((p) => {
    const rows = projectMembers.results.filter((m) => m.project_id === p.id);
    const mine = rows.find((m) => m.account_id === accountId);
    const canManage = manager || (mine?.status === "active" && mine.role === "maintainer");
    return {
      ...p,
      origins: origins.results.filter((o) => o.project_id === p.id).map((o) => o.origin_norm),
      my_role: mine?.role ?? null,
      my_status: mine?.status ?? null,
      can_manage: canManage,
      // Only people who can manage the project see who is on it and who asked.
      members: canManage
        ? rows.map((m) => ({
            account_id: m.account_id,
            handle: handles.get(m.account_id) ?? null,
            role: m.role,
            status: m.status,
          }))
        : [],
    };
  });

  return ok({
    team: { ...team, role, pro },
    members: members.results
      .filter((m) => manager || m.status === "active")
      .map((m) => ({
        account_id: m.account_id,
        handle: handles.get(m.account_id) ?? null,
        ...(manager ? { email: m.email } : {}),
        role: m.role,
        status: m.status,
      })),
    projects: projectOut,
    ...(manager ? { invites: await inviteRows(ctx.env, teamId, handles) } : {}),
  });
}

/** POST /v1/dash/teams/:id/members/:acc/role. */
export async function setMemberRole(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const actor = await teamManager(ctx.env, accountId, ctx.params.id);
  const role = (await readJson(ctx.request)).role;
  if (typeof role !== "string" || !TEAM_ROLES.includes(role)) {
    throw new ApiError(400, "bad_request", "role must be owner, admin or member");
  }
  const target = await ctx.env.DB.prepare(
    "SELECT role FROM team_members WHERE team_id = ? AND account_id = ? AND status = 'active'",
  )
    .bind(actor.teamId, ctx.params.acc)
    .first<{ role: TeamRole }>();
  if (!target) throw new ApiError(404, "not_found", "Not an active member of this team");
  // Only an owner may grant owner or touch an owner.
  if ((role === "owner" || target.role === "owner") && actor.role !== "owner") {
    throw new ApiError(403, "forbidden", "Only an owner can grant or change the owner role");
  }
  if (target.role === role) return ok();
  // One statement checks and writes, so two parallel demotions cannot leave no owner.
  // The audit row and the invite revocation ride in the same batch: the row is written
  // only when the update matched, and a member who can no longer invite loses the
  // pending invites they sent (they carry authority their sender no longer has).
  const [, res] = await ctx.env.DB.batch([
    // Demoting an owner whose Pro lent the team its Pro starts the team's grace period. Writes nothing for anyone else.
    ownerLapseStatement(ctx.env, actor.teamId, ctx.params.acc),
    ctx.env.DB.prepare(
      `UPDATE team_members SET role = ?3 WHERE team_id = ?1 AND account_id = ?2 AND status = 'active'
         AND (role != 'owner' OR ?3 = 'owner' OR EXISTS (
           SELECT 1 FROM team_members o WHERE o.team_id = ?1 AND o.role = 'owner' AND o.status = 'active' AND o.account_id != ?2))`,
    ).bind(actor.teamId, ctx.params.acc, role),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "team.member.role",
      target: `account:${ctx.params.acc}`,
      teamId: actor.teamId,
      detail: `${target.role} -> ${role}`,
      onlyIf: "SELECT 1 WHERE changes() = 1",
    }),
    ctx.env.DB.prepare(
      `UPDATE invites SET revoked_at = ?3 WHERE team_id = ?1 AND invited_by = ?2 AND accepted_at IS NULL AND revoked_at IS NULL
         AND EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = ?1 AND m.account_id = ?2 AND m.status = 'active' AND m.role = 'member')`,
    ).bind(actor.teamId, ctx.params.acc, Date.now()),
  ]);
  if (res.meta.changes !== 1) throw new ApiError(409, "sole_owner", "A team must keep at least one owner");
  return ok();
}

/**
 * Removes a member from a team and from every project of that team, and
 * cancels the invites that could bring them back (sent to them, or sent by
 * them). Idempotent. Shared by remove and leave.
 *
 * @throws 409 `sole_owner` when the member is the only active owner.
 */
async function dropMember(
  env: Env,
  teamId: string,
  targetId: string,
  actorId: string,
  action: "team.member.remove" | "team.member.leave",
): Promise<void> {
  // An owner who leaves or is removed takes their Pro with them: the team gets its grace period.
  const [, res] = await env.DB.batch([
    ownerLapseStatement(env, teamId, targetId),
    env.DB.prepare(
      `UPDATE team_members SET status = 'removed' WHERE team_id = ?1 AND account_id = ?2 AND status = 'active'
         AND (role != 'owner' OR EXISTS (
           SELECT 1 FROM team_members o WHERE o.team_id = ?1 AND o.role = 'owner' AND o.status = 'active' AND o.account_id != ?2))`,
    ).bind(teamId, targetId),
  ]);
  const stillActive = await env.DB.prepare(
    "SELECT 1 AS yes FROM team_members WHERE team_id = ? AND account_id = ? AND status = 'active'",
  )
    .bind(teamId, targetId)
    .first();
  if (stillActive) throw new ApiError(409, "sole_owner", "A team must keep at least one owner");

  // The cascade runs even when the member was already removed, so a retry after
  // a crash between the two steps still finishes the job.
  const now = Date.now();
  const statements = [
    env.DB.prepare(
      `UPDATE project_members SET had_access = CASE WHEN status = 'active' THEN 1 ELSE had_access END, status = 'removed'
       WHERE account_id = ?2 AND status != 'removed'
         AND project_id IN (SELECT id FROM projects WHERE owner_type = 'team' AND owner_id = ?1)`,
    ).bind(teamId, targetId),
    env.DB.prepare(
      `UPDATE invites SET revoked_at = ?3 WHERE team_id = ?1 AND accepted_at IS NULL AND revoked_at IS NULL
         AND (invited_by = ?2 OR email_norm IN (SELECT email_norm FROM account_emails WHERE account_id = ?2))`,
    ).bind(teamId, targetId, now),
  ];
  if (res.meta.changes === 1) {
    statements.push(auditStatement(env, { actor: actorId, action, target: `account:${targetId}`, teamId }));
  }
  await env.DB.batch(statements);
}

/** POST /v1/dash/teams/:id/members/:acc/remove. */
export async function removeMember(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const actor = await teamManager(ctx.env, accountId, ctx.params.id);
  const target = await ctx.env.DB.prepare("SELECT role FROM team_members WHERE team_id = ? AND account_id = ?")
    .bind(actor.teamId, ctx.params.acc)
    .first<{ role: TeamRole }>();
  if (!target) throw new ApiError(404, "not_found", "Not a member of this team");
  if (target.role === "owner" && actor.role !== "owner") {
    throw new ApiError(403, "forbidden", "Only an owner can remove an owner");
  }
  await dropMember(ctx.env, actor.teamId, ctx.params.acc, accountId, "team.member.remove");
  return ok();
}

/** POST /v1/dash/teams/:id/leave. */
export async function leaveTeam(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const access = await teamAccess(ctx.env, accountId, ctx.params.id);
  await dropMember(ctx.env, access.teamId, accountId, accountId, "team.member.leave");
  return ok();
}

/** POST /v1/dash/teams/:id/projects: creates a team project; the creator becomes its maintainer. */
export async function createTeamProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const actor = await teamManager(ctx.env, accountId, ctx.params.id);
  const body = await readJson(ctx.request);
  const name = readName(body.name);
  const origin = body.origin === undefined || body.origin === null ? null : validOrigin(body.origin);
  requireActivePro(await teamPro(ctx.env, actor.teamId), "This team has no active Pro entitlement");
  const id = newId("prj_");
  const now = Date.now();
  // Cap and insert in one statement, as for account projects; the member row
  // and origin only follow a project that was created.
  const created = "EXISTS (SELECT 1 FROM projects WHERE id = ?1)";
  const statements = [
    ctx.env.DB.prepare(
      `INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at)
       SELECT ?1, 'team', ?2, ?3, 'repo', ?4
       WHERE (SELECT COUNT(*) FROM projects WHERE owner_type = 'team' AND owner_id = ?2 AND deleted_at IS NULL) < ?5`,
    ).bind(id, actor.teamId, name, now, MAX_PROJECTS_PER_TEAM),
    ctx.env.DB.prepare(
      `INSERT INTO project_members (project_id, account_id, role, status, added_by)
       SELECT ?1, ?2, 'maintainer', 'active', ?2 WHERE ${created}`,
    ).bind(id, accountId),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "team.project.create",
      target: `project:${id}`,
      teamId: actor.teamId,
      detail: name,
      onlyIf: `SELECT 1 FROM projects WHERE id = '${id}'`,
    }),
  ];
  if (origin) {
    statements.splice(
      2,
      0,
      ctx.env.DB.prepare(`INSERT INTO project_origins (project_id, origin_norm) SELECT ?1, ?2 WHERE ${created}`).bind(id, origin),
    );
  }
  const [insert] = await ctx.env.DB.batch(statements);
  if (insert.meta.changes !== 1) {
    throw new ApiError(409, "project_limit", `A team can hold at most ${MAX_PROJECTS_PER_TEAM} projects`);
  }
  return ok({
    project: { id, name, kind: "repo", owner_type: "team", origins: origin ? [origin] : [], join_policy: "admin" },
  });
}

/** What the caller may do with one team project. */
interface ProjectAccess {
  projectId: string;
  teamId: string;
  teamRole: TeamRole;
  projectRole: string | null;
  canManage: boolean;
}

/**
 * Loads a team project for a dashboard caller.
 *
 * @throws 403 when the project is missing, deleted, not team-owned, or the
 * caller is not an active member of its team.
 */
async function projectAccess(ctx: Ctx, accountId: string, includeDeleting = false): Promise<ProjectAccess> {
  const row = await ctx.env.DB.prepare(
    `SELECT p.id, p.owner_id AS team_id, tm.role AS team_role,
       (SELECT m.role FROM project_members m WHERE m.project_id = p.id AND m.account_id = ?2 AND m.status = 'active') AS project_role
     FROM projects p JOIN team_members tm ON tm.team_id = p.owner_id AND tm.account_id = ?2 AND tm.status = 'active'
     WHERE p.id = ?1 AND p.owner_type = 'team' AND (?3 = 1 OR p.deleted_at IS NULL)`,
  )
    .bind(ctx.params.id, accountId, includeDeleting ? 1 : 0)
    .first<{ id: string; team_id: string; team_role: TeamRole; project_role: string | null }>();
  if (!row) throw new ApiError(403, "forbidden");
  return {
    projectId: row.id,
    teamId: row.team_id,
    teamRole: row.team_role,
    projectRole: row.project_role,
    canManage: row.team_role !== "member" || row.project_role === "maintainer",
  };
}

/** Like {@link projectAccess}, but only team owners and admins and the project's maintainers pass. @throws 403 otherwise. */
export async function managedProject(ctx: Ctx, accountId: string): Promise<ProjectAccess> {
  const access = await projectAccess(ctx, accountId);
  if (!access.canManage) throw new ApiError(403, "forbidden");
  return access;
}

function projectRole(value: unknown): "maintainer" | "member" {
  if (value !== "maintainer" && value !== "member") {
    throw new ApiError(400, "bad_request", "role must be maintainer or member");
  }
  return value;
}

/**
 * Renames a team project (called by the shared rename route). Team owners,
 * admins and the project's maintainers may rename; everyone else gets 403.
 */
export async function renameTeamProject(ctx: Ctx, accountId: string, body: Record<string, unknown>): Promise<Response> {
  const name = readName(body.name);
  const access = await managedProject(ctx, accountId);
  const before = await ctx.env.DB.prepare("SELECT name FROM projects WHERE id = ?").bind(access.projectId).first<{ name: string }>();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE projects SET name = ? WHERE id = ? AND deleted_at IS NULL").bind(name, access.projectId),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "team.project.rename",
      target: `project:${access.projectId}`,
      teamId: access.teamId,
      detail: `${before?.name ?? ""} -> ${name}`,
      onlyIf: `SELECT 1 FROM projects WHERE id = '${access.projectId}' AND deleted_at IS NULL`,
    }),
  ]);
  return ok();
}

/**
 * Deletes a team project (called by the shared delete route). Only team owners
 * and admins may; a project maintainer may not. Same order and confirm-by-name
 * as an account project: lock, wipe the space, remove the rows (with the audit
 * row in the same batch). A failed wipe unlocks the project for a retry.
 */
export async function deleteTeamProject(ctx: Ctx, accountId: string, body: Record<string, unknown>): Promise<Response> {
  const access = await projectAccess(ctx, accountId, true);
  if (access.teamRole === "member") throw new ApiError(403, "forbidden");
  const project = await ctx.env.DB.prepare("SELECT name FROM projects WHERE id = ?").bind(access.projectId).first<{ name: string }>();
  if (!project) throw new ApiError(403, "forbidden");
  if (typeof body.confirm !== "string" || body.confirm !== project.name) {
    throw new ApiError(400, "bad_request", "confirm must be the exact project name");
  }
  await deleteProjectData(ctx.env, access.projectId, {
    alongside: [
      auditStatement(ctx.env, {
        actor: accountId,
        action: "team.project.delete",
        target: `project:${access.projectId}`,
        teamId: access.teamId,
        detail: project.name,
      }),
    ],
  });
  return ok();
}

/** A team project that already carries one of the origins in `projectId`, or null. */
async function originClash(env: Env, teamId: string, projectId: string): Promise<{ id: string; name: string; origin: string } | null> {
  return env.DB.prepare(
    `SELECT p.id, p.name, o.origin_norm AS origin FROM project_origins o JOIN projects p ON p.id = o.project_id
     WHERE p.owner_type = 'team' AND p.owner_id = ?1 AND p.deleted_at IS NULL AND p.id != ?2
       AND o.origin_norm IN (SELECT origin_norm FROM project_origins WHERE project_id = ?2)
     ORDER BY p.created_at, p.id LIMIT 1`,
  )
    .bind(teamId, projectId)
    .first<{ id: string; name: string; origin: string }>();
}

/**
 * POST /v1/dash/projects/:id/move with `{ team_id }`: turns a personal repository project into a
 * project of a team. The project keeps its id, origins and synced data, so computers that already
 * sync it keep syncing. The caller becomes its maintainer and the only member; the join policy is
 * the default for a new team project (`admin`), so nobody else gets in until an admin admits them.
 *
 * The caller must own the project and be an owner or admin of a team that has active Pro. Records
 * synced before the move are made private (see `SyncSpace.hideHistory`), so teammates never see
 * the history that was synced before the project was shared.
 *
 * @throws 403 when the project is not the caller's own account project or the caller does not manage
 * the team, 402 `pro_required` without team Pro, 409 `personal_project` for the project of notes
 * that belong to no repository, 409 `origin_conflict` when the team already has a project for the same
 * repository (nothing is merged), 409 `project_limit` at the team's cap.
 */
export async function moveProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request);
  const teamId = requireString(body.team_id, "team_id", 64);
  const projectId = ctx.params.id;
  await ownedProject(ctx.env, accountId, projectId);
  const row = await ctx.env.DB.prepare("SELECT name, kind FROM projects WHERE id = ?").bind(projectId).first<{ name: string; kind: string }>();
  if (!row) throw new ApiError(403, "forbidden");
  const actor = await teamManager(ctx.env, accountId, teamId);
  if (row.kind === "personal") {
    throw new ApiError(409, "personal_project", "Your personal project holds notes that belong to no repository, so it cannot move to a team");
  }
  requireActivePro(await teamPro(ctx.env, actor.teamId), "This team has no active Pro entitlement");
  const clash = await originClash(ctx.env, actor.teamId, projectId);
  if (clash) {
    throw new ApiError(409, "origin_conflict", `This team already has a project for ${clash.origin}: ${clash.name}. Open that one, or delete it first.`, {
      project: { id: clash.id, name: clash.name },
      origin: clash.origin,
    });
  }
  // Hidden before the owner changes, so there is no moment at which a teammate could be admitted to a project that still holds
  // team-visible history. Safe to repeat and safe if the move below is then refused.
  await liveSpace(spaceStub(ctx.env, projectId).hideHistory());
  // Each statement runs only if the one before it changed a row, so a lost race leaves nothing half moved.
  const [moved] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `UPDATE projects SET owner_type = 'team', owner_id = ?2, join_policy = 'admin'
       WHERE id = ?1 AND owner_type = 'account' AND owner_id = ?3 AND kind = 'repo' AND deleted_at IS NULL
         AND (SELECT COUNT(*) FROM projects WHERE owner_type = 'team' AND owner_id = ?2 AND deleted_at IS NULL) < ?4
         AND NOT EXISTS (
           SELECT 1 FROM project_origins o JOIN projects p ON p.id = o.project_id
           WHERE p.owner_type = 'team' AND p.owner_id = ?2 AND p.deleted_at IS NULL AND p.id != ?1
             AND o.origin_norm IN (SELECT origin_norm FROM project_origins WHERE project_id = ?1))`,
    ).bind(projectId, actor.teamId, accountId, MAX_PROJECTS_PER_TEAM),
    ctx.env.DB.prepare(
      `INSERT INTO project_members (project_id, account_id, role, status, added_by)
       SELECT ?1, ?2, 'maintainer', 'active', ?2 WHERE changes() = 1
       ON CONFLICT (project_id, account_id) DO UPDATE SET role = 'maintainer', status = 'active', added_by = ?2`,
    ).bind(projectId, accountId),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "team.project.move",
      target: `project:${projectId}`,
      teamId: actor.teamId,
      detail: `${row.name} (from personal)`,
      onlyIf: "SELECT 1 WHERE changes() = 1",
    }),
  ]);
  if (moved.meta.changes !== 1) {
    const late = await originClash(ctx.env, actor.teamId, projectId);
    if (late) throw new ApiError(409, "origin_conflict", `This team already has a project for ${late.origin}: ${late.name}.`, { project: { id: late.id, name: late.name }, origin: late.origin });
    const live = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM projects WHERE owner_type = 'team' AND owner_id = ? AND deleted_at IS NULL")
      .bind(actor.teamId)
      .first<{ n: number }>();
    if ((live?.n ?? 0) >= MAX_PROJECTS_PER_TEAM) {
      throw new ApiError(409, "project_limit", `A team can hold at most ${MAX_PROJECTS_PER_TEAM} projects`);
    }
    throw new ApiError(409, "conflict", "This project could not be moved. Reload and try again.");
  }
  return ok({ project: { id: projectId, name: row.name, kind: "repo", owner_type: "team", team_id: actor.teamId, join_policy: "admin" } });
}

/**
 * GET /v1/dash/projects/:id: one project as its page shows it. The owner of a personal project and
 * every active member of the owning team may read it. Members of a team project are listed to
 * those who manage it (with email addresses) and to the project's own members (handles only).
 *
 * @throws 403 for a missing project, a stranger and a removed team member.
 */
export async function dashProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const row = await ctx.env.DB.prepare(
    "SELECT id, name, kind, owner_type, owner_id, join_policy, created_at FROM projects WHERE id = ? AND deleted_at IS NULL",
  )
    .bind(ctx.params.id)
    .first<{ id: string; name: string; kind: string; owner_type: string; owner_id: string; join_policy: string; created_at: number }>();
  if (!row) throw new ApiError(403, "forbidden");
  const origins = ctx.env.DB.prepare("SELECT origin_norm FROM project_origins WHERE project_id = ? ORDER BY origin_norm").bind(row.id);
  if (row.owner_type === "account") {
    if (row.owner_id !== accountId) throw new ApiError(403, "forbidden");
    const found = await origins.all<{ origin_norm: string }>();
    return ok({
      project: { id: row.id, name: row.name, kind: row.kind, owner_type: "account", join_policy: row.join_policy, created_at: row.created_at, origins: found.results.map((o) => o.origin_norm), team: null },
      me: { project_role: null, project_status: null, team_role: null, can_manage: true, can_delete: true, can_move: row.kind === "repo" },
      members: [],
    });
  }
  const access = await projectAccess(ctx, accountId);
  const [found, mine, team, rows, handles] = await Promise.all([
    origins.all<{ origin_norm: string }>(),
    ctx.env.DB.prepare("SELECT role, status FROM project_members WHERE project_id = ? AND account_id = ?")
      .bind(row.id, accountId)
      .first<{ role: string; status: string }>(),
    ctx.env.DB.prepare("SELECT id, name FROM teams WHERE id = ?").bind(access.teamId).first<{ id: string; name: string }>(),
    ctx.env.DB.prepare(
      `SELECT m.account_id, m.role, m.status,
         (SELECT e.email_norm FROM account_emails e WHERE e.account_id = m.account_id ORDER BY e.is_primary DESC, e.email_norm LIMIT 1) AS email
       FROM project_members m JOIN team_members t ON t.team_id = ?2 AND t.account_id = m.account_id AND t.status = 'active'
       WHERE m.project_id = ?1 ORDER BY m.account_id`,
    )
      .bind(row.id, access.teamId)
      .all<{ account_id: string; role: string; status: string; email: string | null }>(),
    teamHandles(ctx.env, access.teamId),
  ]);
  const isMember = mine?.status === "active";
  const manager = access.canManage;
  const visible = rows.results.filter((m) => (manager ? m.status !== "removed" : isMember && m.status === "active"));
  return ok({
    project: {
      id: row.id,
      name: row.name,
      kind: row.kind,
      owner_type: "team",
      join_policy: row.join_policy,
      created_at: row.created_at,
      origins: found.results.map((o) => o.origin_norm),
      team: team ? { id: team.id, name: team.name, pro: (await teamPro(ctx.env, access.teamId)).active } : null,
    },
    me: {
      project_role: mine?.role ?? null,
      project_status: mine?.status ?? null,
      team_role: access.teamRole,
      can_manage: manager,
      can_delete: access.teamRole !== "member",
      can_move: false,
    },
    members: visible.map((m) => ({
      account_id: m.account_id,
      handle: handles.get(m.account_id) ?? null,
      ...(manager ? { email: m.email } : {}),
      role: m.role,
      status: m.status,
    })),
  });
}

/** GET /v1/dash/projects/:id/members: every member row of a project (any status) for those who manage it. */
export async function listProjectMembers(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const access = await managedProject(ctx, accountId);
  const [project, rows, handles] = await Promise.all([
    ctx.env.DB.prepare("SELECT id, name, join_policy FROM projects WHERE id = ?")
      .bind(access.projectId)
      .first<{ id: string; name: string; join_policy: string }>(),
    ctx.env.DB.prepare("SELECT account_id, role, status FROM project_members WHERE project_id = ? ORDER BY account_id")
      .bind(access.projectId)
      .all<{ account_id: string; role: string; status: string }>(),
    teamHandles(ctx.env, access.teamId),
  ]);
  return ok({
    project: { ...project, team_id: access.teamId },
    members: rows.results.map((m) => ({ ...m, handle: handles.get(m.account_id) ?? null })),
  });
}

/** POST /v1/dash/projects/:id/members: admits an active team member (or re-admits a removed or requesting one). */
export async function addProjectMember(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const access = await managedProject(ctx, accountId);
  const body = await readJson(ctx.request);
  const role = projectRole(body.role ?? "member");
  const target = typeof body.account_id === "string" ? body.account_id : "";
  const inTeam = await ctx.env.DB.prepare(
    "SELECT 1 AS yes FROM team_members WHERE team_id = ? AND account_id = ? AND status = 'active'",
  )
    .bind(access.teamId, target)
    .first();
  if (!inTeam) throw new ApiError(409, "conflict", "Only an active team member can join a project");
  const before = await ctx.env.DB.prepare("SELECT role, status FROM project_members WHERE project_id = ? AND account_id = ?")
    .bind(access.projectId, target)
    .first<{ role: string; status: string }>();
  if (before?.status === "active" && before.role === role) return ok();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `INSERT INTO project_members (project_id, account_id, role, status, added_by) VALUES (?1, ?2, ?3, 'active', ?4)
       ON CONFLICT (project_id, account_id) DO UPDATE SET role = excluded.role, status = 'active', added_by = excluded.added_by`,
    ).bind(access.projectId, target, role, accountId),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "project.member.add",
      target: `project:${access.projectId}`,
      teamId: access.teamId,
      detail: `account:${target} ${role}`,
    }),
  ]);
  return ok();
}

/** POST /v1/dash/projects/:id/members/:acc/remove. Also declines a pending request. */
export async function removeProjectMember(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const access = await managedProject(ctx, accountId);
  const row = await ctx.env.DB.prepare("SELECT status FROM project_members WHERE project_id = ? AND account_id = ?")
    .bind(access.projectId, ctx.params.acc)
    .first<{ status: string }>();
  if (!row) throw new ApiError(404, "not_found", "Not a member of this project");
  if (row.status === "removed") return ok();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      "UPDATE project_members SET had_access = CASE WHEN status = 'active' THEN 1 ELSE had_access END, status = 'removed' WHERE project_id = ? AND account_id = ?",
    ).bind(
      access.projectId,
      ctx.params.acc,
    ),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "project.member.remove",
      target: `project:${access.projectId}`,
      teamId: access.teamId,
      detail: `account:${ctx.params.acc}`,
    }),
  ]);
  return ok();
}

/**
 * POST /v1/dash/projects/:id/members/:acc/erase-records: tombstones every record
 * the member wrote to this project's space, so peers' overlays drop them (the
 * rows are purged after the normal 30 days). Only team owners and admins may,
 * and only for a member whose project row is `removed`. Idempotent.
 *
 * Removing a member keeps their team records (the team's history); this is the
 * separate, deliberate step that erases them.
 *
 * @throws 403 for a project maintainer who is not an owner or admin, 404 when the account has no row,
 * 409 `conflict` while the member is not removed.
 */
export async function eraseMemberRecords(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const access = await projectAccess(ctx, accountId);
  if (access.teamRole === "member") throw new ApiError(403, "forbidden");
  const row = await ctx.env.DB.prepare("SELECT status FROM project_members WHERE project_id = ? AND account_id = ?")
    .bind(access.projectId, ctx.params.acc)
    .first<{ status: string }>();
  if (!row) throw new ApiError(404, "not_found", "Not a member of this project");
  if (row.status !== "removed") throw new ApiError(409, "conflict", "Remove this member from the project first");
  const erased = await liveSpace(spaceStub(ctx.env, access.projectId).eraseAuthor(ctx.params.acc));
  await auditStatement(ctx.env, {
    actor: accountId,
    action: "project.member.erase",
    target: `project:${access.projectId}`,
    teamId: access.teamId,
    detail: `account:${ctx.params.acc} ${erased} records`,
  }).run();
  return ok({ erased });
}

/** POST /v1/dash/projects/:id/join_policy. */
export async function setJoinPolicy(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const access = await managedProject(ctx, accountId);
  const policy = (await readJson(ctx.request)).join_policy;
  if (policy !== "admin" && policy !== "request") {
    throw new ApiError(400, "bad_request", "join_policy must be admin or request");
  }
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE projects SET join_policy = ? WHERE id = ?").bind(policy, access.projectId),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "project.join_policy",
      target: `project:${access.projectId}`,
      teamId: access.teamId,
      detail: policy,
    }),
  ]);
  return ok();
}

/**
 * POST /v1/dash/projects/:id/request: a team member asks to join a project.
 *
 * @throws 403 unless the project's join policy is `request`, 409 when already a member.
 */
export async function requestJoin(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const access = await projectAccess(ctx, accountId);
  const project = await ctx.env.DB.prepare("SELECT join_policy FROM projects WHERE id = ?")
    .bind(access.projectId)
    .first<{ join_policy: string }>();
  if (project?.join_policy !== "request") {
    throw new ApiError(403, "forbidden", "This project does not accept requests");
  }
  const row = await ctx.env.DB.prepare("SELECT status FROM project_members WHERE project_id = ? AND account_id = ?")
    .bind(access.projectId, accountId)
    .first<{ status: string }>();
  if (row?.status === "active") throw new ApiError(409, "conflict", "Already a member of this project");
  if (row?.status === "requested") return ok();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `INSERT INTO project_members (project_id, account_id, role, status, added_by) VALUES (?1, ?2, 'member', 'requested', NULL)
       ON CONFLICT (project_id, account_id) DO UPDATE SET role = 'member', status = 'requested', added_by = NULL`,
    ).bind(access.projectId, accountId),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "project.member.request",
      target: `project:${access.projectId}`,
      teamId: access.teamId,
    }),
  ]);
  return ok();
}

/** POST /v1/dash/projects/:id/members/:acc/approve: `requested` becomes `active` as a plain member. */
export async function approveRequest(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const access = await managedProject(ctx, accountId);
  const [res] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `UPDATE project_members SET status = 'active', role = 'member', added_by = ?3
       WHERE project_id = ?1 AND account_id = ?2 AND status = 'requested'
         AND EXISTS (SELECT 1 FROM team_members t WHERE t.team_id = ?4 AND t.account_id = ?2 AND t.status = 'active')`,
    ).bind(access.projectId, ctx.params.acc, accountId, access.teamId),
    auditStatement(ctx.env, {
      actor: accountId,
      action: "project.member.approve",
      target: `project:${access.projectId}`,
      teamId: access.teamId,
      detail: `account:${ctx.params.acc}`,
      onlyIf: "SELECT 1 WHERE changes() = 1",
    }),
  ]);
  if (res.meta.changes !== 1) throw new ApiError(409, "conflict", "There is no pending request from this member");
  return ok();
}

/** GET /v1/dash/audit?team=: the newest 200 audit entries of a team, for owners and admins. */
export async function teamAudit(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const teamId = ctx.url.searchParams.get("team");
  if (!teamId) throw new ApiError(400, "bad_request", "team is required");
  await teamManager(ctx.env, accountId, teamId);
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, at, action, target, detail, actor_account_id FROM audit_log WHERE team_id = ? ORDER BY at DESC, rowid DESC LIMIT 200",
  )
    .bind(teamId)
    .all<{ id: string; at: number; action: string; target: string; detail: string | null; actor_account_id: string | null }>();
  const handles = await teamHandles(ctx.env, teamId);
  return ok({
    entries: results.map((r) => ({
      ...r,
      actor_handle: r.actor_account_id ? (handles.get(r.actor_account_id) ?? null) : null,
    })),
  });
}

/**
 * Deletes a team and everything under it: each project (lock, wipe, remove),
 * the team's entitlements and audit rows, then the team (members and invites
 * cascade). Used when the last member's account is deleted.
 */
export async function deleteTeamData(env: Env, teamId: string, options: DeleteOptions = {}): Promise<void> {
  const { results } = await env.DB.prepare("SELECT id FROM projects WHERE owner_type = 'team' AND owner_id = ?")
    .bind(teamId)
    .all<{ id: string }>();
  for (const { id } of results) await deleteProjectData(env, id, options);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM entitlements WHERE owner_type = 'team' AND owner_id = ?").bind(teamId),
    env.DB.prepare("DELETE FROM audit_log WHERE team_id = ?").bind(teamId),
    env.DB.prepare("DELETE FROM teams WHERE id = ?").bind(teamId),
  ]);
}
