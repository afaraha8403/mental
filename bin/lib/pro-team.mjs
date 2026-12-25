/**
 * Mental Pro team projects (M3): the PeerOverlay and the project info cache. Local files only.
 * The one network call here goes through the client that the caller passes in.
 *
 * Data shapes:
 * - PeerOverlay: `${XDG_CACHE_HOME:-~/.cache}/mental/pro/<projectId>/peers/<author_id>/<key>`.
 *   Records that other members wrote, laid out like a bundle (`decisions/…`, `journal/<date>.md`).
 *   Mental only reads it. It is never pushed, never indexed and never merged into the OKF bundle.
 * - ProjectInfo: `<cache>/pro/<projectId>/project.json`, the last answer of `GET /v1/projects/:id`.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { journalHops, parseFrontmatter } from "./okf.mjs";
import { ProError, cleanServerText } from "./pro-client.mjs";
import { hasEntry, isAbsent, safeConceptPath } from "./pro-concepts.mjs";
import { cacheMentalDir } from "./watermark.mjs";

/** A cached team project is asked about again after this long, so a new member gets a handle. */
export const INFO_MAX_AGE_MS = 5 * 60_000;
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
 * @typedef {{ accountId: string, handle: string, role: string }} Member
 * @typedef {{ fetchedAt: number, id: string, name: string, kind: string, ownerType: string, origins: string[], members: Member[] }} ProjectInfo
 */

/**
 * Cached answer of `GET /v1/projects/:id`, or null when there is none or it is unreadable.
 * @param {string} home @param {NodeJS.ProcessEnv} env @param {string} projectId
 * @returns {ProjectInfo | null}
 */
export function readProjectInfo(home, env, projectId) {
  const dir = projectCacheDir(home, env, projectId);
  if (!dir) return null;
  try {
    const j = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
    if (!j || typeof j.name !== "string" || !Array.isArray(j.members)) return null;
    return j;
  } catch {
    return null;
  }
}

/** Keeps server text printable and short before it is stored or shown. */
const clean = (v, max = 100) => cleanServerText(v, max);

/**
 * Returns what is known about a project, asking the server when the cache is missing or older than
 * `INFO_MAX_AGE_MS`. An account project's cache expires too: the owner can move the project to a
 * team, and until the cache is read again this computer would sync it without the team cut-off. A 404 means the server cannot say what the project is, so this
 * fails closed: treating it as an account project would drop the team cut-off on a team project.
 * @param {ReturnType<import("./pro-client.mjs").createProClient>} client
 * @param {{ home: string, env: NodeJS.ProcessEnv, projectId: string, force?: boolean }} opts
 * @returns {Promise<ProjectInfo | null>}
 * @throws {ProError} `project_unknown` on a 404, or any other server error, including a 403 with `purge`.
 */
export async function ensureProjectInfo(client, { home, env, projectId, force = false }) {
  const cached = readProjectInfo(home, env, projectId);
  const age = cached ? Date.now() - cached.fetchedAt : -1;
  if (cached && !force && age >= 0 && age < INFO_MAX_AGE_MS) return cached;
  let res;
  try {
    res = await client.getProject(projectId);
  } catch (err) {
    if (err instanceof ProError && err.code === "not_found") {
      throw new ProError("project_unknown", `The server does not know the project ${clean(projectId, 64)}, so Mental cannot tell whether it is a team project. Nothing was synced.`, { status: 404 });
    }
    throw err;
  }
  const p = res?.project ?? {};
  /** @type {ProjectInfo} */
  const info = {
    fetchedAt: Date.now(),
    id: clean(p.id ?? projectId, 64),
    name: clean(p.name ?? projectId),
    kind: clean(p.kind ?? "repo", 16),
    ownerType: p.owner_type === "team" ? "team" : "account",
    origins: (Array.isArray(p.origins) ? p.origins : []).filter((o) => typeof o === "string").slice(0, 20).map((o) => clean(o, 512)),
    members: (Array.isArray(res?.members) ? res.members : [])
      .filter((m) => isSafeId(m?.account_id))
      .slice(0, 1000)
      .map((m) => ({ accountId: m.account_id, handle: clean(m.handle ?? m.account_id, 64), role: clean(m.role ?? "member", 32) })),
  };
  const dir = projectCacheDir(home, env, projectId);
  if (dir) {
    try {
      mkdirSync(dir, { recursive: true });
      writeAtomic(join(dir, "project.json"), `${JSON.stringify(info)}\n`);
    } catch {
      // a cache; the sync still works without it
    }
  }
  return info;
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
