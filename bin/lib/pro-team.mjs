/**
 * What this computer keeps of a team sync: the notes of the others and what the server said about it.
 * Local files only.
 *
 * Data shapes:
 * - PeerOverlay: `${XDG_CACHE_HOME:-~/.cache}/mental/pro/<projectId>/peers/<author_id>/<key>`.
 *   Records that other members wrote, laid out like a bundle (`decisions/…`, `journal/<date>.md`).
 *   Mental only reads it. It is never pushed, never indexed and never merged into the OKF bundle.
 * - TeamInfo: `<cache>/pro/<projectId>/team.json`, the team part of the last sync, without the notes.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { journalHops, parseFrontmatter } from "./okf.mjs";
import { cleanServerText } from "./pro-client.mjs";
import { hasEntry, isAbsent, safeConceptPath } from "./pro-concepts.mjs";
import { cacheMentalDir } from "./watermark.mjs";

// Server ids become directory names, so only plain id characters are accepted: no dot, no slash.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CONCEPT_DIRS = ["decisions", "attention", "notes"];

/** @param {unknown} id @returns {id is string} */
export const isSafeId = (id) => typeof id === "string" && SAFE_ID.test(id);

/**
 * Folder that holds everything cached for one server project, or null for an unsafe id.
 * @param {string} home @param {NodeJS.ProcessEnv} env @param {string} projectId
 */
export function projectCacheDir(home, env, projectId) {
  return isSafeId(projectId) ? join(cacheMentalDir(home, env), "pro", projectId) : null;
}

/**
 * Creates `base/seg1/seg2/…`, refusing a link or a file anywhere on the way.
 * @param {string} base @param {string[]} segments
 * @returns {string} The final directory.
 * @throws {Error} When a component is not a plain directory.
 */
export function safeMkdirs(base, segments) {
  mkdirSync(base, { recursive: true });
  let cur = base;
  for (const seg of segments) {
    cur = join(cur, seg);
    let st = null;
    try {
      st = lstatSync(cur);
    } catch {
      mkdirSync(cur);
      continue;
    }
    if (!st.isDirectory()) throw new Error(`not a plain directory: ${cur}`);
  }
  return cur;
}

/**
 * Folder of one peer's records, created with link checks. Null for an unsafe id.
 * @param {string} projectDir `<cache>/pro/<projectId>`
 * @param {unknown} authorId
 * @returns {string | null}
 */
export function ensurePeerDir(projectDir, authorId) {
  if (!isSafeId(authorId)) return null;
  try {
    return safeMkdirs(projectDir, ["peers", authorId]);
  } catch {
    return null;
  }
}

/**
 * Deletes one peer record's file and any directory it leaves empty (never a top-level kind folder).
 * @param {string} dir Peer folder. @param {string} key
 * @returns {"removed" | "absent" | "failed"} `failed`: the file may still be there.
 */
export function removePeerFile(dir, key) {
  const abs = safeConceptPath(dir, key);
  if (!abs || !hasEntry(dir, key)) return "absent";
  try {
    if (!lstatSync(abs).isFile()) return "absent";
    unlinkSync(abs);
  } catch (err) {
    return isAbsent(err) ? "absent" : "failed";
  }
  const parts = key.split("/");
  for (let n = parts.length - 1; n > 1; n -= 1) {
    try {
      rmdirSync(join(dir, ...parts.slice(0, n)));
    } catch {
      break;
    }
  }
  return "removed";
}

/**
 * Every concept key in a peer folder. Used to refuse a pulled key that differs from a stored
 * one only by case or Unicode form.
 * @param {string} dir @returns {string[]}
 */
export function listPeerKeys(dir) {
  const out = [];
  const walk = (abs, rel) => {
    let entries = [];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(join(abs, e.name), next);
      else if (e.isFile() && e.name.endsWith(".md")) out.push(next);
    }
  };
  for (const d of CONCEPT_DIRS) walk(join(dir, d), d);
  return out;
}

/**
 * @typedef {{ copies: number, withdrawals: number, reason: string | null }} Waiting
 * @typedef {{
 *   repository: string, repositoryId: string, state: "on" | "paused" | "none", reason: string | null, message: string | null, url: string | null,
 *   join: number | null, waiting: Waiting, people: Array<{ accountId: string, handle: string }>,
 * }} TeamInfo
 * `none`: this person does not get the notes of the others, and `reason` says why. `paused`: the notes that are
 * here stay, and no new ones come. `join`: the join that is in force. `waiting`: the person's own notes that
 * the team has not got yet, or still has.
 */

/** Most people whose names are kept. */
const MAX_PEOPLE = 1000;
const count = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

/**
 * The team part of an answer without its notes, checked and cleaned. Null when the repository has no team sync.
 * @param {any} part @param {TeamInfo["people"]} known The people whose names are known.
 * @returns {TeamInfo | null}
 */
export function teamInfoOf(part, known) {
  if (!part || !["on", "paused", "none"].includes(part.state)) return null;
  const text = (v, max) => (typeof v === "string" ? cleanServerText(v, max) : null);
  const people = new Map(known.map((p) => [p.accountId, p.handle]));
  for (const p of Array.isArray(part.people) ? part.people : []) if (isSafeId(p?.id) && typeof p.name === "string") people.set(p.id, cleanServerText(p.name, 64));
  return {
    repository: text(part.repository, 200) ?? "",
    repositoryId: isSafeId(part.repository_id) ? part.repository_id : "",
    state: part.state,
    reason: text(part.reason, 64),
    message: text(part.message, 300),
    url: typeof part.url === "string" && /^https:\/\/[^\s"'<>]{1,2000}$/.test(part.url) ? part.url : null,
    join: count(part.join) || null,
    waiting: { copies: count(part.waiting?.copies), withdrawals: count(part.waiting?.withdrawals), reason: text(part.waiting?.reason, 64) },
    people: part.state === "none" ? [] : [...people].slice(-MAX_PEOPLE).map(([accountId, handle]) => ({ accountId, handle })),
  };
}

/** What the last sync said about the team sync, or null when it said nothing. @param {string} projectDir `<cache>/pro/<projectId>` @returns {TeamInfo | null} */
export function readTeamInfo(projectDir) {
  try {
    const j = JSON.parse(readFileSync(join(projectDir, "team.json"), "utf8"));
    return j && typeof j.repository === "string" && Array.isArray(j.people) ? j : null;
  } catch {
    return null;
  }
}

/** Stores it when it changed. @param {string} projectDir @param {TeamInfo | null} info */
export function writeTeamInfo(projectDir, info) {
  if (JSON.stringify(info) === JSON.stringify(readTeamInfo(projectDir))) return;
  const file = join(projectDir, "team.json");
  if (info === null) return rmSync(file, { force: true });
  mkdirSync(projectDir, { recursive: true });
  writeAtomic(file, `${JSON.stringify(info)}\n`);
}

/**
 * Deletes everything cached for one project: the peer overlay and the info. The user's own
 * bundle is never touched. Returns whether anything existed.
 * @param {string} home @param {NodeJS.ProcessEnv} env @param {string} projectId
 */
export function purgeProjectCache(home, env, projectId) {
  const dir = projectCacheDir(home, env, projectId);
  if (!dir || !existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/** Whether any note of a teammate is here. @param {string} projectDir */
export const hasPeers = (projectDir) => existsSync(join(projectDir, "peers"));

/**
 * Deletes every teammate record cached for a project, so the next full pull stores them afresh.
 * @param {string} projectDir `<cache>/pro/<projectId>`
 */
export function clearPeers(projectDir) {
  rmSync(join(projectDir, "peers"), { recursive: true, force: true });
  dropPeerIndex(projectDir);
}

/** Deletes the index over the cached teammate records. The next question rebuilds it. @param {string} projectDir */
export function dropPeerIndex(projectDir) {
  rmSync(join(projectDir, "peer-index.json"), { force: true });
}

/**
 * How many records each peer has in the overlay: concept files plus journal hops.
 * @param {string} home @param {NodeJS.ProcessEnv} env @param {string} projectId
 * @returns {Array<{ accountId: string, records: number }>}
 */
export function overlayCounts(home, env, projectId) {
  const dir = projectCacheDir(home, env, projectId);
  if (!dir) return [];
  const peers = join(dir, "peers");
  let names = [];
  try {
    names = readdirSync(peers, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch {
    return [];
  }
  return names.map((accountId) => {
    const base = join(peers, accountId);
    let records = listPeerKeys(base).length;
    try {
      for (const f of readdirSync(join(base, "journal"))) {
        if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(f)) continue;
        records += journalHops(parseFrontmatter(readFileSync(join(base, "journal", f), "utf8").replace(/\r\n/g, "\n")).body).length;
      }
    } catch {
      // no journal from this peer
    }
    return { accountId, records };
  });
}
