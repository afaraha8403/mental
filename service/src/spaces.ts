import { type Ctx, markSeen, readBearer } from "./auth";
import { sha256Hex } from "./crypto";
import { projectPro, requireSpacePro } from "./entitlements";
import { ApiError, ok, readText } from "./http";
import { note } from "./log";
import { github } from "./platform-github";
import { planFor, REFUSED, refused, type TeamRefusal, teamAccess } from "./repo-access";
import { rejectToken, retirePreviousToken } from "./rotation";
import { ANSWER_BYTE_BUDGET, type ChangeRecord, jsonBytes, RETIRED, type Principal, type ShareRefusal, type SyncSpace, type Waiting } from "./sync-space";
import { withoutT3Refs } from "./t3-refs";
import { teamSpace } from "./team-sync";

const MAX_PUSH_BYTES = 4 * 1024 * 1024;
const MAX_PUSH_CHANGES = 500;
const MAX_SHARE_BYTES = 512 * 1024;
const MAX_PRESENCE_BYTES = 256 * 1024;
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
  repository: RepositoryTeam | null;
}

/** The team sync of the repository that a person's own project belongs to. */
interface RepositoryTeam {
  id: string;
  name: string;
  on: boolean;
  /**
   * The join that is in force: the notes that are written now belong to it. Null also while the person cannot
   * push or nobody confirmed a new owner, so that what they write then is not shared when that is over.
   */
  join: number | null;
  status: "joined" | "left" | "removed" | null;
}

/**
 * The team part of an answer to `changes`. `cursor` says where the next read goes on, and only this
 * server reads it. `reset`: the notes start from the beginning, so the client drops what it had first.
 */
type TeamPart = { repository: string; repository_id: string; join: number | null } & (
  /** `people`: the names of those who wrote `changes`. */
  | { state: "on"; cursor: string; reset: boolean; more: boolean; changes: ChangeRecord[]; people: { id: string; name: string }[]; waiting: Waiting }
  /** The client keeps the notes of the others that it has. */
  | { state: "paused"; reason: TeamRefusal; message: string; url?: string; waiting: Waiting }
  /** The client deletes the notes of the others. */
  | { state: "none"; reason: TeamRefusal; message: string }
);

/**
 * Authorizes a device for one project with a single batched D1 read.
 *
 * @throws 401 for an unknown or revoked device, 403 for a missing project or no
 * access (a missing project and one of another person are indistinguishable on purpose),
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
      `SELECT d.id AS device_id, d.account_id, d.token_hash, d.prev_token_hash, d.last_seen_at, p.id AS project_id, p.repository_id,
       r.full_name AS repository, t.disabled_at IS NULL AS sync_on, r.frozen_reason IS NOT 'new_owner' AND NOT COALESCE(a2.checked_at > 0 AND a2.permission NOT IN ('push', 'admin'), 0) AS may_share, m.status, m.generation, t.repository_id IS NOT NULL AS has_sync
     FROM devices d
     JOIN accounts a ON a.id = d.account_id AND a.deleted_at IS NULL
     LEFT JOIN projects p ON p.id = ?2 AND p.owner_type = 'account' AND p.owner_id = d.account_id AND p.deleted_at IS NULL
     LEFT JOIN repositories r ON r.id = p.repository_id
     LEFT JOIN team_syncs t ON t.repository_id = r.id
     LEFT JOIN memberships m ON m.repository_id = r.id AND m.account_id = d.account_id
     LEFT JOIN repo_access a2 ON a2.repository_id = r.id AND a2.account_id = d.account_id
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
        last_seen_at: number | null;
        project_id: string | null;
        repository_id: string | null;
        repository: string | null;
        has_sync: number;
        sync_on: number;
        may_share: number;
        status: RepositoryTeam["status"];
        generation: number | null;
      }
    | undefined;
  if (!row) return rejectToken(ctx.env, tokenHash);
  note({ account: row.account_id, device: row.device_id, repository: row.repository_id });
  // First use of a rotated token: retire the previous one. A write, but only once per rotation.
  if (row.token_hash === tokenHash && row.prev_token_hash) {
    await retirePreviousToken(ctx.env, row.device_id, tokenHash, row.prev_token_hash);
  }
  await markSeen(ctx.env, row.device_id, row.last_seen_at);
  if (!row.project_id) throw new ApiError(403, "forbidden");
  if (pro) {
    let plan = pro.state(entitled.results);
    // The plan of a repository also covers the private sync of the people who can push to it.
    if (!plan.active && row.repository_id) plan = await planFor(ctx.env, github(ctx.env), row.account_id, row.repository_id, plan, requirePro === "write");
    requireSpacePro(plan, requirePro === "write");
  }
  const on = row.sync_on === 1;
  const repository = row.has_sync ? { id: row.repository_id!, name: row.repository!, on, status: row.status, join: on && row.may_share === 1 && row.status === "joined" ? row.generation : null } : null;
  return { accountId: row.account_id, deviceId: row.device_id, projectId: row.project_id, repository };
}

const principalOf = (g: ProjectGrant): Principal => ({ accountId: g.accountId, deviceId: g.deviceId });
/** Who the answer is for. The client keeps its records per account. */
const caller = (g: ProjectGrant) => ({ account_id: g.accountId, device_id: g.deviceId });

/** POST /v1/spaces/:projectId/push. */
export async function push(ctx: Ctx): Promise<Response> {
  const grant = await authorizeProject(ctx, ctx.params.projectId, "write");
  const body = parseObject(await readText(ctx.request, MAX_PUSH_BYTES));
  if (!Array.isArray(body.changes)) throw new ApiError(400, "bad_request", "changes must be an array");
  if (body.changes.length > MAX_PUSH_CHANGES) {
    throw new ApiError(400, "bad_request", `At most ${MAX_PUSH_CHANGES} changes per push`);
  }
  const result = await liveSpace(spaceStub(ctx.env, ctx.params.projectId).push(principalOf(grant), body.changes, { projectId: grant.projectId, join: grant.repository?.join ?? null }));
  const count = (status: string) => result.results.filter((r) => r.status === status).length;
  note({ sent: body.changes.length, applied: count("ok"), conflicts: count("conflict"), rejected: count("rejected") });
  return ok({ ...result, ...caller(grant) });
}

/**
 * GET /v1/spaces/:projectId/changes?since=&limit=&team_since=: the person's own records, and in `team` the notes that
 * others shared in the repository. `team_since` is the last `team.cursor`, or empty for a first read.
 * Without it the answer has no team part. When there are more own records, the team part waits.
 */
export async function changes(ctx: Ctx): Promise<Response> {
  const grant = await authorizeProject(ctx, ctx.params.projectId, "read");
  const since = integerParam(ctx.url, "since", 0, 0);
  const limit = Math.min(integerParam(ctx.url, "limit", DEFAULT_LIMIT, 1), MAX_LIMIT);
  const cursor = ctx.url.searchParams.get("team_since");
  const { waiting, ...result } = await liveSpace(spaceStub(ctx.env, ctx.params.projectId).changes(principalOf(grant), since, limit));
  const team = cursor === null || !grant.repository ? null : await teamPart(ctx.env, grant, grant.repository, cursor, limit, result, waiting);
  note({ since, records: result.changes.length, more: result.more, waiting: waiting.copies + waiting.withdrawals, waiting_reason: waiting.reason });
  if (team) note({ team: team.state, ...(team.state === "on" ? { team_records: team.changes.length, reset: team.reset } : { team_reason: team.reason }) });
  return ok({ ...result, ...(team ? { team } : {}), ...caller(grant) });
}

async function teamPart(env: Env, grant: ProjectGrant, repository: RepositoryTeam, cursor: string, limit: number, own: { changes: ChangeRecord[]; more: boolean }, waiting: Waiting): Promise<TeamPart> {
  const about = { repository: repository.name, repository_id: repository.id, join: repository.join };
  const access = await teamAccess(env, github(env), grant.accountId, repository.id, "read");
  if (!access.allowed) {
    const { reason, url } = access;
    // This answer can be newer than what `about` was read from.
    const why = { ...about, ...(reason === "no_access" ? { join: null } : {}), reason, message: REFUSED[reason] };
    return access.purge ? { ...why, state: "none" } : { ...why, state: "paused", waiting, ...(url ? { url } : {}) };
  }
  // What stopped the copies can be over since the last try. A full space is tried again by the alarm only.
  if (waiting.copies + waiting.withdrawals > 0 && waiting.reason && waiting.reason !== "team_space_full" && access.writable) await spaceStub(env, grant.projectId).retryOutbox();
  // `known`: the deletes that were forgotten when the first page was read. That read never had to report them.
  const [, space, seq, known] = /^(\d{1,9})\.(\d{1,15})\.(\d{1,15})$/.exec(cursor) ?? [];
  let reset = Number(space) !== access.spaceGeneration;
  const used = own.changes.reduce((sum, c) => sum + jsonBytes(c.body), 0);
  if (own.more) return { ...about, state: "on", cursor, reset: false, more: true, changes: [], people: [], waiting };
  const read = (from: number) => teamSpace(env, repository.id, access.spaceGeneration).teamChanges(grant.accountId, from, limit, ANSWER_BYTE_BUDGET - used, used === 0);
  const since = reset ? 0 : Number(seq);
  let page = await read(since);
  // The space has forgotten deletes that this computer never heard of.
  if (since > 0 && since < page.purged_seq && Number(known) < page.purged_seq) {
    reset = true;
    page = await read(0);
  }
  const forgotten = since === 0 || reset ? page.purged_seq : known;
  const people = await names(env, repository.id, [...new Set(page.changes.map((c) => c.author_id))]);
  return { ...about, state: "on", cursor: `${access.spaceGeneration}.${page.last_seq}.${forgotten}`, reset, more: page.more, changes: page.changes, people, waiting };
}

/** What the people of a repository are called: their name on its platform, or else in Mental. */
export async function names(env: Env, repositoryId: string, accountIds: string[]): Promise<{ id: string; name: string }[]> {
  if (accountIds.length === 0) return [];
  const { results } = await env.DB.prepare(
    `SELECT a.id, COALESCE(k.login, a.display_name) AS name FROM accounts a JOIN repositories r ON r.id = ?1
       LEFT JOIN connections k ON k.account_id = a.id AND k.provider = r.provider AND k.host = r.host
     WHERE a.id IN (SELECT value FROM json_each(?2)) AND a.deleted_at IS NULL AND COALESCE(k.login, a.display_name) IS NOT NULL`,
  )
    .bind(repositoryId, JSON.stringify(accountIds))
    .all<{ id: string; name: string }>();
  return results;
}

/**
 * POST /v1/spaces/:projectId/share `{ keys }`: shares notes that were there before the person joined.
 *
 * @throws ApiError 409 `team_not_joined` when the repository has no team sync, and `team_<reason>` when the person may not share now.
 */
export async function share(ctx: Ctx): Promise<Response> {
  const grant = await authorizeProject(ctx, ctx.params.projectId, "write");
  if (grant.repository) {
    const access = await teamAccess(ctx.env, github(ctx.env), grant.accountId, grant.repository.id, "share");
    if (!access.allowed) throw refused(access.reason, access.url);
  }
  return ok(await shareNotes(ctx, grant.projectId, grant.accountId, grant.repository?.join ?? null));
}

/**
 * POST /v1/spaces/:projectId/presence `{ hash, body }`: what the person works on now, on this computer. It goes
 * to the team space only.
 *
 * @throws ApiError `team_<reason>` when the person may not share now.
 */
export async function presence(ctx: Ctx): Promise<Response> {
  const grant = await authorizeProject(ctx, ctx.params.projectId, "write");
  const sent = parseObject(await readText(ctx.request, MAX_PRESENCE_BYTES));
  if (typeof sent.hash !== "string" || typeof sent.body !== "string") throw new ApiError(400, "bad_request", "hash and body are needed");
  const body = withoutT3Refs("presence", sent.body);
  const hash = body === sent.body ? sent.hash : await sha256Hex(body);
  const access = grant.repository ? await teamAccess(ctx.env, github(ctx.env), grant.accountId, grant.repository.id, "share") : null;
  if (!access?.allowed) throw refused(access?.reason ?? "off", access?.url);
  const now = { key: `presence/${grant.deviceId}`, kind: "presence", hash, body, seq: Date.now() };
  const [result] = await liveSpace(teamSpace(ctx.env, grant.repository!.id, access.spaceGeneration).copyIn(principalOf(grant), access.generation, [now]));
  if (result === "bad_request") throw new ApiError(400, "bad_request", "The hash does not match the body");
  if (result === "quota_exceeded") throw new ApiError(413, "quota_exceeded", "The team space of this repository is full");
  if (result !== "ok") throw refused("not_joined");
  return ok();
}

/** Shares the records that the body of a request names. Only call it after authorization. */
export async function shareNotes(ctx: Ctx, projectId: string, accountId: string, join: number | null): Promise<{ shared: string[]; refused: { key: string; reason: ShareRefusal }[] }> {
  const { keys } = parseObject(await readText(ctx.request, MAX_SHARE_BYTES));
  if (!Array.isArray(keys) || keys.length > MAX_PUSH_CHANGES || !keys.every((k) => typeof k === "string")) {
    throw new ApiError(400, "bad_request", `keys must be a list of at most ${MAX_PUSH_CHANGES} records`);
  }
  if (join === null) throw new ApiError(409, "team_not_joined", REFUSED.not_joined);
  return liveSpace(spaceStub(ctx.env, projectId).share(accountId, keys, { projectId, join }));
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
