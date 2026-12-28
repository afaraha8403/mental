import { withUserToken } from "./connections";
import { canExport, type ProState, repositoryPro } from "./entitlements";
import { ApiError } from "./http";
import { note } from "./log";
import { type CodePlatform, type Permission, PlatformError, type RepositoryAnswer } from "./platform";

/** How long an answer of the platform counts. */
const ANSWER_MS = 10 * 60 * 1000;
/** How long the last answer still counts while the platform gives none. */
const OUTAGE_MS = 60 * 60 * 1000;
/** After a question that got no answer, the platform is not asked again within this time. */
const RETRY_MS = 60 * 1000;
/** One request asks the platform at a time for a person and a repository. A broken-off one blocks the others this long. */
const LEASE_MS = 30 * 1000;
/** How long the others wait for its answer, and how often they look. */
const WAIT_MS = 15 * 1000;
const POLL_MS = 150;

/** What a person wants to do with the team notes of a repository. Withdrawing one's own notes is always allowed and never asks here. */
export type TeamAction = "read" | "share" | "export" | "join";

/** Why a person may not do it. */
export type TeamRefusal =
  /** Team sync is not on for this repository. */
  | "off"
  /** The person never joined, or left. */
  | "not_joined"
  /** An admin removed the person. */
  | "removed"
  /** The repository has no plan, or its plan ended too long ago for this action. */
  | "no_plan"
  /** The person has no push right on the platform, or the app is not on the repository. */
  | "no_access"
  /** The person's sign-in to the platform ended. */
  | "sign_in_again"
  /** The repository has a new owner, lost the app or was deleted. */
  | "frozen"
  /** The owner paused the Mental app. */
  | "suspended"
  /** The organization wants a new single sign-on. */
  | "sign_in"
  /** The platform has not answered for an hour, or it refuses more requests of this person for now. */
  | "unavailable"
  /** Archived repositories are read-only. */
  | "archived"
  /** The plan ended less than 14 days ago. */
  | "read_only";

/** These end the person's access, so their computers delete the copy of the team notes. After the others the copy stays. */
const PURGE: ReadonlySet<TeamRefusal> = new Set(["off", "not_joined", "removed", "no_plan", "no_access", "sign_in_again"]);

/**
 * The answer to one {@link TeamAction}. `generation` and `spaceGeneration` name the join and the team
 * space that the answer is for: a copy that carries others is refused later.
 */
export type TeamAccess =
  /** `writable`: new notes can be shared, because the plan is in force and the repository is not archived. */
  | { allowed: true; permission: "push" | "admin"; generation: number; spaceGeneration: number; writable: boolean }
  | { allowed: false; reason: TeamRefusal; purge: boolean; url?: string };

/** Everything Mental knows about one person and one repository, read in one statement. */
interface Facts {
  platform_id: string;
  full_name: string;
  owner_id: string;
  installation_id: string | null;
  invalidated_at: number | null;
  frozen_reason: string | null;
  archived: number;
  suspended_at: number | null;
  installation_at: number | null;
  installation_void_at: number | null;
  connected: number;
  signed_in_at: number | null;
  permission: Permission | null;
  checked_at: number | null;
  tried_at: number | null;
  problem: string | null;
  sync_on: number;
  admin_lock: number | null;
  space_generation: number | null;
  status: "joined" | "left" | "removed" | null;
  generation: number | null;
}

/** The person's right on the repository, or why nobody can say it now. `ask`: the platform must be asked first. */
type Right =
  | { state: "known"; permission: Permission }
  | { state: "ask" }
  | { state: "suspended" | "sign_in_again" | "unavailable" }
  | { state: "sign_in"; url: string };

/** Reads the {@link Right} from the stored facts alone. An answer from before `after` does not count. */
function rightOf(f: Facts, now: number, after: number): Right {
  if (!f.connected) return { state: "sign_in_again" };
  if (f.suspended_at !== null) {
    const known = (f.installation_at ?? 0) > Math.max(now - ANSWER_MS, after) && (f.installation_at ?? 0) > (f.installation_void_at ?? 0);
    if (known) return { state: "suspended" };
  }
  // An event that came after the answer makes it void. So does a new sign-in: the one before it can have
  // ended because the person lost the right.
  const since = Math.max(f.signed_in_at ?? 0, after);
  const checkedAt = f.checked_at !== null && f.checked_at > (f.invalidated_at ?? 0) && f.checked_at > since ? f.checked_at : 0;
  const answer: Right = { state: "known", permission: f.permission ?? "none" };
  // A newer "no" also ends an old pause: the app came back without this repository, or it is gone.
  if ((f.suspended_at === null || f.permission === "none") && checkedAt > now - ANSWER_MS) return answer;
  if (f.problem === null || f.tried_at === null || f.tried_at <= since || f.tried_at <= now - RETRY_MS) return { state: "ask" };
  if (f.problem === "refused") return { state: "unavailable" };
  if (f.problem !== "unavailable") return { state: "sign_in", url: f.problem };
  return f.suspended_at === null && checkedAt > now - OUTAGE_MS ? answer : { state: "unavailable" };
}

function readFacts(env: Env, platform: CodePlatform, accountId: string, repositoryId: string): D1PreparedStatement {
  return env.DB.prepare(
    `SELECT r.provider_repo_id AS platform_id, r.full_name, r.owner_id, r.installation_id, r.invalidated_at, r.frozen_reason, r.archived,
       i.suspended_at, i.updated_at AS installation_at, i.void_at AS installation_void_at,
       c.access_enc IS NOT NULL AS connected, c.signed_in_at, a.permission, a.checked_at, a.tried_at, a.problem,
       t.repository_id IS NOT NULL AND t.disabled_at IS NULL AS sync_on, t.admin_lock, t.space_generation, m.status, m.generation
     FROM repositories r
       LEFT JOIN installations i ON i.provider = r.provider AND i.installation_id = r.installation_id
       LEFT JOIN connections c ON c.account_id = ?1 AND c.provider = r.provider AND c.host = r.host
         AND EXISTS (SELECT 1 FROM accounts WHERE id = ?1 AND deleted_at IS NULL)
       LEFT JOIN repo_access a ON a.repository_id = r.id AND a.account_id = ?1
       LEFT JOIN team_syncs t ON t.repository_id = r.id
       LEFT JOIN memberships m ON m.repository_id = r.id AND m.account_id = ?1
     WHERE r.id = ?2 AND r.provider = ?3 AND r.host = ?4`,
  ).bind(accountId, repositoryId, platform.provider, platform.host);
}

/**
 * Asks the platform and stores what it says. The caller then reads the facts again and decides from
 * those: an event or a removal that came during the request must win over its answer.
 *
 * Returns true when the person must sign in again. That is not stored: another request can be about to
 * save a new token pair, and the person has the right back at that moment.
 */
async function ask(env: Env, platform: CodePlatform, accountId: string, repositoryId: string, f: Facts): Promise<boolean> {
  // Taken before the request: the answer can be older than the moment it arrives.
  const at = Date.now();
  let answer: RepositoryAnswer | null = null;
  let problem: string | null = null;
  try {
    answer = await withUserToken(env, platform, accountId, (token) => platform.repository(token, f.platform_id, f.installation_id));
    if (answer.state === "sign_in") problem = answer.url;
  } catch (error) {
    if (error instanceof PlatformError) {
      console.error("repository check failed", platform.provider, error.op, error.status);
      note({ platform_failed: error.op, platform_status: error.status });
      // Only an outage lets the last answer count longer. A person can use up their own requests, and
      // must not keep a right with that.
      problem = error.status === 0 || error.status >= 500 ? "unavailable" : "refused";
    } else if (error instanceof ApiError && error.status === 403) return true;
    else throw error;
  }

  const statements: D1PreparedStatement[] = [];
  if (answer?.state === "seen" || answer?.state === "suspended") {
    const { installation: i } = answer;
    statements.push(
      env.DB.prepare(
        `INSERT INTO installations (provider, installation_id, owner_id, owner_login, suspended_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (provider, installation_id) DO UPDATE SET owner_id = excluded.owner_id, owner_login = excluded.owner_login,
           suspended_at = excluded.suspended_at, updated_at = excluded.updated_at
         WHERE updated_at < excluded.updated_at AND COALESCE(void_at, 0) < excluded.updated_at`,
      ).bind(platform.provider, i.id, i.ownerId, i.ownerLogin, i.suspendedAt, at),
    );
  }
  if (answer?.state === "suspended") {
    // The app can be installed again and paused before anyone saw its new installation. updated_at stays:
    // the name and the owner were not read.
    statements.push(
      env.DB.prepare(
        `UPDATE repositories SET installation_id = ?2
         WHERE id = ?1 AND installation_id IS NOT ?2 AND updated_at < ?3 AND COALESCE(invalidated_at, 0) < ?3`,
      ).bind(repositoryId, answer.installation.id, at),
    );
  }
  if (answer?.state === "seen") {
    const { repository: r } = answer;
    statements.push(
      env.DB.prepare(
        `UPDATE repositories SET full_name = ?2, installation_id = ?4, archived = ?5, updated_at = ?6, frozen_reason = ${frozenAfter("?3")}, owner_id = ?3
         WHERE id = ?1 AND updated_at < ?6 AND COALESCE(invalidated_at, 0) < ?6`,
      ).bind(repositoryId, r.fullName, r.ownerId, r.installationId, Number(r.archived), at),
    );
  }
  if (answer?.state === "seen" || answer?.state === "none") {
    // A check that began later can have stored an older owner, or that the repository is not archived. Then
    // this answer gives no right without what it says about them: it is dropped, and the next request asks again.
    const repository = answer.state === "seen" ? answer.repository : null;
    statements.push(
      env.DB.prepare(
        `INSERT INTO repo_access (repository_id, account_id, permission, checked_at) SELECT ?1, ?2, ?3, ?4
         WHERE ?5 IS NULL OR EXISTS (SELECT 1 FROM repositories WHERE id = ?1 AND owner_id = ?5 AND archived = ?6)
         ON CONFLICT (repository_id, account_id) DO UPDATE SET permission = excluded.permission, checked_at = excluded.checked_at, ${ANSWERED}
         WHERE checked_at < excluded.checked_at`,
      ).bind(repositoryId, accountId, repository?.permission ?? "none", at, repository?.ownerId ?? null, Number(repository?.archived ?? false)),
    );
  }
  if (problem) {
    // checked_at 0 gives no right. An outage after a refusal must not bring the answer before it back.
    statements.push(
      env.DB.prepare(
        `INSERT INTO repo_access (repository_id, account_id, permission, checked_at, tried_at, problem) VALUES (?, ?, 'none', 0, ?, ?)
         ON CONFLICT (repository_id, account_id) DO UPDATE SET tried_at = excluded.tried_at,
           problem = CASE WHEN excluded.problem = 'unavailable' AND tried_at > checked_at AND tried_at >= ? THEN COALESCE(problem, excluded.problem) ELSE excluded.problem END
         WHERE COALESCE(tried_at, 0) < excluded.tried_at`,
      ).bind(repositoryId, accountId, at, problem, f.signed_in_at ?? 0),
    );
  }
  await env.DB.batch(statements);
  return false;
}

/** SQL for a new answer in `repo_access`: it ends the pause of a refusal that came before it. */
export const ANSWERED =
  "problem = CASE WHEN tried_at > excluded.checked_at THEN problem END, tried_at = CASE WHEN tried_at > excluded.checked_at THEN tried_at END";

/**
 * SQL for `repositories.frozen_reason` after the platform showed the repository with owner `owner`. Team
 * sync stays stopped after a change of owner until a person confirms it. The other reasons end when the app is back.
 */
export const frozenAfter = (owner: string) =>
  `CASE WHEN (frozen_reason = 'new_owner' OR owner_id != ${owner}) AND EXISTS (SELECT 1 FROM team_syncs t WHERE t.repository_id = repositories.id) THEN 'new_owner' END`;

/**
 * A statement that joins the person's projects to their repositories. A project joins its repository by
 * address once, and then follows the repository through a new name. Only one project of a person joins a
 * repository, the oldest: the plan of the repository pays for it, and the address proves nothing.
 */
export function linkProjects(env: Env, platform: CodePlatform, accountId: string): D1PreparedStatement {
  return env.DB.prepare(
    `UPDATE projects SET repository_id = found.id, repository_origin = found.origin FROM (
       SELECT project_id, id, origin, MIN(age) FROM (
       SELECT p.id AS project_id, MIN(r.id) AS id, MIN(o.origin_norm) AS origin, p.created_at || p.id AS age FROM projects p CROSS JOIN project_origins o ON o.project_id = p.id
         CROSS JOIN repositories r ON r.host || '/' || lower(r.full_name) = lower(o.origin_norm) AND r.provider = ?2 AND r.host = ?3 AND r.installation_id IS NOT NULL
         CROSS JOIN repo_access a ON a.repository_id = r.id AND a.account_id = ?1 AND a.permission != 'none'
       WHERE p.owner_type = 'account' AND p.owner_id = ?1 AND p.kind = 'repo' AND p.repository_id IS NULL AND p.deleted_at IS NULL
       GROUP BY p.id HAVING COUNT(DISTINCT r.id) = 1) AS one
       WHERE NOT EXISTS (SELECT 1 FROM projects q WHERE q.repository_id = one.id AND q.owner_type = 'account' AND q.owner_id = ?1 AND q.deleted_at IS NULL)
       GROUP BY id) AS found
     WHERE projects.id = found.project_id`,
  ).bind(accountId, platform.provider, platform.host);
}

/**
 * The facts and the plan of the repository, after asking the platform when `needed` says so. With `live`,
 * only an answer to a question asked from now on counts. Null for an unknown repository.
 */
async function settle(env: Env, platform: CodePlatform, accountId: string, repositoryId: string, needed: (f: Facts, plan: ProState) => boolean, live = false) {
  const after = live ? Date.now() - 1 : 0;
  const read = async () => {
    const plan = repositoryPro(env, repositoryId);
    const [facts, rows] = await env.DB.batch([readFacts(env, platform, accountId, repositoryId), plan.statement]);
    const f = facts.results[0] as Facts | undefined;
    return f ? { f, plan: plan.state(rows.results), right: rightOf(f, Date.now(), after) } : null;
  };
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const now = await read();
    if (!now || now.right.state !== "ask" || !needed(now.f, now.plan)) return now;
    const lease = await claim(env, accountId, repositoryId);
    if (lease !== null) {
      let signedOut = false;
      try {
        signedOut = await ask(env, platform, accountId, repositoryId, now.f);
      } finally {
        await env.DB.prepare("UPDATE repo_access SET lease_until = NULL WHERE repository_id = ? AND account_id = ? AND lease_until = ?").bind(repositoryId, accountId, lease).run();
      }
      const after = await read();
      return after && signedOut && after.right.state === "ask" ? { ...after, right: { state: "sign_in_again" as const } } : after;
    }
    if (Date.now() >= deadline) return now;
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

/** Takes the turn to ask the platform. Null while another request has it. */
async function claim(env: Env, accountId: string, repositoryId: string): Promise<number | null> {
  const now = Date.now();
  // checked_at 0 gives no right.
  const { meta } = await env.DB.prepare(
    `INSERT INTO repo_access (repository_id, account_id, permission, checked_at, lease_until) VALUES (?1, ?2, 'none', 0, ?3)
     ON CONFLICT (repository_id, account_id) DO UPDATE SET lease_until = excluded.lease_until WHERE COALESCE(lease_until, 0) <= ?4`,
  )
    .bind(repositoryId, accountId, now + LEASE_MS, now)
    .run();
  return meta.changes === 1 ? now + LEASE_MS : null;
}

/** The refusals that need no answer from the platform. */
function refusedHere(f: Facts, plan: ProState, action: TeamAction): TeamRefusal | null {
  if (!f.sync_on) return "off";
  if (f.status === "removed") return "removed";
  if (f.status !== "joined" && action !== "join") return "not_joined";
  const paid = plan.active || plan.grace_until !== null || (action === "export" && canExport(plan));
  return paid ? null : "no_plan";
}

/**
 * Decides whether a person may read, share or export the team notes of a repository. Everything must hold:
 * team sync is on and not stopped, the person joined and was not removed, the repository has a plan, the
 * app is on it, and the platform says that the person can push. That answer is at most 10 minutes old, or
 * an hour while the platform does not answer.
 */
export async function teamAccess(env: Env, platform: CodePlatform, accountId: string, repositoryId: string, action: TeamAction): Promise<TeamAccess> {
  const refuse = (reason: TeamRefusal, url?: string): TeamAccess => ({ allowed: false, reason, purge: PURGE.has(reason), ...(url ? { url } : {}) });
  const now = await settle(env, platform, accountId, repositoryId, (f, plan) => refusedHere(f, plan, action) === null);
  if (!now) return refuse("off");
  const { f, plan, right } = now;
  const here = refusedHere(f, plan, action);
  if (here) return refuse(here);
  if (f.frozen_reason !== null) return refuse("frozen");
  if (right.state === "sign_in") return refuse("sign_in", right.url);
  // An event made the answer void while it was on its way. The next request asks again.
  if (right.state === "ask") return refuse("unavailable");
  if (right.state !== "known") return refuse(right.state);
  if (right.permission !== "push" && right.permission !== "admin") return refuse("no_access");
  if (action === "share" && f.archived) return refuse("archived");
  if (action === "share" && !plan.active) return refuse("read_only");
  return { allowed: true, permission: right.permission, generation: f.generation ?? 0, spaceGeneration: f.space_generation!, writable: plan.active && !f.archived };
}

/** What a person who can push finds at a repository, whether team sync is on or not. */
export interface RepositoryStanding {
  permission: "push" | "admin";
  name: string;
  ownerId: string;
  archived: boolean;
  frozen: string | null;
  syncOn: boolean;
  /** Only an admin turns team sync on again. */
  adminLock: boolean;
  status: Facts["status"];
  plan: ProState;
}

/**
 * The standing of a person at a repository. With `live` the platform is asked now, for an action that
 * deletes or unlocks something.
 *
 * @throws ApiError `team_<reason>` when the person cannot push, or nobody can say it now. A repository that Mental does not know reads the same.
 */
export async function repositoryStanding(env: Env, platform: CodePlatform, accountId: string, repositoryId: string, live = false): Promise<RepositoryStanding> {
  const now = await settle(env, platform, accountId, repositoryId, () => true, live);
  if (!now) throw refused("no_access");
  const { f, plan, right } = now;
  if (right.state === "sign_in") throw refused("sign_in", right.url);
  if (right.state === "ask") throw refused("unavailable");
  if (right.state !== "known") throw refused(right.state);
  if (right.permission !== "push" && right.permission !== "admin") throw refused("no_access");
  return {
    permission: right.permission,
    name: f.full_name,
    ownerId: f.owner_id,
    archived: f.archived === 1,
    frozen: f.frozen_reason,
    syncOn: f.sync_on === 1,
    adminLock: f.admin_lock === 1,
    status: f.status,
    plan,
  };
}

/** What a person reads about a {@link TeamRefusal}. */
export const REFUSED: Record<TeamRefusal, string> = {
  off: "Team sync is not on for this repository",
  not_joined: "You have not joined the team sync of this repository",
  removed: "An admin of the repository removed you from its team sync",
  no_plan: "This repository has no plan",
  no_access: "You cannot push to this repository, or the Mental app is not on it",
  sign_in_again: "Your GitHub sign-in ended. Sign in again",
  frozen: "Team sync is stopped, because the repository has a new owner or lost the Mental app",
  suspended: "The owner of the repository suspended the Mental app",
  sign_in: "The organization asks for a new single sign-on",
  unavailable: "Your access to this repository cannot be confirmed now. Try again later",
  archived: "The repository is archived",
  read_only: "The plan of this repository ended. Its team notes are read-only",
};

/** The error an API call answers with for a {@link TeamRefusal}. */
export function refused(reason: TeamRefusal, url?: string): ApiError {
  const status = reason === "no_plan" || reason === "read_only" ? 402 : reason === "unavailable" ? 503 : 403;
  return new ApiError(status, `team_${reason}`, REFUSED[reason], url ? { url } : {});
}

/**
 * The plan that pays for a person's private sync of one repository: their own (`own`), or else the plan
 * of the repository when the platform confirms that the person can push. The git address that a computer
 * reports proves nothing. `write`: whether the person wants to send something, which a plan that ended does not cover.
 *
 * @throws ApiError 503 `platform_unavailable` when only the repository's plan could pay and nobody can say now whether the person can push.
 * @throws ApiError 402 `pro_required` with `reason` when the person must sign in to the platform first.
 */
export async function planFor(env: Env, platform: CodePlatform, accountId: string, repositoryId: string, own: ProState, write: boolean): Promise<ProState> {
  if (own.active) return own;
  const better = (plan: ProState) => plan.active || (plan.grace_until ?? 0) > (own.grace_until ?? 0);
  const now = await settle(env, platform, accountId, repositoryId, (_, plan) => better(plan));
  if (!now || !better(now.plan)) return own;
  const { right } = now;
  if (right.state === "known" && (right.permission === "push" || right.permission === "admin")) return now.plan;
  if (right.state === "known" || (own.grace_until !== null && !(write && now.plan.active))) return own;
  if (right.state === "sign_in" || right.state === "sign_in_again" || right.state === "suspended") {
    throw new ApiError(402, "pro_required", "The plan of this repository cannot be used until your access to it is confirmed", { reason: right.state });
  }
  throw new ApiError(503, "platform_unavailable", "Your access to this repository cannot be confirmed now. Try again later.");
}
