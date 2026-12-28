/**
 * Stale residue for doctor: open/later attention and open/deferred decisions
 * older than N days. Warn-only — never a hard doctor failure.
 */
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { tryReadConcept } from "./meta-cache.mjs";
import { listMarkdownRecursive } from "./okf.mjs";
import { conceptTimeMs } from "./delta.mjs";
import { endOf } from "./trust.mjs";
import { isStale } from "./supersede.mjs";

export const STALE_DAYS_DEFAULT = 14;

/**
 * @param {unknown} raw
 * @param {number} [fallback]
 */
export function parseDays(raw, fallback = STALE_DAYS_DEFAULT) {
  if (raw == null || raw === true || raw === false) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {(status: string) => boolean} keep
 * @param {number} cutoffMs
 */
function scanDir(root, dir, keep, cutoffMs) {
  const absDir = join(root, dir);
  if (!existsSync(absDir)) return [];
  /** @type {Array<{ path: string, title: string, status: string, ageMs: number }>} */
  const out = [];
  const files = listMarkdownRecursive(absDir);
  for (const file of files) {
    const data = tryReadConcept(root, `${dir}/${file}`)?.data;
    if (!data) continue;
    const status = String(data.status || "open");
    if (!keep(status)) continue;
    const ageMs = conceptTimeMs(join(absDir, file), data);
    if (!ageMs || ageMs > cutoffMs) continue;
    out.push({
      path: `${dir}/${file}`,
      title: String(data.title || basename(file, ".md")),
      status,
      ageMs,
    });
  }
  return out;
}

/**
 * @param {string} root
 * @param {{ days?: number, now?: Date }} [opts]
 */
export function scanStale(root, { days = STALE_DAYS_DEFAULT, now = new Date() } = {}) {
  const cutoffMs = now.getTime() - days * 86400000;
  return {
    days,
    attention: scanDir(root, "attention", (s) => s === "open" || s === "later", cutoffMs),
    decisions: scanDir(root, "decisions", (s) => s === "open" || s === "deferred", cutoffMs),
  };
}

/**
 * Current notes and decisions whose own end date has passed, longest over first.
 * @param {string} root
 * @param {Date} [now]
 * @returns {Array<{ path: string, title: string, until: string }>}
 */
export function scanExpired(root, now = new Date()) {
  const rows = ["notes", "decisions"].flatMap((dir) =>
    listMarkdownRecursive(join(root, dir)).flatMap((file) => {
      const data = tryReadConcept(root, `${dir}/${file}`)?.data;
      const end = data && !isStale(data.status) ? endOf(data.stale_after, now) : null;
      if (!end?.expired) return [];
      return [{ path: `${dir}/${file}`, title: String(data.title || basename(file, ".md")), until: end.until }];
    }),
  );
  return rows.sort((a, b) => a.until.localeCompare(b.until));
}
