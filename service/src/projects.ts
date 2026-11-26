import { type Ctx, requireDevice, requireSession } from "./auth";
import { newId } from "./crypto";
import { ApiError, ok, readJson, requireString } from "./http";

interface ProjectRow {
  id: string;
  name: string;
  kind: string;
  owner_type: string;
  created_at: number;
}

// A project is visible to its account owner and to active members (team projects).
const ACCESSIBLE = `(
  (p.owner_type = 'account' AND p.owner_id = ?1)
  OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.account_id = ?1 AND m.status = 'active')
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

/** POST /v1/projects: creates a project owned by the caller's account. */
export async function createProject(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const body = await readJson(ctx.request);
  const name = requireString(body.name, "name", 100);
  if (body.kind !== "repo" && body.kind !== "personal") {
    throw new ApiError(400, "bad_request", "kind must be repo or personal");
  }
  const origin =
    body.origin === undefined || body.origin === null
      ? null
      : requireString(body.origin, "origin", 512);

  const id = newId("prj_");
  const statements = [
    ctx.env.DB.prepare(
      "INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at) VALUES (?, 'account', ?, ?, ?, ?)",
    ).bind(id, accountId, name, body.kind, Date.now()),
  ];
  if (origin) {
    statements.push(
      ctx.env.DB.prepare("INSERT INTO project_origins (project_id, origin_norm) VALUES (?, ?)").bind(
        id,
        origin,
      ),
    );
  }
  try {
    await ctx.env.DB.batch(statements);
  } catch (error) {
    // Migration 0002's unique index allows one personal project per account.
    if (String(error).includes("UNIQUE")) {
      throw new ApiError(409, "conflict", "This account already has a personal project");
    }
    throw error;
  }
  return ok({ project: { id, name, kind: body.kind, owner_type: "account" } });
}

/** GET /v1/dash/projects: projects of the signed-in account with their origins. */
export async function dashProjects(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const [projects, origins] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `SELECT p.id, p.name, p.kind, p.owner_type, p.created_at FROM projects p
       WHERE ${ACCESSIBLE} ORDER BY p.created_at, p.id`,
    ).bind(accountId),
    ctx.env.DB.prepare(
      `SELECT o.project_id, o.origin_norm FROM project_origins o JOIN projects p ON p.id = o.project_id
       WHERE ${ACCESSIBLE} ORDER BY o.origin_norm`,
    ).bind(accountId),
  ]);
  const byProject = new Map<string, string[]>();
  for (const row of origins.results as { project_id: string; origin_norm: string }[]) {
    byProject.set(row.project_id, [...(byProject.get(row.project_id) ?? []), row.origin_norm]);
  }
  return ok({
    projects: (projects.results as unknown as ProjectRow[]).map((p) => ({
      ...p,
      origins: byProject.get(p.id) ?? [],
    })),
  });
}
