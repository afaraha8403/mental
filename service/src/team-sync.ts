import { type Ctx, requireSession, shield } from "./auth";
import { ApiError, ok, readJson } from "./http";
import { workingIn } from "./home";
import { noticeStatement } from "./identity";
import type { CodePlatform } from "./platform";
import { type RepositoryStanding, refused, repositoryStanding, teamAccess } from "./repo-access";
import { spaceStub } from "./spaces";
import type { SyncSpace, Waiting } from "./sync-space";

/** Most people who can be joined to the team sync of one repository. */
const MAX_JOINED = 50;

/** The team space of a repository. Every generation is a space of its own. Only call it after {@link teamAccess}. */
export function teamSpace(env: Env, repositoryId: string, generation: number): DurableObjectStub<SyncSpace> {
  return env.SYNC_SPACE.get(env.SYNC_SPACE.idFromName(`team:${repositoryId}:${generation}`));
}

/** The id of the person's own project of a repository, or null. */
export async function ownProject(env: Env, accountId: string, repositoryId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT id FROM projects WHERE repository_id = ? AND owner_type = 'account' AND owner_id = ? AND deleted_at IS NULL").bind(repositoryId, accountId).first<{ id: string }>();
  return row?.id ?? null;
}

interface Caller {
  env: Env;
  platform: CodePlatform;
  accountId: string;
  repositoryId: string;
}

async function caller(ctx: Ctx, platform: CodePlatform): Promise<Caller> {
  const { accountId } = await requireSession(ctx);
  await shield(ctx.env, `team:${accountId}`);
  return { env: ctx.env, platform, accountId, repositoryId: ctx.params.id };
}

const standing = (c: Caller, live = false) => repositoryStanding(c.env, c.platform, c.accountId, c.repositoryId, live);

/** The standing of an admin, asked now: these actions delete or unlock something. */
async function admin(c: Caller): Promise<RepositoryStanding> {
  const s = await standing(c, true);
  if (s.permission !== "admin") throw new ApiError(403, "admin_required", "Only an admin of the repository can do this");
  return s;
}

const changed = (r: D1Result): boolean => r.meta.changes > 0;

/** Tells the admins of the repository who have a Mental account that team sync is on, except the one who did it. */
async function tellAdmins(c: Caller, name: string): Promise<void> {
  const { results } = await c.env.DB.prepare(
    `SELECT a.account_id FROM repo_access a JOIN repositories r ON r.id = a.repository_id JOIN accounts x ON x.id = a.account_id AND x.deleted_at IS NULL
     WHERE a.repository_id = ? AND a.permission = 'admin' AND a.checked_at > COALESCE(r.invalidated_at, 0) AND a.account_id != ?`,
  )
    .bind(c.repositoryId, c.accountId)
    .all<{ account_id: string }>();
  if (results.length) await c.env.DB.batch(results.map((r) => noticeStatement(c.env, r.account_id, "team.on", { repository: name, repository_id: c.repositoryId })));
}

/**
 * GET /v1/dash/repositories/:id/team: whether team sync is on, who turned it on, who joined, and the
 * viewer's own state, with what still waits to reach the team or to be removed from it (`waiting`). People
 * who were removed are shown to admins only.
 */
export async function teamState(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const c = await caller(ctx, platform);
  return ok(await describe(c, await standing(c)));
}

async function describe(c: Caller, s: RepositoryStanding) {
  const name = "COALESCE(a.display_name, k.login)";
  const connection = "LEFT JOIN connections k ON k.account_id = a.id AND k.provider = r.provider AND k.host = r.host";
  const [sync, people] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT t.enabled_at, t.disabled_at, t.admin_lock,
         (SELECT ${name} FROM accounts a ${connection} WHERE a.id = t.enabled_by) AS enabled_by,
         (SELECT ${name} FROM accounts a ${connection} WHERE a.id = t.disabled_by) AS disabled_by
       FROM team_syncs t JOIN repositories r ON r.id = t.repository_id WHERE t.repository_id = ?`,
    ).bind(c.repositoryId),
    c.env.DB.prepare(
      `SELECT m.account_id AS id, ${name} AS name, k.login, k.provider_user_id AS user_id, m.status, m.joined_at
       FROM memberships m JOIN repositories r ON r.id = m.repository_id JOIN accounts a ON a.id = m.account_id AND a.deleted_at IS NULL ${connection}
       WHERE m.repository_id = ?1 AND (m.status = 'joined' OR (m.status = 'removed' AND ?2)) ORDER BY m.status, m.joined_at, m.account_id`,
    ).bind(c.repositoryId, s.permission === "admin" ? 1 : 0),
  ]);
  const project = s.status === null ? null : await ownProject(c.env, c.accountId, c.repositoryId);
  const waiting: Waiting | null = project ? await spaceStub(c.env, project).waiting() : null;
  // Whom the viewer works with now is for people in the team sync, like the notes.
  const access = s.syncOn && s.status === "joined" ? await teamAccess(c.env, c.platform, c.accountId, c.repositoryId, "read") : null;
  const working = access?.allowed ? await workingIn(teamSpace(c.env, c.repositoryId, access.spaceGeneration)) : null;
  const t = sync.results[0] as { enabled_at: number; disabled_at: number | null; admin_lock: number; enabled_by: string | null; disabled_by: string | null } | undefined;
  return {
    team: {
      on: s.syncOn,
      frozen: s.frozen,
      archived: s.archived,
      admin_lock: s.adminLock,
      enabled: t ? { at: t.enabled_at, by: t.enabled_by } : null,
      disabled: t?.disabled_at ? { at: t.disabled_at, by: t.disabled_by } : null,
      permission: s.permission,
      status: s.status,
      waiting,
      plan: { active: s.plan.active, grace_until: s.plan.grace_until },
      people: (people.results as { id: string; name: string; login: string | null; user_id: string | null; status: string; joined_at: number }[]).map(({ user_id, ...p }) => ({
        ...p,
        avatar: user_id ? c.platform.avatarUrl(user_id) : null,
        me: p.id === c.accountId,
        working: working?.get(p.id) ?? null,
      })),
    },
  };
}

/** The answer of every action: the state after it. */
async function done(c: Caller): Promise<Response> {
  return ok(await describe(c, await standing(c)));
}

/**
 * POST /v1/dash/repositories/:id/team/on: anyone who can push turns team sync on. Nobody's notes are
 * shared by that. After an admin turned it off, only an admin turns it on again.
 */
export async function turnOn(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const c = await caller(ctx, platform);
  let s = await standing(c);
  if (s.syncOn) return done(c);
  if (s.adminLock) s = await admin(c);
  if (s.frozen !== null) throw refused("frozen");
  if (s.archived) throw refused("archived");
  if (!s.plan.active) throw refused("no_plan");
  // The lock is read again here: an admin can have set it since.
  const written = await c.env.DB.prepare(
    `INSERT INTO team_syncs (repository_id, enabled_by, enabled_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (repository_id) DO UPDATE SET enabled_by = excluded.enabled_by, enabled_at = excluded.enabled_at, disabled_by = NULL, disabled_at = NULL, admin_lock = 0
     WHERE disabled_at IS NOT NULL AND (admin_lock = 0 OR ?4)`,
  )
    .bind(c.repositoryId, c.accountId, Date.now(), s.adminLock ? 1 : 0)
    .run();
  if (changed(written)) await tellAdmins(c, s.name);
  else if (!(await standing(c)).syncOn) throw new ApiError(403, "admin_required", "An admin turned team sync off. Only an admin can turn it on again");
  return done(c);
}

/**
 * POST /v1/dash/repositories/:id/team/off `{ delete_notes?: boolean }`: an admin turns team sync off.
 * The people stay joined, for when it is turned on again. With `delete_notes` the team space is deleted
 * and everyone must join again. Nobody's own notes change.
 */
export async function turnOff(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const c = await caller(ctx, platform);
  const { delete_notes: wipe } = await readJson(ctx.request);
  await admin(c);
  const off = c.env.DB.prepare(
    "UPDATE team_syncs SET disabled_at = COALESCE(disabled_at, ?2), disabled_by = CASE WHEN disabled_at IS NULL THEN ?3 ELSE disabled_by END, admin_lock = 1 WHERE repository_id = ?1",
  ).bind(c.repositoryId, Date.now(), c.accountId);
  await c.env.DB.batch([off, ...(wipe === true ? newSpace(c) : [])]);
  if (wipe === true) await wipeOldSpaces(c.env, c.repositoryId);
  return done(c);
}

/** Starts an empty team space. Everyone who had joined must join again. */
const newSpace = (c: Caller): D1PreparedStatement[] => [
  c.env.DB.prepare("UPDATE team_syncs SET space_generation = space_generation + 1 WHERE repository_id = ?").bind(c.repositoryId),
  c.env.DB.prepare("UPDATE memberships SET status = 'left', generation = generation + 1, changed_by = ?2 WHERE repository_id = ?1 AND status = 'joined'").bind(c.repositoryId, c.accountId),
];

/**
 * Wipes the team spaces that were replaced. Nobody can reach them any more, so a failure is logged only
 * and the hourly job tries again. Without `repositoryId`: those of every repository.
 */
export async function wipeOldSpaces(env: Env, repositoryId?: string): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT repository_id, space_generation, wiped_generation FROM team_syncs WHERE wiped_generation < space_generation - 1${repositoryId ? " AND repository_id = ?" : " LIMIT 50"}`,
  )
    .bind(...(repositoryId ? [repositoryId] : []))
    .all<{ repository_id: string; space_generation: number; wiped_generation: number }>();
  for (const t of results) {
    try {
      for (let g = t.wiped_generation + 1; g < t.space_generation; g++) {
        await teamSpace(env, t.repository_id, g).retire();
        await env.DB.prepare("UPDATE team_syncs SET wiped_generation = MAX(wiped_generation, ?2) WHERE repository_id = ?1").bind(t.repository_id, g).run();
      }
    } catch (error) {
      console.error("team space wipe failed, retrying next hour", t.repository_id, error);
    }
  }
}

/**
 * The number of a new join. No other join of the person has it, in any repository: their project can move to
 * another repository, and what they shared with the first must not count for the second. `?2` is the person.
 */
const NEXT_JOIN = "(SELECT COALESCE(MAX(generation), 0) + 1 FROM memberships WHERE account_id = ?2)";

/** POST /v1/dash/repositories/:id/team/join: from now on the person's new notes are shared, and they read the notes of the others. */
export async function join(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const c = await caller(ctx, platform);
  const access = await teamAccess(c.env, platform, c.accountId, c.repositoryId, "join");
  if (!access.allowed) throw refused(access.reason, access.url);
  // Everything that can have changed since the check is read again in the statement itself.
  await c.env.DB.prepare(
    `INSERT INTO memberships (repository_id, account_id, status, joined_at, changed_by, generation)
     SELECT ?1, ?2, 'joined', ?3, ?2, ${NEXT_JOIN} WHERE EXISTS (
         SELECT 1 FROM team_syncs t JOIN repositories r ON r.id = t.repository_id
         WHERE t.repository_id = ?1 AND t.disabled_at IS NULL AND t.space_generation = ?4 AND r.frozen_reason IS NULL)
       AND (SELECT COUNT(*) FROM memberships WHERE repository_id = ?1 AND status = 'joined') < ?5
     ON CONFLICT (repository_id, account_id) DO UPDATE SET status = 'joined', joined_at = excluded.joined_at, changed_by = excluded.changed_by, generation = excluded.generation
       WHERE status = 'left'`,
  )
    .bind(c.repositoryId, c.accountId, Date.now(), access.spaceGeneration, MAX_JOINED)
    .run();
  const s = await standing(c);
  if (s.status === "removed") throw refused("removed");
  if (s.status !== "joined") {
    if (!s.syncOn) throw refused("off");
    if (s.frozen !== null) throw refused("frozen");
    throw new ApiError(409, "team_full", `At most ${MAX_JOINED} people can join the team sync of one repository`);
  }
  return done(c);
}

/** The part of one person in a team space, up to a `generation` of their membership. */
interface Part {
  accountId: string;
  spaceGeneration: number;
  generation: number;
}

/**
 * Runs `changes`, which end the join of a person. What they ended is read in the same transaction, so that the
 * clean-up after it never touches a join that comes later.
 *
 * @returns Null when the person never joined.
 */
async function endJoin(c: Caller, accountId: string, changes: D1PreparedStatement[]): Promise<Part | null> {
  const results = await c.env.DB.batch([
    ...changes,
    c.env.DB.prepare("SELECT t.space_generation, m.generation FROM memberships m JOIN team_syncs t ON t.repository_id = m.repository_id WHERE m.repository_id = ? AND m.account_id = ?").bind(c.repositoryId, accountId),
  ]);
  const row = results[changes.length].results[0] as { space_generation: number; generation: number } | undefined;
  return row ? { accountId, spaceGeneration: row.space_generation, generation: row.generation } : null;
}

/**
 * Takes back everything a person shared, and ends their joins. Used when their own notes are deleted: a team
 * space never holds the only copy of a note. With `repositoryId` only there. A person who was removed stays removed.
 */
export async function withdrawAll(env: Env, accountId: string, repositoryId: string | null = null): Promise<void> {
  await env.DB.prepare("UPDATE memberships SET status = 'left', generation = generation + 1, changed_by = ?1 WHERE account_id = ?1 AND (?2 IS NULL OR repository_id = ?2) AND status = 'joined'")
    .bind(accountId, repositoryId)
    .run();
  const { results } = await env.DB.prepare(
    "SELECT m.repository_id, t.space_generation, m.generation FROM memberships m JOIN team_syncs t ON t.repository_id = m.repository_id WHERE m.account_id = ?1 AND (?2 IS NULL OR m.repository_id = ?2)",
  )
    .bind(accountId, repositoryId)
    .all<{ repository_id: string; space_generation: number; generation: number }>();
  for (const r of results) await endPart(env, r.repository_id, { accountId, spaceGeneration: r.space_generation, generation: r.generation }, true);
}

/** The team space refuses later copies of this part, and with `erase` the notes that are there go. */
async function endPart(env: Env, repositoryId: string, { accountId, spaceGeneration, generation }: Part, erase: boolean): Promise<void> {
  const space = teamSpace(env, repositoryId, spaceGeneration);
  await space.closeAuthor(accountId, generation);
  if (erase) await space.eraseAuthor(accountId, generation);
}

/**
 * POST /v1/dash/repositories/:id/team/leave `{ withdraw?: boolean }`: the person's new notes are no longer
 * shared. With `withdraw` the ones that were go, too. It needs no right on the platform, because anyone may take
 * their own notes back. A repeated request finishes one that broke off.
 */
export async function leave(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const c = await caller(ctx, platform);
  const { withdraw } = await readJson(ctx.request);
  const left = c.env.DB.prepare("UPDATE memberships SET status = 'left', generation = generation + 1, changed_by = ?2 WHERE repository_id = ?1 AND account_id = ?2 AND status = 'joined'").bind(c.repositoryId, c.accountId);
  const part = await endJoin(c, c.accountId, [left]);
  if (part) await endPart(c.env, c.repositoryId, part, withdraw === true);
  return ok();
}

/**
 * POST /v1/dash/repositories/:id/team/people/:acc/remove `{ delete_notes?: boolean }`: an admin ends a
 * person's team sync here. The person cannot join again until an admin lets them back. A repeated
 * request finishes one that broke off, and can still delete the notes.
 */
export async function removePerson(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const c = await caller(ctx, platform);
  const { delete_notes: erase } = await readJson(ctx.request);
  const person = ctx.params.acc;
  if (person === c.accountId) throw new ApiError(400, "bad_request", "Use leave for yourself");
  const s = await admin(c);
  const remove = c.env.DB.prepare(
    "UPDATE memberships SET status = 'removed', generation = generation + 1, changed_by = ?3 WHERE repository_id = ?1 AND account_id = ?2 AND status != 'removed'",
  ).bind(c.repositoryId, person, c.accountId);
  // Before the change, because only the first of two requests tells the person.
  const tell = noticeStatement(c.env, person, "team.removed", { repository: s.name, repository_id: c.repositoryId }, null, {
    sql: "EXISTS (SELECT 1 FROM memberships WHERE repository_id = ? AND account_id = ? AND status != 'removed')",
    values: [c.repositoryId, person],
  });
  const part = await endJoin(c, person, [tell, remove]);
  if (!part) throw new ApiError(404, "not_found", "This person never joined");
  await endPart(c.env, c.repositoryId, part, erase === true);
  return done(c);
}

/** POST /v1/dash/repositories/:id/team/people/:acc/let-back: an admin allows a removed person to join again. It joins nobody. */
export async function letBack(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const c = await caller(ctx, platform);
  await admin(c);
  await c.env.DB.prepare("UPDATE memberships SET status = 'left', generation = generation + 1, changed_by = ?3 WHERE repository_id = ?1 AND account_id = ?2 AND status = 'removed'")
    .bind(c.repositoryId, ctx.params.acc, c.accountId)
    .run();
  return done(c);
}

/**
 * POST /v1/dash/repositories/:id/team/confirm `{ start_empty?: boolean }`: an admin continues team sync after the
 * repository got a new owner. Someone who had joined before keeps the team notes. Anyone else can only
 * start with an empty team space, because the notes were written for the people of the owner before.
 *
 * @throws ApiError 409 `start_empty` when the caller must agree to that first.
 */
export async function confirmOwner(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const c = await caller(ctx, platform);
  const { start_empty: empty } = await readJson(ctx.request);
  const s = await admin(c);
  if (s.frozen !== "new_owner") return done(c);
  const known = s.status === "joined" || s.status === "left";
  if (!known && empty !== true) throw new ApiError(409, "start_empty", "The team notes belong to the people of the owner before. You can start with an empty team space");
  // Only for the owner that was just confirmed: the repository can move again at any moment.
  const mine = "EXISTS (SELECT 1 FROM repositories WHERE id = ?1 AND owner_id = ?2 AND frozen_reason = 'new_owner')";
  await c.env.DB.batch([
    ...(empty === true
      ? [
          c.env.DB.prepare(`UPDATE team_syncs SET space_generation = space_generation + 1 WHERE repository_id = ?1 AND ${mine}`).bind(c.repositoryId, s.ownerId),
          c.env.DB.prepare(`UPDATE memberships SET status = 'left', generation = generation + 1, changed_by = ?3 WHERE repository_id = ?1 AND status = 'joined' AND ${mine}`).bind(c.repositoryId, s.ownerId, c.accountId),
        ]
      : []),
    c.env.DB.prepare("UPDATE repositories SET frozen_reason = NULL WHERE id = ?1 AND owner_id = ?2 AND frozen_reason = 'new_owner'").bind(c.repositoryId, s.ownerId),
  ]);
  if (empty === true) await wipeOldSpaces(c.env, c.repositoryId);
  return done(c);
}
