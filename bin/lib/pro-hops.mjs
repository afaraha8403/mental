/**
 * Journal hops as Mental Pro records. Local files only.
 *
 * Wire body of a hop: `<YYYY-MM-DD>\n<heading>\n<normalized body>` (LF only). Its sha256 is both the
 * record `hash` and the record `key`, so a key is `sha256(fileDate + "\n" + hopIdentity)`.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { retryTransient, withFileLock, writeAtomic } from "./atomic.mjs";
import { fileStamp } from "./file-stamp.mjs";
import { hopIdentity, journalAsks, journalHops, parseFrontmatter, rewriteFrontmatter, rewriteJournal, stringifyFrontmatter } from "./okf.mjs";
import { isAbsent, sha256 } from "./pro-concepts.mjs";

/** Largest hop body that is sent or applied. */
export const MAX_HOP_BYTES = 1024 * 1024;
// C0 except \n and \t, DEL, and C1. A pulled heading or body with these could move the cursor or
// rewrite the screen when printed, so it is refused instead of cleaned.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATED_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.md$/;

const lf = (text) => String(text ?? "").replace(/\r\n/g, "\n");

/**
 * Wire body of one hop. CRLF is normalized before anything is hashed.
 * @param {string} date `YYYY-MM-DD` of the journal file.
 * @param {{ heading: string, body: string }} hop
 */
export function hopWireBody(date, hop) {
  return lf(`${date}\n${hopIdentity({ heading: lf(hop.heading), body: lf(hop.body) })}`);
}

/**
 * Hop record key: `sha256(date + "\n" + hopIdentity)`, which is the hash of the wire body.
 * @param {string} wire
 */
export function hopKey(wire) {
  return sha256(wire);
}

/**
 * Splits a wire body. Server data is untrusted, so anything that could change which
 * file is written, or that would split into several hops, is refused.
 * @param {unknown} wire
 * @returns {{ date: string, heading: string, rest: string } | null}
 */
export function parseHopWire(wire) {
  if (typeof wire !== "string" || wire.includes("\r") || CONTROL_CHARS.test(wire)) return null;
  const first = wire.indexOf("\n");
  const second = first < 0 ? -1 : wire.indexOf("\n", first + 1);
  const date = first < 0 ? "" : wire.slice(0, first);
  const heading = first < 0 ? "" : wire.slice(first + 1, second < 0 ? wire.length : second);
  const rest = second < 0 ? "" : wire.slice(second + 1);
  if (!DATE_RE.test(date) || !heading.trim() || heading !== heading.trim()) return null;
  if (/^## /m.test(rest)) return null;
  return { date, heading, rest };
}

/**
 * One dated journal file, split into hops. A hop that cannot be sent (control characters, a
 * malformed heading, too large) is listed in `bad`.
 * @param {string} root @param {string} name `YYYY-MM-DD.md`.
 * @returns {{ asks: "team" | "private" | null, hops: Array<{ date: string, heading: string, wire: string, key: string, text: string, explicitTeam: boolean }>, bad: Array<{ time: string | null, kinds: string[] }> }}
 * `asks` is what the file's frontmatter asks for, which holds for the whole day.
 */
export function readJournalFile(root, name) {
  const date = name.slice(0, 10);
  const text = lf(retryTransient(() => readFileSync(join(root, "journal", name), "utf8")));
  const { body } = parseFrontmatter(text);
  const asks = journalAsks(text);
  const hops = [];
  const bad = [];
  for (const hop of journalHops(body)) {
    const wire = hopWireBody(date, hop);
    const parsed = parseHopWire(wire);
    if (Buffer.byteLength(wire) > MAX_HOP_BYTES) bad.push({ time: headingTime(String(hop.heading)), kinds: ["size"] });
    else if (parsed) hops.push({ date, heading: parsed.heading, wire, key: hopKey(wire), text: `${parsed.heading}\n${parsed.rest}`, explicitTeam: asks === "team" });
    else bad.push({ time: headingTime(String(hop.heading)), kinds: [wire.includes("\r") || CONTROL_CHARS.test(wire) ? "control" : "invalid"] });
  }
  return { asks, hops, bad };
}

/** `HH:MM` at the start of a hop heading, or null. @param {string} heading */
export const headingTime = (heading) => heading.match(/^\d{1,2}:\d{2}\b/)?.[0] ?? null;

/** Names of the bundle's dated journal files, oldest first. @param {string} root */
export function journalFiles(root) {
  try {
    return readdirSync(join(root, "journal"), { withFileTypes: true }).filter((e) => e.isFile() && DATED_FILE_RE.test(e.name)).map((e) => e.name).sort();
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return [];
    throw err;
  }
}

/** Every hop in the bundle's dated journal files that can be sent. @param {string} root */
export const listLocalHops = (root) => journalFiles(root).flatMap((name) => readJournalFile(root, name).hops);

/**
 * Which hops of a journal file are edited versions of others: new key → the keys that were there at
 * the same time of day and are gone. An edit gives a hop a new key, and nothing in the file says
 * that the old one was private.
 * @param {Array<[string, string]>} hops @param {{ hops: Array<[string, string]>, replaces?: Record<string, string[]> } | null} last
 */
function replacedHops(hops, last) {
  /** @type {Record<string, string[]>} */
  const out = {};
  if (!last) return out;
  const now = new Set(hops.map(([key]) => key));
  const before = new Set(last.hops.map(([key]) => key));
  for (const [key, time] of hops) {
    const gone = before.has(key) ? [] : last.hops.filter(([k, t]) => t === time && !now.has(k)).map(([k]) => k);
    const all = [...new Set([...(last.replaces?.[key] ?? []), ...gone.flatMap((k) => [k, ...(last.replaces?.[k] ?? [])])])];
    if (all.length > 0) out[key] = all;
  }
  return out;
}

/**
 * Hops whose record must be sent, with their bodies. A journal file whose stamp the cache knows is
 * read only when one of its hops is wanted.
 * @param {string} root
 * @param {import("./pro-concepts.mjs").FileCache | null} cache
 * @param {(hop: { key: string, date: string, heading: string, explicitTeam: boolean }, asks: "team" | "private" | null) => boolean} wanted
 * `heading` holds only the time when the file was not read.
 * @returns {{ hops: Array<ReturnType<typeof readJournalFile>["hops"][number] & { asks: "team" | "private" | null, replaces: string[] }>, bad: Array<{ date: string, time: string | null, kinds: string[] }> }}
 */
export function hopsToSend(root, cache, wanted) {
  const hops = [];
  const bad = [];
  for (const name of journalFiles(root)) {
    const path = `journal/${name}`;
    const date = name.slice(0, 10);
    let stamp;
    try {
      stamp = fileStamp(retryTransient(() => lstatSync(join(root, "journal", name))));
    } catch (err) {
      if (isAbsent(err)) continue;
      throw err;
    }
    /** @type {{ asks: "team" | "private" | null, hops: Array<[string, string]>, bad: Array<{ time: string | null, kinds: string[] }>, replaces: Record<string, string[]> } | null} */
    let facts = cache?.fileFacts(path, stamp) ?? null;
    let read = null;
    if (!facts) {
      read = readJournalFile(root, name);
      const list = read.hops.map((h) => /** @type {[string, string]} */ ([h.key, headingTime(h.heading) ?? ""]));
      facts = { asks: read.asks, hops: list, bad: read.bad, replaces: replacedHops(list, cache?.lastFacts(path) ?? null) };
      cache?.setFileFacts(path, stamp, facts);
    }
    for (const b of facts.bad) bad.push({ date, ...b });
    const { asks } = facts;
    const keys = new Set(facts.hops.filter(([key, heading]) => wanted({ key, date, heading, explicitTeam: asks === "team" }, asks)).map(([key]) => key));
    if (keys.size === 0) continue;
    for (const hop of (read ?? readJournalFile(root, name)).hops) if (keys.has(hop.key)) hops.push({ ...hop, asks, replaces: facts.replaces[hop.key] ?? [] });
  }
  return { hops, bad };
}

/**
 * Whether a hop is older than the team link (Appendix C addendum 1), so it must stay private.
 * Journal dates and heading times are local. A hop counts as new only when its minute is after the
 * minute of linking; a hop with no readable time counts as new only on a later day. The journal
 * file's frontmatter can opt a whole day in with `visibility: team`.
 * @param {{ date: string, heading: string, explicitTeam?: boolean }} hop
 * @param {string | null | undefined} linkedAt ISO time of linking, or none.
 */
export function hopIsHistory(hop, linkedAt) {
  if (!linkedAt || hop.explicitTeam) return false;
  const linked = new Date(linkedAt);
  if (Number.isNaN(linked.getTime())) return true;
  const [y, mo, d] = hop.date.split("-").map(Number);
  const mins = headingMinutes(hop.heading);
  const linkDay = new Date(linked.getFullYear(), linked.getMonth(), linked.getDate()).getTime();
  if (mins === null) return new Date(y, mo - 1, d).getTime() <= linkDay;
  const hopMinute = new Date(y, mo - 1, d, Math.floor(mins / 60), mins % 60).getTime();
  const linkMinute = new Date(linked.getFullYear(), linked.getMonth(), linked.getDate(), linked.getHours(), linked.getMinutes()).getTime();
  return hopMinute <= linkMinute;
}

const headingMinutes = (heading) => {
  const t = heading.match(/^(\d{1,2}):(\d{2})\b/);
  return t ? Number(t[1]) * 60 + Number(t[2]) : null;
};

/**
 * `team` or `private` for one hop of a team project. Everything that shares journal text asks here:
 * the hop upload and presence.
 * @param {{ date: string, heading: string }} hop
 * @param {"team" | "private" | null} asks The `visibility` of its journal file.
 * @param {string | null | undefined} linkedAt
 */
export const hopVisibility = (hop, asks, linkedAt) =>
  asks === "private" || hopIsHistory({ ...hop, explicitTeam: asks === "team" }, linkedAt) ? "private" : "team";

/** Whether the bundle holds any dated journal file. @param {string} root */
export function hasJournal(root) {
  try {
    return readdirSync(join(root, "journal")).some((name) => DATED_FILE_RE.test(name));
  } catch {
    return false;
  }
}

/**
 * Adds a pulled hop to `journal/<date>.md` in heading-time order.
 * Inserting a hop that is already there changes no byte. The frontmatter timestamp
 * moves only when a hop is added. Never writes a "(from backup)" heading.
 * @param {string} root
 * @param {string} wire
 * @param {{ now?: Date }} [opts]
 * @returns {{ added: boolean, invalid?: boolean, path?: string, asks?: "team" | "private" | null }}
 * `asks`: the `visibility` that the file on this device says for the whole day.
 */
export function insertHop(root, wire, { now = new Date() } = {}) {
  const parsed = parseHopWire(wire);
  if (!parsed) return { added: false, invalid: true };
  const { date, heading, rest } = parsed;
  const relPath = `journal/${date}.md`;
  const file = join(root, "journal", `${date}.md`);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLock(`${file}.lock`, () => {
    const block = `## ${heading}\n${rest.trim() ? `${rest.trim()}\n` : ""}`;
    if (!existsSync(file)) {
      writeAtomic(
        file,
        stringifyFrontmatter(
          {
            type: "Journal",
            title: `Journal — ${date}`,
            description: `Work log for ${date}.`,
            tags: ["journal"],
            timestamp: now.toISOString(),
            status: "active",
          },
          `# ${date}\n\n${block}`,
        ),
      );
      return { added: true, path: relPath, asks: null };
    }
    const raw = readFileSync(file, "utf8");
    const crlf = raw.includes("\r\n");
    const asks = journalAsks(raw);
    const { body } = parseFrontmatter(lf(raw));
    const key = hopKey(wire);
    if (journalHops(body).some((h) => hopKey(hopWireBody(date, h)) === key)) return { added: false, path: relPath, asks };
    const at = headingMinutes(heading);
    let next = null;
    if (at !== null) {
      for (const m of body.matchAll(/^## (.*)$/gm)) {
        const mins = headingMinutes(m[1].trim());
        if (mins !== null && mins > at) {
          next = m.index;
          break;
        }
      }
    }
    const nextBody =
      next === null ? `${body.replace(/\s*$/, "")}\n\n${block}` : `${body.slice(0, next)}${block}\n${body.slice(next)}`;
    const text = rewriteJournal(lf(raw), nextBody, now);
    writeAtomic(file, crlf ? text.replace(/\n/g, "\r\n") : text);
    return { added: true, path: relPath, asks };
  });
}

/**
 * Removes one hop, by record key, from the dated journal files of a PeerOverlay folder. A journal
 * file left with no hop is deleted. An unknown key changes nothing.
 * @param {string} root
 * @param {string} key
 * @returns {boolean} Whether a hop was removed.
 * @throws When a file cannot be read: the hop may be in it, so the caller must try again.
 */
export function removeHop(root, key) {
  const dir = join(root, "journal");
  if (!/^[0-9a-f]{64}$/.test(key)) return false;
  try {
    if (!lstatSync(dir).isDirectory()) return false;
  } catch (err) {
    if (isAbsent(err)) return false;
    throw err;
  }
  for (const name of readdirSync(dir)) {
    const m = name.match(DATED_FILE_RE);
    if (!m) continue;
    const file = join(dir, name);
    try {
      if (!lstatSync(file).isFile()) continue;
    } catch (err) {
      if (isAbsent(err)) continue;
      throw err;
    }
    const removed = withFileLock(`${file}.lock`, () => {
      const raw = readFileSync(file, "utf8");
      const crlf = raw.includes("\r\n");
      const { data, body } = parseFrontmatter(lf(raw));
      const parts = body.split(/^## /m);
      let at = -1;
      for (let i = 1; i < parts.length && at < 0; i += 1) {
        const heading = (parts[i].split(/\r?\n/, 1)[0] || "").trim();
        if (!heading) continue;
        const hop = { heading, body: parts[i].slice(heading.length).replace(/^\r?\n/, "") };
        if (hopKey(hopWireBody(m[1], hop)) === key) at = i;
      }
      if (at < 0) return false;
      parts.splice(at, 1);
      if (parts.length === 1) {
        unlinkSync(file);
        return true;
      }
      const text = rewriteFrontmatter(lf(raw), data, parts.join("## "));
      writeAtomic(file, crlf ? text.replace(/\n/g, "\r\n") : text);
      return true;
    });
    if (removed) return true;
  }
  return false;
}
