import { deleteAccountData } from "./dash";
import { SECURITY_KINDS_SQL } from "./identity";
import { deleteProjectData } from "./projects";
import { wipeOldSpaces } from "./team-sync";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Matches the failed-lookup window in device.ts, plus the same day of grace. */
const FAILED_LOOKUP_KEEP_MS = DAY_MS;
/** A read notice is kept this long, then purged. An unread one is purged after the same time, unless it is a security notice. */
const NOTICE_KEEP_MS = 90 * DAY_MS;

/**
 * Deletes rows that can no longer be used: device codes and
 * sessions that expired more than a day ago, and old failed-lookup counters.
 * The day of grace keeps recent rows around for support questions.
 */
export async function purgeExpired(env: Env, now = Date.now()): Promise<void> {
  const cutoff = now - DAY_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM device_codes WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM join_tickets WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM invites WHERE expires_at < ?").bind(now - 30 * DAY_MS),
    env.DB.prepare("DELETE FROM sign_in_states WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM account_notices WHERE read_at IS NOT NULL AND read_at < ?").bind(now - NOTICE_KEEP_MS),
    env.DB.prepare(`DELETE FROM account_notices WHERE read_at IS NULL AND created_at < ? AND kind NOT IN (${SECURITY_KINDS_SQL})`).bind(now - NOTICE_KEEP_MS),
  ]);
}

/** Deletes failed-lookup counters (and export-rate rows) past the day of grace. */
export async function purgeFailedLookups(env: Env, now = Date.now()): Promise<void> {
  await env.DB.prepare("DELETE FROM failed_lookups WHERE at < ?").bind(now - FAILED_LOOKUP_KEEP_MS).run();
}

/** A retired device token stays recognizable this long, so a copy that shows up later is still caught. */
const TOKEN_HISTORY_KEEP_MS = 30 * DAY_MS;

/** Deletes retired device-token hashes older than 30 days. */
export async function purgeTokenHistory(env: Env, now = Date.now()): Promise<void> {
  await env.DB.prepare("DELETE FROM device_token_history WHERE retired_at < ?").bind(now - TOKEN_HISTORY_KEEP_MS).run();
}

/** What the platform said about a repository is kept this long after the last time anyone opened it. */
const REPOSITORY_KEEP_MS = 90 * DAY_MS;

/** Forgets what the platform said about repositories that nobody uses. A new list brings them back. */
export async function forgetRepositories(env: Env, now = Date.now()): Promise<void> {
  const cutoff = now - REPOSITORY_KEEP_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM repo_access WHERE MAX(checked_at, COALESCE(tried_at, 0)) < ? AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.repository_id = repo_access.repository_id AND m.account_id = repo_access.account_id)").bind(cutoff),
    env.DB.prepare(
      `DELETE FROM repositories WHERE updated_at < ?1 AND id NOT IN (SELECT repository_id FROM repo_access) AND id NOT IN (SELECT repository_id FROM team_syncs)
         AND id NOT IN (SELECT repository_id FROM projects WHERE repository_id IS NOT NULL) AND id NOT IN (SELECT owner_id FROM entitlements WHERE owner_type = 'repository')`,
    ).bind(cutoff),
    env.DB.prepare(
      `DELETE FROM installations WHERE MAX(updated_at, COALESCE(void_at, 0)) < ?
         AND NOT EXISTS (SELECT 1 FROM repositories r WHERE r.provider = installations.provider AND r.installation_id = installations.installation_id)`,
    ).bind(cutoff),
  ]);
}

/**
 * The hourly job. Every step runs in its own try/catch, so one failing step
 * (a locked table, a broken Durable Object) never skips the others. Failures
 * are logged, not rethrown: the next hour retries all of them.
 */
export async function runCleanup(env: Env, now = Date.now()): Promise<void> {
  const steps: [string, () => Promise<void>][] = [
    ["purge expired rows", () => purgeExpired(env, now)],
    ["purge failed lookups", () => purgeFailedLookups(env, now)],
    ["purge token history", () => purgeTokenHistory(env, now)],
    ["finish stuck project deletes", () => finishStuckDeletes(env, now)],
    ["finish stuck account deletes", () => finishStuckAccountDeletes(env, now)],
    ["wipe old team spaces", () => wipeOldSpaces(env)],
    ["forget unused repositories", () => forgetRepositories(env, now)],
  ];
  for (const [name, step] of steps) {
    try {
      await step();
    } catch (error) {
      console.error(`cleanup step failed: ${name}`, error);
    }
  }
}

const STUCK_DELETE_MS = 60 * 60 * 1000;

/**
 * Completes project deletions that were locked but never finished (the Worker
 * died between the lock and the row removal). A failed wipe keeps the lock and
 * logs a warning: the person asked for this deletion, so the project must not
 * come back. The next hour retries.
 */
export async function finishStuckDeletes(env: Env, now = Date.now()): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM projects WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT 50",
  )
    .bind(now - STUCK_DELETE_MS)
    .all<{ id: string }>();
  for (const { id } of results) {
    try {
      await deleteProjectData(env, id, { unlockOnFailure: false });
    } catch (error) {
      console.warn("stuck project delete failed; keeping the lock, retrying next hour", id, error);
    }
  }
}

/**
 * Completes account deletions that were locked but never finished (the Worker
 * died mid-delete). A failure keeps every lock and retries next hour.
 */
export async function finishStuckAccountDeletes(env: Env, now = Date.now()): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM accounts WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT 50",
  )
    .bind(now - STUCK_DELETE_MS)
    .all<{ id: string }>();
  for (const { id } of results) {
    try {
      await deleteAccountData(env, id, { unlockOnFailure: false });
    } catch (error) {
      console.warn("stuck account delete failed; keeping the lock, retrying next hour", id, error);
    }
  }
}
