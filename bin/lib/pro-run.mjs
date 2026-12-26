/**
 * What surrounds one Mental Pro sync on this computer: which project it is for, the lock that lets
 * only one run at a time, the record of how the last run went, and the background start after a
 * command. Local files only; nothing here opens a socket.
 *
 * Files, all `<cache>/<uuid>.pro-sync.<suffix>`:
 * - `json`: SyncState, read by `mental pro status` and heartbeat.
 * - `lock`: held by the running sync. - `stamp`: when a background run last started.
 * - `later`: a background run is already waiting to start. - `forced`: last `mental focus` start.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withFileLock, writeAtomic } from "./atomic.mjs";
import { getPersonalRestoredAt, getPersonalServerProject, loadBindings, setBindingServerProject, setPersonalServerProject } from "./bindings.mjs";
import { ProError } from "./pro-client.mjs";
import { chooseProfile } from "./pro-profile.mjs";
import { proCredentialsPath } from "./pro.mjs";
import { resolveBundle } from "./resolve.mjs";
import { cacheMentalDir } from "./watermark.mjs";

/** Minimum gap between two background syncs that a command which only reads may start. */
export const BACKGROUND_INTERVAL_MS = 60_000;
/** The same gap after a command that wrote something. */
const WRITE_INTERVAL_MS = 15_000;
/** At most one forced (`mental focus`) background sync per project in this window. */
const FORCED_FLOOR_MS = 10_000;
/** A lock that was not touched for this long belongs to a crashed run. */
const LOCK_STALE_MS = 120_000;
const LOCK_TOUCH_MS = 20_000;
/** How long a person's own sync waits for the one that is running. */
const LOCK_WAIT_MS = 10_000;
const BACKOFF_FIRST_MS = 60_000;
const BACKOFF_MAX_MS = 15 * 60_000;
/** Pause after a failure that only a person can end (sign in, pay, update). */
const BACKOFF_STUCK_MS = 60 * 60_000;
/** Failures that trying again does not fix. */
const NEEDS_PERSON = new Set(["unauthorized", "device_cloned", "pro_required", "forbidden", "upgrade_required", "project_unknown"]);

/** How long ago a file was written, or null when it is missing or dated in the future (the clock moved back). */
function ageOf(file) {
  try {
    const age = Date.now() - statSync(file).mtimeMs;
    return age >= -1000 ? Math.max(0, age) : null;
  } catch {
    return null;
  }
}

const isRecent = (file, windowMs) => {
  const age = ageOf(file);
  return age !== null && age < windowMs;
};

function touch(file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${new Date().toISOString()}\n`);
  utimesSync(file, new Date(), new Date());
}

function remove(file) {
  try {
    unlinkSync(file);
  } catch {
    // already gone
  }
}

/**
 * @typedef {{ date: string, time: string | null, kinds: string[] }} HeldHop
 * @typedef {{ path: string, kinds: string[] }} HeldRecord
 * @typedef {{ key: string, reason: string }} RejectedRecord
 * @typedef {{
 *   at: string,
 *   mode: "foreground" | "background",
 *   ok: boolean,
 *   error: { code: string, message: string } | null,
 *   serverProjectId: string | null,
 *   pushed: number,
 *   pulled: number,
 *   rejected: number,
 *   held: HeldHop[],
 *   heldRecords?: HeldRecord[],
 *   deletesHeld?: number,
 *   pullDeletesHeld?: number,
 *   rejectedRecords?: RejectedRecord[],
 *   records?: ConceptCounts,
 *   quotaExceeded?: { count: number, keys: string[] },
 *   partial?: "stalled" | "limit" | null,
 *   paused?: { reason: string, graceUntil: number | null, count: number } | null,
 *   failures?: number,
 *   retryAt?: string,
 *   lastOkAt?: string | null,
 * }} SyncState
 * `failures` counts failed runs in a row; `retryAt` is when a background run may try again.
 */

/** @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env */
const cachePath = (home, id, env, suffix) => join(cacheMentalDir(home, env), `${id}.pro-sync.${suffix}`);

/**
 * Last recorded sync outcome for a project, or null.
 * @param {string} home
 * @param {string} id
 * @param {NodeJS.ProcessEnv} env
 * @returns {SyncState | null}
 */
export function readSyncState(home, id, env) {
  try {
    return JSON.parse(readFileSync(cachePath(home, id, env, "json"), "utf8"));
  } catch {
    return null;
  }
}

/** @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env @param {SyncState} state */
export function writeSyncState(home, id, env, state) {
  try {
    writeAtomic(cachePath(home, id, env, "json"), `${JSON.stringify(state)}\n`);
  } catch {
    // state is a convenience; a read-only cache must not fail a sync
  }
}

/**
 * What a sync run works on: a git-bound project, or the non-git personal bundle.
 * @typedef {{
 *   where: import("./resolve.mjs").WhereData,
 *   localId: string,
 *   name: string,
 *   origin: string | null,
 *   serverProjectId: string | null,
 *   personal: boolean,
 *   teamLinkedAt?: string | null,
 *   purgedFrom?: string | null,
 *   proProfile?: string | null,
 *   restoredAt?: string | null,
 * }} ProTarget
 */

/** Id used for the personal bundle's cache files. A UUID binding can never equal it. */
export const PERSONAL_LOCAL_ID = "personal";

/**
 * Resolves the bundle for a Pro command.
 * @param {{ cwd: string, home: string, env: NodeJS.ProcessEnv, dir?: string | null, write?: boolean }} ctx
 * @returns {{ ok: true, data: ProTarget } | { ok: false, error: { code: string, message: string, hint?: string } }}
 */
export function resolveProTarget({ cwd, home, env, dir = null, write = false }) {
  const resolved = resolveBundle({ cwd, home, env, dir, write });
  if (!resolved.ok) return resolved;
  const where = resolved.data;
  if (where.id) {
    const binding = loadBindings(home).bindings.find((b) => b.id === where.id);
    if (binding) {
      return { ok: true, data: { where, localId: where.id, name: binding.name, origin: binding.origins?.[0] ?? null, serverProjectId: binding.serverProjectId ?? null, personal: false, teamLinkedAt: binding.teamLinkedAt ?? null, purgedFrom: binding.purgedFrom ?? null, proProfile: binding.proProfile ?? null, restoredAt: binding.restoredAt ?? null } };
    }
  } else if (where.mode === "personal") {
    return { ok: true, data: { where, localId: PERSONAL_LOCAL_ID, name: "personal", origin: null, serverProjectId: getPersonalServerProject(home), personal: true, proProfile: loadBindings(home).personal?.proProfile ?? null, restoredAt: getPersonalRestoredAt(home) } };
  }
  return { ok: false, error: { code: "no-project", message: "This directory is not bound to a Mental project.", hint: "Run `mental where` inside a git repository first." } };
}

/**
 * Stores or clears the link from a target to a Pro project.
 * @param {string} home @param {ProTarget} target @param {string | null} serverProjectId
 * @returns {ProTarget} The target as it is now. The team cut-off belongs to the old link, so it is gone.
 */
export function setTargetLink(home, target, serverProjectId) {
  if (target.personal) setPersonalServerProject(home, serverProjectId);
  else setBindingServerProject(home, target.localId, serverProjectId);
  return { ...target, serverProjectId, teamLinkedAt: null };
}

/** Removes the last-run state file of a project. @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env */
export function clearSyncState(home, id, env) {
  remove(cachePath(home, id, env, "json"));
}

/**
 * The state of a run that failed: what the last good run knew, the error, and when a background run
 * may try again. The pause doubles from one minute to 15; a failure that only a person can end
 * pauses for an hour.
 * @param {SyncState | null} prev @param {Partial<SyncState>} state @param {{ code: string, message: string }} error
 * @returns {any}
 */
export function failedState(prev, state, error) {
  const failures = (prev?.ok === false ? (prev.failures ?? 1) : 0) + 1;
  const pause = NEEDS_PERSON.has(error.code) ? BACKOFF_STUCK_MS : Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** (failures - 1));
  const kept = {};
  for (const k of ["held", "heldRecords", "deletesHeld", "pullDeletesHeld", "rejectedRecords"]) if (prev?.[k] !== undefined) kept[k] = prev[k];
  return {
    ...state, ...kept, ok: false, error: { code: error.code, message: error.message }, failures,
    retryAt: new Date(Date.now() + pause).toISOString(),
    lastOkAt: prev?.ok ? prev.at : (prev?.lastOkAt ?? null),
  };
}

/**
 * Whether background syncs of a project pause after failures. Signing in again ends the pause.
 * `force` (a person ran `mental focus`) only respects failures that need a person.
 */
function isPaused(home, id, env, force) {
  const state = readSyncState(home, id, env);
  if (!state || state.ok || !state.retryAt) return false;
  if (force && !NEEDS_PERSON.has(state.error?.code ?? "")) return false;
  const left = Date.parse(state.retryAt) - Date.now();
  if (!(left > 0) || left > BACKOFF_STUCK_MS) return false;
  try {
    return statSync(proCredentialsPath(home)).mtimeMs <= Date.parse(state.at);
  } catch {
    return false;
  }
}

/**
 * The one lock of a project's sync. Every run takes it, foreground or background, and so does
 * everything that changes the ledger or the link.
 * @typedef {{ check: () => void, release: () => void }} SyncLock
 * `check` proves this run still holds the lock (a laptop that slept can lose it) and throws
 * `sync_busy` when it does not.
 */

/**
 * Takes a project's sync lock.
 * @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env
 * @param {{ waitMs?: number }} [opts] How long to wait for the run that holds it.
 * @returns {Promise<SyncLock | null>} Null when another run still holds it.
 */
export async function acquireSyncLock(home, id, env, { waitMs = LOCK_WAIT_MS } = {}) {
  const lock = cachePath(home, id, env, "lock");
  const mine = `${process.pid} ${randomBytes(8).toString("hex")}\n`;
  const take = () =>
    withFileLock(`${lock}.guard`, () => {
      if (existsSync(lock) && isRecent(lock, LOCK_STALE_MS)) return false;
      writeFileSync(lock, mine);
      return true;
    });
  const start = Date.now();
  while (!take()) {
    if (Math.abs(Date.now() - start) >= waitMs) return null;
    await new Promise((done) => setTimeout(done, 100));
  }
  const holds = () => {
    try {
      return readFileSync(lock, "utf8") === mine;
    } catch {
      return false;
    }
  };
  const keepAlive = setInterval(() => {
    try {
      if (holds()) utimesSync(lock, new Date(), new Date());
    } catch {
      // taken over between the two calls: `check` reports it
    }
  }, LOCK_TOUCH_MS);
  keepAlive.unref();
  return {
    check() {
      if (!holds()) throw new ProError("sync_busy", "Another Mental sync of this project took over. Nothing was lost.");
    },
    release() {
      clearInterval(keepAlive);
      if (holds()) remove(lock);
    },
  };
}

/** Error for a person whose command could not get the lock. */
export const syncBusy = () => new ProError("sync_busy", "Another Mental sync of this project is still running.");

/**
 * Waits until a delayed background run may start (see `maybeStartBackgroundSync`).
 * @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env
 * @returns {Promise<boolean>} Whether this run was started by a write, so it should wait for the lock.
 */
export async function waitForBackgroundTurn(home, id, env) {
  const ms = Number(env.MENTAL_PRO_AFTER_MS);
  if (!Number.isFinite(ms) || ms < 0) return false;
  if (ms > 0) {
    await new Promise((done) => setTimeout(done, Math.min(ms, BACKGROUND_INTERVAL_MS)));
    remove(cachePath(home, id, env, "later"));
    touch(cachePath(home, id, env, "stamp"));
  }
  return true;
}

/**
 * Starts a detached `mental sync --background` after a successful command. Does nothing without
 * valid credentials and a linked project. Never throws and never waits: the calling command's
 * output and exit code are not affected.
 *
 * After a command that only read, a run starts at most once per 60 s. After a write the gap is 15 s,
 * and a write inside the gap starts one run that waits for its end, so the last write of a session
 * is always sent. `force` (`mental focus` wants its claim out now) skips the gap but keeps a 10 s floor.
 * After failures, background runs pause (see `failedState`).
 * @param {{ cwd: string, home: string | null, env: NodeJS.ProcessEnv, dir?: string | null, wrote?: boolean, force?: boolean }} ctx
 * @returns {boolean} Whether a process was spawned.
 */
export function maybeStartBackgroundSync({ cwd, home, env, dir = null, wrote = false, force = false }) {
  try {
    if (!home || env.MENTAL_PRO_BACKGROUND === "0") return false;
    const target = resolveProTarget({ cwd, home, env, dir });
    if (!target.ok || !target.data.serverProjectId) return false;
    // Only the pinned profile counts: a project pinned to a missing profile never syncs as another.
    if (!chooseProfile(home, { pinned: target.data.proProfile }).ok) return false;
    const id = target.data.localId;
    if (isPaused(home, id, env, force)) return false;
    const file = (suffix) => cachePath(home, id, env, suffix);
    let waitMs = 0;
    const clock = force ? "forced" : "stamp";
    const gap = force ? FORCED_FLOOR_MS : wrote ? WRITE_INTERVAL_MS : BACKGROUND_INTERVAL_MS;
    const age = ageOf(file(clock));
    if (age !== null && age < gap) {
      // One waiting run carries everything that is written until it starts.
      if (!(wrote || force) || isRecent(file("later"), WRITE_INTERVAL_MS + 5000)) return false;
      waitMs = gap - age;
      touch(file("later"));
    } else {
      touch(file(clock));
      touch(file("stamp"));
    }
    const cli = fileURLToPath(new URL("../cli.mjs", import.meta.url));
    const args = [cli, "sync", "--background"];
    if (dir) args.push("--dir", dir);
    const childEnv = wrote || force ? { ...env, MENTAL_PRO_AFTER_MS: String(Math.ceil(waitMs)) } : env;
    spawn(process.execPath, args, { cwd, env: childEnv, detached: true, stdio: "ignore", windowsHide: true }).unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * What a person should know about a project's last sync, or null when all is well. For heartbeat.
 * A single failed background run is not worth a line; three in a row or one that needs a person is.
 * @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env
 * @returns {{ code: string, message: string, since: string | null } | null}
 */
export function syncProblem(home, id, env) {
  const s = readSyncState(home, id, env);
  if (!s || !existsSync(proCredentialsPath(home))) return null;
  if (s.ok) {
    const held = (s.deletesHeld ?? 0) + (s.pullDeletesHeld ?? 0);
    const restored = (s.heldRecords ?? []).filter((h) => h.kinds.includes("restored_deleted")).length;
    const say = (code, message) => ({ code, message, since: s.at });
    if (s.paused) return say("pro_lapsed", "Pro ended: nothing is uploaded until it is active again. Downloads still work.");
    if (held > 0) return say("deletes_held", `${held} delete(s) wait for \`mental sync --confirm-deletes\`.`);
    if (restored > 0) return say("restored_deleted", `${restored} restored file(s) wait for \`mental sync --accept-deletes\` or \`--keep-restored\`.`);
    if (s.quotaExceeded?.count) return say("quota_exceeded", `The project is full: ${s.quotaExceeded.count} record(s) are not uploaded.`);
    return null;
  }
  if (!s.error || (!NEEDS_PERSON.has(s.error.code) && (s.failures ?? 1) < 3)) return null;
  // Server text: agents read this, so it stays one short line.
  const message = String(s.error.message).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim().slice(0, 200);
  return { code: s.error.code, message, since: s.lastOkAt ?? null };
}
