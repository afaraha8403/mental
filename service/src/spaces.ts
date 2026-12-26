import { type Ctx, readBearer } from "./auth";
import { sha256Hex } from "./crypto";
import { projectPro, requireSpacePro } from "./entitlements";
import { ApiError, ok, readText } from "./http";
import { github } from "./platform-github";
import { planFor } from "./repo-access";
import { rejectToken, retirePreviousToken } from "./rotation";
import { RETIRED, type Principal, type SyncSpace } from "./sync-space";

const MAX_PUSH_BYTES = 4 * 1024 * 1024;
const MAX_PUSH_CHANGES = 500;
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;

/** Returns the SyncSpace stub for a project. Only call it after authorization. */
export function spaceStub(env: Env, projectId: string): DurableObjectStub<SyncSpace> {
  return env.SYNC_SPACE.get(env.SYNC_SPACE.idFromName(projectId));
}

/** Maps the error of a retired (deleted) space to the same 403 as a missing project. */
export async function liveSpace<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof Error && error.message.includes(RETIRED)) throw new ApiError(403, "forbidden");
    throw error;
  }
}

/** What a device may do with one project. */
export interface ProjectGrant extends Principal {
  projectId: string;
  ownerType: "account" | "team";
}

/**
 * Authorizes a device for one project with a single batched D1 read.
 *
 * A team project needs the caller to be an active project member and an active
 * member of the owning team. Someone who was removed from the project or the
 * team gets 403 with `error.purge = true` (the CLI then deletes its copy of the
 * project's peer data); everyone else gets a plain 403. A member who
 * was removed and then asked to join again (`requested`, flagged `had_access`)
 * still gets the signal until they are re-admitted.
 *
 * @throws 401 for an unknown or revoked device, 403 for a missing project or no
 * access (a missing project and a stranger are indistinguishable on purpose),
 * 402 `pro_required` when `requirePro` is set and the owner has no Pro (grace over),
 * 402 `pro_lapsed` for `"write"` during the grace period (see {@link requireSpacePro}). For a project of a
 * repository, also what {@link planFor} throws.
 */
export async function authorizeProject(
  ctx: Ctx,
  projectId: string,
  requirePro: false | "read" | "write",
): Promise<ProjectGrant> {
  const tokenHash = await sha256Hex(readBearer(ctx.request));
  const pro = requirePro ? projectPro(ctx.env, projectId) : null;
  // One round trip: an idle sync is this read plus one call to the space.
  const [found, entitled] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `SELECT d.id AS device_id, d.account_id, d.token_hash, d.prev_token_hash, p.id AS project_id, p.owner_type, p.repository_id,
       (p.owner_type = 'account' AND p.owner_id = d.account_id)
         OR (p.owner_type = 'team'
           AND EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.account_id = d.account_id AND m.status = 'active')
           AND EXISTS (SELECT 1 FROM team_members t WHERE t.team_id = p.owner_id AND t.account_id = d.account_id AND t.status = 'active')) AS allowed,
       p.owner_type = 'team'
         AND (EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.account_id = d.account_id AND (m.status = 'removed' OR (m.status = 'requested' AND m.had_access = 1)))
           OR EXISTS (SELECT 1 FROM team_members t WHERE t.team_id = p.owner_id AND t.account_id = d.account_id AND t.status = 'removed')) AS removed
     FROM devices d
     JOIN accounts a ON a.id = d.account_id AND a.deleted_at IS NULL
     LEFT JOIN projects p ON p.id = ?2 AND p.deleted_at IS NULL
     WHERE (d.token_hash = ?1 OR d.prev_token_hash = ?1) AND d.revoked_at IS NULL`,
    ).bind(tokenHash, projectId),
    ...(pro ? [pro.statement] : []),
  ]);
  const row = found.results[0] as
    | {
        device_id: string;
        account_id: string;
        token_hash: string;
        prev_token_hash: string | null;
        project_id: string | null;
        owner_type: "account" | "team" | null;
        repository_id: string | null;
        allowed: number | null;
        removed: number | null;
      }
    | undefined;
  if (!row) return rejectToken(ctx.env, tokenHash);
  // First use of a rotated token: retire the previous one. A write, but only once per rotation.
  if (row.token_hash === tokenHash && row.prev_token_hash) {
    await retirePreviousToken(ctx.env, row.device_id, tokenHash, row.prev_token_hash);
  }
  if (!row.project_id || !row.owner_type || !row.allowed) {
    throw new ApiError(403, "forbidden", "forbidden", row.removed ? { purge: true } : {});
  }
  if (pro) {
    let plan = pro.state(entitled.results);
    // The plan of a repository also covers the private sync of the people who can push to it.
    if (!plan.active && row.owner_type === "account" && row.repository_id) plan = await planFor(ctx.env, github(ctx.env), row.account_id, row.repository_id, plan, requirePro === "write");
    requireSpacePro(plan, requirePro === "write");
  }
  return { accountId: row.account_id, deviceId: row.device_id, projectId: row.project_id, ownerType: row.owner_type };
}

const principalOf = (g: ProjectGrant): Principal => ({ accountId: g.accountId, deviceId: g.deviceId });
/** Who the answer is for. The client keeps its records per account, and shares only in a team project. */
const caller = (g: ProjectGrant) => ({ account_id: g.accountId, device_id: g.deviceId, owner_type: g.ownerType });

/** POST /v1/spaces/:projectId/push. */
export async function push(ctx: Ctx): Promise<Response> {
  const grant = await authorizeProject(ctx, ctx.params.projectId, "write");
  const body = parseObject(await readText(ctx.request, MAX_PUSH_BYTES));
  if (!Array.isArray(body.changes)) throw new ApiError(400, "bad_request", "changes must be an array");
  if (body.changes.length > MAX_PUSH_CHANGES) {
    throw new ApiError(400, "bad_request", `At most ${MAX_PUSH_CHANGES} changes per push`);
  }
  const result = await liveSpace(spaceStub(ctx.env, ctx.params.projectId).push(principalOf(grant), body.changes));
  return ok({ ...result, ...caller(grant) });
}

/** GET /v1/spaces/:projectId/changes. */
export async function changes(ctx: Ctx): Promise<Response> {
  const grant = await authorizeProject(ctx, ctx.params.projectId, "read");
  const since = integerParam(ctx.url, "since", 0, 0);
  const limit = Math.min(integerParam(ctx.url, "limit", DEFAULT_LIMIT, 1), MAX_LIMIT);
  const result = await liveSpace(spaceStub(ctx.env, ctx.params.projectId).changes(principalOf(grant), since, limit));
  return ok({ ...result, ...caller(grant) });
}

function parseObject(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(400, "bad_request", "Body must be JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError(400, "bad_request", "Body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

function integerParam(url: URL, name: string, fallback: number, min: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min) {
    throw new ApiError(400, "bad_request", `${name} must be an integer >= ${min}`);
  }
  return value;
}
