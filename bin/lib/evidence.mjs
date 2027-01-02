/**
 * Record trust evidence and unlinked-supersession detection.
 *
 * Local checks read only repository files and git history with zero network calls.
 * Optional remote PR/issue status checks run only when explicitly requested via `--check-remote`
 * and send only `owner/repo` and the PR/issue number to `api.github.com` (never record text).
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { runGit } from "./git.mjs";
import { listConceptHeads, looseTokens } from "./index.mjs";
import { primeBundleMeta, tryReadConcept, withBundleMeta } from "./meta-cache.mjs";
import { listMarkdownRecursive, repoRelativePath } from "./okf.mjs";
import { isStale } from "./supersede.mjs";
import {
  STRONG_SUPERSEDE_PHRASE,
  extractClaimValues,
  extractSupersedeClauses,
  verifiedTimeMs,
} from "./trust.mjs";

const MAX_EVIDENCE_FILE_BYTES = 262_144;
const REMOTE_TIMEOUT_MS = 4000;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const GH_PR_URL_RE = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const GH_ISSUE_URL_RE = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(\d+)(?:[/?#].*)?$/i;
const GH_REMOTE_RE = /(?:^|[@/])github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i;
const REPO_NUM_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/;

/** Generic verbs/nouns excluded from supersession topic overlap so unrelated decisions do not collide. */
const SUPERSEDE_NOISE = new Set([
  "add", "app", "choic", "config", "current", "decid", "decis", "default", "deprecat",
  "drop", "favor", "instead", "keep", "longer", "migrat", "mov", "new", "not", "old",
  "overrul", "project", "record", "replac", "run", "send", "servic", "set", "stor",
  "supersed", "switch", "system", "team", "use", "writ",
]);

/**
 * Validate and normalize one `--depends-on` evidence reference.
 * Accepts `file:<rel>`, `commit:<sha>`, `pr:<num|owner/repo#num|url>`, `issue:<num|owner/repo#num|url>`,
 * or a direct GitHub pull/issue URL. Rejects `..`, `file://`, outside paths, and newlines.
 * @param {string} raw
 * @param {string | null | undefined} gitRoot
 * @param {string | null | undefined} [cwd]
 * @returns {{ ok: true, dep: string } | { ok: false, message: string }}
 */
export function parseDependsOn(raw, gitRoot, cwd = null) {
  const s = String(raw || "").trim();
  if (!s) return { ok: false, message: "--depends-on is empty" };
  if (/[\r\n]/.test(s)) return { ok: false, message: "--depends-on cannot contain a newline" };

  // Direct GitHub PR or issue URLs
  const directPr = s.match(GH_PR_URL_RE);
  if (directPr) return { ok: true, dep: `pr:${directPr[1]}#${directPr[2]}` };
  const directIssue = s.match(GH_ISSUE_URL_RE);
  if (directIssue) return { ok: true, dep: `issue:${directIssue[1]}#${directIssue[2]}` };

  const colon = s.indexOf(":");
  if (colon <= 0) {
    return {
      ok: false,
      message: "--depends-on must start with file:, commit:, pr:, or issue: (or be a GitHub PR/issue URL)",
    };
  }
  const kind = s.slice(0, colon).toLowerCase();
  const val = s.slice(colon + 1).trim();
  if (!val) return { ok: false, message: `--depends-on ${kind}: value is empty` };

  if (kind === "file") {
    if (/^\/\//.test(val) || /^file:/i.test(val)) {
      return { ok: false, message: "--depends-on file: rejects URLs" };
    }
    const isWinDrive = /^[A-Za-z]:[\\/]/.test(val);
    if (isWinDrive && process.platform !== "win32") {
      return { ok: false, message: "--depends-on file: rejects Windows absolute paths on POSIX" };
    }
    if (val.startsWith("/") || isWinDrive) {
      if (!gitRoot) return { ok: false, message: "--depends-on absolute file paths need a git repo" };
      const rel = relative(resolve(gitRoot), resolve(val));
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
        return { ok: false, message: "--depends-on file: must stay inside the git repo" };
      }
      return { ok: true, dep: `file:${rel.split("\\").join("/")}` };
    }
    // Mirror `--about` subfolder resolution: if run inside a repo subdirectory and the file exists there, store repo-relative path.
    if (gitRoot && cwd) {
      const fromCwd = resolve(cwd, val);
      if (existsSync(fromCwd)) {
        try {
          const relFromRoot = relative(realpathSync(gitRoot), join(realpathSync(cwd), relative(cwd, fromCwd)));
          if (relFromRoot && !relFromRoot.startsWith("..") && !isAbsolute(relFromRoot)) {
            return { ok: true, dep: `file:${relFromRoot.split("\\").join("/")}` };
          }
        } catch {
          // fall through to direct repoRelativePath
        }
      }
    }
    const rel = repoRelativePath(val);
    if (!rel) return { ok: false, message: "--depends-on file: must be a repo-relative path (no ..)" };
    return { ok: true, dep: `file:${rel}` };
  }

  if (kind === "commit") {
    if (!COMMIT_SHA_RE.test(val)) {
      return { ok: false, message: "--depends-on commit: must be a 7-40 character hex SHA" };
    }
    return { ok: true, dep: `commit:${val.toLowerCase()}` };
  }

  if (kind === "pr") {
    const prUrl = val.match(GH_PR_URL_RE);
    if (prUrl) return { ok: true, dep: `pr:${prUrl[1]}#${prUrl[2]}` };
    const clean = val.replace(/^#/, "");
    if (/^\d+$/.test(clean)) return { ok: true, dep: `pr:${clean}` };
    if (REPO_NUM_RE.test(val)) return { ok: true, dep: `pr:${val}` };
    return { ok: false, message: "--depends-on pr: must be a PR number, owner/repo#number, or GitHub PR URL" };
  }

  if (kind === "issue") {
    const issueUrl = val.match(GH_ISSUE_URL_RE);
    if (issueUrl) return { ok: true, dep: `issue:${issueUrl[1]}#${issueUrl[2]}` };
    const clean = val.replace(/^#/, "");
    if (/^\d+$/.test(clean)) return { ok: true, dep: `issue:${clean}` };
    if (REPO_NUM_RE.test(val)) return { ok: true, dep: `issue:${val}` };
    return { ok: false, message: "--depends-on issue: must be an issue number, owner/repo#number, or GitHub issue URL" };
  }

  return {
    ok: false,
    message: `unknown --depends-on kind "${kind}"; expected file:, commit:, pr:, or issue:`,
  };
}

/**
 * Parse a list of `--depends-on` raw values.
 * @param {string[]} raws
 * @param {string | null | undefined} gitRoot
 * @param {string | null | undefined} [cwd]
 * @returns {{ ok: true, dependsOn: string[] } | { ok: false, message: string }}
 */
export function parseDependsOnList(raws, gitRoot, cwd = null) {
  /** @type {string[]} */
  const out = [];
  for (const raw of raws || []) {
    const parsed = parseDependsOn(raw, gitRoot, cwd);
    if (!parsed.ok) return parsed;
    if (!out.includes(parsed.dep)) out.push(parsed.dep);
  }
  return { ok: true, dependsOn: out };
}

/** @param {string} text */
function topicTokens(text) {
  return looseTokens(text).filter((t) => t.length >= 2 && !SUPERSEDE_NOISE.has(t));
}

/**
 * Chronological order timestamp for a markable record.
 * @param {{ path: string, timestamp?: string, mtime?: number }} r
 */
function recordTimeMs(r) {
  if (r.timestamp) {
    const t = Date.parse(String(r.timestamp));
    if (!Number.isNaN(t)) return t;
  }
  const m = r.path.match(/\/(\d{4}-\d{2}-\d{2})-/);
  if (m) {
    const t = Date.parse(`${m[1]}T12:00:00Z`);
    if (!Number.isNaN(t)) return t;
  }
  return typeof r.mtime === "number" ? r.mtime : 0;
}

/**
 * Score whether a newer record's supersession prose likely replaces an older current record.
 * @param {{ path: string, type: string, title: string, tags: string[], tsMs: number, clauses: string[], cited: string[] }} newer
 * @param {{ path: string, type: string, title: string, tags: string[], tsMs: number }} older
 */
function scoreSupersession(newer, older) {
  if (newer.path === older.path) return null;
  if (newer.tsMs < older.tsMs) return null;
  // Require strictly newer timestamp when both have exact timestamps; allow same-ms only when newer path sorts later.
  if (newer.tsMs === older.tsMs && newer.path <= older.path) return null;

  if (newer.cited.includes(older.path)) {
    return { score: 1, confidence: /** @type {const} */ ("high"), reason: "cited-replacement" };
  }

  const oldTitleToks = topicTokens(older.title);
  if (oldTitleToks.length === 0) return null;

  const clauseText = newer.clauses.join(" ");
  const hasStrongVerb = STRONG_SUPERSEDE_PHRASE.test(clauseText);
  const clauseSet = new Set(topicTokens(clauseText));
  const combinedSet = new Set([...clauseSet, ...topicTokens(newer.title)]);

  let clauseHits = 0;
  let combinedHits = 0;
  for (const tok of oldTitleToks) {
    if (clauseSet.has(tok)) clauseHits += 1;
    if (combinedSet.has(tok)) combinedHits += 1;
  }
  if (clauseHits === 0) return null;

  const coverage = combinedHits / oldTitleToks.length;
  const sharedTag = newer.tags.some((t) => older.tags.includes(t));

  if (oldTitleToks.length === 1) {
    if (!(hasStrongVerb && clauseHits === 1 && sharedTag)) return null;
  } else if (oldTitleToks.length === 2) {
    if (!(combinedHits === 2 && clauseHits >= 1 && (hasStrongVerb || sharedTag))) return null;
  } else {
    const minCoverage = hasStrongVerb ? 0.45 : 0.6;
    const minClause = hasStrongVerb ? 2 : 3;
    if (coverage < minCoverage) return null;
    if (clauseHits < minClause && !(hasStrongVerb && clauseHits >= 1 && combinedHits >= 3 && coverage >= 0.6)) {
      return null;
    }
  }

  const typeBonus = newer.type === older.type ? 0.08 : 0;
  const tagBonus = sharedTag ? 0.07 : 0;
  const verbBonus = hasStrongVerb ? 0.1 : 0;
  const score = Math.min(0.99, Math.round((coverage * 0.75 + typeBonus + tagBonus + verbBonus) * 100) / 100);
  const confidence = /** @type {"high" | "medium"} */ (hasStrongVerb && (coverage >= 0.65 || clauseHits >= 3) ? "high" : "medium");
  return { score, confidence, reason: "prose-replacement" };
}

/**
 * Load all current (non-stale) Decision and Note metadata from `meta-cache` for fast supersession scans.
 * @param {string} root
 */
function loadCurrentMarkables(root) {
  /** @type {string[]} */
  const rels = [];
  for (const dir of ["decisions", "notes"]) {
    for (const file of listMarkdownRecursive(join(root, dir))) {
      rels.push(`${dir}/${file}`);
    }
  }
  primeBundleMeta(root, rels);
  /** @type {Array<{ path: string, type: string, title: string, status: string, tags: string[], tsMs: number, clauses: string[], cited: string[] }>} */
  const out = [];
  for (const rel of rels) {
    const c = tryReadConcept(root, rel);
    if (!c) continue;
    const status = String(c.data.status || (rel.startsWith("decisions/") ? "open" : "active"));
    if (isStale(status)) continue;
    const type = String(c.data.type || (rel.startsWith("decisions/") ? "Decision" : "Note"));
    const title = String(c.data.title || rel);
    const tags = Array.isArray(c.data.tags) ? c.data.tags.map(String) : c.data.tags ? [String(c.data.tags)] : [];
    out.push({
      path: rel,
      type,
      title,
      status,
      tags,
      tsMs: recordTimeMs({ path: rel, timestamp: c.data.timestamp ? String(c.data.timestamp) : "" }),
      clauses: Array.isArray(c.supersedeClauses) ? c.supersedeClauses : [],
      cited: Array.isArray(c.supersedeCited) ? c.supersedeCited : [],
    });
  }
  return out;
}

/**
 * Write-time helper: detect older current Decisions/Notes that a new or updated record appears to supersede.
 * Never modifies files; returns ranked proposals for the caller or user to confirm.
 * @param {string} root
 * @param {{ title: string, body: string, type?: string, tags?: string[], selfPath?: string | null, nowTs?: number }} input
 * @returns {Array<{ path: string, type: string, title: string, confidence: "high" | "medium", reason: string, score: number }>}
 */
export function detectSupersessionCandidates(root, { title, body, type = "Decision", tags = [], selfPath = null, nowTs = Date.now() }) {
  const sup = extractSupersedeClauses(title, body);
  if (!sup) return [];
  const newer = {
    path: selfPath || "__pending__",
    type,
    title: String(title || ""),
    tags,
    tsMs: nowTs,
    clauses: sup.clauses,
    cited: sup.cited,
  };
  const current = loadCurrentMarkables(root);
  /** @type {Array<{ path: string, type: string, title: string, confidence: "high" | "medium", reason: string, score: number }>} */
  const proposals = [];
  for (const older of current) {
    if (selfPath && older.path === selfPath) continue;
    const match = scoreSupersession(newer, older);
    if (!match) continue;
    proposals.push({
      path: older.path,
      type: older.type,
      title: older.title,
      confidence: match.confidence,
      reason: match.reason,
      score: match.score,
    });
  }
  proposals.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return proposals.slice(0, 3);
}

/**
 * Bundle-wide scan for unlinked supersessions where a newer current Decision/Note says it replaces an older one
 * that is still marked current. Never mutates files.
 * @param {string} root
 * @returns {{ byOld: Map<string, { by: string, title: string, confidence: "high" | "medium", reason: string, score: number }>, pairs: Array<{ oldPath: string, oldTitle: string, by: string, byTitle: string, confidence: "high" | "medium", reason: string, score: number }> }}
 */
export function detectUnlinkedSupersessions(root) {
  /** @type {Map<string, { by: string, title: string, confidence: "high" | "medium", reason: string, score: number }>} */
  const byOld = new Map();
  if (!root) return { byOld, pairs: [] };
  const current = loadCurrentMarkables(root);
  const candidates = current.filter((r) => r.clauses.length > 0);
  if (!candidates.length) return { byOld, pairs: [] };

  for (const newer of candidates) {
    for (const older of current) {
      const match = scoreSupersession(newer, older);
      if (!match) continue;
      const prev = byOld.get(older.path);
      if (!prev || match.score > prev.score || (match.score === prev.score && newer.tsMs > recordTimeMs({ path: prev.by }))) {
        byOld.set(older.path, {
          by: newer.path,
          title: newer.title,
          confidence: match.confidence,
          reason: match.reason,
          score: match.score,
        });
      }
    }
  }

  const byPathTitle = new Map(current.map((r) => [r.path, r.title]));
  const pairs = [...byOld.entries()]
    .map(([oldPath, info]) => ({
      oldPath,
      oldTitle: byPathTitle.get(oldPath) ?? oldPath,
      by: info.by,
      byTitle: info.title,
      confidence: info.confidence,
      reason: info.reason,
      score: info.score,
    }))
    .sort((a, b) => b.score - a.score || a.oldPath.localeCompare(b.oldPath));

  return { byOld, pairs };
}

/** @param {string} s */
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strip block comments (`/* ... *\/`) and line comments (`// ...`, `# ...`) outside string literals
 * so commented-out examples or TODOs never count as live configuration values.
 * @param {string} text
 */
function stripSourceComments(text) {
  let out = "";
  let i = 0;
  const n = text.length;
  let quote = "";
  while (i < n) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = "";
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < n && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s,([{]/.test(text[i - 1]))) {
      while (i < n && text[i] !== "\n") i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Find literal values assigned to `symbol` in a source/config file (ignoring comments).
 * @param {string} text
 * @param {string} symbol
 * @returns {string[]}
 */
export function findLiveSymbolValues(text, symbol) {
  const clean = stripSourceComments(String(text || ""));
  const esc = escapeRegex(symbol);
  /** @type {Set<string>} */
  const values = new Set();
  const patterns = [
    new RegExp(`(?:^|[^A-Za-z0-9_])${esc}\\s*(?::\\s*[A-Za-z0-9_<>|\\[\\]\\s]+)?\\s*=\\s*(['"\`]?)([A-Za-z0-9._-]+)\\1`, "gm"),
    new RegExp(`["']${esc}["']\\s*:\\s*(['"]?)([A-Za-z0-9._-]+)\\1`, "gm"),
    new RegExp(`^\\s*${esc}\\s*:\\s*(['"]?)([A-Za-z0-9._-]+)\\1`, "gm"),
  ];
  for (const re of patterns) {
    for (const m of clean.matchAll(re)) {
      const val = m[2];
      // Skip identifier expressions like `process.env.X` where m[2] would be `process.env.X`
      if (!val || /^(?:process|env|config|opts|options|args|req|res|ctx|this|self|window|globalThis)\./.test(val)) continue;
      values.add(val);
    }
  }
  return [...values];
}

/**
 * Extract GitHub `owner/repo` from git origin URL, or null when not a GitHub remote.
 * @param {string | null | undefined} gitRoot
 * @param {NodeJS.ProcessEnv} [env]
 * @param {Map<string, string | null>} [cache]
 */
function githubOriginSlug(gitRoot, env, cache) {
  if (!gitRoot) return null;
  if (cache?.has(gitRoot)) return cache.get(gitRoot) ?? null;
  const r = runGit(gitRoot, ["remote", "get-url", "origin"], { env });
  const slug = r.status === 0 ? (r.stdout.trim().match(GH_REMOTE_RE)?.[1] ?? null) : null;
  cache?.set(gitRoot, slug);
  return slug;
}

/**
 * Parse a `pr:...` or `issue:...` dependency string into `{ kind, repo, number }`.
 * @param {string} dep
 */
function parsePrOrIssueDep(dep) {
  const m = dep.match(/^(pr|issue):(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#)?(\d+)$/i);
  if (!m) return null;
  return { kind: m[1].toLowerCase(), repo: m[2] || null, number: Number(m[3]) };
}

/**
 * Extract implicit GitHub PR/issue evidence strings from a record's `refs` array.
 * @param {unknown} refs
 * @returns {string[]}
 */
function prIssueFromRefs(refs) {
  if (!Array.isArray(refs)) return [];
  /** @type {string[]} */
  const out = [];
  for (const r of refs) {
    const s = String(r || "");
    const pr = s.match(GH_PR_URL_RE);
    if (pr) out.push(`pr:${pr[1]}#${pr[2]}`);
    const issue = s.match(GH_ISSUE_URL_RE);
    if (issue) out.push(`issue:${issue[1]}#${issue[2]}`);
  }
  return out;
}

/**
 * Local zero-network evidence check for one record (`file:`, `commit:`, local git `pr:` merges, and live setting drift).
 * @param {{
 *   dependsOn?: string[],
 *   refs?: string[],
 *   head?: string,
 *   verified?: unknown,
 *   claimValues?: Array<{ symbol: string, value: string }> | null,
 *   bodyFiles?: string[],
 *   title?: string,
 *   body?: string,
 * }} record
 * @param {{
 *   gitRoot?: string | null,
 *   env?: NodeJS.ProcessEnv,
 *   cache?: { fileText?: Map<string, string | null>, gitChanged?: Map<string, number | null>, gitOrigin?: Map<string, string | null>, gitCommits?: Map<string, boolean>, gitReverts?: Map<string, string | null>, gitPrMerges?: Map<string, string | null> },
 * }} opts
 * @returns {Array<{ kind: string, target: string, message: string, symbol?: string, claimed?: string, live?: string, since?: string, commit?: string }>}
 */
export function checkRecordEvidenceLocal(record, { gitRoot = null, env = process.env, cache = {} } = {}) {
  if (!gitRoot) return [];
  const deps = Array.isArray(record.dependsOn) ? record.dependsOn.map(String) : [];
  const refDeps = prIssueFromRefs(record.refs);
  const allDeps = [...new Set([...deps, ...refDeps])];
  const claims =
    record.claimValues !== undefined
      ? (record.claimValues || [])
      : (extractClaimValues(record.title || "", record.body || "") || []);
  const bodyFiles = Array.isArray(record.bodyFiles) ? record.bodyFiles : [];

  if (!allDeps.length && !(claims.length && bodyFiles.length)) return [];

  const fileCache = cache.fileText ?? new Map();
  const gitChangedCache = cache.gitChanged ?? new Map();
  const gitCommitCache = cache.gitCommits ?? new Map();
  const gitRevertCache = cache.gitReverts ?? new Map();
  const gitPrCache = cache.gitPrMerges ?? new Map();
  const verifiedMs = verifiedTimeMs(record.verified);

  const readLiveFile = (rel) => {
    const key = `${gitRoot}\0${rel}`;
    if (fileCache.has(key)) return fileCache.get(key);
    const abs = join(gitRoot, rel);
    let text = null;
    try {
      const st = statSync(abs);
      if (st.isFile() && st.size <= MAX_EVIDENCE_FILE_BYTES) text = readFileSync(abs, "utf8");
    } catch {
      text = null;
    }
    fileCache.set(key, text);
    return text;
  };

  /** @type {Array<{ kind: string, target: string, message: string, symbol?: string, claimed?: string, live?: string, since?: string, commit?: string }>} */
  const warnings = [];
  /** @type {Set<string>} */
  const checkedFiles = new Set();

  const checkSettingDrift = (rel, target) => {
    if (!claims.length) return false;
    const text = readLiveFile(rel);
    if (text === null) return false;
    let drifted = false;
    for (const claim of claims) {
      const liveValues = findLiveSymbolValues(text, claim.symbol);
      if (!liveValues.length) continue;
      if (!liveValues.includes(claim.value)) {
        drifted = true;
        warnings.push({
          kind: "setting-changed",
          target,
          symbol: claim.symbol,
          claimed: claim.value,
          live: liveValues[0],
          message: `${claim.symbol} in ${rel} is now ${liveValues[0]} (record says ${claim.value})`,
        });
      }
    }
    return drifted;
  };

  for (const dep of allDeps) {
    if (dep.startsWith("file:")) {
      const rel = dep.slice(5);
      checkedFiles.add(rel);
      const abs = join(gitRoot, rel);
      if (!existsSync(abs)) {
        warnings.push({
          kind: "file-missing",
          target: dep,
          message: `referenced file no longer exists: ${rel}`,
        });
        continue;
      }
      const drifted = checkSettingDrift(rel, dep);
      // If file still exists and no specific constant drifted, check if git modified it after anchor head.
      if (!drifted && record.head && COMMIT_SHA_RE.test(record.head)) {
        const key = `${gitRoot}\0${record.head}\0${rel}`;
        let latestCommitMs = gitChangedCache.get(key);
        if (latestCommitMs === undefined) {
          const r = runGit(gitRoot, ["log", "-1", "--format=%ct", `${record.head}..HEAD`, "--", rel], { env });
          const sec = r.status === 0 ? Number(r.stdout.trim()) : NaN;
          latestCommitMs = Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
          gitChangedCache.set(key, latestCommitMs);
        }
        if (latestCommitMs !== null && (verifiedMs === null || latestCommitMs > verifiedMs)) {
          const shortHead = record.head.slice(0, 7);
          warnings.push({
            kind: "file-changed",
            target: dep,
            since: shortHead,
            message: `${rel} changed in git since ${shortHead}`,
          });
        }
      }
      continue;
    }

    if (dep.startsWith("commit:")) {
      const sha = dep.slice(7);
      const existsKey = `${gitRoot}\0${sha}`;
      let exists = gitCommitCache.get(existsKey);
      if (exists === undefined) {
        const r = runGit(gitRoot, ["cat-file", "-e", `${sha}^{commit}`], { env });
        exists = r.status === 0;
        gitCommitCache.set(existsKey, exists);
      }
      if (!exists) {
        warnings.push({
          kind: "commit-missing",
          target: dep,
          message: `referenced commit ${sha.slice(0, 7)} is not in local git history`,
        });
        continue;
      }
      let revertedBy = gitRevertCache.get(existsKey);
      if (revertedBy === undefined) {
        const r = runGit(gitRoot, ["log", "-1", "--format=%h", "-F", `--grep=This reverts commit ${sha.slice(0, 7)}`], { env });
        revertedBy = r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
        gitRevertCache.set(existsKey, revertedBy);
      }
      if (revertedBy) {
        warnings.push({
          kind: "commit-reverted",
          target: dep,
          commit: revertedBy,
          message: `commit ${sha.slice(0, 7)} appears reverted by ${revertedBy}`,
        });
      }
      continue;
    }

    const prOrIssue = parsePrOrIssueDep(dep);
    if (prOrIssue && prOrIssue.kind === "pr") {
      const origin = githubOriginSlug(gitRoot, env, cache.gitOrigin);
      if (prOrIssue.repo && origin && prOrIssue.repo.toLowerCase() !== origin.toLowerCase()) continue;
      const prKey = `${gitRoot}\0pr:${prOrIssue.number}`;
      let mergedBy = gitPrCache.get(prKey);
      if (mergedBy === undefined) {
        const r = runGit(
          gitRoot,
          [
            "log",
            "-1",
            "--format=%h",
            "-E",
            `--grep=\\(#${prOrIssue.number}\\)`,
            `--grep=Merge pull request #${prOrIssue.number}([^0-9]|$)`,
          ],
          { env },
        );
        mergedBy = r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
        gitPrCache.set(prKey, mergedBy);
      }
      if (mergedBy) {
        warnings.push({
          kind: "pr-merged-local",
          target: dep,
          commit: mergedBy,
          message: `PR #${prOrIssue.number} merged in git (${mergedBy}); verify whether this record still holds`,
        });
      }
    }
  }

  // Also detect live setting drift when a Decision/Note explicitly names a repo file alongside a constant value.
  if (claims.length && bodyFiles.length) {
    for (const rel of bodyFiles) {
      if (checkedFiles.has(rel)) continue;
      if (!existsSync(join(gitRoot, rel))) continue;
      checkSettingDrift(rel, `file:${rel}`);
    }
  }

  return warnings;
}

/**
 * Opt-in remote GitHub API check for `pr:` and `issue:` dependencies.
 * Sends ONLY `owner/repo` and PR/issue number to `api.github.com`; never sends record text.
 * Never throws on network errors or rate limits.
 * @param {string[]} deps
 * @param {{ gitRoot?: string | null, env?: NodeJS.ProcessEnv, fetchFn?: typeof globalThis.fetch, cache?: Map<string, object | null> }} [opts]
 */
export async function checkRemoteDependencies(deps, { gitRoot = null, env = process.env, fetchFn = globalThis.fetch, cache = new Map() } = {}) {
  if (!deps?.length || typeof fetchFn !== "function") return [];
  const origin = githubOriginSlug(gitRoot, env);
  /** @type {Array<{ kind: string, target: string, remote: true, state: string, message: string }>} */
  const warnings = [];
  for (const dep of deps) {
    const parsed = parsePrOrIssueDep(dep);
    if (!parsed) continue;
    const repo = parsed.repo || origin;
    if (!repo) continue;
    const endpoint = parsed.kind === "pr"
      ? `https://api.github.com/repos/${repo}/pulls/${parsed.number}`
      : `https://api.github.com/repos/${repo}/issues/${parsed.number}`;
    let info = cache.get(endpoint);
    if (info === undefined) {
      try {
        const res = await fetchFn(endpoint, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "balacode-mental" },
          signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
        });
        info = res.ok ? await res.json() : null;
      } catch {
        info = null;
      }
      cache.set(endpoint, info);
    }
    if (!info || typeof info !== "object") continue;
    if (parsed.kind === "pr" && (info.merged === true || info.state === "closed")) {
      const merged = Boolean(info.merged);
      warnings.push({
        kind: merged ? "pr-merged" : "pr-closed",
        target: dep,
        remote: true,
        state: merged ? "merged" : "closed",
        message: `GitHub PR ${repo}#${parsed.number} is ${merged ? "merged" : "closed"}; verify whether this record still holds`,
      });
    } else if (parsed.kind === "issue" && info.state === "closed") {
      warnings.push({
        kind: "issue-closed",
        target: dep,
        remote: true,
        state: "closed",
        message: `GitHub issue ${repo}#${parsed.number} is closed; verify whether this record still holds`,
      });
    }
  }
  return warnings;
}

/**
 * Scan current records in a bundle for evidence drift (used by `mental doctor`).
 * Remote GitHub checks run ONLY when `checkRemote === true`.
 * @param {string} root
 * @param {{ gitRoot?: string | null, env?: NodeJS.ProcessEnv, checkRemote?: boolean, fetchFn?: typeof globalThis.fetch, home?: string | null }} [opts]
 */
export async function scanBundleEvidence(root, { gitRoot = null, env = process.env, checkRemote = false, fetchFn, home = null } = {}) {
  if (!root) return [];
  /** @type {Array<{ path: string, type: string, title: string, warnings: Array<Record<string, unknown>>, remoteDeps: string[] }>} */
  const candidates = [];
  const cache = {
    fileText: new Map(),
    gitChanged: new Map(),
    gitOrigin: new Map(),
    gitCommits: new Map(),
    gitReverts: new Map(),
    gitPrMerges: new Map(),
  };

  // Keep bundle metadata reads strictly synchronous inside `withBundleMeta`.
  const runLocal = () => {
    const heads = listConceptHeads(root);
    for (const h of heads) {
      if (h.type === "Journal" || isStale(h.status) || h.status === "resolved") continue;
      const c = tryReadConcept(root, h.path);
      if (!c) continue;
      const dependsOn = Array.isArray(c.data.depends_on) ? c.data.depends_on.map(String) : [];
      const refs = Array.isArray(c.data.refs) ? c.data.refs.map(String) : [];
      const warnings = checkRecordEvidenceLocal(
        {
          dependsOn,
          refs,
          head: c.data.head ? String(c.data.head) : "",
          verified: c.data.verified,
          claimValues: c.claimValues ?? null,
          bodyFiles: c.bodyFiles ?? [],
        },
        { gitRoot, env, cache },
      );
      const remoteDeps = checkRemote
        ? [...new Set([...dependsOn, ...prIssueFromRefs(refs)])].filter((d) => /^(?:pr|issue):/.test(d))
        : [];
      if (warnings.length || remoteDeps.length) {
        candidates.push({ path: h.path, type: h.type, title: h.title, warnings, remoteDeps });
      }
    }
  };
  withBundleMeta({ home, env }, runLocal);

  /** @type {Array<{ path: string, type: string, title: string, warnings: Array<Record<string, unknown>> }>} */
  const drifted = [];
  const remoteCache = new Map();
  for (const item of candidates) {
    if (checkRemote && item.remoteDeps.length) {
      const remoteWarnings = await checkRemoteDependencies(item.remoteDeps, { gitRoot, env, fetchFn, cache: remoteCache });
      for (const rw of remoteWarnings) item.warnings.push(rw);
    }
    if (item.warnings.length) {
      drifted.push({ path: item.path, type: item.type, title: item.title, warnings: item.warnings });
    }
  }
  return drifted;
}
