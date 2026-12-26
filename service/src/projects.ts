import { type Ctx, requireDevice, requireSession } from "./auth";
import { newId } from "./crypto";
import { ApiError, ok, readJson, requireString } from "./http";
import { github } from "./platform-github";
import { linkProjects } from "./repo-access";
import { spaceStub } from "./spaces";
import { withdrawAll } from "./team-sync";

/** Most projects one account may own. */
export const MAX_PROJECTS_PER_ACCOUNT = 50;
/** Longest project name, in characters. */
const MAX_NAME = 100;

/** GET /v1/projects: the projects of the account, optionally only those with one origin. */
export async function listProjects(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const origin = ctx.url.searchParams.get("origin");
  const { results } = await ctx.env.DB.prepare(
    `SELECT p.id, p.name, p.kind FROM projects p
     WHERE p.owner_type = 'account' AND p.owner_id = ?1 AND p.deleted_at IS NULL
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

/** POST /v1/projects: creates a project owned by the caller's account. */
export async function createProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const body = await readJson(ctx.request);
  const name = requireString(body.name, "name", MAX_NAME);
  const { kind } = body;
  if (kind !== "repo" && kind !== "personal") throw new ApiError(400, "bad_request", "kind must be repo or personal");
  const origin =
    body.origin === undefined || body.origin === null ? null : validOrigin(body.origin);
  const id = await insertProject(ctx.env, accountId, name, kind, origin);
  return ok({ project: { id, name, kind } });
}

/**
 * Loads a project of the account.
 *
 * @throws 403 for a missing project and for another account's. The two look the same.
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

/**
 * POST /v1/dash/projects/:id/delete. The order is the contract:
 *
 * 1. Lock: `deleted_at` is set. Space authorization, listings and renames
 *    refuse the project from this moment, so no new push can start.
 * 2. Wipe: what the person shared from it is withdrawn, and the SyncSpace is emptied and retired, which also refuses a push that
 *    was authorized before the lock and reaches the space only now.
 * 3. Remove: the D1 rows go (origins cascade).
 *
 * A failed wipe unlocks the project so the call can be retried. A crash
 * between 1 and 3 leaves a locked project that the hourly cleanup finishes
 * (and keeps locked while it keeps failing).
 */
export async function dashDeleteProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const body = await readJson(ctx.request);
  const project = await ownedProject(ctx.env, accountId, ctx.params.id, true);
  if (typeof body.confirm !== "string" || body.confirm !== project.name) {
    throw new ApiError(400, "bad_request", "confirm must be the exact project name");
  }
  await deleteProjectData(ctx.env, project.id);
  return ok();
}

/** How a delete behaves when it fails part-way. */
interface DeleteOptions {
  /**
   * Clear the lock when the wipe fails, so the person can retry (the default,
   * for a request they just made). The hourly cleanup passes `false`: a
   * deletion that was asked for must never be undone by a retry job.
   */
  unlockOnFailure?: boolean;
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
  await env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(projectId).run();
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

/** POST /v1/projects/:id/origins. Idempotent for an origin the project already has. */
export async function addOrigin(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const origin = validOrigin((await readJson(ctx.request)).origin);
  await ownedProject(ctx.env, accountId, ctx.params.id);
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
  await ownedProject(ctx.env, accountId, ctx.params.id);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE projects SET repository_id = NULL, repository_origin = NULL WHERE id = ? AND repository_origin = ?").bind(ctx.params.id, origin.trim()),
    ctx.env.DB.prepare("DELETE FROM project_origins WHERE project_id = ? AND origin_norm = ?").bind(ctx.params.id, origin.trim()),
  ]);
  return ok();
}
