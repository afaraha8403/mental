/**
 * Keys and freshness stamps for the files Mental caches in `cacheMentalDir`.
 */
import { createHash } from "node:crypto";

/**
 * Short file-name-safe key for a path.
 * @param {string} path
 */
export function pathKey(path) {
  return createHash("sha256").update(path).digest("hex").slice(0, 24);
}

/** A file written this recently can change again without a visible change in its times. */
const SETTLE_MS = 2000;

/**
 * Identity of one version of a file: modified time, changed time and size. The changed time
 * catches a same-size edit whose modified time was put back.
 * @param {import("node:fs").Stats} st
 * @returns {[number, number, number]}
 */
export function fileStamp(st) {
  return [st.mtimeMs, st.ctimeMs, st.size];
}

/**
 * True when both stamps name the same version of a file.
 * @param {unknown} a @param {unknown} b
 */
export function sameStamp(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * True when a file is old enough for its stamp to be trusted later. Some file systems keep times
 * in steps of up to two seconds, so a second edit inside one step can keep the same stamp.
 * @param {[number, number, number]} stamp
 * @param {number} [now]
 */
export function isSettled(stamp, now = Date.now()) {
  return now - Math.max(stamp[0], stamp[1]) > SETTLE_MS;
}
