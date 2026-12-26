import { type Ctx, requireDevice, requireSession } from "./auth";
import { newId } from "./crypto";
import { ApiError, ok, readJson, requireString } from "./http";
import { github } from "./platform-github";
import { linkProjects } from "./repo-access";
import { authorizeProject, spaceStub } from "./spaces";
import { withdrawAll } from "./team-sync";
import { deleteTeamProject, managedProject, renameTeamProject, teamHandles } from "./teams";

/** Most projects one account may own. */
export const MAX_PROJECTS_PER_ACCOUNT = 50;
/** Longest project name, in characters. */
const MAX_NAME = 100;

interface ProjectRow {
  id: string;
  name: string;
  kind: string;
  owner_type: string;
  created_at: number;
}

// A project is visible to its account owner and to active members (team projects).
// Written as a list of ids, so the database looks up this account's projects instead of testing every one.
const ACCESSIBLE = `(
  p.deleted_at IS NULL AND p.id IN (
    SELECT id FROM projects WHERE owner_type = 'account' AND owner_id = ?1
    UNION ALL
    SELECT m.project_id FROM project_members m
      JOIN projects q ON q.id = m.project_id AND q.owner_type = 'team'
      JOIN team_members t ON t.team_id = q.owner_id AND t.account_id = m.account_id AND t.status = 'active'
    WHERE m.account_id = ?1 AND m.status = 'active'
  )
)`;

/** GET /v1/projects: projects the device can access, optionally filtered by origin. */
export async function listProjects(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const origin = ctx.url.searchParams.get("origin");
  const { results } = await ctx.env.DB.prepare(
    `SELECT p.id, p.name, p.kind, p.owner_type FROM projects p
     WHERE ${ACCESSIBLE}
       AND (?2 IS NULL OR EXISTS (SELECT 1 FROM project_origins o WHERE o.project_id = p.id AND o.origin_norm = ?2))
     ORDER BY p.created_at, p.id`,
  )
    .bind(accountId, origin)
    .all();
  return ok({ projects: results });
}

/**
 * Creates an account-owned project, plus its first origin when given.
 *
 * @throws 409 `project_limit` at the cap, 409 `conflict` for a second personal project.
 */
export async function insertProject(
  env: Env,
  accountId: string,
  name: string,
  kind: "repo" | "personal",
  origin: string | null,
): Promise<string> {
  const id = newId("prj_");
  // The cap check and the insert are one statement so parallel creates cannot
  // both pass the count. The origin row only follows a project that was created.
  const statements = [
    env.DB.prepare(
      `INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at)
       SELECT ?1, 'account', ?2, ?3, ?4, ?5
       WHERE (SELECT COUNT(*) FROM projects WHERE owner_type = 'account' AND owner_id = ?2) < ?6`,
    ).bind(id, accountId, name, kind, Date.now(), MAX_PROJECTS_PER_ACCOUNT),
  ];
  if (origin) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO project_origins (project_id, origin_norm) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM projects WHERE id = ?1)",
      ).bind(id, origin),
      linkProjects(env, github(env), accountId),
    );
  }
  try {
    const [created] = await env.DB.batch(statements);
    if (created.meta.changes !== 1) {
      throw new ApiError(409, "project_limit", `An account can own at most ${MAX_PROJECTS_PER_ACCOUNT} projects`);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Migration 0002's unique index allows one personal project per account.
    if (String(error).includes("UNIQUE")) {
      throw new ApiError(409, "conflict", "This account already has a personal project");
    }
    throw error;
  }
  return id;
}

/** Reads `{ name, kind }` from a create body. @throws 400 when either is invalid. */
export function readNewProject(body: Record<string, unknown>): { name: string; kind: "repo" | "personal" } {
  const name = requireString(body.name, "name", MAX_NAME);
  if (body.kind !== "repo" && body.kind !== "personal") {
    throw new ApiError(400, "bad_request", "kind must be repo or personal");
  }
  return { name, kind: body.kind };
}

/** POST /v1/projects: creates a project owned by the caller's account. */
export async function createProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const body = await readJson(ctx.request);
  const { name, kind } = readNewProject(body);
  const origin =
    body.origin === undefined || body.origin === null ? null : validOrigin(body.origin);
  const id = await insertProject(ctx.env, accountId, name, kind, origin);
  return ok({ project: { id, name, kind, owner_type: "account" } });
}

/** POST /v1/dash/projects: the dashboard's create. Same rules and caps as the device API. */
export async function dashCreateProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { name, kind } = readNewProject(await readJson(ctx.request));
  const id = await insertProject(ctx.env, accountId, name, kind, null);
  return ok({ project: { id, name, kind, owner_type: "account" } });
}

/**
 * Loads a project that the account owns directly.
 *
 * @throws 403 for a missing project, another account's project and a
 * team-owned project (team administration arrives in M3). The three look the same.
 */
export async function ownedProject(
  env: Env,
  accountId: string,
  projectId: string,
  includeDeleting = false,
): Promise<{ id: string; name: string }> {
  const row = await env.DB.prepare(
    `SELECT id, name FROM projects
     WHERE id = ? AND owner_type = 'account' AND owner_id = ? AND (?3 = 1 OR deleted_at IS NULL)`,
  )
    .bind(projectId, accountId, includeDeleting ? 1 : 0)
    .first<{ id: string; name: string }>();
  if (!row) throw new ApiError(403, "forbidden");
  return row;
}

async function isTeamProject(env: Env, projectId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT owner_type FROM projects WHERE id = ?").bind(projectId).first<{ owner_type: string }>();
  return row?.owner_type === "team";
}

/**
 * POST /v1/dash/projects/:id/rename. An account project is renamed by its
 * owner; a team project by a team owner or admin or the project's maintainer.
 */
export async function dashRenameProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request);
  if (await isTeamProject(ctx.env, ctx.params.id)) return renameTeamProject(ctx, accountId, body);
  const name = requireString(body.name, "name", MAX_NAME);
  await ownedProject(ctx.env, accountId, ctx.params.id);
  await ctx.env.DB.prepare(
    "UPDATE projects SET name = ? WHERE id = ? AND owner_type = 'account' AND owner_id = ? AND deleted_at IS NULL",
  )
    .bind(name, ctx.params.id, accountId)
    .run();
  return ok();
}

/**
 * POST /v1/dash/projects/:id/delete. The order is the contract:
 *
 * 1. Lock: `deleted_at` is set. Space authorization, listings and renames
 *    refuse the project from this moment, so no new push can start.
 * 2. Wipe: what the person shared from it is withdrawn, and the SyncSpace is emptied and retired, which also refuses a push that
 *    was authorized before the lock and reaches the space only now.
 * 3. Remove: the D1 rows go (origins, members and tickets cascade).
 *
 * With `personal: true` the call deletes only a project of the account itself: a page that was opened
 * before the project moved to a team must not delete the notes of the whole team.
 *
 * A failed wipe unlocks the project so the call can be retried. A crash
 * between 1 and 3 leaves a locked project that the hourly cleanup finishes
 * (and keeps locked while it keeps failing). A team project goes through
 * {@link deleteTeamProject}.
 */
export async function dashDeleteProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request);
  if (body.personal !== true && (await isTeamProject(ctx.env, ctx.params.id))) return deleteTeamProject(ctx, accountId, body);
  const project = await ownedProject(ctx.env, accountId, ctx.params.id, true);
  if (typeof body.confirm !== "string" || body.confirm !== project.name) {
    throw new ApiError(400, "bad_request", "confirm must be the exact project name");
  }
  await deleteProjectData(ctx.env, project.id);
  return ok();
}

/** How a delete behaves when it fails part-way. */
export interface DeleteOptions {
  /**
   * Clear the lock when the wipe fails, so the person can retry (the default,
   * for a request they just made). The hourly cleanup passes `false`: a
   * deletion that was asked for must never be undone by a retry job.
   */
  unlockOnFailure?: boolean;
  /** Extra statements (audit rows) that run in the same batch as the row removal. */
  alongside?: D1PreparedStatement[];
}

/** Runs the lock, wipe and remove steps of a project delete. Also used by the hourly cleanup. */
export async function deleteProjectData(env: Env, projectId: string, options: DeleteOptions = {}): Promise<void> {
  await env.DB.prepare("UPDATE projects SET deleted_at = COALESCE(deleted_at, ?) WHERE id = ?")
    .bind(Date.now(), projectId)
    .run();
  try {
    const own = await env.DB.prepare("SELECT owner_id, repository_id FROM projects WHERE id = ? AND owner_type = 'account' AND repository_id IS NOT NULL").bind(projectId).first<{ owner_id: string; repository_id: string }>();
    if (own) await withdrawAll(env, own.owner_id, own.repository_id);
    await spaceStub(env, projectId).retire();
  } catch (error) {
    if (options.unlockOnFailure ?? true) {
      await env.DB.prepare("UPDATE projects SET deleted_at = NULL WHERE id = ?").bind(projectId).run();
    }
    throw error;
  }
  await env.DB.batch([env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(projectId), ...(options.alongside ?? [])]);
}

/** Most origins one project may carry. */
export const MAX_ORIGINS_PER_PROJECT = 20;

/**
 * Validates a normalized origin such as `github.com/acme/app`: 1-512 characters,
 * no whitespace or control characters, no scheme, and no userinfo
 * (`user:token@host`), which could carry a credential into the database.
 */
export function validOrigin(value: unknown): string {
  const origin = requireString(value, "origin", 512);
  const host = origin.split("/")[0];
  if (/[\s\x00-\x1f\x7f]/.test(origin) || origin.includes("://") || host.includes("@")) {
    throw new ApiError(400, "bad_request", "origin must look like host/path, with no scheme or credentials");
  }
  return origin;
}

/**
 * Authorizes origin management: the owner of an account project, or for a team
 * project a team owner or admin or the project's maintainer.
 *
 * @throws 403 for everyone else, removed members and plain members included.
 */
async function originManager(ctx: Ctx, accountId: string): Promise<void> {
  if (await isTeamProject(ctx.env, ctx.params.id)) await managedProject(ctx, accountId);
  else await ownedProject(ctx.env, accountId, ctx.params.id);
}

/** POST /v1/projects/:id/origins. Idempotent for an origin the project already has. */
export async function addOrigin(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const origin = validOrigin((await readJson(ctx.request)).origin);
  await originManager(ctx, accountId);
  // Cap and insert in one statement, like project creation.
  const insert = ctx.env.DB.prepare(
    `INSERT INTO project_origins (project_id, origin_norm)
     SELECT ?1, ?2
     WHERE (SELECT COUNT(*) FROM project_origins WHERE project_id = ?1) < ?3
       AND EXISTS (SELECT 1 FROM projects WHERE id = ?1 AND deleted_at IS NULL)
     ON CONFLICT DO NOTHING`,
  )
    .bind(ctx.params.id, origin, MAX_ORIGINS_PER_PROJECT);
  const [res] = await ctx.env.DB.batch([insert, linkProjects(ctx.env, github(ctx.env), accountId)]);
  if (res.meta.changes === 0) {
    const has = await ctx.env.DB.prepare(
      "SELECT 1 AS yes FROM project_origins WHERE project_id = ? AND origin_norm = ?",
    )
      .bind(ctx.params.id, origin)
      .first();
    if (!has) {
      throw new ApiError(409, "conflict", `A project can have at most ${MAX_ORIGINS_PER_PROJECT} origins`);
    }
  }
  return ok();
}

/** DELETE /v1/projects/:id/origins?origin=. Idempotent for an origin the project does not have. */
export async function removeOrigin(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const origin = ctx.url.searchParams.get("origin");
  if (!origin) throw new ApiError(400, "bad_request", "origin is required");
  await originManager(ctx, accountId);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE projects SET repository_id = NULL, repository_origin = NULL WHERE id = ? AND repository_origin = ?").bind(ctx.params.id, origin.trim()),
    ctx.env.DB.prepare("DELETE FROM project_origins WHERE project_id = ? AND origin_norm = ?").bind(ctx.params.id, origin.trim()),
  ]);
  return ok();
}

/**
 * GET /v1/dash/projects: every project the signed-in account can see, with its origins. That is
 * its own account projects, the team projects it is an active member of, and every project of a
 * team it owns or administers. Each row says whose it is (`team`, null for a personal project), how
 * many people are in it (`member_count`), the account's own standing (`my_role` in the project,
 * `team_role` in the team) and the join policy. The API keeps no activity time per project.
 */
export async function dashProjects(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const visible = `(
    p.deleted_at IS NULL AND (
      (p.owner_type = 'account' AND p.owner_id = ?1)
      OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.account_id = ?1 AND m.status = 'active')
      OR (p.owner_type = 'team' AND EXISTS (SELECT 1 FROM team_members a WHERE a.team_id = p.owner_id AND a.account_id = ?1 AND a.status = 'active' AND a.role != 'member'))
    )
  )`;
  const [projects, origins] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `SELECT p.id, p.name, p.kind, p.owner_type, p.created_at, p.join_policy,
         CASE WHEN p.owner_type = 'team' THEN p.owner_id END AS team_id,
         t.name AS team_name,
         (SELECT a.role FROM team_members a WHERE a.team_id = p.owner_id AND a.account_id = ?1 AND a.status = 'active') AS team_role,
         (SELECT m.role FROM project_members m WHERE m.project_id = p.id AND m.account_id = ?1 AND m.status = 'active') AS my_role,
         CASE WHEN p.owner_type = 'team'
           THEN (SELECT COUNT(*) FROM project_members m JOIN team_members a ON a.team_id = p.owner_id AND a.account_id = m.account_id AND a.status = 'active'
                 WHERE m.project_id = p.id AND m.status = 'active')
           ELSE 1 END AS member_count
       FROM projects p LEFT JOIN teams t ON p.owner_type = 'team' AND t.id = p.owner_id
       WHERE ${visible} ORDER BY p.created_at, p.id`,
    ).bind(accountId),
    ctx.env.DB.prepare(
      `SELECT o.project_id, o.origin_norm FROM project_origins o JOIN projects p ON p.id = o.project_id
       WHERE ${visible} ORDER BY o.origin_norm`,
    ).bind(accountId),
  ]);
  const byProject = new Map<string, string[]>();
  for (const row of origins.results as { project_id: string; origin_norm: string }[]) {
    byProject.set(row.project_id, [...(byProject.get(row.project_id) ?? []), row.origin_norm]);
  }
  type Row = ProjectRow & { join_policy: string; team_id: string | null; team_name: string | null; team_role: string | null; my_role: string | null; member_count: number };
  return ok({
    projects: (projects.results as unknown as Row[]).map(({ team_id, team_name, ...p }) => ({
      ...p,
      team: team_id ? { id: team_id, name: team_name } : null,
      origins: byProject.get(p.id) ?? [],
    })),
  });
}

/**
 * GET /v1/projects/:id: the project as a member sees it, with its active
 * members and their team handles. Needs no Pro entitlement. A removed member
 * gets 403 with `error.purge = true`, as on the space routes. Account-owned
 * projects list no members.
 */
export async function getProject(ctx: Ctx): Promise<Response> {
  const grant = await authorizeProject(ctx, ctx.params.id, false);
  const [project, origins] = await ctx.env.DB.batch([
    ctx.env.DB.prepare("SELECT id, name, kind, owner_type, owner_id, join_policy FROM projects WHERE id = ?").bind(grant.projectId),
    ctx.env.DB.prepare("SELECT origin_norm FROM project_origins WHERE project_id = ? ORDER BY origin_norm").bind(grant.projectId),
  ]);
  const row = project.results[0] as { id: string; name: string; kind: string; owner_type: string; owner_id: string; join_policy: string };
  let members: { account_id: string; handle: string | null; role: string }[] = [];
  if (row.owner_type === "team") {
    const handles = await teamHandles(ctx.env, row.owner_id);
    const { results } = await ctx.env.DB.prepare(
      `SELECT m.account_id, m.role FROM project_members m
       JOIN team_members t ON t.team_id = ?2 AND t.account_id = m.account_id AND t.status = 'active'
       WHERE m.project_id = ?1 AND m.status = 'active' ORDER BY m.account_id`,
    )
      .bind(grant.projectId, row.owner_id)
      .all<{ account_id: string; role: string }>();
    members = results.map((m) => ({ account_id: m.account_id, handle: handles.get(m.account_id) ?? null, role: m.role }));
  }
  return ok({
    project: {
      id: row.id,
      name: row.name,
      kind: row.kind,
      owner_type: row.owner_type,
      join_policy: row.join_policy,
      origins: (origins.results as { origin_norm: string }[]).map((o) => o.origin_norm),
    },
    members,
  });
}
