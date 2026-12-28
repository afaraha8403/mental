/**
 * Crash-safe writes and an exclusive lock for read-modify-write.
 * A crash mid-write leaves the previous file. Two agents serialize on the lock.
 */
import { closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

/** @type {Map<string, number>} */
const held = new Map();

const STALE_MS = 30_000;
/** How long a waiter gives a lock another process holds. */
const LOCK_WAIT_MS = 5000;
/** How long one file operation is retried while Windows reports the file in use. */
const TRANSIENT_WAIT_MS = 1000;

const TRANSIENT_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/** @param {number} ms */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * True for the errors Windows raises while another process (an agent, a virus scanner, a sync
 * client) has the file open. On other systems the same codes mean a real permission problem.
 * @param {unknown} err
 * @param {NodeJS.Platform} [platform]
 */
export function isTransientFsError(err, platform = process.platform) {
  return platform === "win32" && TRANSIENT_CODES.has(String(/** @type {any} */ (err)?.code ?? ""));
}

/**
 * Runs one file operation again while Windows reports the file in use, then gives up.
 * @template T
 * @param {() => T} fn
 * @param {{ waitMs?: number, platform?: NodeJS.Platform }} [opts]
 * @returns {T}
 * @throws The last error, when it is not transient or the wait is over.
 */
export function retryTransient(fn, { waitMs = TRANSIENT_WAIT_MS, platform = process.platform } = {}) {
  const start = Date.now();
  for (let delay = 5; ; delay = Math.min(delay * 2, 60)) {
    try {
      return fn();
    } catch (err) {
      if (!isTransientFsError(err, platform) || Date.now() - start >= waitMs) throw err;
      // Jitter keeps a dozen processes from retrying in step.
      sleepSync(delay + Math.floor(Math.random() * delay));
    }
  }
}

/**
 * Write through a temp file and a rename, so a reader sees the old or the new file, never a part.
 * @param {string} file
 * @param {string | Buffer} contents
 * @param {{ mode?: number, waitMs?: number }} [opts] waitMs: how long to retry while Windows reports the file in use
 */
export function writeAtomic(file, contents, opts = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  writeFileSync(tmp, contents, opts.mode != null ? { mode: opts.mode } : undefined);
  try {
    retryTransient(() => renameSync(tmp, file), { waitMs: opts.waitMs });
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // the rename already failed; the temp file is best-effort
    }
    throw err;
  }
}

/** Whether the process that wrote its id into the lock still runs. @param {string} lockPath */
function holderRuns(lockPath) {
  const pid = Number(readFileSync(lockPath, "utf8"));
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/**
 * Takes the lock file and returns its descriptor. A lock older than 30 s is replaced.
 * @param {string} lockPath
 * @param {number} waitMs
 * @param {number} [deniedMs] how long to retry while Windows denies access to the lock file
 * @param {number} [staleMs]
 * @returns {number}
 */
function acquire(lockPath, waitMs, deniedMs = TRANSIENT_WAIT_MS, staleMs = STALE_MS) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const start = Date.now();
  let deniedSince = 0;
  for (;;) {
    try {
      return openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (isTransientFsError(err)) {
        // Windows: a lock file that is being deleted reports EPERM until its last handle closes.
        // A folder nobody may write to reports the same code for good, so this wait is short.
        deniedSince ||= Date.now();
        if (Date.now() - deniedSince >= deniedMs) throw err;
      } else if (code === "EEXIST") {
        deniedSince = 0;
        try {
          const age = Date.now() - statSync(lockPath).mtimeMs;
          // A lock from the future is one from before the clock was set back. Its holder may still be at work.
          if (age > staleMs || (age < -staleMs && !holderRuns(lockPath))) unlinkSync(lockPath);
        } catch {
          // released since the open above, or not deletable yet: the next round decides
        }
      } else {
        throw err;
      }
      if (Date.now() - start >= waitMs) {
        throw Object.assign(new Error(`lock busy: ${lockPath}`), { code: "lock" });
      }
      sleepSync(15);
    }
  }
}

/** @param {string} lockPath @param {number} fd @param {string} [owner] with it, a lock that somebody else took over stays */
function release(lockPath, fd, owner) {
  held.delete(lockPath);
  try {
    closeSync(fd);
  } catch {
    // already closed
  }
  try {
    if (owner && readFileSync(lockPath, "utf8") !== owner) return;
    retryTransient(() => unlinkSync(lockPath));
  } catch {
    // the next waiter treats a stale lock as abandoned
  }
}

/**
 * Exclusive lock. Reentrant in this process. A lock older than 30s is treated
 * as abandoned (the holder crashed) and replaced.
 * @template T
 * @param {string} lockPath
 * @param {() => T} fn
 * @param {{ waitMs?: number, deniedMs?: number, staleMs?: number, owner?: string }} [opts] waitMs: how long to wait for another holder;
 *   deniedMs: how long to retry while Windows denies access to the lock file; staleMs: for work that can take longer than 30 s;
 *   owner: the text for the lock file instead of the process id, for a folder that several computers use
 * @returns {T}
 * @throws {Error} With `code: "lock"` when the lock stays busy.
 */
export function withFileLock(lockPath, fn, { waitMs = LOCK_WAIT_MS, deniedMs, staleMs, owner } = {}) {
  const depth = held.get(lockPath) || 0;
  if (depth > 0) {
    held.set(lockPath, depth + 1);
    try {
      return fn();
    } finally {
      const next = (held.get(lockPath) || 1) - 1;
      if (next <= 0) held.delete(lockPath);
      else held.set(lockPath, next);
    }
  }
  const fd = acquire(lockPath, waitMs, deniedMs, staleMs);
  held.set(lockPath, 1);
  try {
    writeFileSync(fd, owner ?? String(process.pid));
    return fn();
  } finally {
    release(lockPath, fd, owner);
  }
}

/**
 * Like {@link withFileLock}, but `fn` may await. Nested synchronous `withFileLock` calls on the same
 * path in this process pass through, so `fn` can still save under the lock it holds. Do not run two
 * of these on one path concurrently in one process; separate CLI processes are the intended callers.
 * The 30 s stale limit must stay above the longest `fn`.
 * @template T
 * @param {string} lockPath
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 * @throws {Error} With `code: "lock"` when the lock stays busy for 5 s.
 */
export async function withFileLockAsync(lockPath, fn) {
  const fd = acquire(lockPath, LOCK_WAIT_MS);
  held.set(lockPath, 1);
  try {
    writeFileSync(fd, String(process.pid));
    return await fn();
  } finally {
    release(lockPath, fd);
  }
}
