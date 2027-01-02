/**
 * `mental why` — decisions and hops anchored to a path or commit.
 * Markdown stays the source of truth. The sqlite tables are a cache.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { blameLine, isAncestor, isNoisyAnchorPath, runGit } from "./git.mjs";
import { journalHops, listMarkdownRecursive, parseFrontmatter } from "./okf.mjs";

const SHA_RE = /^[0-9a-f]{7,40}$/i;

/**
 * @param {string} stored
 * @param {string} query
 */
export function pathCovers(stored, query) {
  const s = String(stored || "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  const q = String(query || "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!s || !q) return false;
  return s === q || s.startsWith(`${q}/`) || q.startsWith(`${s}/`);
}

/**
 * @param {string} body
 */
export function hopAnchor(body) {
  const head = body.match(/^Head:\s*([0-9a-f]{7,40})\s*$/im)?.[1] || "";
  const paths = (body.match(/^Paths:\s*(.+)$/im)?.[1] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const refs = [...body.matchAll(/^Ref:\s*(.+)$/gm)].map((m) => m[1].trim()).filter(Boolean);
  return { head, paths, refs };
}

/**
 * @param {Record<string, string | string[]>} data
 * @param {string} body
 */
export function conceptAnchor(data, body) {
  const head = data.head ? String(data.head) : "";
  const paths = Array.isArray(data.paths) ? data.paths.map(String) : [];
  const refs = Array.isArray(data.refs) ? data.refs.map(String) : hopAnchor(body).refs;
  return { head, paths, refs };
}

/**
 * @param {string} root
 * @returns {Array<{ path: string, type: string, title: string, head: string, paths: string[], refs: string[], timestamp: string, tags: string[], body: string }>}
 */
export function listAnchors(root) {
  /** @type {Array<{ path: string, type: string, title: string, head: string, paths: string[], refs: string[], timestamp: string, tags: string[], body: string }>} */
  const out = [];
  if (!root || !existsSync(root)) return out;
  for (const dir of ["decisions", "attention", "notes", "journal"]) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const file of listMarkdownRecursive(abs)) {
      let text = "";
      try {
        text = readFileSync(join(abs, file), "utf8");
      } catch {
        continue;
      }
      const { data, body } = parseFrontmatter(text);
      const type = String(data.type || dir);
      const tags = Array.isArray(data.tags) ? data.tags.map(String) : [];
      if (dir === "journal") {
        for (const hop of journalHops(body)) {
          const a = hopAnchor(hop.body);
          if (!a.head && a.paths.length === 0 && a.refs.length === 0) continue;
          out.push({
            path: `journal/${file}#${hop.fragment}`,
            type: "Journal",
            title: hop.title,
            head: a.head,
            paths: a.paths,
            refs: a.refs,
            timestamp: data.timestamp ? String(data.timestamp) : "",
            tags,
            body: hop.body,
          });
        }
        continue;
      }
      const a = conceptAnchor(data, body);
      if (!a.head && a.paths.length === 0 && a.refs.length === 0) continue;
      out.push({
        path: `${dir}/${file}`,
        type,
        title: String(data.title || file.replace(/\.md$/, "")),
        head: a.head,
        paths: a.paths,
        refs: a.refs,
        timestamp: data.timestamp ? String(data.timestamp) : "",
        tags,
        body,
      });
    }
  }
  return out;
}

/** Normalize a stored path for frequency grouping. @param {string} p */
function normStored(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
}

/** Top-level directory of a normalized path, or "" if top-level file. @param {string} p */
function topDirOf(p) {
  const raw = String(p || "").replace(/\\/g, "/").replace(/^\.\/+/, "");
  const slash = raw.indexOf("/");
  return slash > 0 ? raw.slice(0, slash) : "";
}

/**
 * Tracked file and directory sets from a single `git ls-files -z` call, or null if unavailable.
 * @param {string | null} gitRoot
 * @param {NodeJS.ProcessEnv} env
 */
function trackedIndex(gitRoot, env) {
  if (!gitRoot) return null;
  const r = runGit(gitRoot, ["ls-files", "-z"], { env, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return null;
  const files = new Set();
  const dirs = new Set();
  for (const raw of (r.stdout || "").split("\0")) {
    const f = normStored(raw);
    if (!f) continue;
    files.add(f);
    let idx = f.indexOf("/");
    while (idx > 0) {
      dirs.add(f.slice(0, idx));
      idx = f.indexOf("/", idx + 1);
    }
  }
  return { files, dirs };
}

/** True when a record explicitly discusses the anchored path in its title, tags, or body. */
function recordMentionsPath(row, stored) {
  const norm = normStored(stored).toLowerCase();
  if (!norm) return false;
  const hay = `${row.title || ""}\n${(row.tags || []).join(" ")}\n${row.body || ""}`.toLowerCase();
  if (hay.includes(norm)) return true;
  const base = norm.split("/").pop() || "";
  if (base.length < 4) return false;
  const esc = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`).test(hay);
}

/**
 * Build corpus statistics to detect polluted old path anchors (such as an untracked tool folder
 * stamped onto hundreds of records by the pre-0.18 50-line `git status` capture).
 * @param {ReturnType<typeof listAnchors>} anchors
 * @param {string | null} gitRoot
 * @param {NodeJS.ProcessEnv} env
 */
function buildNoiseContext(anchors, gitRoot, env) {
  const anchored = anchors.filter((a) => a.paths.length > 0);
  const pathFreq = new Map();
  const dirFreq = new Map();
  for (const row of anchored) {
    const seenPaths = new Set();
    const seenDirs = new Set();
    for (const raw of row.paths) {
      const n = normStored(raw);
      if (n && !seenPaths.has(n)) {
        seenPaths.add(n);
        pathFreq.set(n, (pathFreq.get(n) || 0) + 1);
      }
      const d = topDirOf(raw);
      if (d && !seenDirs.has(d)) {
        seenDirs.add(d);
        dirFreq.set(d, (dirFreq.get(d) || 0) + 1);
      }
    }
  }
  return {
    totalAnchored: anchored.length,
    pathFreq,
    dirFreq,
    tracked: trackedIndex(gitRoot, env),
  };
}

/**
 * True when `stored` on `row` is noisy background pollution rather than an intentional anchor.
 * @param {string} stored
 * @param {ReturnType<typeof listAnchors>[number]} row
 * @param {ReturnType<typeof buildNoiseContext>} ctx
 */
function isNoisyAnchorLink(stored, row, ctx) {
  if (recordMentionsPath(row, stored)) return false;

  const norm = normStored(stored);
  const top = topDirOf(stored);
  const isTrailingDir = String(stored || "").replace(/\\/g, "/").endsWith("/");
  const pCount = ctx.pathFreq.get(norm) || 0;
  const dCount = top ? ctx.dirFreq.get(top) || 0 : 0;
  const isTracked = ctx.tracked
    ? ctx.tracked.files.has(norm) || ctx.tracked.dirs.has(norm)
    : null;

  // Untracked or unknown tool/cache folders are always noise; tracked folders (e.g. .husky/, build/) stay eligible.
  if (isNoisyAnchorPath(stored) && isTracked !== true) return true;

  // `git status --porcelain` emits trailing slashes only for untracked directories.
  if (isTrailingDir && isTracked !== true && (isTracked === false || pCount >= 5)) return true;

  // Untracked path/folder stamped across many records (the pre-0.18 `git status` bug).
  if (isTracked === false && ctx.totalAnchored >= 10) {
    if (pCount >= 5 && pCount / ctx.totalAnchored >= 0.15) return true;
    if (top && dCount >= 5 && dCount / ctx.totalAnchored >= 0.25) return true;
  }

  // Even without git or for a perpetually dirty file, suppress high-fanout bulk-dump links.
  if (ctx.totalAnchored >= 15) {
    const share = pCount / ctx.totalAnchored;
    if (pCount >= 10 && share >= 0.4) return true;
    if (pCount >= 10 && share >= 0.25 && row.paths.length >= 8) return true;
  }
  return false;
}

/**
 * @param {string | null} gitRoot
 * @param {string} sha
 * @param {NodeJS.ProcessEnv} env
 */
function trailersForSha(gitRoot, sha, env) {
  if (!gitRoot) return [];
  const r = runGit(gitRoot, ["log", "-1", "--format=%B", sha], { env });
  if (r.status !== 0) return [];
  /** @type {string[]} */
  const paths = [];
  for (const line of (r.stdout || "").split(/\r?\n/)) {
    const m = /^Mental-Decision:\s*\S+\/(\S+)\s*$/.exec(line.trim());
    if (m) paths.push(m[1]);
  }
  return paths;
}

/**
 * An anchor covers a commit when it is that commit, or it is the nearest
 * ancestor anchor (nothing else is anchored strictly between them).
 * @param {string | null} gitRoot
 * @param {string} anchor
 * @param {string} sha
 * @param {string[]} others
 * @param {NodeJS.ProcessEnv} env
 */
function sameCommit(a, b) {
  const x = String(a || "").toLowerCase();
  const y = String(b || "").toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  const n = Math.min(x.length, y.length);
  if (n < 7) return false;
  return x.startsWith(y) || y.startsWith(x);
}

function anchorCovers(gitRoot, anchor, sha, others, env) {
  if (!anchor || !sha) return false;
  if (sameCommit(anchor, sha)) return true;
  if (!gitRoot) return false;
  if (!isAncestor(gitRoot, anchor, sha, env)) return false;
  for (const other of others) {
    if (!other || other === anchor) continue;
    if (isAncestor(gitRoot, anchor, other, env) && isAncestor(gitRoot, other, sha, env)) return false;
  }
  return true;
}

/**
 * @param {{ root: string, gitRoot?: string | null, target: string, env?: NodeJS.ProcessEnv, includeNoisy?: boolean }} opts
 */
export function whyQuery({ root, gitRoot = null, target, env = process.env, includeNoisy = false }) {
  const raw = String(target || "").trim();
  /** @type {string | null} */
  let path = null;
  /** @type {string | null} */
  let sha = null;
  const line = /^(.*):(\d+)$/.exec(raw.replace(/\\/g, "/"));
  if (line && gitRoot) {
    const blamed = blameLine(gitRoot, line[1], Number(line[2]), env);
    if (blamed) {
      path = line[1];
      sha = blamed;
    }
  }
  if (!sha && SHA_RE.test(raw)) sha = raw;
  if (!path && !sha) path = raw.replace(/\\/g, "/");

  const anchors = listAnchors(root);
  const noiseCtx = !path || includeNoisy ? null : buildNoiseContext(anchors, gitRoot, env);
  const heads = [...new Set(anchors.map((a) => a.head).filter(Boolean))];
  /** @type {Array<{ path: string, type: string, title: string, head: string, paths: string[], refs: string[], timestamp: string }>} */
  const hits = [];
  const seen = new Set();
  const push = (row) => {
    if (seen.has(row.path)) return;
    seen.add(row.path);
    hits.push({
      path: row.path,
      type: row.type,
      title: row.title,
      head: row.head,
      paths: row.paths,
      refs: row.refs,
      timestamp: row.timestamp,
    });
  };

  let filtered = 0;
  for (const row of anchors) {
    let matchedClean = false;
    let matchedNoisyOnly = false;
    if (path) {
      if (pathCovers(row.path, path)) {
        matchedClean = true;
      } else {
        for (const p of row.paths) {
          if (!pathCovers(p, path)) continue;
          if (noiseCtx && isNoisyAnchorLink(p, row, noiseCtx)) {
            matchedNoisyOnly = true;
          } else {
            matchedClean = true;
            break;
          }
        }
      }
    }
    if (sha && anchorCovers(gitRoot, row.head, sha, heads, env)) {
      matchedClean = true;
    }
    if (matchedClean) push(row);
    else if (matchedNoisyOnly) filtered += 1;
  }

  if (sha) {
    for (const rel of trailersForSha(gitRoot, sha, env)) {
      const row = anchors.find((a) => a.path === rel || a.path.endsWith(`/${rel}`) || rel.endsWith(a.path));
      if (row) push(row);
      else if (existsSync(join(root, rel.split("#")[0]))) {
        push({ path: rel, type: "Decision", title: rel, head: sha, paths: [], refs: [], timestamp: "" });
      }
    }
  }

  hits.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)) || a.path.localeCompare(b.path));
  return { target: raw, path, sha, hits, ...(filtered > 0 ? { filtered } : {}) };
}

/**
 * @param {string} root
 * @param {string} dirName
 */
export function listMarkdownNames(root, dirName) {
  const dir = join(root, dirName);
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
