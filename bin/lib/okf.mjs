/**
 * OKF markdown SoT: tiny frontmatter parse/write + bundle skeleton.
 * No YAML library — templates only need scalars and `[tag, lists]`.
 */
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, cpSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve as resolvePath, sep } from "node:path";
import { writeAtomic, withFileLock } from "./atomic.mjs";
import { gitSessionContext } from "./git.mjs";
import { loadEnvSecretValues, redactText } from "./redact.mjs";
import { hopRows, readConcept, primeBundleMeta, tryReadConcept } from "./meta-cache.mjs";
import { isTimeSidecarName } from "./time.mjs";
import { editedFields, trustFields } from "./trust.mjs";

export const CONCEPT_DIRS = ["journal", "decisions", "notes", "attention", "status"];

export const ATTENTION_STATUSES = new Set(["open", "later", "resolved"]);
export const ATTENTION_KINDS = new Set(["direction", "concern", "thread", "verify"]);
export const ATTENTION_HEARTBEAT_CAP = 7;
/** Mirror attention: heartbeat TTY + JSON lists cap here; extras via `list`. */
export const DECISION_HEARTBEAT_CAP = 7;
export const DECISION_STATUSES = new Set(["open", "deferred", "decided", "superseded", "obsolete"]);

const TAG_SLUG = /^[a-z0-9_-]{2,32}$/;

/**
 * Normalize a comma-separated tag string into one to three slugs.
 * A blank result is usage so an empty flag cannot wipe stored tags.
 * @param {string} raw
 * @returns {{ ok: true, tags: string[] } | { ok: false, message: string }}
 */
export function parseTagList(raw) {
  /** @type {string[]} */
  const tags = [];
  const seen = new Set();
  for (const part of String(raw).split(",")) {
    const slug = part.trim().toLowerCase().replace(/\s+/g, "-");
    if (!slug) continue;
    if (!TAG_SLUG.test(slug)) {
      return { ok: false, message: `tag must be 2–32 characters of [a-z0-9_-]: ${slug}` };
    }
    if (seen.has(slug)) continue;
    seen.add(slug);
    tags.push(slug);
    if (tags.length > 3) return { ok: false, message: "at most 3 tags" };
  }
  if (tags.length === 0) return { ok: false, message: "tag needs 1–3 slugs" };
  return { ok: true, tags };
}

/**
 * Optional `--tag` flag. Omitted stays omitted so update does not rewrite tags.
 * Create commands treat that omission as usage via `missingCreateTag`.
 * @param {string | null | undefined} raw
 * @returns {{ ok: true, tags: string[] | undefined } | { ok: false, message: string }}
 */
export function tagsFromFlag(raw) {
  if (raw == null) return { ok: true, tags: undefined };
  const parsed = parseTagList(raw);
  if (!parsed.ok) return parsed;
  return { ok: true, tags: parsed.tags };
}

/**
 * Usage when decide, attention, or note creates a file without `--tag`.
 * @param {"decide" | "attention" | "note"} command
 * @returns {{ code: "usage", message: string, hint: string }}
 */
export function missingCreateTag(command) {
  const message = command === "note"
    ? "mental note requires --tag (1–3 topic slugs)"
    : `mental ${command} create requires --tag (1–3 topic slugs)`;
  return {
    code: "usage",
    message,
    hint: "Reuse a slug from mental list --tag. Omit --tag on update so existing tags stay.",
  };
}

/**
 * @param {string[] | undefined} tags
 * @returns {string[] | undefined}
 */
function tagsToStore(tags) {
  if (tags === undefined) return undefined;
  const parsed = parseTagList(tags.join(","));
  if (!parsed.ok) throw Object.assign(new Error(parsed.message), { code: "usage" });
  return parsed.tags;
}

/**
 * @param {Date} [d]
 */
export function localDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * @param {Date} [d]
 */
export function localTime(d = new Date()) {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Quoted scalars keep ` #`, colons and leading brackets. Unquoted values still
 * drop an inline ` #` comment, which is how older files were written.
 * @param {string} raw
 * @returns {string | string[]}
 */
function parseFrontmatterValue(raw) {
  const trimmed = String(raw ?? "").trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) return unquoteScalar(trimmed);
  const hash = trimmed.indexOf(" #");
  const v = hash >= 0 ? trimmed.slice(0, hash).trim() : trimmed;
  if (v.startsWith("[") && v.endsWith("]")) {
    return splitFrontmatterList(v.slice(1, -1));
  }
  return v;
}

/**
 * @param {string} s
 */
function unquoteScalar(s) {
  const q = s[0];
  let out = "";
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (q === '"' && c === "\\") {
      out += s[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (c === q) return out;
    out += c;
  }
  return out;
}

/**
 * @param {string} inner
 */
function splitFrontmatterList(inner) {
  /** @type {string[]} */
  const out = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === "\\" && quote === '"') {
        cur += inner[i + 1] ?? "";
        i += 1;
        continue;
      }
      if (c === quote) {
        quote = "";
        continue;
      }
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === ",") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * @param {string} value
 */
function quoteFrontmatterScalar(value) {
  const s = String(value);
  if (/[\r\n]/.test(s)) {
    throw Object.assign(new Error("frontmatter values cannot contain newlines"), { code: "usage" });
  }
  if (
    s === "" ||
    /^(true|false|null|yes|no)$/i.test(s) ||
    /^[\s[{'"*&!|>%@#]/.test(s) ||
    /[:#'"\\]/.test(s) ||
    /\s#/.test(s) ||
    /\s$/.test(s)
  ) {
    return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return s;
}

/**
 * @param {string[]} items
 */
function quoteFrontmatterList(items) {
  const parts = items.map((item) => {
    const s = String(item);
    if (/[\r\n]/.test(s)) {
      throw Object.assign(new Error("frontmatter values cannot contain newlines"), { code: "usage" });
    }
    if (/^[A-Za-z0-9_./+-]+$/.test(s)) return s;
    return quoteFrontmatterScalar(s);
  });
  return `[${parts.join(", ")}]`;
}

/**
 * A journal body that contains `## ` would split into extra hops. Demote those
 * lines so the hop heading stays the only level-2 heading.
 * @param {string} body
 */
export function demoteJournalBody(body) {
  return String(body || "").replace(/^##(?= )/gm, "###");
}

/**
 * Frontmatter of a file: what comes before its lines, the lines, the closing fence, the body. A byte
 * order mark, leading blank lines and spaces after a fence are accepted, because editors add them and
 * a private file must not look like one without marks.
 */
export const FRONTMATTER = /^(\uFEFF?(?:[ \t]*\r?\n)*---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))([\s\S]*)$/;

/**
 * @param {string} text
 * @returns {{ data: Record<string, string | string[]>, body: string }}
 */
export function parseFrontmatter(text) {
  const m = text.match(FRONTMATTER);
  if (!m) return { data: {}, body: text };
  /** @type {Record<string, string | string[]>} */
  const data = {};
  for (const line of m[2].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    data[kv[1]] = parseFrontmatterValue(kv[2]);
  }
  return { data, body: m[4] };
}

/** Frontmatter lines of a record, or null when it has none that parse. @param {string} text @returns {string[] | null} */
const frontmatterLines = (text) => String(text).match(FRONTMATTER)?.[2].split(/\r?\n/) ?? null;

/** `Visibility: "Private" # note` → `private`. */
const normalizeValue = (raw) =>
  raw.replace(/\s+#.*$/, "").trim().replace(/^[\s[\]"']+|[\s[\]"']+$/g, "").trim().toLowerCase();

/**
 * Every `key: value` line of the frontmatter, in order, with the key lowercased and the value
 * normalized. Duplicate keys are all kept. Null when there is no parseable frontmatter.
 * @param {string} text
 * @returns {Array<[string, string]> | null}
 */
export function frontmatterPairs(text) {
  const lines = frontmatterLines(text);
  if (!lines) return null;
  const out = [];
  for (const line of lines) {
    const kv = line.match(/^\s*([A-Za-z0-9_]+)\s*:(.*)$/);
    if (kv) out.push([kv[1].toLowerCase(), normalizeValue(kv[2])]);
  }
  return out;
}

/**
 * What a record's own text says about who may see it. Fails closed: `own` is `team` only when the
 * frontmatter parses and nothing in it asks for privacy, with keys and values compared without
 * regard to case or surrounding whitespace, and any duplicate key able to make it private.
 * `status/current.md` is always private, because it lists the titles of private records.
 * @param {string} key @param {string} text
 * @returns {{ own: "team" | "private", explicit: boolean }} `explicit`: the text says `visibility: team`.
 */
export function classifyText(key, text) {
  const pairs = key === "status/current.md" ? null : frontmatterPairs(text);
  if (!pairs) return { own: "private", explicit: false };
  const asksPrivacy = pairs.some(
    ([k, v]) =>
      (k === "visibility" && v !== "team") ||
      (k === "kind" && key.startsWith("attention/") && (v === "direction" || v === "concern")) ||
      k === "from" ||
      (k === "redact" && ["false", "no", "off", "0"].includes(v)),
  );
  return { own: asksPrivacy ? "private" : "team", explicit: pairs.some(([k, v]) => k === "visibility" && v === "team") };
}

/**
 * What a journal file asks for the whole day: `team`, `private`, or null when it says nothing. It
 * reads the frontmatter as strictly as {@link classifyText} does for a note.
 * @param {string} text @returns {"team" | "private" | null}
 */
export function journalAsks(text) {
  const facts = classifyText("journal", text);
  return facts.own === "private" ? "private" : facts.explicit ? "team" : null;
}

/** @param {string} k @param {string | string[]} v */
function frontmatterLine(k, v) {
  if (Array.isArray(v)) return `${k}: ${quoteFrontmatterList(v)}`;
  // A mapping that Mental wrote itself. Quotes around it would make it text for other OKF tools.
  if (k === "generated" && /^\{ by: "[^"\\]*", at: "[^"\\]*" \}$/.test(v)) return `${k}: ${v}`;
  if (k === "redact" && (/** @type {unknown} */ (v) === false || v === "false")) return "redact: false";
  return `${k}: ${quoteFrontmatterScalar(v)}`;
}

/**
 * Index after a bracketed list that starts at `at` and ends on a later line, else `at + 1`. A line that
 * looks like a field ends the search, so a list with no end cannot swallow a privacy mark.
 * @param {string[]} lines @param {number} at
 */
function bracketEnd(lines, at) {
  // A bracket in quotes or in a comment is text.
  const bare = (l) => l.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "").replace(/(?:^|\s)#.*$/, "");
  if (!/^\w+:\s*\[[^\]]*$/.test(bare(lines[at]))) return at + 1;
  for (let i = at + 1; i < lines.length && !/^\s*\w+\s*:(?!\/\/)/.test(lines[i]); i += 1) {
    if (/\]\s*$/.test(bare(lines[i]))) return i + 1;
  }
  return at + 1;
}

/**
 * New text of an existing file. Only the frontmatter lines whose value changed are written again:
 * the parser does not understand every line a person can write, and one that got lost here could be
 * the mark that keeps the file private.
 * @param {string} raw The file as it is now.
 * @param {Record<string, string | string[] | undefined>} data Its parsed frontmatter, with the changes.
 * @param {string} body
 */
export function rewriteFrontmatter(raw, data, body) {
  const m = raw.match(FRONTMATTER);
  if (!m) return stringifyFrontmatter(data, body);
  const old = parseFrontmatter(raw).data;
  const lines = m[2].split(/\r?\n/);
  for (const [k, v] of Object.entries(data)) {
    if (v == null || JSON.stringify(old[k]) === JSON.stringify(v)) continue;
    const at = lines.findLastIndex((l) => l.startsWith(`${k}:`));
    if (at < 0) {
      lines.push(frontmatterLine(k, v));
      continue;
    }
    let end = at + 1;
    // The items of a list written over several lines belong to the value that is replaced.
    while (end < lines.length && /^\s*-(\s|$)/.test(lines[end])) end += 1;
    end = Math.max(end, bracketEnd(lines, at));
    lines.splice(at, end - at, frontmatterLine(k, v));
  }
  const head = lines.filter((l) => !Object.keys(old).some((k) => data[k] == null && l.startsWith(`${k}:`)));
  const fence = m[3].endsWith("\n") ? m[3] : `${m[3]}\n`;
  return `${m[1]}${head.join(m[1].endsWith("\r\n") ? "\r\n" : "\n")}${fence}${body.endsWith("\n") ? body : `${body}\n`}`;
}

/**
 * New text of a journal file after hops were added. One without frontmatter stays without.
 * @param {string} raw @param {string} body @param {Date} now
 */
export function rewriteJournal(raw, body, now) {
  return FRONTMATTER.test(raw) ? rewriteFrontmatter(raw, { ...parseFrontmatter(raw).data, timestamp: now.toISOString() }, body) : body;
}

/**
 * @param {Record<string, string | string[] | undefined>} data
 * @param {string} body
 */
export function stringifyFrontmatter(data, body) {
  const lines = ["---"];
  for (const [k, v] of Object.entries(data)) {
    if (v != null) lines.push(frontmatterLine(k, v));
  }
  lines.push("---", "");
  const b = body.startsWith("\n") ? body.replace(/^\n+/, "") : body;
  return `${lines.join("\n")}${b.endsWith("\n") ? b : `${b}\n`}`;
}

function slugify(s) {
  return s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "untitled";
}

export { slugify };

/**
 * Repo-relative pointer (plan file, dump). Rejects `..` and absolute paths.
 * @param {string | undefined} raw
 * @returns {string | null | undefined} undefined if omitted, null if invalid
 */
export function repoRelativePath(raw) {
  if (raw == null || raw === "") return undefined;
  const s = String(raw).replace(/\\/g, "/").trim();
  if (s.startsWith("/") || /^[A-Za-z]:/.test(s)) return null;
  const parts = s.split("/").filter((p) => p && p !== ".");
  if (parts.length === 0 || parts.some((p) => p === ".." || p.includes("\0"))) return null;
  return parts.join("/");
}

/**
 * @param {string} root
 * @param {{ name?: string, now?: Date }} [opts]
 */
export function ensureSkeleton(root, { name = "project", now = new Date() } = {}) {
  mkdirSync(root, { recursive: true });
  for (const d of CONCEPT_DIRS) mkdirSync(join(root, d), { recursive: true });
  const ts = now.toISOString();
  const date = localDate(now);
  const indexPath = join(root, "index.md");
  if (!existsSync(indexPath)) {
    writeAtomic(
      indexPath,
      stringifyFrontmatter(
        {
          type: "Status",
          title: `${name} — .mental index`,
          description: "Entry point and navigation for this .mental bundle.",
          tags: ["index"],
          timestamp: ts,
          status: "active",
        },
        `# ${name} — mental index

Private continuity log. Start at [current status](status/current.md).

- [Status](status/current.md) — disposable snapshot derived from live evidence
- [Journal](journal/) — concise outcomes and exact handoffs
- [Decisions](decisions/) — consequential choices and rationale
- [Attention](attention/) — residue still in the air after a hop
- [Notes](notes/) — durable facts that prevent repeat investigation
`,
      ),
    );
  }
  const statusPath = join(root, "status", "current.md");
  if (!existsSync(statusPath)) {
    writeAtomic(statusPath, renderStatus({ name, date, ts, now: "Not yet derived.", inFlight: "None", decisions: [], resume: "Run `mental status` after the first journal entry." }));
  }
  return root;
}

/**
 * @param {{
 *   name: string,
 *   date: string,
 *   ts: string,
 *   now: string,
 *   inFlight: string,
 *   decisions: Array<{ title: string, file: string, status: string, awaits?: string }>,
 *   attention?: Array<{ title: string, file: string, status: string, kind?: string }>,
 *   notes?: Array<{ title: string, file: string, status: string, description?: string }>,
 *   resume: string,
 *   against?: string | null,
 * }} opts
 */
export function renderStatus({ name, date, ts, now, inFlight, decisions, attention = [], notes = [], resume, against = null }) {
  const decLines =
    decisions.length === 0
      ? "- None"
      : decisions.map((d) => {
          const extra = d.status === "deferred" && d.awaits ? `: ${d.awaits}` : "";
          return `- [${d.title}](../decisions/${d.file}) — ${d.status}${extra}`;
        }).join("\n");
  const shownAttention = attention.slice(0, ATTENTION_HEARTBEAT_CAP);
  const extraAir =
    attention.length > ATTENTION_HEARTBEAT_CAP
      ? `\n- (+${attention.length - ATTENTION_HEARTBEAT_CAP} more)`
      : "";
  const laterShown = shownAttention.filter((a) => a.status === "later");
  const airShown = shownAttention.filter((a) => a.status !== "later");
  const attLine = (a) => {
    const tag = a.kind || a.status;
    return `- [${a.title}](../attention/${a.file}) — ${tag}`;
  };
  const airLines =
    airShown.length === 0 ? "- None" : airShown.map(attLine).join("\n") + (laterShown.length === 0 ? extraAir : "");
  const laterLines =
    laterShown.length === 0
      ? "- None"
      : laterShown.map(attLine).join("\n") + (airShown.length === 0 ? extraAir : "");
  const noteLines =
    notes.length === 0
      ? "- None"
      : notes
          .map((n) => {
            const extra = n.description ? ` — ${n.description}` : "";
            return `- [${n.title}](../notes/${n.file})${extra}`;
          })
          .join("\n");
  const againstLine = against ? `\nAgainst ${against}\n` : "";
  return stringifyFrontmatter(
    {
      type: "Status",
      title: "Current status",
      description: 'Derived "you are here" snapshot — regenerate, don\'t hand-edit.',
      tags: ["status"],
      timestamp: ts,
      status: "active",
    },
    `# Status — ${name}
_Derived ${date} from journal tail + git + residue + decisions + notes. Stale? Re-derive._

## Now
${now}

## In flight
${inFlight}
${againstLine}
## In the air
${airLines}

## Later
${laterLines}

## Unsettled
${decLines}

## Notes
${noteLines}

## ▶ Resume point
${resume}
`,
  );
}

/**
 * Latest journal `Resume:` line and the heading of that section.
 * @param {string} root
 */
export function latestJournalHandoff(root) {
  const empty = { resume: null, outcome: null, file: null, when: null, against: null, via: null, heading: null, resumeInLast: false, explicitTeam: false };
  const dir = join(root, "journal");
  if (!existsSync(dir)) return empty;
  const all = readdirSync(dir).filter((f) => f.endsWith(".md"));
  const dated = all.filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();
  const files = dated.length ? dated : all.sort();
  if (files.length === 0) return empty;
  const file = files[files.length - 1];
  const { time, ...handoff } = readConcept(root, `journal/${file}`).handoff;
  const date = file.match(/^(\d{4}-\d{2}-\d{2})\.md$/)?.[1] ?? null;
  return { ...empty, ...handoff, file: `journal/${file}`, when: date ? { date, time } : null };
}

/**
 * The handoff fields of one journal file: its last section, with older `Plan:` and file-level
 * `Resume:` lines as fallbacks.
 * @param {Record<string, string | string[]>} data
 * @param {string} body
 */
export function journalHandoff(data, body) {
  const sections = body.split(/^## /m).filter(Boolean);
  const last = sections[sections.length - 1] || body;
  const lastResume = last.match(/^Resume:\s*(.+)$/m);
  const resumeM = lastResume || body.match(/^Resume:\s*(.+)$/m);
  const againstM = last.match(/^Against:\s*(.+)$/m) || last.match(/^Plan:\s*(.+)$/m);
  const viaM = last.match(/^Via:\s*(.+)$/m);
  const branchM = last.match(/^Branch:\s*(.+)$/m);
  const worktreeM = last.match(/^Worktree:\s*(.+)$/m);
  const headingM = last.match(/^([^\n]+)/);
  const heading = headingM ? headingM[1] : "";
  return {
    resume: resumeM ? resumeM[1].trim() : null,
    outcome: heading.replace(/^\d{1,2}:\d{2}\s+—\s+/, "").trim() || null,
    time: heading.match(/^(\d{1,2}:\d{2})/)?.[1] ?? null,
    against: againstM ? againstM[1].trim() : null,
    via: viaM ? viaM[1].trim() : null,
    branch: branchM ? branchM[1].trim() : null,
    worktree: worktreeM ? worktreeM[1].trim() : null,
    heading: heading.trim() || null,
    resumeInLast: Boolean(lastResume),
    explicitTeam: String(data?.visibility ?? "").trim().toLowerCase() === "team",
  };
}

/**
 * Latest resume points per branch, worktree, or parallel host session across recent journal days.
 * Keeps parallel sessions from hiding each other's resume line in `mental heartbeat`.
 * @param {string | null} root
 * @param {{ currentBranch?: string | null, currentWorktree?: string | null, cap?: number, maxDays?: number }} [opts]
 * @returns {Array<{ key: string, branch: string | null, worktree: string | null, via: string | null, resume: string, title: string, when: { date: string, time: string | null }, file: string, current?: true }>}
 */
export function recentSessionResumes(root, { currentBranch = null, currentWorktree = null, cap = 3, maxDays = 10 } = {}) {
  if (!root) return [];
  const dir = join(root, "journal");
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .reverse()
    .slice(0, maxDays);
  if (!files.length) return [];

  /** @type {Array<{ date: string, file: string, branch: string | null, worktree: string | null, via: string | null, resume: string, title: string, time: string | null }>} */
  const allHops = [];
  for (const file of files) {
    const rel = `journal/${file}`;
    const date = file.slice(0, 10);
    const cached = tryReadConcept(root, rel);
    let rows = cached?.hops;
    if (!rows) {
      try {
        rows = hopRows(parseFrontmatter(readFileSync(join(dir, file), "utf8")).body);
      } catch {
        continue;
      }
    }
    for (let i = rows.length - 1; i >= 0; i--) {
      const h = rows[i];
      if (!h.resume) continue;
      allHops.push({
        date,
        file: rel,
        branch: h.branch ?? null,
        worktree: h.worktree ?? null,
        via: h.via ?? null,
        resume: h.resume,
        title: h.title,
        time: h.time ?? null,
      });
    }
  }
  if (!allHops.length) return [];

  // Detect same-day parallel sessions running different hosts (`--via`) on the same branch/worktree.
  /** @type {Map<string, Set<string>>} */
  const dayBaseVias = new Map();
  const baseKeyOf = (h) => {
    if (h.branch && h.worktree) return `${h.branch}@${h.worktree}`;
    if (h.branch) return h.branch;
    if (h.worktree) return h.worktree;
    return "";
  };
  for (const h of allHops) {
    if (!h.via) continue;
    const dk = `${h.date}\0${baseKeyOf(h)}`;
    const set = dayBaseVias.get(dk);
    if (set) set.add(h.via);
    else dayBaseVias.set(dk, new Set([h.via]));
  }

  /** @type {Map<string, { key: string, branch: string | null, worktree: string | null, via: string | null, resume: string, title: string, when: { date: string, time: string | null }, file: string, current?: true }>} */
  const seen = new Map();
  /** @type {Set<string>} */
  const seenBases = new Set();
  /** @type {Map<string, string>} */
  const splitBaseDate = new Map();
  for (const h of allHops) {
    const base = baseKeyOf(h);
    const sameDayMultiVia = Boolean(h.via && (dayBaseVias.get(`${h.date}\0${base}`)?.size ?? 0) >= 2);
    if (base) {
      if (seenBases.has(base)) continue;
      const splitDate = splitBaseDate.get(base);
      if (splitDate && (!sameDayMultiVia || splitDate !== h.date)) continue;
    }
    const key = base
      ? sameDayMultiVia
        ? `${base} (${h.via})`
        : base
      : h.via
        ? `via:${h.via}`
        : "default";
    if (seen.has(key)) continue;
    if (base) {
      if (sameDayMultiVia) splitBaseDate.set(base, h.date);
      else seenBases.add(base);
    }
    const matchesBranch = Boolean(currentBranch && h.branch && h.branch === currentBranch);
    const matchesWorktree = currentWorktree ? h.worktree === currentWorktree : !h.worktree;
    const isCurrent = Boolean(matchesBranch && matchesWorktree);
    seen.set(key, {
      key,
      branch: h.branch,
      worktree: h.worktree,
      via: h.via,
      resume: h.resume,
      title: h.title,
      when: { date: h.date, time: h.time },
      file: h.file,
      ...(isCurrent ? { current: /** @type {const} */ (true) } : {}),
    });
  }

  const list = [...seen.values()];
  // Keep caller's own branch/worktree session(s) first, preserving newest-first order otherwise.
  const ordered = [...list.filter((s) => s.current), ...list.filter((s) => !s.current)];
  return ordered.slice(0, cap);
}

/**
 * True for a journal section `mental park` wrote. Older files have no `Hop:` line, only the title.
 * @param {string} heading
 * @param {string} section the whole section, heading included
 */
export function isParkSection(heading, section) {
  if (/^Hop:\s*park\s*$/m.test(section)) return true;
  return heading.replace(/^\d{1,2}:\d{2}\s+—\s+/, "").trim() === "Parked";
}

/**
 * Split a journal file body into hop sections (skip the `# YYYY-MM-DD` preamble).
 * @param {string} body
 * @returns {Array<{ heading: string, title: string, body: string, fragment: string }>}
 */
export function journalHops(body) {
  const parts = String(body || "").split(/^## /m);
  /** @type {Array<{ heading: string, title: string, body: string, fragment: string }>} */
  const hops = [];
  const used = new Set();
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const heading = (part.split(/\r?\n/, 1)[0] || "").trim();
    if (!heading) continue;
    if (i === 0 && !/^\d{1,2}:\d{2}\b/.test(heading)) continue;
    const title = heading.replace(/^\d{1,2}:\d{2}\s+—\s+/, "").trim() || heading;
    const rest = part.slice(heading.length).replace(/^\r?\n/, "");
    hops.push({ heading, title, body: rest, fragment: journalFragment(heading, used) });
  }
  return hops;
}

/**
 * @param {string} heading
 * @param {Set<string>} used
 */
function journalFragment(heading, used) {
  const time = heading.match(/^(\d{1,2}:\d{2})/);
  const base = time
    ? time[1]
    : heading.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "section";
  let frag = base;
  let n = 2;
  while (used.has(frag)) {
    frag = `${base}-${n}`;
    n += 1;
  }
  used.add(frag);
  return frag;
}

/**
 * Newest journal sections first (dated files only). One entry per `## ` heading.
 *
 * @param {string} root
 * @param {number} [limit]
 * @returns {Array<{ path: string, file: string, heading: string, title: string }>}
 */
export function recentJournalSections(root, limit = 8) {
  const dir = join(root, "journal");
  if (!existsSync(dir)) return [];
  const dated = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .reverse();
  /** @type {ReturnType<typeof recentJournalSections>} */
  const out = [];
  for (const file of dated) {
    if (out.length >= limit) break;
    let text;
    try {
      text = readFileSync(join(dir, file), "utf8");
    } catch {
      continue;
    }
    const { body } = parseFrontmatter(text);
    const sections = body.split(/^## /m).filter(Boolean);
    for (let i = sections.length - 1; i >= 0; i--) {
      if (out.length >= limit) break;
      const heading = (sections[i].split(/\r?\n/, 1)[0] || "").trim();
      if (!heading) continue;
      const title = heading.replace(/^\d{1,2}:\d{2}\s+—\s+/, "").trim() || heading;
      out.push({ path: `journal/${file}`, file, heading, title });
    }
  }
  return out;
}

/**
 * Markdown files under a bundle dir, recursively, as dir-relative posix paths,
 * newest name first. Matches how `list` walks the bundle, so counts agree.
 * @param {string} dir absolute
 * @returns {string[]}
 */
export function listMarkdownRecursive(dir) {
  /** @type {string[]} */
  const out = [];
  const walkDir = (abs, rel) => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walkDir(join(abs, e.name), next);
      else if (e.name.endsWith(".md")) out.push(next);
    }
  };
  walkDir(dir, "");
  return out.sort().reverse();
}

/**
 * Decided constraints, newest filename first. Titles only on the pulse.
 * @param {string} root
 */
export function listDecidedGuardrails(root) {
  const dir = join(root, "decisions");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of listMarkdownRecursive(dir)) {
    const concept = tryReadConcept(root, `decisions/${file}`);
    if (!concept) continue;
    const { data, trust } = concept;
    if (String(data.status || "") !== "decided") continue;
    out.push({
      path: `decisions/${file}`,
      file,
      title: String(data.title || basename(file, ".md")),
      status: "decided",
      timestamp: data.timestamp ? String(data.timestamp) : "",
      ...trustFields({
        staleAfter: data.stale_after,
        trust,
        timestamp: data.timestamp,
        verified: data.verified,
        type: "Decision",
        path: `decisions/${file}`,
      }),
    });
  }
  return out;
}

/**
 * Prioritize items that matter now for heartbeat: fresh (<30d) open items first (`verify`,
 * then `direction`/`concern`, then `thread`), then older open items (`verify` first), then
 * `later` items last. Preserves newest-first order within each tier.
 * @param {Array<{ kind?: string, status?: string, timestamp?: string }>} items
 * @param {number} [cap]
 * @param {Date} [now]
 */
export function capHeartbeatAttention(items, cap = ATTENTION_HEARTBEAT_CAP, now = new Date()) {
  const cutoffMs = now.getTime() - 30 * 86_400_000;
  const isAged = (a) => {
    if (!a.timestamp) return false;
    const ms = Date.parse(a.timestamp);
    return !Number.isNaN(ms) && ms < cutoffMs;
  };
  const tier = (a) => {
    if (a.status === "later") return a.kind === "verify" ? 5 : 6;
    const aged = isAged(a);
    if (!aged) {
      if (a.kind === "verify") return 0;
      if (a.kind === "direction" || a.kind === "concern") return 1;
      return 2;
    }
    return a.kind === "verify" ? 3 : 4;
  };
  return items
    .map((item, idx) => ({ item, idx, t: tier(item) }))
    .sort((a, b) => a.t - b.t || a.idx - b.idx)
    .slice(0, cap)
    .map((x) => x.item);
}

/**
 * Open or deferred decisions. Newest filename first (same cap order as attention).
 * @param {string} root
 */
export function listOpenDecisions(root) {
  const dir = join(root, "decisions");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of listMarkdownRecursive(dir)) {
    const data = tryReadConcept(root, `decisions/${file}`)?.data;
    if (!data) continue;
    const status = String(data.status || "open");
    if (status === "open" || status === "deferred") {
      out.push({
        path: `decisions/${file}`,
        file,
        title: String(data.title || basename(file, ".md")),
        status,
        description: data.description ? String(data.description) : "",
        timestamp: data.timestamp ? String(data.timestamp) : "",
      });
    }
  }
  return out;
}

/**
 * @param {string} root
 * @param {{ path?: string, title?: string }} opts
 * @returns {{ path: string, file: string, title: string, status: string, data: Record<string, string | string[]>, body: string } | null}
 */
export function findDecision(root, { path, title } = {}) {
  const dir = join(root, "decisions");
  if (!existsSync(dir)) return null;
  if (path) {
    const rel = String(path).replace(/\\/g, "/").replace(/^\/+/, "");
    const got = readBundleFile(root, rel);
    if (!got.ok) return null;
    if (!got.data.path.startsWith("decisions/") || !got.data.path.endsWith(".md")) return null;
    const d = got.data.data;
    return {
      path: got.data.path,
      file: basename(got.data.path),
      title: String(d.title || basename(got.data.path, ".md")),
      status: String(d.status || "open"),
      data: d,
      body: got.data.body,
    };
  }
  if (!title) return null;
  const matches = [];
  const files = readdirSync(dir).filter((f) => f.endsWith(".md"));
  primeBundleMeta(root, files.map((f) => `decisions/${f}`));
  for (const file of files) {
    const head = tryReadConcept(root, `decisions/${file}`)?.data;
    if (!head) continue;
    const t = String(head.title || basename(file, ".md"));
    if (t === title) {
      const parsed = parseFrontmatter(readFileSync(join(dir, file), "utf8"));
      matches.push({
        path: `decisions/${file}`,
        file,
        title: t,
        status: String(parsed.data.status || "open"),
        data: parsed.data,
        body: parsed.body,
      });
    }
  }
  matches.sort((a, b) => b.file.localeCompare(a.file));
  return matches[0] ?? null;
}

/**
 * One-line blurb for status JSON: frontmatter description, else first body paragraph.
 * @param {Record<string, string | string[]>} data
 * @param {string} body
 */
export function noteBlurb(data, body) {
  if (data.description) return String(data.description);
  const stripped = body.replace(/^#\s+.+$/m, "").trim();
  const para = stripped.split(/\n\s*\n/)[0] || stripped;
  return para.replace(/\s+/g, " ").trim().slice(0, 240);
}

/**
 * Active/draft notes in the bundle. Superseded and obsolete files stay on disk but are omitted.
 * Missing `status` (Balakit-era notes) counts as `active`.
 * @param {string} root
 */
export function listNotes(root) {
  const dir = join(root, "notes");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    const concept = tryReadConcept(root, `notes/${file}`);
    if (!concept) continue;
    const { data, blurb } = concept;
    const status = String(data.status || "active");
    if (status === "superseded" || status === "obsolete") continue;
    out.push({
      path: `notes/${file}`,
      file,
      title: String(data.title || basename(file, ".md")),
      status,
      description: blurb ?? "",
    });
  }
  return out;
}

/**
 * Open or later attention (residue). Newest filename first. Resolved files stay on disk.
 * @param {string} root
 */
export function listOpenAttention(root) {
  const dir = join(root, "attention");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of listMarkdownRecursive(dir)) {
    const concept = tryReadConcept(root, `attention/${file}`);
    if (!concept) continue;
    const { data, blurb } = concept;
    const status = String(data.status || "open");
    if (status !== "open" && status !== "later") continue;
    out.push({
      path: `attention/${file}`,
      file,
      title: String(data.title || basename(file, ".md")),
      status,
      kind: data.kind ? String(data.kind) : "",
      from: data.from ? String(data.from) : "",
      against: data.against ? String(data.against) : "",
      description: blurb ?? "",
      timestamp: data.timestamp ? String(data.timestamp) : "",
    });
  }
  return out;
}

/** Open attention older than this many days is "aging": a "still true?" review, not an alarm. */
export const AGING_DAYS = 7;

/**
 * Split open attention into what needs the person now, what is aging, standing directions
 * and what was parked on purpose.
 * @param {Array<{ path: string, status: string, kind: string, timestamp?: string }>} items
 * @param {Date} [now]
 * @returns {{ needYou: number, freshEyes: number, aging: number, directions: number, later: number }}
 */
export function splitAttention(items, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const ageDays = (item) => {
    const m = /^attention\/(\d{4})-(\d{2})-(\d{2})-/.exec(item.path || "");
    const day = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : item.timestamp ? new Date(item.timestamp) : null;
    if (!day || Number.isNaN(day.getTime())) return 0;
    return Math.round((today - new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()) / 86400000);
  };
  const out = { needYou: 0, freshEyes: 0, aging: 0, directions: 0, later: 0 };
  for (const item of items) {
    if (item.status === "later") out.later += 1;
    else if (item.kind === "direction") out.directions += 1;
    else if (ageDays(item) >= AGING_DAYS) out.aging += 1;
    else {
      out.needYou += 1;
      if (item.kind === "verify") out.freshEyes += 1;
    }
  }
  return out;
}

/**
 * @param {string} root
 * @param {{ path?: string, title?: string }} opts
 * @returns {{ path: string, file: string, title: string, status: string, kind: string, from: string, against: string, data: Record<string, string | string[]>, body: string } | null}
 */
export function findAttention(root, { path, title } = {}) {
  const dir = join(root, "attention");
  if (!existsSync(dir)) return null;
  if (path) {
    const rel = String(path).replace(/\\/g, "/").replace(/^\/+/, "");
    const got = readBundleFile(root, rel);
    if (!got.ok) return null;
    if (!got.data.path.startsWith("attention/") || !got.data.path.endsWith(".md")) return null;
    const d = got.data.data;
    return {
      path: got.data.path,
      file: basename(got.data.path),
      title: String(d.title || basename(got.data.path, ".md")),
      status: String(d.status || "open"),
      kind: d.kind ? String(d.kind) : "",
      from: d.from ? String(d.from) : "",
      against: d.against ? String(d.against) : "",
      data: d,
      body: got.data.body,
    };
  }
  if (!title) return null;
  const matches = [];
  const files = readdirSync(dir).filter((f) => f.endsWith(".md"));
  primeBundleMeta(root, files.map((f) => `attention/${f}`));
  for (const file of files) {
    const head = tryReadConcept(root, `attention/${file}`)?.data;
    if (!head) continue;
    const t = String(head.title || basename(file, ".md"));
    if (t === title) {
      const parsed = parseFrontmatter(readFileSync(join(dir, file), "utf8"));
      matches.push({
        path: `attention/${file}`,
        file,
        title: t,
        status: String(parsed.data.status || "open"),
        kind: parsed.data.kind ? String(parsed.data.kind) : "",
        from: parsed.data.from ? String(parsed.data.from) : "",
        against: parsed.data.against ? String(parsed.data.against) : "",
        data: parsed.data,
        body: parsed.body,
      });
    }
  }
  matches.sort((a, b) => b.file.localeCompare(a.file));
  return matches[0] ?? null;
}

const SCRUB_KEYS = ["title", "description", "body", "resume", "from", "against", "via"];

/**
 * @param {Record<string, string | undefined>} fields
 * @param {{ noRedact?: boolean, gitRoot?: string | null }} [opts]
 */
function scrubWriteFields(fields, opts = {}) {
  for (const key of ["title", "description", "resume", "from", "against", "via"]) {
    if (typeof fields[key] === "string" && /[\r\n]/.test(fields[key])) {
      throw Object.assign(new Error(`${key} cannot contain a newline`), { code: "usage" });
    }
  }
  /** @type {Array<{ field: string, kind: string }>} */
  const redacted = [];
  if (opts.noRedact) return { fields, redacted, redact: false };
  const envValues = loadEnvSecretValues(opts.gitRoot || null);
  /** @type {Record<string, string | undefined>} */
  const out = { ...fields };
  for (const key of SCRUB_KEYS) {
    if (typeof out[key] !== "string" || !out[key]) continue;
    const r = redactText(out[key], { envValues });
    out[key] = r.text;
    for (const kind of r.kinds) redacted.push({ field: key, kind });
  }
  return { fields: out, redacted };
}

const MAX_ANCHOR_PATHS = 50;


/**
 * @param {Record<string, string | string[] | undefined>} data
 * @param {{ head?: string, paths?: string[], explicit?: true } | null | undefined} anchor
 * @param {string[] | undefined} refs
 * @param {string[] | undefined} [dependsOn]
 */
function stampAnchor(data, anchor, refs, dependsOn) {
  if (anchor?.head) data.head = anchor.head;
  // An update from a clean tree, such as closing an item, must not forget what the record is about.
  if (anchor) {
    const known = anchor.explicit || !Array.isArray(data.paths) ? [] : data.paths;
    const paths = [...new Set([...known, ...(anchor.paths ?? [])])].slice(0, MAX_ANCHOR_PATHS);
    data.paths = paths.length ? paths : undefined;
  }
  if (refs?.length) data.refs = refs;
  if (dependsOn?.length) {
    const knownDeps = Array.isArray(data.depends_on) ? data.depends_on.map(String) : data.depends_on ? [String(data.depends_on)] : [];
    data.depends_on = [...new Set([...knownDeps, ...dependsOn])];
  }
  return data;
}

/**
 * @param {{ redacted: Array<{ field: string, kind: string }>, redact?: false, refHint?: string | null }} extra
 */
function writeEnvelope(extra) {
  return {
    ...(extra.redacted?.length ? { redacted: extra.redacted } : {}),
    ...(extra.redact === false ? { redact: false } : {}),
    ...(extra.refHint ? { refHint: extra.refHint } : {}),
  };
}

/** Letters that a file name from {@link slugify} leaves out. */
const LEFT_OUT = /(?!\p{Script=Latin})\p{L}/u;

/**
 * Writes a new record under a file name that comes from its title. Two titles can lead to the same
 * name: other scripts and symbols are left out of it, and a long title is cut. Then the name gets an
 * ending of its own, so only the same title again is refused. In other scripts it always gets one,
 * because the other title can be on another computer and meet this one at the next sync.
 * @param {string} root
 * @param {{ label: string, prefix: string, title: string, slug?: string, text: string }} o `prefix` is the path up to the slug.
 * @returns {string} bundle-relative path
 * @throws {{ code: string }} `exists` when the record is already there
 */
function createRecord(root, { label, prefix, title, slug, text }) {
  const name = slugify(title);
  const plain = `${prefix}${slug || name}`;
  // Another spelling with capitals is the same title typed again.
  const own = title.toLowerCase();
  const unclear = LEFT_OUT.test(title) || name === "untitled";
  mkdirSync(dirname(join(root, plain)), { recursive: true });
  return withFileLock(join(root, `${plain}.lock`), () => {
    const taken = (rel) => existsSync(join(root, rel));
    let rel = `${plain}.md`;
    const isSame = taken(rel) && String(parseFrontmatter(readFileSync(join(root, rel), "utf8")).data.title).toLowerCase() === own;
    if (!slug && !isSame && (unclear || taken(rel))) {
      rel = `${plain}-${createHash("sha256").update(own).digest("hex").slice(0, 8)}.md`;
    }
    if (taken(rel)) throw Object.assign(new Error(`${label} already exists: ${rel}`), { code: "exists" });
    writeAtomic(join(root, rel), text);
    return rel;
  });
}

/**
 * @param {string} root
 * @param {{ title: string, status?: string, kind: string, from?: string, against?: string, via?: string, description?: string, body?: string, slug?: string, tags?: string[], now?: Date, noRedact?: boolean, gitRoot?: string | null, anchor?: { head: string, paths: string[] } | null, refs?: string[], refHint?: string | null }} opts
 */
export function writeAttention(root, opts) {
  const scrub = scrubWriteFields(opts, opts);
  const { title, status = "open", kind, from, against, via, description = "", body = "", slug, tags, now = new Date() } = { ...opts, ...scrub.fields };
  ensureSkeleton(root);
  const day = localDate(now);
  const ts = now.toISOString();
  const text = String(body || "").trim();
  const markdown = text ? `# ${title}\n\n${text}\n` : `# ${title}\n`;
  const rel = createRecord(root, {
    label: "Attention",
    prefix: `attention/${day}-`,
    title,
    slug,
    text: stringifyFrontmatter(
      stampAnchor(
        {
          type: "Attention",
          title,
          description: description || title,
          tags: tagsToStore(tags) ?? [],
          timestamp: ts,
          status,
          kind,
          from: from || undefined,
          against: against || undefined,
          via: via || undefined,
          visibility: opts.visibility === "private" ? "private" : undefined,
          sync: opts.syncLocal ? "local" : undefined,
          redact: opts.noRedact ? false : undefined,
        },
        opts.anchor,
        opts.refs,
        opts.dependsOn,
      ),
      markdown,
    ),
  });
  return { path: rel, updated: false, ...writeEnvelope({ redacted: scrub.redacted, redact: opts.noRedact ? false : undefined, refHint: opts.refHint }) };
}

/**
 * @param {string} root
 * @param {string} rel
 * @param {{ title?: string, status?: string, kind?: string, from?: string, against?: string, via?: string, description?: string, body?: string, tags?: string[], now?: Date }} opts
 */
export function updateAttention(root, rel, opts) {
  const scrub = scrubWriteFields(opts, opts);
  const { title, status, kind, from, against, via, description, body, tags, now = new Date() } = { ...opts, ...scrub.fields };
  const got = readBundleFile(root, rel);
  if (!got.ok) {
    throw Object.assign(new Error(got.error.message), { code: got.error.code });
  }
  const data = { ...got.data.data };
  if (title) data.title = title;
  if (status) data.status = status;
  if (kind) data.kind = kind;
  if (from != null && from !== "") data.from = from;
  if (against != null && against !== "") data.against = against;
  if (via != null && via !== "") data.via = via;
  if (description) data.description = description;
  const nextTags = tagsToStore(tags);
  if (nextTags !== undefined) data.tags = nextTags;
  data.timestamp = now.toISOString();
  data.type = "Attention";
  if (opts.visibility === "private") data.visibility = "private";
  if (opts.noRedact) data.redact = false;
  stampAnchor(data, opts.anchor, opts.refs, opts.dependsOn);
  let nextBody = got.data.body;
  if (body != null && body !== "") {
    const heading = String(data.title || title || "Attention");
    nextBody = `# ${heading}\n\n${body.trim()}\n`;
  } else if (title) {
    nextBody = got.data.body.replace(/^#\s+.+$/m, `# ${title}`);
  }
  writeAtomic(got.data.abs, rewriteFrontmatter(readFileSync(got.data.abs, "utf8"), data, nextBody));
  return { path: rel, updated: true, ...writeEnvelope({ redacted: scrub.redacted, redact: opts.noRedact ? false : undefined, refHint: opts.refHint }) };
}

/**
 * @param {string} root
 * @param {{ title: string, body?: string, resume?: string, against?: string, via?: string, hop?: boolean, now?: Date }} opts
 */
function journalSection({ time, title, body, resume, against, via, hop, anchor, refs, branch, worktree }) {
  const lines = [`## ${time} — ${title}`];
  if (hop) lines.push("Hop: park");
  if (via) lines.push(`Via: ${via}`);
  if (branch) lines.push(`Branch: ${branch}`);
  if (worktree) lines.push(`Worktree: ${worktree}`);
  if (anchor?.head) lines.push(`Head: ${anchor.head}`);
  if (anchor?.paths?.length) lines.push(`Paths: ${anchor.paths.join(", ")}`);
  for (const ref of refs || []) lines.push(`Ref: ${ref}`);
  const prose = demoteJournalBody(body).trim();
  if (prose) lines.push(prose);
  if (against) lines.push("", `Against: ${against}`);
  lines.push(`Resume: ${resume}`);
  return `${lines.join("\n")}\n`;
}

export function appendJournal(root, opts) {
  const scrub = scrubWriteFields(
    {
      title: opts.title,
      body: opts.body || "",
      resume: opts.resume || "Continue. — open loops: none",
      against: opts.against,
      via: opts.via,
    },
    opts,
  );
  const title = scrub.fields.title;
  const body = scrub.fields.body || "";
  const resume = scrub.fields.resume || "Continue. — open loops: none";
  const against = scrub.fields.against;
  const via = scrub.fields.via;
  const sessionCtx =
    opts.branch !== undefined || opts.worktree !== undefined
      ? { branch: opts.branch ?? null, worktree: opts.worktree ?? null }
      : gitSessionContext(opts.gitRoot, { env: opts.env });
  const { hop = false, now = new Date() } = opts;
  ensureSkeleton(root);
  const day = localDate(now);
  const file = join(root, "journal", `${day}.md`);
  const lock = `${file}.lock`;
  return withFileLock(lock, () => {
    const ts = now.toISOString();
    const time = localTime(now);
    const section = journalSection({
      time,
      title,
      body,
      resume,
      against,
      via,
      hop,
      anchor: opts.anchor,
      refs: opts.refs,
      branch: sessionCtx.branch,
      worktree: sessionCtx.worktree,
    });
    if (!existsSync(file)) {
      writeAtomic(
        file,
        stringifyFrontmatter(
          {
            type: "Journal",
            title: `Journal — ${day}`,
            description: `Work log for ${day}.`,
            tags: ["journal"],
            timestamp: ts,
            status: "active",
          },
          `# ${day}\n\n${section}`,
        ),
      );
    } else {
      const cur = readFileSync(file, "utf8");
      const { body: existing } = parseFrontmatter(cur);
      writeAtomic(file, rewriteJournal(cur, `${existing.replace(/\s*$/, "")}\n\n${section}`, now));
    }
    return {
      path: `journal/${day}.md`,
      section,
      against: against ?? null,
      ...writeEnvelope({ redacted: scrub.redacted, redact: opts.noRedact ? false : undefined, refHint: opts.refHint }),
    };
  });
}

/**
 * Create a decision file. `body` is the why — required; never a scaffold of placeholders.
 * @param {string} root
 * @param {{ title: string, status?: string, description?: string, body?: string, via?: string, slug?: string, tags?: string[], staleAfter?: string | null, now?: Date }} opts
 * @throws {{ code: string }} `usage` when `body` is missing or whitespace, or tags are not a TagList.
 */
export function writeDecision(root, opts) {
  const scrub = scrubWriteFields(opts, opts);
  const { title, status = "open", description = "", body = "", via, slug, tags, now = new Date() } = { ...opts, ...scrub.fields };
  ensureSkeleton(root);
  const text = String(body || "").trim();
  if (!text) {
    throw Object.assign(new Error("mental decide create requires --body"), { code: "usage" });
  }
  const day = localDate(now);
  const ts = now.toISOString();
  const rel = createRecord(root, {
    label: "Decision",
    prefix: `decisions/${day}-`,
    title,
    slug,
    text: stringifyFrontmatter(
      stampAnchor(
        {
          type: "Decision",
          title,
          description: description || title,
          tags: tagsToStore(tags) ?? [],
          timestamp: ts,
          status,
          via: via || undefined,
          stale_after: opts.staleAfter ?? undefined,
          visibility: opts.visibility === "private" ? "private" : undefined,
          redact: opts.noRedact ? false : undefined,
        },
        opts.anchor,
        opts.refs,
        opts.dependsOn,
      ),
      `# ${title}\n\n${text}\n`,
    ),
  });
  return { path: rel, updated: false, ...writeEnvelope({ redacted: scrub.redacted, redact: opts.noRedact ? false : undefined, refHint: opts.refHint }) };
}

/**
 * @param {string} root
 * @param {string} rel
 * @param {{ title?: string, status?: string, description?: string, body?: string, via?: string, tags?: string[], staleAfter?: string | null, now?: Date }} opts
 */
export function updateDecision(root, rel, opts) {
  const scrub = scrubWriteFields(opts, opts);
  const { title, status, description, body, via, tags, now = new Date() } = { ...opts, ...scrub.fields };
  const got = readBundleFile(root, rel);
  if (!got.ok) {
    throw Object.assign(new Error(got.error.message), { code: got.error.code });
  }
  const data = { ...got.data.data };
  if (title) data.title = title;
  if (status) data.status = status;
  if (description) data.description = description;
  if (via != null && via !== "") data.via = via;
  const nextTags = tagsToStore(tags);
  if (nextTags !== undefined) data.tags = nextTags;
  data.timestamp = now.toISOString();
  data.type = "Decision";
  // Undefined keeps the date the record has, null takes it away.
  if (opts.staleAfter !== undefined) data.stale_after = opts.staleAfter ?? undefined;
  if (opts.visibility === "private") data.visibility = "private";
  if (opts.noRedact) data.redact = false;
  stampAnchor(data, opts.anchor, opts.refs, opts.dependsOn);
  let nextBody = got.data.body;
  if (body != null && body !== "") {
    const heading = String(data.title || title || "Decision");
    nextBody = `# ${heading}\n\n${body.trim()}\n`;
  } else if (title) {
    nextBody = got.data.body.replace(/^#\s+.+$/m, `# ${title}`);
  }
  if (title || body) Object.assign(data, editedFields(data, nextBody, now));
  writeAtomic(got.data.abs, rewriteFrontmatter(readFileSync(got.data.abs, "utf8"), data, nextBody));
  return { path: rel, updated: true, ...writeEnvelope({ redacted: scrub.redacted, redact: opts.noRedact ? false : undefined, refHint: opts.refHint }) };
}

/**
 * @param {string} root
 * @param {{ title: string, status?: string, description?: string, body?: string, slug?: string, tags?: string[], staleAfter?: string | null, now?: Date }} opts
 */
export function writeNote(root, opts) {
  const scrub = scrubWriteFields(opts, opts);
  const { title, status = "active", description = "", body = "", via, slug, tags, now = new Date() } = { ...opts, ...scrub.fields };
  ensureSkeleton(root);
  const ts = now.toISOString();
  const rel = createRecord(root, {
    label: "Note",
    prefix: "notes/",
    title,
    slug,
    text: stringifyFrontmatter(
      stampAnchor(
        {
          type: "Note",
          title,
          description: description || title,
          tags: tagsToStore(tags) ?? [],
          timestamp: ts,
          status,
          via: via || undefined,
          stale_after: opts.staleAfter ?? undefined,
          visibility: opts.visibility === "private" ? "private" : undefined,
          redact: opts.noRedact ? false : undefined,
        },
        opts.anchor,
        opts.refs,
        opts.dependsOn,
      ),
      `# ${title}\n\n${String(body || "").trim() || "<durable, non-obvious, repository-specific fact>"}\n`,
    ),
  });
  return { path: rel, ...writeEnvelope({ redacted: scrub.redacted, redact: opts.noRedact ? false : undefined, refHint: opts.refHint }) };
}

export function bundleName(root, fallback = "project") {
  if (existsSync(join(root, "index.md"))) {
    const { data } = readConcept(root, "index.md");
    if (data.title) return String(data.title).replace(/\s+—\s+\.mental index$/i, "");
  }
  return basename(root) === ".mental" ? basename(dirname(root)) : fallback;
}

/**
 * Read one OKF file relative to the bundle root. Rejects `..` and absolute paths.
 *
 * @param {string} root
 * @param {string} relPath
 * @returns {{ ok: true, data: { path: string, abs: string, text: string, data: Record<string, string | string[]>, body: string } } | { ok: false, error: { code: string, message: string } }}
 */
export function readBundleFile(root, relPath) {
  const raw = String(relPath || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .trim();
  const hash = raw.indexOf("#");
  const rel = hash >= 0 ? raw.slice(0, hash) : raw;
  const fragment = hash >= 0 ? raw.slice(hash + 1) : "";
  if (!rel || rel.includes("\0") || rel.split("/").some((p) => p === ".." || p === "")) {
    return { ok: false, error: { code: "path", message: "path must be a relative file inside the bundle" } };
  }
  const abs = resolvePath(root, rel);
  const rootAbs = resolvePath(root);
  const relToRoot = relative(rootAbs, abs);
  if (!relToRoot || relToRoot.startsWith("..") || relToRoot.startsWith(`..${sep}`)) {
    return { ok: false, error: { code: "path", message: "path escapes the bundle root" } };
  }
  if (!statSync(abs, { throwIfNoEntry: false })?.isFile()) {
    return { ok: false, error: { code: "not-found", message: `no such file: ${rel}` } };
  }
  let text;
  try {
    text = readFileSync(abs, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: { code: "read", message } };
  }
  const parsed = parseFrontmatter(text);
  let body = parsed.body;
  let pathOut = rel;
  if (fragment) {
    const hops = journalHops(parsed.body);
    const hop = hops.find((h) => h.fragment === fragment);
    if (!hop) {
      return { ok: false, error: { code: "not-found", message: `no such section: ${raw}` } };
    }
    body = `## ${hop.heading}\n${hop.body}`;
    pathOut = raw;
  }
  return { ok: true, data: { path: pathOut, abs, text, data: parsed.data, body } };
}

/**
 * Copy OKF files from one bundle root to another. Skips disposable `status/`, and the hours: a second
 * project with the same hours would count them twice.
 * @param {string} src
 * @param {string} dest
 * @param {{ skip?: Set<string> }} [opts]
 * @returns {string[]} copied top-level names
 */
export function copyOkfTree(src, dest, { skip = new Set(["status"]) } = {}) {
  mkdirSync(dest, { recursive: true });
  if (!existsSync(src)) return [];
  /** @type {string[]} */
  const copied = [];
  for (const name of readdirSync(src)) {
    if (skip.has(name) || name === ".mental-local" || isTimeSidecarName(name)) continue;
    cpSync(join(src, name), join(dest, name), { recursive: true, force: true });
    copied.push(name);
  }
  return copied;
}

/** Dirs packed by backup/restore. Never `status/` or hours. */
export const OKF_PACK_DIRS = ["journal", "decisions", "attention", "notes"];

/**
 * Map of posix-relative OKF paths → absolute files under a bundle root.
 * @param {string} root
 * @param {{ strict?: boolean }} [opts] strict: throw when a folder cannot be read, instead of leaving it out
 * @returns {Map<string, string>}
 */
export function listPackedOkfFiles(root, { strict = false } = {}) {
  /** @type {Map<string, string>} */
  const out = new Map();
  if (!root) return out;
  for (const dir of OKF_PACK_DIRS) {
    walkPacked(join(root, dir), dir, out, strict);
  }
  return out;
}

/** Folder that holds sync conflict copies. Never indexed, never synced, never shared. */
const CONFLICTS_DIR_NAME = "conflicts";

/**
 * Conflict copies under a bundle root, as posix-relative `conflicts/...` paths.
 * Kept apart from `listPackedOkfFiles` so merges, replaces and share packs never see them.
 * A copy can hold the only surviving version of an edit, so backup packs it.
 * @param {string} root
 * @param {{ strict?: boolean }} [opts] strict: throw when a folder cannot be read, instead of leaving it out
 * @returns {Map<string, string>}
 */
export function listConflictCopies(root, { strict = false } = {}) {
  /** @type {Map<string, string>} */
  const out = new Map();
  if (root) walkPacked(join(root, CONFLICTS_DIR_NAME), CONFLICTS_DIR_NAME, out, strict);
  return out;
}

/**
 * Puts backed-up conflict copies back under `conflicts/`, never into a record folder.
 * A copy that is already there with the same bytes is skipped. A different file at the same
 * path is never overwritten: the pack copy lands beside it with a `-restored` suffix.
 * @param {string} destRoot
 * @param {Map<string, string>} packFiles rel → abs in the archive
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {number} Files written, or that would be written.
 */
export function restoreConflictCopies(destRoot, packFiles, { dryRun = false } = {}) {
  let wrote = 0;
  for (const [rel, packAbs] of packFiles) {
    if (!rel.startsWith(`${CONFLICTS_DIR_NAME}/`)) continue;
    let target = join(destRoot, ...rel.split("/"));
    const bytes = readFileSync(packAbs);
    let n = 0;
    while (existsSync(target)) {
      if (readFileSync(target).equals(bytes)) {
        target = "";
        break;
      }
      n += 1;
      const stem = rel.replace(/\.md$/, "");
      target = join(destRoot, ...`${stem}-restored${n > 1 ? `-${n}` : ""}${rel.endsWith(".md") ? ".md" : ""}`.split("/"));
    }
    if (!target) continue;
    if (!dryRun) copyPackedFile(packAbs, target);
    wrote += 1;
  }
  return wrote;
}

/**
 * @param {string} abs
 * @param {string} rel
 * @param {Map<string, string>} out
 * @param {boolean} strict
 */
function walkPacked(abs, rel, out, strict) {
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch (err) {
    // `existsSync` also says no for a folder that nobody may open, so only this code means that there is none.
    if (strict && /** @type {any} */ (err)?.code !== "ENOENT") throw err;
    return;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".")) continue;
    if (isTimeSidecarName(ent.name)) continue;
    const nextAbs = join(abs, ent.name);
    const nextRel = `${rel}/${ent.name}`;
    if (ent.isDirectory()) walkPacked(nextAbs, nextRel, out, strict);
    else if (ent.isFile()) out.set(nextRel, nextAbs);
  }
}

/**
 * Merge pack OKF into dest without last-write-wins on journals.
 * @param {string} destRoot
 * @param {Map<string, string>} packFiles rel → abs in the archive
 * @param {{ dryRun?: boolean, viaImport?: string, keepExisting?: boolean }} [opts] dryRun reports the same result
 *   without writing anything; keepExisting also keeps a file that is older than the one in the archive
 * @returns {{ wrote: string[], kept: string[], journalMerged: string[], differs: string[] }} `differs` names the kept
 *   and the replaced files that did not say the same as the archive
 */
export function mergeOkfTree(destRoot, packFiles, { dryRun = false, viaImport = "", keepExisting = false } = {}) {
  if (!dryRun) mkdirSync(destRoot, { recursive: true });
  const destFiles = listPackedOkfFiles(destRoot);
  /** @type {string[]} */
  const wrote = [];
  /** @type {string[]} */
  const kept = [];
  /** @type {string[]} */
  const journalMerged = [];
  /** @type {string[]} */
  const differs = [];
  const rels = new Set([...destFiles.keys(), ...packFiles.keys()]);
  for (const rel of rels) {
    const destAbs = destFiles.get(rel);
    const packAbs = packFiles.get(rel);
    if (!packAbs) {
      kept.push(rel);
      continue;
    }
    if (!destAbs) {
      if (!dryRun) copyPackedFile(packAbs, join(destRoot, ...rel.split("/")));
      wrote.push(rel);
      continue;
    }
    if (rel.startsWith("journal/") && rel.endsWith(".md")) {
      const r = mergeJournalFile(destAbs, packAbs, { dryRun, viaImport });
      if (r.refused) differs.push(rel);
      if (r.changed) journalMerged.push(rel);
      else kept.push(rel);
      continue;
    }
    if (!readFileSync(destAbs).equals(readFileSync(packAbs))) differs.push(rel);
    if (!keepExisting && packConceptNewer(destAbs, packAbs)) {
      if (!dryRun) copyPackedFile(packAbs, destAbs);
      wrote.push(rel);
    } else {
      kept.push(rel);
    }
  }
  return { wrote, kept, journalMerged, differs };
}

/**
 * Replace dest OKF (four dirs only) with pack files. Leaves hours/status/index.
 * @param {string} destRoot
 * @param {Map<string, string>} packFiles
 */
export function replaceOkfTree(destRoot, packFiles, { dryRun = false } = {}) {
  if (!dryRun) mkdirSync(destRoot, { recursive: true });
  const destFiles = listPackedOkfFiles(destRoot);
  const removed = [];
  for (const [rel, abs] of destFiles) {
    if (!packFiles.has(rel)) {
      removed.push(rel);
      if (dryRun) continue;
      try {
        rmSync(abs);
      } catch {
        // dest-only file already gone
      }
    }
  }
  for (const [rel, packAbs] of packFiles) {
    if (!dryRun) copyPackedFile(packAbs, join(destRoot, ...rel.split("/")));
  }
  return { removed, wrote: [...packFiles.keys()] };
}

/**
 * @param {string} destAbs
 * @param {string} packAbs
 */
function packConceptNewer(destAbs, packAbs) {
  const destText = readFileSync(destAbs, "utf8");
  const packText = readFileSync(packAbs, "utf8");
  const destMs = conceptTimeFromText(destAbs, destText);
  const packMs = conceptTimeFromText(packAbs, packText);
  return packMs > destMs;
}

/**
 * @param {string} abs
 * @param {string} text
 */
function conceptTimeFromText(abs, text) {
  const { data } = parseFrontmatter(text);
  const raw = data?.timestamp;
  if (raw) {
    const t = Date.parse(String(raw));
    if (!Number.isNaN(t)) return t;
  }
  try {
    return statSync(abs).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Union journal hops. Same heading + different body keeps dest and appends
 * the pack hop as `## HH:MM — Title (from backup)`.
 * @param {string} destAbs
 * @param {string} packAbs
 * @returns {{ changed: boolean, refused?: boolean }} `refused`: the two files cannot be merged as text
 */
export function mergeJournalFile(destAbs, packAbs, opts = {}) {
  // The lock of `appendJournal`, so an entry that another session writes now is not lost.
  return opts.dryRun ? mergeJournalDay(destAbs, packAbs, opts) : withFileLock(`${destAbs}.lock`, () => mergeJournalDay(destAbs, packAbs, opts));
}

/** @type {typeof mergeJournalFile} */
function mergeJournalDay(destAbs, packAbs, { dryRun = false, viaImport = "" } = {}) {
  const [destBytes, packBytes] = [destAbs, packAbs].map((f) => readFileSync(f));
  // A byte that is not UTF-8 would come back as another one.
  if (!isUtf8(destBytes) || !isUtf8(packBytes)) return { changed: false, refused: !destBytes.equals(packBytes) };
  const destRaw = destBytes.toString("utf8");
  const packRaw = packBytes.toString("utf8");
  const dest = parseFrontmatter(destRaw);
  const pack = parseFrontmatter(packRaw);
  const destHops = journalHops(dest.body);
  const packHops = journalHops(pack.body);
  const destExact = new Set(destHops.map((h) => hopIdentity(h)));
  /** @type {typeof destHops} */
  const extra = [];
  for (const hop of packHops) {
    if (destExact.has(hopIdentity(hop))) continue;
    const clash = destHops.some((d) => d.heading === hop.heading && normHopBody(stripImportVia(d.body)) !== normHopBody(stripImportVia(hop.body)));
    if (clash) {
      const renamed = {
        ...hop,
        heading: backupHopHeading(hop.heading),
        body: tagImportHop(hop.body, viaImport),
      };
      if (destExact.has(hopIdentity(renamed))) continue;
      if (extra.some((e) => hopIdentity(e) === hopIdentity(renamed))) continue;
      extra.push(renamed);
      continue;
    }
    extra.push({ ...hop, body: tagImportHop(hop.body, viaImport) });
  }
  const known = new Set(dest.body.split(/\r?\n/).map((l) => l.trim()));
  const loose = looseText(pack.body)
    .filter((text) => !text.split(/\r?\n/).every((l) => !l.trim() || known.has(l.trim())))
    .map((text) => (known.has(text.split(/\r?\n/, 1)[0].trim()) ? text.replace(/^# .*\r?\n/, "") : text).trim());
  // The mark holds for the whole day, so a private backup makes the day private. A backup never makes a day more visible.
  const hide = journalAsks(packRaw) === "private" && journalAsks(destRaw) !== "private";
  const facts = FRONTMATTER.test(destRaw) ? Object.entries(pack.data).filter(([k]) => k !== "visibility" && !(k in dest.data)) : [];
  if (extra.length === 0 && loose.length === 0 && facts.length === 0 && !hide) return { changed: false };
  if (dryRun) return { changed: true };
  const extraBlocks = extra.map((h) => `## ${h.heading}\n${h.body.replace(/\s+$/, "")}`).join("\n\n");
  // The day stays as it is and only grows, so text that is not a well-formed entry is not lost.
  const at = dest.body.search(/^## /m);
  const [top, entries] = at < 0 ? [dest.body, ""] : [dest.body.slice(0, at), dest.body.slice(at)];
  const grows = extra.length > 0 || loose.length > 0;
  const nextBody = grows ? [top.trim(), ...loose, entries.trim(), extraBlocks].filter(Boolean).join("\n\n") + "\n" : dest.body;
  let next = grows ? rewriteJournal(destRaw, nextBody, new Date()) : destRaw;
  if (hide || facts.length) next = rewriteFrontmatter(next, { ...parseFrontmatter(next).data, ...Object.fromEntries(facts), ...(hide ? { visibility: "private" } : {}) }, nextBody);
  writeAtomic(destAbs, next);
  return { changed: true };
}

/** The text of a journal day that belongs to no entry: what is above the first one, or below an empty heading. @param {string} body */
function looseText(body) {
  const [top, ...parts] = String(body || "").split(/^## /m);
  const above = /^\d{1,2}:\d{2}\b/.test(top.split(/\r?\n/, 1)[0].trim()) ? "" : top;
  return [above, ...parts.filter((p) => !p.split(/\r?\n/, 1)[0].trim())].map((t) => t.trim()).filter(Boolean);
}

/**
 * @param {{ heading: string, body: string }} hop
 */
function stripImportVia(body) {
  return String(body || "").replace(/^Via: import .+\n?/gm, "");
}

/**
 * Identity of a journal hop: heading plus normalized body, ignoring `Via: import` lines.
 * @param {{ heading: string, body: string }} hop
 */
export function hopIdentity(hop) {
  return `${hop.heading}\n${normHopBody(stripImportVia(hop.body))}`;
}

/**
 * @param {string} body
 * @param {string} viaImport
 */
function tagImportHop(body, viaImport) {
  if (!viaImport) return body;
  const line = `Via: import ${viaImport}`;
  if (new RegExp(`^Via: import ${viaImport.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m").test(body)) return body;
  return `${line}\n${String(body || "").replace(/^\n/, "")}`;
}

/** @param {string} body */
function normHopBody(body) {
  return String(body || "").replace(/\s+$/g, "").trim();
}

/** @param {string} heading */
function backupHopHeading(heading) {
  if (/\s+\(from backup\)$/.test(heading)) return heading;
  return `${heading} (from backup)`;
}

/**
 * @param {string} src
 * @param {string} dest
 */
function copyPackedFile(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  // The time of the file decides which version is newer when a record has no timestamp.
  cpSync(src, dest, { preserveTimestamps: true });
}
