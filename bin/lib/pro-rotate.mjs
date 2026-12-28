/**
 * Device token rotation (Appendix F7). A sync renews the device token once it is 7 days old. The
 * server keeps the old token valid until the new one is first used, so a crash anywhere in here
 * leaves a working device; a copy of `pro.json` that is used after the original rotated is caught.
 */
import { withFileLockAsync } from "./atomic.mjs";
import { createProClient, ProError } from "./pro-client.mjs";
import { loadProCredentials, proLockPath, saveProCredentials } from "./pro.mjs";

/** A token older than this is renewed. */
export const ROTATE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Whether a profile's token should be renewed. A profile with no `rotatedAt` (written before
 * rotation existed) counts as due: its age is unknown and may be months, so it is renewed on the
 * first sync after the upgrade instead of waiting another week. A `rotatedAt` in the future (a
 * clock that moved back) also counts as due.
 * @param {{ rotatedAt?: number } | null} creds @param {number} now
 */
export function rotationDue(creds, now) {
  if (!creds) return false;
  return creds.rotatedAt === undefined || creds.rotatedAt > now || now - creds.rotatedAt >= ROTATE_AFTER_MS;
}

/**
 * Renews the token of `profile` when it is due, at most once per call. Never throws for a server
 * or disk problem: the old token stays valid until the new one is first used, so the caller just
 * syncs with the credentials this returns.
 *
 * The whole renewal runs under `pro.lock`: a second process waits, then finds a fresh token and
 * skips. The new token is written atomically to `pro.json` before any request uses it. If the
 * write fails, the new token is dropped unused and the next run rotates again with the old one.
 * @param {{ home: string, env?: NodeJS.ProcessEnv, profile: string, server: string, now?: number, log?: (entry: Record<string, unknown>) => void }} opts
 * @returns {Promise<{ creds: import("./pro.mjs").ProCredentials, rotated: boolean, warning: string | null }>}
 * @throws {ProError} `device_cloned` when the server says this device's credentials were copied.
 */
export async function rotateIfDue({ home, profile, server, now = Date.now(), log = undefined }) {
  const first = loadProCredentials(home, profile);
  if (!first) throw new ProError("profile_missing", `The Mental Pro profile "${profile}" is not on this machine.`);
  if (!rotationDue(first, now)) return { creds: first, rotated: false, warning: null };
  try {
    return await withFileLockAsync(proLockPath(home), async () => {
      // Another run may have rotated while this one waited for the lock.
      const creds = loadProCredentials(home, profile) ?? first;
      if (!rotationDue(creds, now)) return { creds, rotated: false, warning: null };
      let issued;
      try {
        issued = await createProClient({ server, token: creds.token, reloadToken: () => loadProCredentials(home, profile)?.token ?? null, log }).rotate();
      } catch (err) {
        if (!(err instanceof ProError)) throw err;
        if (err.code === "device_cloned") throw err;
        // An older server has no rotate route: check again in a week, not on every run.
        if (err.status === 404 || err.code === "not_found") {
          try {
            saveProCredentials(home, { ...creds, rotatedAt: now }, { profile });
          } catch {
            // the next run asks again
          }
        }
        return { creds, rotated: false, warning: null };
      }
      if (typeof issued.token !== "string") return { creds, rotated: false, warning: null };
      const next = { ...creds, token: issued.token, rotatedAt: now };
      try {
        saveProCredentials(home, next, { profile });
      } catch {
        // The new token was never used, so the old one is still valid; the next run retries.
        return { creds, rotated: false, warning: "Could not save the renewed Mental Pro token; this run keeps the old one and will try again next time." };
      }
      return { creds: next, rotated: true, warning: null };
    });
  } catch (err) {
    if (err instanceof ProError) throw err;
    if (err?.code === "lock") return { creds: loadProCredentials(home, profile) ?? first, rotated: false, warning: null };
    throw err;
  }
}
