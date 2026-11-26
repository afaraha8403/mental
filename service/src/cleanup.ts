const DAY_MS = 24 * 60 * 60 * 1000;
/** Matches the failed-lookup window in device.ts, plus the same day of grace. */
const FAILED_LOOKUP_KEEP_MS = DAY_MS;

/**
 * Deletes rows that can no longer be used: login links, device codes and
 * sessions that expired more than a day ago, and old failed-lookup counters.
 * The day of grace keeps recent rows around for support questions.
 */
export async function purgeExpired(env: Env, now = Date.now()): Promise<void> {
  const cutoff = now - DAY_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM login_links WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM device_codes WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM failed_lookups WHERE at < ?").bind(now - FAILED_LOOKUP_KEEP_MS),
  ]);
}
