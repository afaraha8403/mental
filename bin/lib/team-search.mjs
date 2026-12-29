/**
 * `mental search` over what teammates share. A search names what it looks for, so one word is enough here
 * and age does not matter, unlike the related work that Mental adds to a write by itself. It reads the
 * read-only copies in the cache at each search and keeps no index of them, so a record that a teammate
 * took back cannot be found any more.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { matchesTokens, scanSnippet, tokenizeQuery } from "./index.mjs";
import { journalHops, parseFrontmatter } from "./okf.mjs";
import { headingTime, journalFiles } from "./pro-hops.mjs";
import { plain } from "./team-presence.mjs";
import { DORMANT_AFTER_MIN, handleOf, peerFolders, readPeerFile, readPeers, relatedRow } from "./team-related.mjs";

/** Most rows of one search. */
export const SEARCH_LIMIT = 10;
/** With several words and no record that has them all, a record needs this many of them. */
const SOME_WORDS = 2;
const KIND = { decisions: "decision", notes: "note", attention: "attention" };
/** Lines that Mental adds to a journal entry by itself. */
const ANCHOR_LINES = /^(?:Via|Head|Paths|Ref):.*$/gm;
const OUT_OF_DATE = new Set(["superseded", "obsolete"]);

/**
 * @typedef {{ kind: string, handle: string, title: string, ref: string, at: number, tags: string[], body: string, sig: string }} Found
 * @typedef {import("./team-related.mjs").TeamContext} TeamContext
 */

/** Everything of the teammates that a search can find. @param {TeamContext} tc @param {number} now @returns {Found[]} */
function everything(tc, now) {
  /** @type {Found[]} */
  const out = [];
  for (const p of readPeers(tc)) {
    if (now - p.at > DORMANT_AFTER_MIN * 60_000) continue;
    const { focus, branch, branches } = p.presence;
    const intents = branches.map((b) => b.intent).filter(Boolean).join(" ");
    const title = focus?.text || intents || `on ${branch ?? "an unknown branch"}`;
    out.push({ kind: "working-on", handle: p.handle, title, ref: branch ?? "presence", at: p.at, tags: focus?.tags ?? [], body: `${intents} ${branch ?? ""}`, sig: `w:${p.accountId}:${p.hash}` });
  }
  for (const { accountId, base, keys } of peerFolders(tc)) {
    const handle = handleOf(tc, accountId);
    if (!handle) continue;
    for (const key of keys) {
      const r = readPeerFile(base, key);
      if (r && !OUT_OF_DATE.has(r.status)) out.push({ ...r, kind: KIND[key.split("/")[0]] ?? "note", handle, ref: key, sig: `d:${accountId}:${key}:${r.hash}` });
    }
    for (const name of journalFiles(base)) {
      const day = name.slice(0, 10);
      try {
        for (const hop of journalHops(parseFrontmatter(readFileSync(join(base, "journal", name), "utf8").replace(/\r\n/g, "\n")).body)) {
          const time = headingTime(String(hop.heading));
          const at = Date.parse(`${day}T${(time ?? "00:00").padStart(5, "0")}:00`);
          const ref = `journal/${name}${time ? `#${time}` : ""}`;
          out.push({ kind: "journal", handle, title: plain(hop.heading), ref, at: Number.isFinite(at) ? at : 0, tags: [], body: plain(hop.body.replace(ANCHOR_LINES, "")), sig: `j:${accountId}:${ref}` });
        }
      } catch {
        // removed while it was read
      }
    }
  }
  return out;
}

/**
 * The teammates' records that hold every word of `query`, or else at least two of them. Those with the
 * words in the title come first, then the newest.
 * @param {TeamContext} tc @param {string} query @param {number} [now]
 * @returns {{ rows: Array<import("./team-related.mjs").Related & { snippet: string }>, more: number }} `more`: how many are not in `rows`.
 */
export function searchTeam(tc, query, now = Date.now()) {
  const words = [...new Set(tokenizeQuery(query).map((w) => w.toLowerCase()))];
  if (words.length === 0) return { rows: [], more: 0 };
  const hits = everything(tc, now).map((r) => {
    const text = `${r.title} ${r.tags.join(" ")} ${r.body}`;
    return { r, has: words.filter((w) => matchesTokens(text, [w])), inTitle: words.filter((w) => matchesTokens(r.title, [w])).length };
  });
  const whole = hits.filter((h) => h.has.length === words.length);
  const found = whole.length > 0 ? whole : hits.filter((h) => h.has.length >= SOME_WORDS);
  found.sort((a, b) => b.has.length - a.has.length || b.inTitle - a.inTitle || b.r.at - a.r.at);
  const rows = found.slice(0, SEARCH_LIMIT).map(({ r, has }) => {
    const tag = r.tags.find((t) => words.includes(t));
    const reason = tag ? { type: "tag", value: tag } : { type: "text", value: has.slice(0, 3).join(" ") };
    return { ...relatedRow(r.kind, r.handle, r.title, r.ref, r.at, now, [reason], r.sig), snippet: scanSnippet(r.body, has.find((w) => matchesTokens(r.body, [w])) ?? "") };
  });
  return { rows, more: found.length - rows.length };
}
