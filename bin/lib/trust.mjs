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
 * The trust fields a result row carries. Empty for most records, so rows stay short.
 * @param {{ staleAfter?: unknown, trust?: string | null }} c
 * @returns {{ until?: string, expired?: true, trust?: Trust }}
 */
export function trustFields({ staleAfter, trust }) {
  const end = endOf(staleAfter);
  return {
    ...(end ? { until: end.until } : {}),
    ...(end?.expired ? { expired: /** @type {const} */ (true) } : {}),
    ...(trust ? { trust: /** @type {Trust} */ (trust) } : {}),
  };
}

/**
 * Words for people, such as ` - past its date (2027-01-31)`. Empty when there is nothing to say.
 * @param {{ until?: string, expired?: boolean, trust?: string | null }} row
 */
export function trustLabel(row) {
  const parts = [];
  if (row.expired) parts.push(`past its date (${row.until})`);
  if (row.trust === "confirmed") parts.push("confirmed by a person");
  if (row.trust === "changed") parts.push("edited since a person confirmed it");
  return parts.length ? ` - ${parts.join(", ")}` : "";
}
