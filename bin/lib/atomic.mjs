/**
 * Crash-safe writes and an exclusive lock for read-modify-write.
 * A crash mid-write leaves the previous file. Two agents serialize on the lock.
 */
import { closeSync, constants, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

/** @type {Map<string, number>} */
const held = new Map();

const STALE_MS = 30_000;

/**
 * @param {string} file
 * @param {string | Buffer} contents
 * @param {{ mode?: number }} [opts]
 */
export function writeAtomic(file, contents, opts = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  writeFileSync(tmp, contents, opts.mode != null ? { mode: opts.mode } : undefined);
  try {
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // the rename already failed; the temp file is best-effort
    }
    throw err;
  }
}

/**
 * Takes the lock file and returns its descriptor. Waits up to 5 s; a lock older than 30 s is replaced.
 * @param {string} lockPath
 * @returns {number}
 */
function acquire(lockPath) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      return openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (code !== "EEXIST") throw err;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - start > 5000) {
        throw Object.assign(new Error(`lock busy: ${lockPath}`), { code: "lock" });
      }
      const sab = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(sab, 0, 0, 15);
    }
  }
}

/** @param {string} lockPath @param {number} fd */
function release(lockPath, fd) {
  held.delete(lockPath);
  try {
    closeSync(fd);
  } catch {
    // already closed
  }
  try {
    unlinkSync(lockPath);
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
 * @returns {T}
 */
export function withFileLock(lockPath, fn) {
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
  const fd = acquire(lockPath);
  held.set(lockPath, 1);
  try {
    writeFileSync(fd, String(process.pid));
    return fn();
  } finally {
    release(lockPath, fd);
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
  const fd = acquire(lockPath);
  held.set(lockPath, 1);
  try {
    writeFileSync(fd, String(process.pid));
    return await fn();
  } finally {
    release(lockPath, fd);
  }
}
