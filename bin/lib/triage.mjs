/**
 * Evidence-backed backlog triage for open and parked attention items.
 *
 * Proposes closures only when concrete repository or bundle evidence indicates work is finished
 * (deleted cleanup targets, reached setting/constant targets, created deliverables, confirming
 * commits, newer settled decisions, or confirming journal hops). Never closes items automatically,
 * and explicitly protects follow-ups to merged PRs and unrelated file edits from false closure.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { findLiveSymbolValues } from "./evidence.mjs";
import { pathKey } from "./file-stamp.mjs";
import { canonicalPath, runGit } from "./git.mjs";
import { looseTokens } from "./index.mjs";
import { redact } from "./jev-assist.mjs";
import { primeBundleMeta, tryReadConcept } from "./meta-cache.mjs";
import { journalHops, listMarkdownRecursive, parseFrontmatter } from "./okf.mjs";
import { isStale } from "./supersede.mjs";
import { ageDaysOf } from "./trust.mjs";
import { cacheMentalDir } from "./watermark.mjs";

const TRIAGE_CACHE_VERSION = 1;
const TRIAGE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 262_144;
const COMMIT_LOOKBACK = 150;
const JOURNAL_LOOKBACK_DAYS = 45;

const DONE_TITLE_RE = /^\s*(?:DONE|CLOSED|COMPLETED?|RESOLVED)\s*[:—-]/i;
const CLEANUP_VERB_RE = /\b(?:remove|delete|drop|retire|clean\s*up|cleanup|deprecate|eliminate|rip\s+out|decommission|purge)\b/i;
const CREATE_VERB_RE = /\b(?:add|create|write|implement|introduce|scaffold|build)\b/i;
const COMPLETION_COMMIT_RE =
  /\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|remove[sd]?|delete[sd]?|bump(?:ed)?|update[sd]?|implement(?:ed|s)?|migrate[sd]?|add(?:ed|s)?|switch(?:ed)?|replace[sd]?|enable[sd]?|disable[sd]?|done|complet(?:e|ed)|drop(?:ped)?|retire[sd]?|expose[sd]?|wire[sd]?|ship(?:ped)?|land(?:ed)?|finish(?:ed)?)\b/i;
const FOLLOWUP_RE =
  /\b(?:follow[\s-]?up|after\s+(?:pr|pull\s+request|#\d+|merge|merged|landing|shipping)|next\s+(?:sprint|phase|milestone|release|quarter|iteration)|for\s+later|deferred\s+from\s+(?:pr|#\d+))\b/i;
const MERGED_PR_FOLLOWUP_RE =
  /\b(?:pr|pull\s+request)\s*#?\d+\s+(?:merged|closed|landed)\b[^.\n]{0,120}\b(?:follow|next|later|add|build|track|monitor|remaining|still|need|todo|dashboard|panel|metric|alert|test|doc)/i;
const REPO_FILE_RE = /\b([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]{1,8})\b/g;

/** Generic action/noise stems excluded from topic overlap matching. */
const TOPIC_NOISE = new Set([
  "add", "after", "check", "clean", "cleanup", "clos", "confirm", "creat", "default", "delet",
  "done", "drop", "edg", "ensur", "feat", "file", "fix", "follow", "followup", "implement",
  "item", "keep", "legac", "merg", "migrat", "modul", "need", "next", "note", "open", "pr",
  "pull", "remov", "repo", "request", "resolv", "review", "run", "set", "sprint", "still",
  "task", "test", "todo", "updat", "use", "verif", "verify", "work", "writ",
]);

/** @param {string} text */
function topicTokens(text) {
  return looseTokens(text).filter((t) => t.length >= 2 && !/^\d+$/.test(t) && !TOPIC_NOISE.has(t));
}

/**
 * Whether an attention item describes a follow-up to a merged PR or a later-sprint task.
 * Follow-ups must not be proposed for closure merely because the referenced PR merged.
 * @param {{ title?: string, body?: string, tags?: string[] }} item
 * @returns {boolean}
 */
export function isFollowupItem({ title = "", body = "", tags = [] }) {
  const t = String(title || "");
  const b = String(body || "");
  const combined = `${t}\n${b}`;
  if ((tags || []).some((tag) => /^follow-?up$/i.test(String(tag)))) return true;
  if (FOLLOWUP_RE.test(t)) return true;
  if (MERGED_PR_FOLLOWUP_RE.test(combined)) return true;
  if (FOLLOWUP_RE.test(b) && /\b(?:pr|pull request|#\d+)\b/i.test(combined)) return true;
  return false;
}

/**
 * Extract requested setting/constant target changes from an attention item's title and body
 * (e.g. "Bump DEFAULT_PAGE_SIZE from 25 to 50" or "Set MAX_RETRIES = 6").
 * @param {string} title
 * @param {string} body
 * @returns {Array<{ symbol: string, toValue: string, fromValue?: string }>}
 */
export function extractTargetChanges(title, body) {
  const text = `${String(title || "")}\n${String(body || "")}`;
  /** @type {Map<string, { symbol: string, toValue: string, fromValue?: string }>} */
  const out = new Map();
  const cleanVal = (v) => String(v || "").replace(/[.,;]+$/, "");

  // "SYMBOL from X to Y" or "SYMBOL: X -> Y"
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b\s+(?:from\s+(['"`]?)([A-Za-z0-9._-]+)\2\s+)?(?:to|->)\s+(['"`]?)([A-Za-z0-9._-]+)\4/g)) {
    const symbol = m[1];
    const fromValue = m[3] ? cleanVal(m[3]) : undefined;
    const toValue = cleanVal(m[5]);
    if (toValue) out.set(symbol, { symbol, toValue, ...(fromValue ? { fromValue } : {}) });
  }
  // "bump/set/update/change/raise/lower SYMBOL = Y" or "to Y"
  for (const m of text.matchAll(/\b(?:bump|set|update|change|raise|lower|switch|increase|decrease)\b[^.\n]{0,40}\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b\s*(?:=|to|at)\s*(['"`]?)([A-Za-z0-9._-]+)\2/gi)) {
    const symbol = m[1];
    const toValue = cleanVal(m[3]);
    if (toValue && !out.has(symbol)) out.set(symbol, { symbol, toValue });
  }
  // Backticked or snake_case setting: "bump `max_retries` from 2 to 5" / "set retry_limit to 4"
  for (const m of text.matchAll(/\b(?:bump|set|update|change|raise|lower)\b[^.\n]{0,30}`?([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`?\s+(?:from\s+(['"`]?)([A-Za-z0-9._-]+)\2\s+)?(?:to|=|->)\s*(['"`]?)([A-Za-z0-9._-]+)\4/gi)) {
    const symbol = m[1];
    const fromValue = m[3] ? cleanVal(m[3]) : undefined;
    const toValue = cleanVal(m[5]);
    if (toValue && !out.has(symbol)) out.set(symbol, { symbol, toValue, ...(fromValue ? { fromValue } : {}) });
  }
  return [...out.values()];
}

/**
 * Load recent git commits once per triage run (zero per-item git spawns).
 * @param {string | null | undefined} gitRoot
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Array<{ sha: string, shortSha: string, tsMs: number, subject: string, text: string, tokens: Set<string>, files: Set<string>, addedFiles: Set<string> }>}
 */
function loadRecentCommits(gitRoot, env) {
  if (!gitRoot) return [];
  const r = runGit(
    gitRoot,
    ["log", `-n`, String(COMMIT_LOOKBACK), "--name-status", "--format=%x1e%H%x1f%ct%x1f%s%x1f%b%x1f"],
    { env, maxBuffer: 16 * 1024 * 1024 },
  );
  if (r.status !== 0 || !r.stdout) return [];
  /** @type {Array<{ sha: string, shortSha: string, tsMs: number, subject: string, text: string, tokens: Set<string>, files: Set<string>, addedFiles: Set<string> }>} */
  const commits = [];
  for (const raw of r.stdout.split("\x1e")) {
    const chunk = raw.trim();
    if (!chunk) continue;
    const parts = chunk.split("\x1f");
    if (parts.length < 4) continue;
    const sha = parts[0].trim();
    const tsSec = Number(parts[1].trim());
    const subject = parts[2].trim();
    const body = parts[3].trim();
    const statusLines = (parts[4] || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const files = new Set();
    const addedFiles = new Set();
    for (const line of statusLines) {
      const cols = line.split(/\t+/);
      const code = cols[0] || "";
      const file = (cols[2] || cols[1] || "").replace(/\\/g, "/");
      if (!file) continue;
      files.add(file);
      if (code.startsWith("A")) addedFiles.add(file);
    }
    const text = body ? `${subject}\n${body}` : subject;
    commits.push({
      sha,
      shortSha: sha.slice(0, 7),
      tsMs: Number.isFinite(tsSec) ? tsSec * 1000 : 0,
      subject,
      text,
      tokens: new Set(topicTokens(text)),
      files,
      addedFiles,
    });
  }
  return commits;
}

/**
 * Load settled Decisions and active Notes via meta-cache for `settled-by-decision` checks.
 * @param {string} root
 */
function loadSettledRecords(root) {
  /** @type {string[]} */
  const rels = [];
  for (const dir of ["decisions", "notes"]) {
    for (const file of listMarkdownRecursive(join(root, dir))) rels.push(`${dir}/${file}`);
  }
  primeBundleMeta(root, rels);
  /** @type {Array<{ path: string, type: string, title: string, tags: string[], tsMs: number, tokens: Set<string> }>} */
  const out = [];
  for (const rel of rels) {
    const c = tryReadConcept(root, rel);
    if (!c) continue;
    const status = String(c.data.status || "");
    if (rel.startsWith("decisions/") && status !== "decided") continue;
    if (rel.startsWith("notes/") && isStale(status)) continue;
    const title = String(c.data.title || rel);
    const desc = c.data.description ? String(c.data.description) : "";
    const tsMs = parseRecordMs(rel, c.data.timestamp);
    const tags = Array.isArray(c.data.tags) ? c.data.tags.map(String) : c.data.tags ? [String(c.data.tags)] : [];
    out.push({
      path: rel,
      type: String(c.data.type || (rel.startsWith("decisions/") ? "Decision" : "Note")),
      title,
      tags,
      tsMs,
      tokens: new Set(topicTokens(`${title} ${desc}`)),
    });
  }
  return out;
}

/**
 * Load recent journal hops for `completed-in-journal` checks.
 * @param {string} root
 */
function loadRecentJournalHops(root) {
  const dir = join(root, "journal");
  const files = listMarkdownRecursive(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .slice(0, JOURNAL_LOOKBACK_DAYS);
  /** @type {Array<{ path: string, title: string, tsMs: number, text: string, tokens: Set<string> }>} */
  const hops = [];
  for (const f of files) {
    let raw;
    try {
      raw = readFileSync(join(dir, f), "utf8");
    } catch {
      continue;
    }
    const day = f.slice(0, 10);
    const { body } = parseFrontmatter(raw);
    for (const h of journalHops(body)) {
      const tm = h.heading.match(/^(\d{1,2}):(\d{2})/);
      const iso = tm ? `${day}T${tm[1].padStart(2, "0")}:${tm[2]}:00Z` : `${day}T23:59:00Z`;
      const tsMs = Date.parse(iso);
      const text = `${h.title}\n${h.body}`;
      if (!COMPLETION_COMMIT_RE.test(text)) continue;
      hops.push({
        path: `journal/${f}#${h.fragment}`,
        title: h.title,
        tsMs: Number.isNaN(tsMs) ? 0 : tsMs,
        text,
        tokens: new Set(topicTokens(text)),
      });
    }
  }
  return hops;
}

/** @param {string} rel @param {unknown} timestamp */
function parseRecordMs(rel, timestamp) {
  if (timestamp) {
    const t = Date.parse(String(timestamp));
    if (!Number.isNaN(t)) return t;
  }
  const m = rel.match(/\/(\d{4}-\d{2}-\d{2})-/);
  if (m) {
    const t = Date.parse(`${m[1]}T12:00:00Z`);
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

/**
 * Extract repo-relative file paths named explicitly in `depends_on` or in the item's title/body.
 * Never trusts old noisy `paths` arrays unless the file also appears in `depends_on` or prose.
 * @param {string[]} dependsOn
 * @param {string} title
 * @param {string} body
 */
function explicitFilesOf(dependsOn, title, body) {
  /** @type {Set<string>} */
  const files = new Set();
  for (const dep of dependsOn) {
    if (dep.startsWith("file:")) files.add(dep.slice(5));
  }
  for (const m of `${title}\n${body}`.matchAll(REPO_FILE_RE)) {
    const rel = m[1];
    if (/^(?:decisions|notes|attention|journal)\//.test(rel)) continue;
    files.add(rel);
  }
  return [...files];
}

/**
 * Analyze all open and parked attention items in a bundle.
 * Read-only: never modifies any file.
 * @param {{ root: string, gitRoot?: string | null, env?: NodeJS.ProcessEnv, days?: number, now?: Date }} opts
 */
export function triageAttention({ root, gitRoot = null, env = process.env, days = 30, now = new Date() }) {
  const dir = join(root, "attention");
  const files = listMarkdownRecursive(dir);
  const rels = files.map((f) => `attention/${f}`);
  primeBundleMeta(root, rels);

  /** @type {Array<{ path: string, abs: string, title: string, status: string, kind: string, tags: string[], timestamp: string, tsMs: number, ageDays: number, head: string, dependsOn: string[], body: string }>} */
  const openItems = [];
  for (const rel of rels) {
    const c = tryReadConcept(root, rel);
    if (!c) continue;
    const status = String(c.data.status || "open");
    if (status === "resolved") continue;
    const abs = join(root, rel);
    let body = "";
    try {
      body = parseFrontmatter(readFileSync(abs, "utf8")).body;
    } catch {
      continue;
    }
    const title = String(c.data.title || rel);
    const timestamp = c.data.timestamp ? String(c.data.timestamp) : "";
    const tsMs = parseRecordMs(rel, timestamp);
    const ageDays = ageDaysOf({ timestamp, mtime: tsMs }, now) ?? 0;
    const tags = Array.isArray(c.data.tags) ? c.data.tags.map(String) : c.data.tags ? [String(c.data.tags)] : [];
    const dependsOn = Array.isArray(c.data.depends_on)
      ? c.data.depends_on.map(String)
      : c.data.depends_on
        ? [String(c.data.depends_on)]
        : [];
    openItems.push({
      path: rel,
      abs,
      title,
      status,
      kind: c.data.kind ? String(c.data.kind) : "",
      tags,
      timestamp,
      tsMs,
      ageDays,
      head: c.data.head ? String(c.data.head) : "",
      dependsOn,
      body,
    });
  }

  const commits = loadRecentCommits(gitRoot, env);
  const commitIndexBySha = new Map(commits.map((c, idx) => [c.sha, idx]));
  const settledRecords = loadSettledRecords(root);
  const journalHopsList = loadRecentJournalHops(root);
  /** @type {Map<string, string | null>} */
  const fileTextCache = new Map();
  const readLive = (rel) => {
    if (!gitRoot) return null;
    if (fileTextCache.has(rel)) return fileTextCache.get(rel) ?? null;
    const abs = join(gitRoot, rel);
    let text = null;
    try {
      const st = statSync(abs);
      if (st.isFile() && st.size <= MAX_FILE_BYTES) text = readFileSync(abs, "utf8");
    } catch {
      text = null;
    }
    fileTextCache.set(rel, text);
    return text;
  };

  /** @type {Array<{ path: string, title: string, status: string, kind: string, ageDays: number, reason: string, confidence: "high" | "medium", detail: string, suggestedOp: "resolve" }>} */
  const proposals = [];
  /** @type {Array<{ path: string, title: string, status: string, kind: string, ageDays: number }>} */
  const followups = [];
  /** @type {Array<{ path: string, title: string, status: string, kind: string, ageDays: number, suggestedOp: "defer" }>} */
  const stale = [];
  /** @type {Array<{ path: string, title: string, status: string, kind: string, ageDays: number }>} */
  const active = [];
  /** @type {Map<string, { reason: string, confidence: "high" | "medium", detail: string }>} */
  const byPath = new Map();

  for (const item of openItems) {
    const isFollowup = isFollowupItem(item);
    const titleToks = topicTokens(item.title);
    const explicitFiles = explicitFilesOf(item.dependsOn, item.title, item.body);
    const targetChanges = extractTargetChanges(item.title, item.body);

    /** @type {{ reason: string, confidence: "high" | "medium", detail: string } | null} */
    let hit = null;

    // 1. Open item whose title literally marks it done/closed
    if (DONE_TITLE_RE.test(item.title)) {
      hit = {
        reason: "done-title",
        confidence: "high",
        detail: "title already starts with a completed/closed prefix",
      };
    }

    // 2. Cleanup/deletion item or explicit file dependency whose target file no longer exists
    if (!hit && gitRoot && explicitFiles.length) {
      const asksCleanup = CLEANUP_VERB_RE.test(`${item.title}\n${item.body}`);
      for (const rel of explicitFiles) {
        const isExplicitDep = item.dependsOn.includes(`file:${rel}`);
        if (!existsSync(join(gitRoot, rel))) {
          if (asksCleanup) {
            hit = {
              reason: "cleanup-file-removed",
              confidence: "high",
              detail: `cleanup target ${rel} no longer exists in the repository`,
            };
            break;
          }
          if (isExplicitDep && !isFollowup) {
            hit = {
              reason: "target-removed",
              confidence: "high",
              detail: `dependent file ${rel} no longer exists in the repository`,
            };
            break;
          }
        }
      }
    }

    // 3. Requested setting/constant change already reached in live file
    if (!hit && gitRoot && targetChanges.length && explicitFiles.length) {
      for (const rel of explicitFiles) {
        const text = readLive(rel);
        if (text === null) continue;
        for (const tc of targetChanges) {
          const liveVals = findLiveSymbolValues(text, tc.symbol);
          if (liveVals.includes(tc.toValue) && (!tc.fromValue || !liveVals.includes(tc.fromValue))) {
            hit = {
              reason: "target-value-reached",
              confidence: "high",
              detail: `${tc.symbol} in ${rel} is already set to ${tc.toValue}`,
            };
            break;
          }
        }
        if (hit) break;
      }
    }

    // 4. Deliverable file creation confirmed in a later commit
    if (!hit && gitRoot && explicitFiles.length && CREATE_VERB_RE.test(`${item.title}\n${item.body}`)) {
      const headIdx = item.head ? (commitIndexBySha.get(item.head) ?? -1) : -1;
      for (const rel of explicitFiles) {
        if (!existsSync(join(gitRoot, rel))) continue;
        const added = commits.find((c, idx) => {
          const isAfter = headIdx >= 0 ? idx < headIdx : c.tsMs > item.tsMs - 60_000;
          return isAfter && c.addedFiles.has(rel);
        });
        if (added) {
          hit = {
            reason: "file-created-deliverable",
            confidence: "high",
            detail: `${rel} was added in commit ${added.shortSha} (${added.subject})`,
          };
          break;
        }
      }
    }

    // 5. Later commit message explicitly confirms completion (never just an unrelated file touch)
    if (!hit && commits.length && titleToks.length >= 2) {
      const headIdx = item.head ? (commitIndexBySha.get(item.head) ?? -1) : -1;
      for (let idx = 0; idx < commits.length; idx++) {
        const c = commits[idx];
        const isAfter = headIdx >= 0 ? idx < headIdx : c.tsMs > item.tsMs - 60_000;
        if (!isAfter) continue;
        if (!COMPLETION_COMMIT_RE.test(c.text)) continue;
        let matched = 0;
        for (const tok of titleToks) {
          if (c.tokens.has(tok)) matched += 1;
        }
        const coverage = matched / titleToks.length;
        const touchesExplicit = explicitFiles.some((f) => c.files.has(f));
        const strongMatch = isFollowup
          ? matched >= 3 && coverage >= 0.65
          : (matched >= 3 && coverage >= 0.5) || (matched >= 2 && titleToks.length <= 3 && coverage >= 0.65 && (touchesExplicit || matched === titleToks.length));
        if (strongMatch) {
          hit = {
            reason: "commit-confirms-completion",
            confidence: matched >= 3 || touchesExplicit ? "high" : "medium",
            detail: `commit ${c.shortSha} matches: "${c.subject}"`,
          };
          break;
        }
      }
    }

    // 6. Newer settled Decision or active Note directly resolves the item
    if (!hit && !isFollowup && titleToks.length >= 2) {
      for (const rec of settledRecords) {
        if (rec.tsMs <= item.tsMs) continue;
        let matched = 0;
        for (const tok of titleToks) {
          if (rec.tokens.has(tok)) matched += 1;
        }
        const coverage = matched / titleToks.length;
        const sharedTag = item.tags.some((t) => rec.tags.includes(t));
        if ((matched >= 3 && coverage >= 0.55) || (titleToks.length === 2 && matched === 2 && sharedTag)) {
          hit = {
            reason: "settled-by-decision",
            confidence: "high",
            detail: `settled by ${rec.type} ${rec.path} ("${rec.title}")`,
          };
          break;
        }
      }
    }

    // 7. Newer journal hop records completion
    if (!hit && !isFollowup && titleToks.length >= 3) {
      for (const hop of journalHopsList) {
        if (hop.tsMs <= item.tsMs) continue;
        let matched = 0;
        for (const tok of titleToks) {
          if (hop.tokens.has(tok)) matched += 1;
        }
        const coverage = matched / titleToks.length;
        if (matched >= 3 && coverage >= 0.6) {
          hit = {
            reason: "completed-in-journal",
            confidence: "medium",
            detail: `journal hop ${hop.path} records: "${hop.title}"`,
          };
          break;
        }
      }
    }

    if (hit) {
      byPath.set(item.path, hit);
      proposals.push({
        path: item.path,
        title: item.title,
        status: item.status,
        kind: item.kind,
        ageDays: item.ageDays,
        ...hit,
        suggestedOp: "resolve",
      });
    } else if (isFollowup) {
      followups.push({
        path: item.path,
        title: item.title,
        status: item.status,
        kind: item.kind,
        ageDays: item.ageDays,
      });
    } else if (item.ageDays >= days) {
      stale.push({
        path: item.path,
        title: item.title,
        status: item.status,
        kind: item.kind,
        ageDays: item.ageDays,
        suggestedOp: "defer",
      });
    } else {
      active.push({
        path: item.path,
        title: item.title,
        status: item.status,
        kind: item.kind,
        ageDays: item.ageDays,
      });
    }
  }

  proposals.sort((a, b) => (a.confidence === b.confidence ? b.ageDays - a.ageDays : a.confidence === "high" ? -1 : 1));
  stale.sort((a, b) => b.ageDays - a.ageDays);

  return {
    days,
    totalOpen: openItems.length,
    aged30Count: openItems.filter((i) => i.ageDays >= 30).length,
    proposals,
    followups,
    stale,
    active,
    byPath,
  };
}

/**
 * Optional Jev-assisted batch judgment for aged borderline items that had no deterministic local
 * completion signal. Proposes only; never auto-closes. Fails open on error or missing model.
 * @param {{ jev: any, staleItems: Array<{ path: string, title: string, ageDays: number }>, root: string, gitRoot?: string | null, env?: NodeJS.ProcessEnv, limit?: number }} opts
 */
export async function triageWithJev({ jev, staleItems, root, gitRoot = null, env = process.env, limit = 15 }) {
  if (!jev || typeof jev.ask !== "function" || !staleItems.length) return [];
  const sample = staleItems.slice(0, limit);
  const recentCommits = loadRecentCommits(gitRoot, env)
    .slice(0, 25)
    .map((c) => `${c.shortSha} ${redact(c.subject)}`)
    .join("\n");
  /** @type {Array<{ path: string, title: string, ageDays: number, reason: string, confidence: "medium", detail: string, suggestedOp: "resolve" | "defer", via: "jev" }>} */
  const out = [];
  for (const item of sample) {
    let body = "";
    try {
      body = parseFrontmatter(readFileSync(join(root, item.path), "utf8")).body.slice(0, 320);
    } catch {
      continue;
    }
    const prompt =
      `An open project backlog item is ${item.ageDays} days old.\n` +
      `Title: ${redact(item.title)}\n` +
      `Excerpt: ${redact(body)}\n` +
      (recentCommits ? `Recent commits:\n${recentCommits}\n` : "") +
      `Reply with one word: DONE (clearly completed by the commits), DEFER (old low-priority noise to park as later), or KEEP (still active work or a post-merge follow-up).`;
    try {
      const ans = await jev.ask({ prompt, choices: ["DONE", "DEFER", "KEEP"] });
      const choice = String(ans?.choice || ans || "").trim().toUpperCase();
      if (choice === "DONE" || choice === "DEFER") {
        out.push({
          path: item.path,
          title: item.title,
          ageDays: item.ageDays,
          reason: choice === "DONE" ? "jev-likely-done" : "jev-defer",
          confidence: "medium",
          detail: choice === "DONE" ? "decision model flagged item as likely completed" : "decision model suggested parking aged item as later",
          suggestedOp: choice === "DONE" ? "resolve" : "defer",
          via: "jev",
        });
      }
    } catch {
      break;
    }
  }
  return out;
}

/** @param {string} root @param {string} home @param {NodeJS.ProcessEnv} env */
function triageCachePath(root, home, env) {
  return join(cacheMentalDir(home, env), `${pathKey(canonicalPath(root))}.triage.v${TRIAGE_CACHE_VERSION}.json`);
}

/**
 * Persist a derived triage summary for fast heartbeat reads (Markdown remains source of truth).
 * @param {{ root: string, home: string | null, env?: NodeJS.ProcessEnv, gitHead?: string | null, summary: { likelyDone: number, aged30: number, unlinkedSupersessions?: number } }} opts
 */
export function writeTriageCache({ root, home, env = process.env, gitHead = null, summary }) {
  if (!root || !home) return false;
  const file = triageCachePath(root, home, env);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(
      file,
      JSON.stringify({
        version: TRIAGE_CACHE_VERSION,
        gitHead: gitHead || null,
        at: Date.now(),
        likelyDone: Number(summary.likelyDone) || 0,
        aged30: Number(summary.aged30) || 0,
        ...(summary.unlinkedSupersessions ? { unlinkedSupersessions: Number(summary.unlinkedSupersessions) } : {}),
      }),
      { mode: 0o600, waitMs: 150 },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the cached triage summary if fresh and matching the current git HEAD. Returns null on miss.
 * @param {{ root: string, home: string | null, env?: NodeJS.ProcessEnv, gitHead?: string | null, nowMs?: number }} opts
 * @returns {{ likelyDone: number, aged30: number, unlinkedSupersessions?: number } | null}
 */
export function readTriageCache({ root, home, env = process.env, gitHead = null, nowMs = Date.now() }) {
  if (!root || !home) return null;
  const file = triageCachePath(root, home, env);
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.version !== TRIAGE_CACHE_VERSION) return null;
    if (gitHead && parsed.gitHead && parsed.gitHead !== gitHead) return null;
    if (!Number.isFinite(parsed.at) || nowMs - parsed.at > TRIAGE_CACHE_MAX_AGE_MS) return null;
    return {
      likelyDone: Number(parsed.likelyDone) || 0,
      aged30: Number(parsed.aged30) || 0,
      ...(parsed.unlinkedSupersessions ? { unlinkedSupersessions: Number(parsed.unlinkedSupersessions) } : {}),
    };
  } catch {
    return null;
  }
}
