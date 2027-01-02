/**
 * Which proposals the agent already decided about. Kept in the cache folder: when it is lost, a
 * rejected proposal only comes back once more.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { cacheMentalDir } from "./watermark.mjs";

const MAX_REMEMBERED = 5000;

/** @param {string} text */
export const sha = (text) => createHash("sha256").update(text).digest("hex");

/**
 * Name of a project in the cache folder, also for one that has no id.
 * @param {{ id?: string | null, root: string }} where
 */
export const bundleKey = (where) => where.id || sha(where.root).slice(0, 12);

/**
 * Name of a proposal that is the same on every run, so a rejected one is recognised.
 * @param {import("./plan.mjs").Proposal} item
 */
export function itemId(item) {
  // A link between two files is one question, whichever of them it is asked from.
  const about =
    item.op === "link"
      ? [item.path, item.to].sort()
      : item.op === "tag" || item.op === "resolve" || item.op === "defer"
        ? [item.path]
        : [...(item.from ?? []), item.body];
  return sha([item.op, ...about].join("\n")).slice(0, 12);
}

/** @param {{ id?: string | null, root: string }} where @param {string} home @param {NodeJS.ProcessEnv} env */
const memoryFile = (where, home, env) => join(cacheMentalDir(home, env), `${bundleKey(where)}.judged.json`);

/** @returns {Set<string>} */
function judgedIds(where, home, env) {
  if (!home) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(memoryFile(where, home, env), "utf8"));
    return new Set(Array.isArray(parsed.ids) ? parsed.ids.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * Tells whether a proposal was already rejected or used.
 * @param {{ id?: string | null, root: string }} where
 * @param {string | null} home
 * @param {NodeJS.ProcessEnv} env
 * @returns {(item: import("./plan.mjs").Proposal) => boolean}
 */
export function isJudged(where, home, env) {
  const ids = judgedIds(where, home, env);
  return (item) => ids.has(itemId(item));
}

/**
 * @param {{ id?: string | null, root: string }} where
 * @param {string | null} home
 * @param {NodeJS.ProcessEnv} env
 * @param {string[]} ids
 */
export function rememberJudged(where, home, env, ids) {
  if (!home || ids.length === 0) return;
  const file = memoryFile(where, home, env);
  const all = [...new Set([...judgedIds(where, home, env), ...ids])].slice(-MAX_REMEMBERED);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(file, JSON.stringify({ ids: all }), { mode: 0o600 });
  } catch {
    // read-only cache: the proposal comes back next time
  }
}
