import { deleteAccountData } from "./dash";
import { deleteProjectData } from "./projects";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Matches the failed-lookup window in device.ts, plus the same day of grace. */
const FAILED_LOOKUP_KEEP_MS = DAY_MS;

/**
 * Deletes rows that can no longer be used: login links, device codes and
 * sessions that expired more than a day ago, and old failed-lookup counters.
 * The day of grace keeps recent rows around for support questions. It also
 * finishes project deletions that were locked more than an hour ago and never
 * completed (the Worker died between the lock and the row removal).
 */
export async function purgeExpired(env: Env, now = Date.now()): Promise<void> {
  const cutoff = now - DAY_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM login_links WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM device_codes WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM join_tickets WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM invites WHERE expires_at < ?").bind(now - 30 * DAY_MS),
    env.DB.prepare("DELETE FROM failed_lookups WHERE at < ?").bind(now - FAILED_LOOKUP_KEEP_MS),
  ]);
}

const STUCK_DELETE_MS = 60 * 60 * 1000;

/** Completes project deletions that were locked but never finished. */
export async function finishStuckDeletes(env: Env, now = Date.now()): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM projects WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT 50",
  )
    .bind(now - STUCK_DELETE_MS)
    .all<{ id: string }>();
  for (const { id } of results) {
    try {
      await deleteProjectData(env, id);
    } catch (error) {
      console.error("stuck project delete failed", id, error);
    }
  }
}

/** Completes account deletions that were locked but never finished (the Worker died mid-delete). */
export async function finishStuckAccountDeletes(env: Env, now = Date.now()): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM accounts WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT 50",
  )
    .bind(now - STUCK_DELETE_MS)
    .all<{ id: string }>();
  for (const { id } of results) {
    try {
      await deleteAccountData(env, id);
    } catch (error) {
      console.error("stuck account delete failed", id, error);
    }
  }
}
