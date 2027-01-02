/**
 * How far a record can be relied on: whether a person confirmed its text (`verified`), and whether its
 * own end date has passed (`stale_after`). Both are fields of the Open Knowledge Format, so other tools
 * read them too. `verified_hash` is Mental's own: a hash of the confirmed text, so any later edit
 * shows, also one made in an editor.
 */
import { createHash } from "node:crypto";
import { localDate } from "./okf.mjs";
import { VERSION } from "./pkg.mjs";

/** @typedef {"confirmed" | "changed"} Trust `changed`: the text was edited after a person confirmed it. */

/** The `## Related` list only holds links, so a new link does not change what a person confirmed. */
const RELATED = /^## Related[ \t]*\r?\n[\s\S]*?(?=^## |(?![\s\S]))/gm;

/**
 * Short hash of what a record says: its title and text, without the list of related records.
 * @param {string} title
 * @param {string} body
 * @returns {string}
 */
export function claimHash(title, body) {
  const text = body.replace(RELATED, "").replace(/\s+/g, " ").trim();
  return createHash("sha256").update(`${title.trim()}\n${text}`).digest("hex").slice(0, 16);
}

/**
 * @param {Record<string, string | string[]>} data Frontmatter of the record.
 * @param {string} body
 * @returns {Trust | null} null when no person ever confirmed it
 */
export function trustOf(data, body) {
  if (!data.verified_hash) return null;
  return String(data.verified_hash) === claimHash(String(data.title ?? ""), body) ? "confirmed" : "changed";
}

/** Who did something and when, as OKF writes it in `verified` and `generated`. @param {string} by @param {Date} at */
const event = (by, at) => `{ by: "${by}", at: "${at.toISOString()}" }`;

/**
 * Frontmatter that records a person's check of this text.
 * @param {string} name Plain name, or "" when nobody gave one.
 * @param {string} title
 * @param {string} body
 * @param {Date} [now]
 */
export function confirmedFields(name, title, body, now = new Date()) {
  // An OKF actor id has no spaces, and `by` is required.
  return { verified: event(`human:${name.replace(/\s+/g, "-") || "unnamed"}`, now), verified_hash: claimHash(title, body) };
}

/**
 * The `generated` field for a record whose confirmed text Mental just changed. Without it, another OKF
 * tool would read the earlier confirmation as one of the new text.
 * @param {Record<string, string | string[]>} data Frontmatter after the change.
 * @param {string} body
 * @param {Date} now
 * @returns {{ generated?: string }}
 */
export function editedFields(data, body, now) {
  return trustOf(data, body) === "changed" ? { generated: event(`mental/${VERSION}`, now) } : {};
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** @param {string} day @param {number} n */
function addDays(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The start of a local day with its offset, so the instant is exact and the day stays readable on a
 * computer in another time zone.
 * @param {string} day `YYYY-MM-DD`
 */
function startOfDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  const minutes = -new Date(y, m - 1, d).getTimezoneOffset();
  const two = (n) => String(Math.floor(n)).padStart(2, "0");
  return `${day}T00:00:00${minutes < 0 ? "-" : "+"}${two(Math.abs(minutes) / 60)}:${two(Math.abs(minutes) % 60)}`;
}

/**
 * What `stale_after` says: the last day the record holds, and whether that is over. A value that is no
 * date counts as over, because nothing shows that the record is still fresh.
 * @param {unknown} staleAfter A date-time, or a day (its start in UTC).
 * @param {Date} [now]
 * @returns {{ until: string, expired: boolean } | null} null when the record has no end
 */
export function endOf(staleAfter, now = new Date()) {
  const text = staleAfter == null ? "" : String(staleAfter).trim();
  // `null` and `~` are how YAML writes "no value".
  if (!text || /^(?:null|~)$/i.test(text)) return null;
  const parts = text.toUpperCase().match(INSTANT);
  const at = DAY.test(text) || parts ? Date.parse(text.toUpperCase()) : NaN;
  if (Number.isNaN(at)) return { until: text, expired: true };
  const day = parts ? parts[1] : text;
  return { until: parts && parts[2] !== "00:00:00" ? day : addDays(day, -1), expired: now.getTime() >= at };
}

/**
 * The `--until` flag as a `stale_after` value: a day from today on, or `none` to take the date away.
 * @param {unknown} raw
 * @param {Date} [now]
 * @returns {{ ok: true, staleAfter: string | null | undefined } | { ok: false, message: string }} undefined when the flag is absent
 */
export function parseUntil(raw, now = new Date()) {
  if (raw == null) return { ok: true, staleAfter: undefined };
  const text = String(raw).trim();
  if (text === "none") return { ok: true, staleAfter: null };
  const day = new Date(`${text}T12:00:00Z`);
  if (!DAY.test(text) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) {
    return { ok: false, message: "--until must be a day like 2027-06-30, or none" };
  }
  if (text < localDate(now)) return { ok: false, message: `--until ${text} is already over; use \`mental obsolete\` for a record that no longer applies` };
  // The day after is stored, and OKF has no date-time past the year 9999.
  if (text === "9999-12-31") return { ok: false, message: "--until 9999-12-31 is too far away; use `--until none` for a record without an end" };
  return { ok: true, staleAfter: startOfDay(addDays(text, 1)) };
}

/**
 * Extract the latest verification date (`YYYY-MM-DD`) from OKF `verified` frontmatter.
 * @param {unknown} verified
 * @returns {string | null}
 */
export function verifiedDateOf(verified) {
  if (verified == null) return null;
  const text = Array.isArray(verified) ? verified.map(String).join("\n") : String(verified);
  const dates = [...text.matchAll(/\b(\d{4}-\d{2}-\d{2})(?:T|\b)/g)].map((m) => m[1]);
  if (!dates.length) return null;
  dates.sort();
  return dates[dates.length - 1];
}

/**
 * Extract the latest verification instant (epoch ms) from OKF `verified` frontmatter.
 * @param {unknown} verified
 * @returns {number | null}
 */
export function verifiedTimeMs(verified) {
  if (verified == null) return null;
  const text = Array.isArray(verified) ? verified.map(String).join("\n") : String(verified);
  let best = null;
  for (const m of text.matchAll(/\b(\d{4}-\d{2}-\d{2}(?:T[0-9:.+-]+Z?)?)\b/g)) {
    const t = Date.parse(m[1]);
    if (!Number.isNaN(t) && (best === null || t > best)) best = t;
  }
  return best;
}

/**
 * Whole days elapsed since a record's timestamp (or mtime fallback).
 * @param {{ timestamp?: unknown, mtime?: number }} c
 * @param {Date} [now]
 * @returns {number | null}
 */
export function ageDaysOf({ timestamp, mtime } = {}, now = new Date()) {
  let ms = NaN;
  if (timestamp) ms = Date.parse(String(timestamp));
  if (Number.isNaN(ms) && typeof mtime === "number" && Number.isFinite(mtime) && mtime > 0) ms = mtime;
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor((now.getTime() - ms) / 86_400_000));
}

/**
 * Whether a record type or path supports `mental confirm` verification tracking.
 * @param {{ type?: unknown, path?: unknown }} c
 */
function isConfirmable({ type, path }) {
  if (type === "Decision" || type === "Note") return true;
  return typeof path === "string" && /^(decisions|notes)\//.test(path);
}

/**
 * The trust, age, and last-checked fields a result row carries.
 * @param {{ staleAfter?: unknown, trust?: string | null, timestamp?: unknown, mtime?: number, verified?: unknown, type?: unknown, path?: unknown, now?: Date }} c
 * @returns {{ until?: string, expired?: true, trust?: Trust, ageDays?: number, lastChecked?: string }}
 */
export function trustFields({ staleAfter, trust, timestamp, mtime, verified, type, path, now = new Date() }) {
  const end = endOf(staleAfter, now);
  const ageDays = ageDaysOf({ timestamp, mtime }, now);
  const checkedDate = verifiedDateOf(verified);
  const lastChecked = checkedDate ?? (isConfirmable({ type, path }) ? "never" : undefined);
  return {
    ...(end ? { until: end.until } : {}),
    ...(end?.expired ? { expired: /** @type {const} */ (true) } : {}),
    ...(trust ? { trust: /** @type {Trust} */ (trust) } : {}),
    ...(ageDays !== null ? { ageDays } : {}),
    ...(lastChecked !== undefined ? { lastChecked } : {}),
  };
}

/**
 * Words for people, such as ` - past its date (2027-01-31)`. Empty when there is nothing to say.
 * @param {{ until?: string, expired?: boolean, trust?: string | null, possibleSupersession?: { by?: string } | null, evidenceWarnings?: Array<{ kind: string }> | null, ageDays?: number, lastChecked?: string }} row
 */
export function trustLabel(row) {
  const parts = [];
  if (row.expired) parts.push(`past its date (${row.until})`);
  if (row.trust === "confirmed") parts.push("confirmed by a person");
  if (row.trust === "changed") parts.push("edited since a person confirmed it");
  if (row.possibleSupersession?.by) parts.push(`possibly superseded by ${row.possibleSupersession.by}`);
  if (Array.isArray(row.evidenceWarnings) && row.evidenceWarnings.length) {
    parts.push(`evidence: ${row.evidenceWarnings.map((w) => w.kind).join(", ")}`);
  }
  if (typeof row.ageDays === "number" && row.ageDays >= 30 && row.lastChecked === "never") {
    parts.push(`${row.ageDays}d old, never confirmed`);
  }
  return parts.length ? ` - ${parts.join(", ")}` : "";
}

/** Strong phrases indicating that a record replaces or retires an earlier decision or note. */
export const STRONG_SUPERSEDE_PHRASE =
  /\b(?:replaces?|replacing|replaced\s+by|supersedes?|superseding|overrules?|overruling|deprecates?|deprecating|no\s+longer\s+(?:use|uses|using|rely|relies|relying|run|runs|send|sends|keep|keeps|store|stores|write|writes)|migrated?\s+(?:away\s+)?from|switched?\s+(?:away\s+)?from|dropped?\b.{0,40}\bin\s+favor\s+of)\b/i;

/** Broad supersession cue including softer phrasing like `instead of`. */
export const SUPERSEDE_PHRASE =
  /\b(?:replaces?|replacing|replaced\s+by|supersedes?|superseding|overrules?|overruling|deprecates?|deprecating|instead\s+of|no\s+longer\s+(?:use|uses|using|rely|relies|relying|run|runs|send|sends|keep|keeps|store|stores|write|writes)|migrated?\s+(?:away\s+)?from|switched?\s+(?:away\s+)?from|dropped?\b.{0,40}\bin\s+favor\s+of)\b/i;

const CITED_MARKABLE = /\b((?:decisions|notes)\/[A-Za-z0-9._-]+\.md)\b/g;

/**
 * Extract short clauses from a record that express supersession, plus any explicitly cited record paths.
 * Returns null when the record contains no supersession phrasing.
 * @param {string} title
 * @param {string} body
 * @returns {{ clauses: string[], cited: string[] } | null}
 */
export function extractSupersedeClauses(title, body) {
  const cleanTitle = String(title || "").trim();
  const cleanBody = String(body || "")
    .replace(RELATED, "")
    .replace(/^#\s+.+$/m, "")
    .trim();
  /** @type {string[]} */
  const clauses = [];
  if (SUPERSEDE_PHRASE.test(cleanTitle)) clauses.push(cleanTitle.slice(0, 240));
  for (const part of cleanBody.split(/(?<=[.!?])\s+|\r?\n+/)) {
    const s = part.trim();
    if (!s || !SUPERSEDE_PHRASE.test(s)) continue;
    clauses.push(s.slice(0, 280));
    if (clauses.length >= 4) break;
  }
  if (!clauses.length) return null;
  const cited = [...new Set([...`${cleanTitle}\n${cleanBody}`.matchAll(CITED_MARKABLE)].map((m) => m[1]))];
  return { clauses, cited };
}

const CLAIM_STOP_VALUES = new Set([
  "a", "an", "and", "as", "at", "be", "by", "for", "from", "if", "in", "into", "is", "it",
  "no", "not", "of", "on", "or", "per", "so", "that", "the", "this", "to", "use", "using",
  "when", "which", "with",
]);

/**
 * Extract explicit literal setting or constant claims (such as `MAX_RETRIES = 3` or `DEFAULT_PAGE_SIZE = 25`)
 * from a record's title and body so evidence checks can detect drift against live files.
 * @param {string} title
 * @param {string} body
 * @returns {Array<{ symbol: string, value: string }> | null}
 */
export function extractClaimValues(title, body) {
  const text = `${String(title || "")}\n${String(body || "").replace(RELATED, "")}`;
  /** @type {Map<string, { symbol: string, value: string, explicit: boolean }>} */
  const found = new Map();
  const add = (symbol, rawValue, explicit) => {
    const value = String(rawValue || "").replace(/[.,;]+$/, "");
    if (!symbol || !value) return;
    if (CLAIM_STOP_VALUES.has(value.toLowerCase())) return;
    const prev = found.get(symbol);
    if (!prev || (explicit && !prev.explicit)) {
      found.set(symbol, { symbol, value, explicit });
    }
  };
  // ALL_CAPS constants with underscore (e.g. MAX_RETRIES = 3, DEFAULT_PAGE_SIZE at 25, SOAP_TIMEOUT: 45000)
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b\s*(=|:(?!\/\/)|\bat\b|\bto\b|\bis\b|\bof\b)\s*(['"`]?)([A-Za-z0-9._-]+)\3/g)) {
    const op = m[2];
    add(m[1], m[4], op === "=" || op === ":");
  }
  // Explicit backticked or snake_case key = literal assignments (e.g. `maxRetries` = 3, page_size = 25)
  for (const m of text.matchAll(/`([a-z][A-Za-z0-9_]{2,})`\s*(?:=|:)\s*`?(['"]?)([A-Za-z0-9._-]+)\2`?/g)) {
    add(m[1], m[3], true);
  }
  for (const m of text.matchAll(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*=\s*(['"`]?)([A-Za-z0-9._-]+)\2/g)) {
    add(m[1], m[3], true);
  }
  if (!found.size) return null;
  return [...found.values()].slice(0, 12).map(({ symbol, value }) => ({ symbol, value }));
}

const TRIAGE_CLEANUP_VERB_RE = /\b(?:remove|delete|drop|retire|clean\s*up|cleanup|deprecate|eliminate|rip\s+out|decommission|purge)\b/i;
const TRIAGE_CREATE_VERB_RE = /\b(?:add|create|write|implement|introduce|scaffold|build)\b/i;
const TRIAGE_FOLLOWUP_RE =
  /\b(?:follow[\s-]?up|after\s+(?:pr|pull\s+request|#\d+|merge|merged|landing|shipping)|next\s+(?:sprint|phase|milestone|release|quarter|iteration)|for\s+later|deferred\s+from\s+(?:pr|#\d+))\b/i;
const TRIAGE_MERGED_PR_FOLLOWUP_RE =
  /\b(?:pr|pull\s+request)\s*#?\d+\s+(?:merged|closed|landed)\b[^.\n]{0,120}\b(?:follow|next|later|add|build|track|monitor|remaining|still|need|todo|dashboard|panel|metric|alert|test|doc)/i;
const TRIAGE_REPO_FILE_RE = /\b([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]{1,8})\b/g;
const TRIAGE_URL_RE = /\b(?:https?:\/\/|mailto:)[^\s)>'"`]+/gi;
const DOMAIN_FIRST_SEG_RE = /^[A-Za-z0-9-]+\.[A-Za-z]{2,}$/;

/**
 * Whether an attention item describes a follow-up to a merged PR or a later-sprint task.
 * @param {{ title?: string, body?: string, tags?: string[] }} item
 * @returns {boolean}
 */
export function isFollowupItem({ title = "", body = "", tags = [] }) {
  const t = String(title || "");
  const b = String(body || "");
  const combined = `${t}\n${b}`;
  if ((tags || []).some((tag) => /^follow-?up$/i.test(String(tag)))) return true;
  if (TRIAGE_FOLLOWUP_RE.test(t)) return true;
  if (TRIAGE_MERGED_PR_FOLLOWUP_RE.test(combined)) return true;
  if (TRIAGE_FOLLOWUP_RE.test(b) && /\b(?:pr|pull request|#\d+)\b/i.test(combined)) return true;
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

  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b\s+(?:from\s+(['"`]?)([A-Za-z0-9._-]+)\2\s+)?(?:to|->)\s+(['"`]?)([A-Za-z0-9._-]+)\4/g)) {
    const symbol = m[1];
    const fromValue = m[3] ? cleanVal(m[3]) : undefined;
    const toValue = cleanVal(m[5]);
    if (toValue) out.set(symbol, { symbol, toValue, ...(fromValue ? { fromValue } : {}) });
  }
  for (const m of text.matchAll(/\b(?:bump|set|update|change|raise|lower|switch|increase|decrease)\b[^.\n]{0,40}\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b\s*(?:=|to|at)\s*(['"`]?)([A-Za-z0-9._-]+)\2/gi)) {
    const symbol = m[1];
    const toValue = cleanVal(m[3]);
    if (toValue && !out.has(symbol)) out.set(symbol, { symbol, toValue });
  }
  for (const m of text.matchAll(/\b(?:bump|set|update|change|raise|lower)\b[^.\n]{0,30}`?([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`?\s+(?:from\s+(['"`]?)([A-Za-z0-9._-]+)\2\s+)?(?:to|=|->)\s*(['"`]?)([A-Za-z0-9._-]+)\4/gi)) {
    const symbol = m[1];
    const fromValue = m[3] ? cleanVal(m[3]) : undefined;
    const toValue = cleanVal(m[5]);
    if (toValue && !out.has(symbol)) out.set(symbol, { symbol, toValue, ...(fromValue ? { fromValue } : {}) });
  }
  return [...out.values()];
}

/**
 * Compact cached triage signals extracted once per attention file in `meta-cache.mjs`.
 * @param {Record<string, string | string[]>} data
 * @param {string} body
 */
export function extractAttentionTriageMeta(data, body) {
  const title = String(data.title || "");
  const tags = Array.isArray(data.tags) ? data.tags.map(String) : data.tags ? [String(data.tags)] : [];
  const dependsOn = Array.isArray(data.depends_on)
    ? data.depends_on.map(String)
    : data.depends_on
      ? [String(data.depends_on)]
      : [];
  const text = `${title}\n${body}`;
  const followup = isFollowupItem({ title, body, tags });
  const asksCleanup = TRIAGE_CLEANUP_VERB_RE.test(text);
  const asksCreate = TRIAGE_CREATE_VERB_RE.test(text);
  const targetChanges = extractTargetChanges(title, body);
  /** @type {Set<string>} */
  const files = new Set();
  for (const dep of dependsOn) if (dep.startsWith("file:")) files.add(dep.slice(5));
  const stripped = text.replace(TRIAGE_URL_RE, " ");
  for (const m of stripped.matchAll(TRIAGE_REPO_FILE_RE)) {
    const rel = m[1];
    if (/^(?:decisions|notes|attention|journal)\//.test(rel)) continue;
    const firstSeg = rel.split("/")[0] || "";
    if (DOMAIN_FIRST_SEG_RE.test(firstSeg)) continue;
    files.add(rel);
  }
  const explicitFiles = [...files].slice(0, 8);
  if (!followup && !asksCleanup && !asksCreate && !targetChanges.length && !explicitFiles.length) return null;
  return {
    ...(followup ? { followup: /** @type {const} */ (true) } : {}),
    ...(asksCleanup ? { asksCleanup: /** @type {const} */ (true) } : {}),
    ...(asksCreate ? { asksCreate: /** @type {const} */ (true) } : {}),
    ...(targetChanges.length ? { targetChanges } : {}),
    ...(explicitFiles.length ? { explicitFiles } : {}),
  };
}
