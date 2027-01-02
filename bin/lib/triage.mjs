/**
 * Evidence-backed backlog triage for open and parked attention items.
 *
 * Proposes closures only when concrete repository or bundle evidence indicates work is finished
 * (deleted cleanup targets, reached setting/constant targets, created deliverables, confirming
 * commits, newer settled decisions, or confirming journal hops). Never closes items automatically,
 * and explicitly protects follow-ups to merged PRs and unrelated file edits from false closure.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { findLiveSymbolValues } from "./evidence.mjs";
import { pathKey } from "./file-stamp.mjs";
import { canonicalPath, runGit } from "./git.mjs";
import { looseTokens } from "./index.mjs";
import { THRESHOLDS, choice, pick } from "./jev.mjs";
import { redact } from "./jev-assist.mjs";
import { primeBundleMeta, tryReadConcept } from "./meta-cache.mjs";
import { listMarkdownRecursive, parseFrontmatter } from "./okf.mjs";
import { isStale } from "./supersede.mjs";
import { ageDaysOf, extractTargetChanges, isFollowupItem } from "./trust.mjs";
import { cacheMentalDir } from "./watermark.mjs";

export { extractTargetChanges, isFollowupItem };

const TRIAGE_CACHE_VERSION = 2;
const TRIAGE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 262_144;
const COMMIT_LOOKBACK = 150;
const JOURNAL_LOOKBACK_DAYS = 10;

const REVERT_SUBJECT_RE = /^Revert\b/i;
const REVERT_BODY_RE = /^This reverts commit\b/m;

/**
 * Deterministic fingerprint of open attention paths for triage cache invalidation.
 * @param {string[]} paths
 * @returns {string}
 */
export function openAttentionFingerprint(paths) {
  const sorted = paths.slice().sort().join("\n");
  return createHash("sha1").update(sorted).digest("hex").slice(0, 12);
}

/** @param {string | null | undefined} head */
function normShortHead(head) {
  const s = String(head || "").trim();
  return s ? s.slice(0, 7) : null;
}

const DONE_TITLE_RE = /^\s*(?:DONE|CLOSED|COMPLETED?|RESOLVED)\s*[:—-]/i;
const COMPLETION_COMMIT_RE =
  /\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|remove[sd]?|delete[sd]?|bump(?:ed)?|update[sd]?|implement(?:ed|s)?|migrate[sd]?|add(?:ed|s)?|switch(?:ed)?|replace[sd]?|enable[sd]?|disable[sd]?|done|complet(?:e|ed)|drop(?:ped)?|retire[sd]?|expose[sd]?|wire[sd]?|ship(?:ped)?|land(?:ed)?|finish(?:ed)?)\b/i;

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
 * Load recent git commits once per triage run (zero per-item git spawns).
 * @param {string | null | undefined} gitRoot
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Array<{ sha: string, shortSha: string, tsMs: number, subject: string, text: string, isRevert: boolean, tokens: Set<string>, files: Set<string>, addedFiles: Set<string>, deletedFiles: Set<string> }>}
 */
function loadRecentCommits(gitRoot, env) {
  if (!gitRoot) return [];
  const r = runGit(
    gitRoot,
    ["log", `-n`, String(COMMIT_LOOKBACK), "--name-status", "--format=%x1e%H%x1f%ct%x1f%s%x1f%b%x1f"],
    { env, maxBuffer: 16 * 1024 * 1024 },
  );
  if (r.status !== 0 || !r.stdout) return [];
  /** @type {Array<{ sha: string, shortSha: string, tsMs: number, subject: string, text: string, isRevert: boolean, tokens: Set<string>, files: Set<string>, addedFiles: Set<string>, deletedFiles: Set<string> }>} */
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
    const deletedFiles = new Set();
    for (const line of statusLines) {
      const cols = line.split(/\t+/);
      const code = cols[0] || "";
      const firstPath = (cols[1] || "").replace(/\\/g, "/");
      const file = (cols[2] || cols[1] || "").replace(/\\/g, "/");
      if (file) files.add(file);
      if (code.startsWith("A") && file) addedFiles.add(file);
      if ((code.startsWith("D") || code.startsWith("R")) && firstPath) deletedFiles.add(firstPath);
    }
    const text = body ? `${subject}\n${body}` : subject;
    const isRevert = REVERT_SUBJECT_RE.test(subject) || REVERT_BODY_RE.test(body);
    commits.push({
      sha,
      shortSha: sha.slice(0, 7),
      tsMs: Number.isFinite(tsSec) ? tsSec * 1000 : 0,
      subject,
      text,
      isRevert,
      tokens: new Set(topicTokens(text)),
      files,
      addedFiles,
      deletedFiles,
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
 * Load recent journal hops from `meta-cache` (zero extra disk reads on warm bundles) for `completed-in-journal` checks.
 * @param {string} root
 */
function loadRecentJournalHops(root) {
  const dir = join(root, "journal");
  const files = listMarkdownRecursive(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .slice(0, JOURNAL_LOOKBACK_DAYS);
  const rels = files.map((f) => `journal/${f}`);
  primeBundleMeta(root, rels);
  /** @type {Array<{ path: string, title: string, tsMs: number, text: string, tokens: Set<string> }>} */
  const hops = [];
  for (const f of files) {
    const dayMatch = f.match(/^(\d{4})-(\d{2})-(\d{2})\.md$/);
    if (!dayMatch) continue;
    const rel = `journal/${f}`;
    const c = tryReadConcept(root, rel);
    if (!c?.hops?.length) continue;
    const y = Number(dayMatch[1]);
    const m = Number(dayMatch[2]);
    const d = Number(dayMatch[3]);
    for (const h of c.hops) {
      // Journal headings store local wall-clock HH:MM (matching bin/lib/delta.mjs).
      const tm = h.time ? h.time.match(/^(\d{1,2}):(\d{2})/) : null;
      const hh = tm ? Number(tm[1]) : 23;
      const mm = tm ? Number(tm[2]) : 59;
      const tsMs = new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
      const text = `${h.title}\n${h.excerpt || ""}\n${h.resume || ""}`;
      if (!COMPLETION_COMMIT_RE.test(text)) continue;
      hops.push({
        path: `${rel}#${h.fragment}`,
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
 * Analyze all open and parked attention items in a bundle using `meta-cache` (zero raw file reads on warm bundles).
 * Read-only: never modifies any file.
 * @param {{ root: string, gitRoot?: string | null, env?: NodeJS.ProcessEnv, days?: number, now?: Date }} opts
 */
export function triageAttention({ root, gitRoot = null, env = process.env, days = 30, now = new Date() }) {
  const dir = join(root, "attention");
  const files = listMarkdownRecursive(dir);
  const rels = files.map((f) => `attention/${f}`);
  primeBundleMeta(root, rels);

  /** @type {Array<{ path: string, title: string, status: string, kind: string, tags: string[], timestamp: string, tsMs: number, ageDays: number, head: string, dependsOn: string[], triageMeta: { followup?: boolean, asksCleanup?: boolean, asksCreate?: boolean, targetChanges?: Array<{ symbol: string, toValue: string, fromValue?: string }>, explicitFiles?: string[] } | null }>} */
  const openItems = [];
  for (const rel of rels) {
    const c = tryReadConcept(root, rel);
    if (!c) continue;
    const status = String(c.data.status || "open");
    if (status === "resolved") continue;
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
      title,
      status,
      kind: c.data.kind ? String(c.data.kind) : "",
      tags,
      timestamp,
      tsMs,
      ageDays,
      head: c.data.head ? String(c.data.head) : "",
      dependsOn,
      triageMeta: c.triageMeta ?? null,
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
    const tm = item.triageMeta;
    const isFollowup = Boolean(tm?.followup);
    const titleToks = topicTokens(item.title);
    const explicitFiles = tm?.explicitFiles ?? [];
    const targetChanges = tm?.targetChanges ?? [];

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
    if (!hit && !isFollowup && gitRoot && explicitFiles.length) {
      const asksCleanup = Boolean(tm?.asksCleanup);
      const asksCreate = Boolean(tm?.asksCreate);
      const headIdx = item.head ? (commitIndexBySha.get(item.head) ?? -1) : -1;
      for (const rel of explicitFiles) {
        const isExplicitDep = item.dependsOn.includes(`file:${rel}`);
        if (!existsSync(join(gitRoot, rel))) {
          const deletedAfter = commits.some((c, idx) => {
            if (c.isRevert) return false;
            const isAfter = headIdx >= 0 ? idx < headIdx : c.tsMs > item.tsMs - 60_000;
            return isAfter && c.deletedFiles.has(rel);
          });
          // Prose-mentioned missing paths require confirmed deletion in git so not-yet-created files
          // and partial paths never trigger a false cleanup closure.
          if (asksCleanup && (deletedAfter || (isExplicitDep && !asksCreate))) {
            hit = {
              reason: "cleanup-file-removed",
              confidence: "high",
              detail: `cleanup target ${rel} no longer exists in the repository`,
            };
            break;
          }
          if (isExplicitDep && !asksCreate) {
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
    if (!hit && !isFollowup && gitRoot && explicitFiles.length && Boolean(tm?.asksCreate)) {
      const headIdx = item.head ? (commitIndexBySha.get(item.head) ?? -1) : -1;
      for (const rel of explicitFiles) {
        if (!existsSync(join(gitRoot, rel))) continue;
        const added = commits.find((c, idx) => {
          if (c.isRevert) return false;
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

    // 5. Later commit message explicitly confirms completion (never reverts or unrelated file touches)
    if (!hit && commits.length && titleToks.length >= 2) {
      const headIdx = item.head ? (commitIndexBySha.get(item.head) ?? -1) : -1;
      for (let idx = 0; idx < commits.length; idx++) {
        const c = commits[idx];
        if (c.isRevert) continue;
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
    openFingerprint: openAttentionFingerprint(openItems.map((i) => i.path)),
    aged30Count: openItems.filter((i) => i.ageDays >= 30).length,
    proposals,
    followups,
    stale,
    active,
    byPath,
  };
}

const JEV_TRIAGE_CHOICES = {
  done: "the recent git commits clearly show this item's work is already finished",
  defer: "this aged item is low-priority backlog noise worth parking as later",
  keep: "this item is still open work or a post-merge follow-up that should stay open",
};

/**
 * Optional Jev-assisted batch judgment for aged borderline items that had no deterministic local
 * completion signal. Skips records marked `visibility: private`. Proposes only; never auto-closes.
 * Fails open on error or missing model.
 * @param {{ jev: any, staleItems: Array<{ path: string, title: string, ageDays: number }>, root: string, gitRoot?: string | null, env?: NodeJS.ProcessEnv, limit?: number }} opts
 */
export async function triageWithJev({ jev, staleItems, root, gitRoot = null, env = process.env, limit = 15 }) {
  if (!jev || typeof jev.decide !== "function" || !staleItems.length) return [];
  const clean = typeof jev.clean === "function" ? jev.clean : redact;
  const sample = staleItems.slice(0, limit);
  const recentCommits = loadRecentCommits(gitRoot, env)
    .filter((c) => !c.isRevert)
    .slice(0, 25)
    .map((c) => `${c.shortSha} ${clean(c.subject)}`);

  /** @type {Array<{ key: string, item: { path: string, title: string, ageDays: number }, payload: { title: string, ageDays: number, excerpt: string } }>} */
  const eligible = [];
  for (const item of sample) {
    let parsed;
    try {
      parsed = parseFrontmatter(readFileSync(join(root, item.path), "utf8"));
    } catch {
      continue;
    }
    // Never send private-visibility records to an external decision model.
    if (String(parsed.data?.visibility || "").trim().toLowerCase() === "private") continue;
    eligible.push({
      key: `i${eligible.length}`,
      item,
      payload: {
        title: clean(item.title),
        ageDays: item.ageDays,
        excerpt: clean(parsed.body || "").slice(0, 320),
      },
    });
  }
  if (!eligible.length) return [];

  const state = {
    recentCommits,
    items: Object.fromEntries(eligible.map((e) => [e.key, e.payload])),
  };
  const questions = Object.fromEntries(
    eligible.map((e) => [
      e.key,
      choice(
        `Classify aged backlog item \`items.${e.key}\` against \`recentCommits\`. Never mark a post-merge follow-up as done unless a commit actually implements the follow-up.`,
        JEV_TRIAGE_CHOICES,
      ),
    ]),
  );

  let r;
  try {
    r = await jev.decide(state, questions);
  } catch {
    return [];
  }
  if (!r || typeof r.answers !== "object" || !r.answers) return [];

  /** @type {Array<{ path: string, title: string, ageDays: number, reason: string, confidence: "medium", detail: string, suggestedOp: "resolve" | "defer", via: "jev" }>} */
  const out = [];
  for (const e of eligible) {
    const verdict = pick(r.answers[e.key], THRESHOLDS.pick);
    if (verdict === "done" || verdict === "defer") {
      out.push({
        path: e.item.path,
        title: e.item.title,
        ageDays: e.item.ageDays,
        reason: verdict === "done" ? "jev-likely-done" : "jev-defer",
        confidence: "medium",
        detail: verdict === "done" ? "decision model flagged item as likely completed" : "decision model suggested parking aged item as later",
        suggestedOp: verdict === "done" ? "resolve" : "defer",
        via: "jev",
      });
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
 * @param {{ root: string, home: string | null, env?: NodeJS.ProcessEnv, gitHead?: string | null, openFingerprint?: string | null, summary: { likelyDone: number, aged30: number, unlinkedSupersessions?: number } }} opts
 */
export function writeTriageCache({ root, home, env = process.env, gitHead = null, openFingerprint = null, summary }) {
  if (!root || !home) return false;
  const file = triageCachePath(root, home, env);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(
      file,
      JSON.stringify({
        version: TRIAGE_CACHE_VERSION,
        gitHead: normShortHead(gitHead),
        openFingerprint: openFingerprint || null,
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
 * Read the cached triage summary if fresh and matching the current git HEAD and open attention set.
 * Returns null on miss.
 * @param {{ root: string, home: string | null, env?: NodeJS.ProcessEnv, gitHead?: string | null, openFingerprint?: string | null, nowMs?: number }} opts
 * @returns {{ likelyDone: number, aged30: number, unlinkedSupersessions?: number } | null}
 */
export function readTriageCache({ root, home, env = process.env, gitHead = null, openFingerprint = null, nowMs = Date.now() }) {
  if (!root || !home) return null;
  const file = triageCachePath(root, home, env);
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.version !== TRIAGE_CACHE_VERSION) return null;
    const wantHead = normShortHead(gitHead);
    const gotHead = normShortHead(parsed.gitHead);
    if (wantHead && gotHead && gotHead !== wantHead) return null;
    if (openFingerprint && parsed.openFingerprint !== openFingerprint) return null;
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
