/**
 * How far a record can be relied on: whether a person confirmed its text, and whether its own end
 * date has passed. The confirmation holds a hash of the text, so any later edit cancels it without
 * the writer having to know about it.
 */
import { createHash } from "node:crypto";
import { localDate } from "./okf.mjs";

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
  if (!data.confirmed_hash) return null;
  return String(data.confirmed_hash) === claimHash(String(data.title ?? ""), body) ? "confirmed" : "changed";
}

/**
 * True from the day after `until`, in local time.
 * @param {unknown} until `YYYY-MM-DD`
 * @param {Date} [now]
 */
export function isPastDate(until, now = new Date()) {
  return typeof until === "string" && DAY.test(until) && until < localDate(now);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The `--until` flag: a day from today on, or `none` to take the date away.
 * @param {unknown} raw
 * @param {Date} [now]
 * @returns {{ ok: true, until: string | null | undefined } | { ok: false, message: string }} undefined when the flag is absent
 */
export function parseUntil(raw, now = new Date()) {
  if (raw == null) return { ok: true, until: undefined };
  const text = String(raw).trim();
  if (text === "none") return { ok: true, until: null };
  const day = new Date(`${text}T12:00:00Z`);
  if (!DAY.test(text) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) {
    return { ok: false, message: "--until must be a day like 2027-06-30, or none" };
  }
  if (isPastDate(text, now)) return { ok: false, message: `--until ${text} is already over; use \`mental obsolete\` for a record that no longer applies` };
  return { ok: true, until: text };
}

/**
 * The trust fields a result row carries. Empty for most records, so rows stay short.
 * @param {{ until?: string, trust?: string | null }} c
 * @returns {{ until?: string, expired?: true, trust?: Trust }}
 */
export function trustFields({ until, trust }) {
  return {
    ...(until ? { until } : {}),
    ...(isPastDate(until) ? { expired: /** @type {const} */ (true) } : {}),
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
