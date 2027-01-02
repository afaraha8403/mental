/**
 * What a glance command needs from each OKF file, without reading the file again.
 *
 * Every hook, panel refresh and agent call is a new process. Without a shared cache each one reads
 * the whole bundle, and on Windows a virus scanner scans every one of those reads.
 *
 * `readConcept` turns one file into a small record. Inside `withBundleMeta`, `primeBundleMeta`
 * fills those records from a JSON file in the cache folder and reads only files whose stamp
 * changed. Outside it, `readConcept` reads the file. Both ways run the same projection, so cached
 * and uncached output are the same.
 *
 * Anything that depends on the clock, git, the watermark or Track stays out of the record.
 * Markdown is the source of truth: a missing, corrupt or read-only cache means a direct read.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { retryTransient, withFileLock, writeAtomic } from "./atomic.mjs";
import { fileStamp, isSettled, pathKey, sameStamp } from "./file-stamp.mjs";
import { cacheMentalDir } from "./watermark.mjs";
import { canonicalPath } from "./git.mjs";
import { isParkSection, journalHandoff, journalHops, listMarkdownRecursive, noteBlurb, parseFrontmatter } from "./okf.mjs";
import { redactForModel } from "./redact.mjs";
import { extractAttentionTriageMeta, extractClaimValues, extractSupersedeClauses, trustOf } from "./trust.mjs";

/** Bump when a record's shape or the way it is computed changes. It is part of the file name, so an older CLI keeps its own file. */
export const META_VERSION = 5;

/** Newest journal days whose hop rows are cached. `mental brief` shows at most 10 hops. */
const HOP_DAYS = 10;
/** With this many files to read, processes that start together take turns instead of all reading. */
const COLD_READS = 64;
const COLD_WAIT_MS = 3000;
/** A cache write is never worth a visible delay. */
const CACHE_WRITE_WAIT_MS = 150;
const EXCERPT_CHARS = 280;

const FIELDS = [
  "type",
  "title",
  "description",
  "status",
  "kind",
  "from",
  "against",
  "tags",
  "timestamp",
  "stale_after",
  "verified",
  "depends_on",
  "refs",
  "head",
  "paths",
  "superseded_by",
];
const JOURNAL_DAY = /^journal\/\d{4}-\d{2}-\d{2}\.md$/;

/**
 * @typedef {{
 *   title: string, time: string | null, resume: string, via: string | null, kind: "park" | "handoff",
 *   against: string | null, branch: string | null, worktree: string | null,
 *   fragment: string, excerpt: string, refs: string[],
 * }} HopRow
 *
 * @typedef {{
 *   data: Record<string, string | string[]>,
 *   blurb?: string,
 *   trust?: import("./trust.mjs").Trust,
 *   supersedeClauses?: string[],
 *   supersedeCited?: string[],
 *   claimValues?: Array<{ symbol: string, value: string }>,
 *   bodyFiles?: string[],
 *   triageMeta?: ReturnType<typeof extractAttentionTriageMeta>,
 *   handoff?: ReturnType<typeof journalHandoff>,
 *   parks?: string[],
 *   hops?: HopRow[],
 * }} ConceptRecord `data` holds only the frontmatter the glance commands use. `parks` are the
 *   headings of park sections. `hops` is set only where a caller asked for it.
 */

/** @type {{ file: (root: string) => string | null, roots: Map<string, Map<string, ConceptRecord>> } | null} */
let scope = null;

/**
 * Runs `fn` with one consistent view of each bundle: a file is read at most once. Nested calls
 * join the outer one. `fn` must be synchronous, because the scope belongs to the process.
 * @template T
 * @param {{ home?: string | null, env?: NodeJS.ProcessEnv }} where Without a home nothing is stored on disk.
 * @param {() => T} fn
 * @returns {T}
 */
export function withBundleMeta({ home = null, env = process.env }, fn) {
  if (scope) return fn();
  scope = {
    file: (root) => (home ? join(cacheMentalDir(home, env), `${pathKey(canonicalPath(root))}.meta.v${META_VERSION}.json`) : null),
    roots: new Map(),
  };
  try {
    return fn();
  } finally {
    scope = null;
  }
}

/**
 * The record of one bundle file.
 * @param {string} root
 * @param {string} rel bundle-relative path with `/`
 * @returns {ConceptRecord}
 * @throws When the file cannot be read.
 */
export function readConcept(root, rel) {
  const memo = scope?.roots.get(root);
  const hit = memo?.get(rel);
  if (hit) return hit;
  const record = projectConcept(rel, readFileSync(join(root, rel), "utf8"));
  if (scope) {
    if (memo) memo.set(rel, record);
    else scope.roots.set(root, new Map([[rel, record]]));
  }
  return record;
}

/**
 * Like {@link readConcept}, but null when the file is gone or unreadable: another agent or a sync
 * can remove a file between the folder listing and the read.
 * @param {string} root @param {string} rel
 */
export function tryReadConcept(root, rel) {
  try {
    return readConcept(root, rel);
  } catch {
    return null;
  }
}

/**
 * Loads the records of `rels` into the current scope, reading only new and changed files.
 * Does nothing outside `withBundleMeta`. Never throws.
 * @param {string} root
 * @param {string[]} rels
 */
export function primeBundleMeta(root, rels) {
  const file = scope?.file(root);
  if (!scope || !file) return;
  try {
    const memo = scope.roots.get(root) ?? new Map();
    scope.roots.set(root, memo);
    fill({ root, rels, file, memo });
  } catch {
    // readConcept reads whatever is missing
  }
}

/**
 * {@link primeBundleMeta} for the files heartbeat, status, brief and pulse look at.
 * @param {string} root
 */
export function primeGlance(root) {
  const direct = (dir) => {
    try {
      return readdirSync(join(root, dir)).filter((f) => f.endsWith(".md"));
    } catch {
      return [];
    }
  };
  primeBundleMeta(root, [
    "index.md",
    ...["attention", "decisions"].flatMap((dir) => listMarkdownRecursive(join(root, dir)).map((f) => `${dir}/${f}`)),
    ...["notes", "journal"].flatMap((dir) => direct(dir).map((f) => `${dir}/${f}`)),
  ]);
}

function fill({ root, rels, file, memo }) {
  /** @type {Map<string, [number, number, number]>} */
  const stamps = new Map();
  for (const rel of rels) {
    if (memo.has(rel)) continue;
    try {
      stamps.set(rel, fileStamp(statSync(join(root, rel))));
    } catch {
      // gone since the listing
    }
  }
  if (stamps.size === 0) return;
  const withHops = new Set(rels.filter((rel) => JOURNAL_DAY.test(rel)).sort().slice(-HOP_DAYS));

  const plan = () => {
    const stored = loadFile(file);
    /** @type {string[]} */
    const stale = [];
    for (const [rel, stamp] of stamps) {
      const entry = Object.hasOwn(stored, rel) ? stored[rel] : null;
      if (isRecord(rel, entry?.r) && sameStamp(entry.s, stamp) && (!withHops.has(rel) || entry.r.hops)) memo.set(rel, entry.r);
      else stale.push(rel);
    }
    return { stored, stale };
  };
  const update = ({ stored, stale }) => {
    /** @type {Set<string>} */
    const unstored = new Set();
    for (const rel of stale) {
      try {
        const text = retryTransient(() => readFileSync(join(root, rel), "utf8"));
        const record = projectConcept(rel, text);
        if (withHops.has(rel)) record.hops = hopRows(parseFrontmatter(text).body);
        memo.set(rel, record);
      } catch {
        stamps.delete(rel);
        continue;
      }
      if (!isSettled(/** @type {[number, number, number]} */ (stamps.get(rel)))) unstored.add(rel);
    }
    if (stale.every((rel) => unstored.has(rel) || !stamps.has(rel))) return;
    /** @type {Record<string, { s: number[], r: ConceptRecord }>} */
    const next = {};
    // Entries this command did not look at stay, unless their file is gone.
    for (const [rel, entry] of Object.entries(stored)) {
      if (!stamps.has(rel) && exists(join(root, rel))) next[rel] = entry;
    }
    for (const [rel, s] of stamps) {
      if (unstored.has(rel)) continue;
      const r = /** @type {ConceptRecord} */ (memo.get(rel));
      next[rel] = { s, r: r.hops && !withHops.has(rel) ? { ...r, hops: undefined } : r };
    }
    storeFile(file, next);
  };

  const first = plan();
  if (first.stale.length === 0) return;
  if (first.stale.length < COLD_READS) return update(first);
  let done = false;
  try {
    withFileLock(
      `${file}.lock`,
      () => {
        update(plan());
        done = true;
      },
      { waitMs: COLD_WAIT_MS, deniedMs: CACHE_WRITE_WAIT_MS },
    );
  } catch {
    // no lock (busy, or a read-only cache folder): read directly
  }
  if (!done) update(plan());
}

function exists(abs) {
  try {
    statSync(abs);
    return true;
  } catch {
    return false;
  }
}

/** The cache file is outside Mental's control, so a damaged entry counts as a miss. */
function isRecord(rel, r) {
  const isObject = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
  if (!isObject(r) || !isObject(r.data)) return false;
  if (!rel.startsWith("journal/")) return typeof r.blurb === "string";
  return isObject(r.handoff) && Array.isArray(r.parks) && (r.hops === undefined || Array.isArray(r.hops));
}

/** @returns {Record<string, { s: number[], r: ConceptRecord }>} */
function loadFile(file) {
  try {
    const parsed = JSON.parse(retryTransient(() => readFileSync(file, "utf8"), { waitMs: CACHE_WRITE_WAIT_MS }));
    if (parsed?.version === META_VERSION && parsed.files && typeof parsed.files === "object") return parsed.files;
  } catch {
    // missing or damaged: rebuild
  }
  return {};
}

function storeFile(file, files) {
  try {
    writeAtomic(file, JSON.stringify({ version: META_VERSION, files }), { mode: 0o600, waitMs: CACHE_WRITE_WAIT_MS });
  } catch {
    // read-only or full cache folder: the next command reads the files again
  }
}

const BODY_FILE_RE = /\b([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]{1,8})\b/g;

/**
 * @param {string} rel
 * @param {string} text
 * @returns {ConceptRecord}
 */
function projectConcept(rel, text) {
  const { data: all, body } = parseFrontmatter(text);
  /** @type {ConceptRecord["data"]} */
  const data = {};
  for (const key of FIELDS) if (all[key] !== undefined) data[key] = all[key];
  if (!rel.startsWith("journal/")) {
    const trust = trustOf(all, body);
    const isMarkable = rel.startsWith("decisions/") || rel.startsWith("notes/");
    const title = String(all.title || "");
    const sup = isMarkable ? extractSupersedeClauses(title, body) : null;
    const claimValues = extractClaimValues(title, body);
    const bodyFiles = claimValues
      ? [...new Set([...body.matchAll(BODY_FILE_RE)].map((m) => m[1]).filter((p) => !/^(?:decisions|notes|attention|journal)\//.test(p)))].slice(0, 6)
      : null;
    const triageMeta = rel.startsWith("attention/") ? extractAttentionTriageMeta(all, body) : null;
    return {
      data,
      blurb: noteBlurb(all, body),
      ...(trust ? { trust } : {}),
      ...(sup ? { supersedeClauses: sup.clauses, ...(sup.cited.length ? { supersedeCited: sup.cited } : {}) } : {}),
      ...(claimValues ? { claimValues } : {}),
      ...(bodyFiles?.length ? { bodyFiles } : {}),
      ...(triageMeta ? { triageMeta } : {}),
    };
  }
  const parks = body
    .split(/^## /m)
    .filter(Boolean)
    .map((section) => ({ heading: (section.split(/\r?\n/, 1)[0] || "").trim(), section }))
    .filter((s) => isParkSection(s.heading, s.section))
    .map((s) => s.heading);
  return { data, handoff: journalHandoff(all, body), parks };
}

/**
 * Hops of one journal body that carry a `Resume:` line, in file order.
 * @param {string} body
 * @returns {HopRow[]}
 */
export function hopRows(body) {
  /** @type {HopRow[]} */
  const rows = [];
  for (const h of journalHops(body)) {
    const resume = h.body.match(/^Resume:\s*(.+)$/m)?.[1]?.trim();
    if (!resume) continue;
    const prose = h.body
      .split(/\r?\n/)
      .filter((l) => !/^(Resume|Via|Against|Plan|Head|Paths|Ref|Branch|Worktree):/.test(l))
      .join(" ");
    rows.push({
      title: h.title,
      time: h.heading.match(/^(\d{1,2}:\d{2})/)?.[1] ?? null,
      resume,
      via: h.body.match(/^Via:\s*(.+)$/m)?.[1]?.trim() ?? null,
      kind: /^Hop:\s*park\b/im.test(h.body) ? "park" : "handoff",
      against: h.body.match(/^(?:Against|Plan):\s*(.+)$/m)?.[1]?.trim() ?? null,
      branch: h.body.match(/^Branch:\s*(.+)$/m)?.[1]?.trim() ?? null,
      worktree: h.body.match(/^Worktree:\s*(.+)$/m)?.[1]?.trim() ?? null,
      fragment: h.fragment,
      excerpt: redactForModel(prose).slice(0, EXCERPT_CHARS),
      refs: [...h.body.matchAll(/^Ref:\s*(.+)$/gm)].map((m) => m[1].trim()).filter(Boolean),
    });
  }
  return rows;
}
