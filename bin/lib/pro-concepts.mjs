/**
 * Mental Pro concept-file sync (M2): pure local helpers. Nothing here opens a socket.
 *
 * Data shapes:
 * - ConceptKey: the bundle-relative POSIX path of a synced file (`decisions/…`, `attention/…`,
 *   `notes/…`, or exactly `status/current.md`). The record kind comes from the top directory.
 * - Wire body: the exact file bytes decoded as UTF-8. The record hash is the sha256 of that text.
 * - Conflict copy: `conflicts/<ConceptKey>` in the bundle. It is never indexed and never synced.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { retryTransient, writeAtomic } from "./atomic.mjs";
import { fileStamp } from "./file-stamp.mjs";
import { FRONTMATTER, findAttention, parseFrontmatter, slugify, updateAttention, writeAttention } from "./okf.mjs";
import { isTimeSidecarName } from "./time.mjs";

/** A body larger than this is refused by the server, so the client never sends or applies one. */
export const MAX_CONCEPT_BYTES = 1024 * 1024;
/** Top directory of a concept key → the wire `kind`. */
export const KIND_BY_DIR = { decisions: "decision", attention: "attention", notes: "note" };
export const STATUS_KEY = "status/current.md";
/** Where the local side of a conflict is kept. Never synced, never indexed. */
export const CONFLICTS_DIR = "conflicts";
/** Files removed because another device deleted them. Never synced, never indexed. */
export const DELETED_DIR = `${CONFLICTS_DIR}/deleted`;
export const SYNC_CONFLICT_PREFIX = "Sync conflict: ";
// C0 except \t \n \r, DEL and C1. A pulled file with these could rewrite the terminal when printed.
// eslint-disable-next-line no-control-regex
const BAD_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
// eslint-disable-next-line no-control-regex
const BAD_SEGMENT_CHARS = /[\\:*?"<>|\u0000-\u001f\u007f]/;

export const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * Whether `key` names a file that may sync. Server data is untrusted, so this is strict:
 * no empty, dot or dot-dot segment, no backslash, colon or control character, `.md` only.
 * @param {unknown} key
 * @returns {key is string}
 */
export function isConceptKey(key) {
  if (typeof key !== "string" || key.length < 1 || key.length > 512) return false;
  if (key === STATUS_KEY) return true;
  const parts = key.split("/");
  if (parts.length < 2 || !Object.hasOwn(KIND_BY_DIR, parts[0])) return false;
  if (!key.endsWith(".md")) return false;
  return parts.every((p) => p.length > 0 && !p.startsWith(".") && !BAD_SEGMENT_CHARS.test(p));
}

/** @param {string} key @returns {"decision" | "attention" | "note" | "status" | null} */
export function kindForKey(key) {
  if (!isConceptKey(key)) return null;
  return key === STATUS_KEY ? "status" : KIND_BY_DIR[key.split("/")[0]];
}

/**
 * `status/current.md` straight from `ensureSkeleton` carries no information, and two devices would
 * always disagree about its timestamp, so it never syncs until `mental status` has derived it.
 * @param {string} text
 */
export function isUnderivedStatus(text) {
  return /^## Now\s*\nNot yet derived\./m.test(text);
}

/**
 * A conflict notice raised by sync itself. A conflict on one of these is settled silently,
 * otherwise two devices could raise notices about each other's notices forever.
 * @param {string} key @param {string} text
 */
export function isSyncConflictItem(key, text) {
  if (!key.startsWith("attention/")) return false;
  return String(parseFrontmatter(text).data.title ?? "").startsWith(SYNC_CONFLICT_PREFIX);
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
function frontmatterPairs(text) {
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
 * @returns {{ own: "team" | "private", explicit: boolean, at: number | null }} `explicit`: the text
 * says `visibility: team`. `at`: its frontmatter timestamp in ms.
 */
export function classifyText(key, text) {
  const pairs = key === STATUS_KEY ? null : frontmatterPairs(text);
  if (!pairs) return { own: "private", explicit: false, at: null };
  // normalizeValue lowercases, which is harmless for an ISO timestamp.
  const at = Date.parse((pairs.find(([k]) => k === "timestamp")?.[1] ?? "").toUpperCase());
  const asksPrivacy = pairs.some(
    ([k, v]) =>
      (k === "visibility" && v !== "team") ||
      (k === "kind" && key.startsWith("attention/") && (v === "direction" || v === "concern")) ||
      k === "from" ||
      (k === "redact" && ["false", "no", "off", "0"].includes(v)),
  );
  return { own: asksPrivacy ? "private" : "team", explicit: pairs.some(([k, v]) => k === "visibility" && v === "team"), at: Number.isFinite(at) ? at : null };
}

/**
 * Whether a record that could be shared stays private because it is older than the team link
 * (Appendix C addendum 1). `row` is what the ledger knows: a record that was history once stays
 * history when it is edited, because an edit renews its timestamp but not the person's intent.
 * Only `visibility: team` in its own text shares it. A record that asks for privacy itself can be
 * history too: it stays private when that mark is taken out later.
 * @param {ReturnType<typeof classifyText>} facts
 * @param {string | null} teamLinkedAt ISO time.
 * @param {{ baseHash: string, visibility: string, history: boolean | null } | null} [row]
 */
export function isHistory(facts, teamLinkedAt, row = null) {
  if (!teamLinkedAt || facts.explicit) return false;
  const cutoff = Date.parse(teamLinkedAt);
  if (!Number.isFinite(cutoff) || facts.at === null || facts.at < cutoff) return true;
  return row !== null && row.baseHash !== "-" && row.visibility === "private" && row.history !== false;
}

/**
 * `team` or `private` for one record (Appendix B). A personal project is always private.
 * `teamLinkedAt` (ISO time, team projects only) keeps records older than the link private.
 * @param {string} key @param {string} text
 * @param {{ personal?: boolean, teamLinkedAt?: string | null }} [opts]
 * @returns {"team" | "private"}
 */
export function visibilityOf(key, text, { personal = false, teamLinkedAt = null } = {}) {
  if (personal) return "private";
  const facts = classifyText(key, text);
  return isHistory(facts, teamLinkedAt) ? "private" : facts.own;
}

/**
 * Whether a file is a sync notice that must stay on this device: its text points at a copy under
 * `conflicts/` that other devices do not have. Marked by `sync: local`; notices written before the
 * marker existed are recognised by their title.
 * @param {string} key @param {string} text
 */
export function isLocalOnly(key, text) {
  if (!key.startsWith("attention/")) return false;
  const pairs = frontmatterPairs(text) ?? [];
  if (pairs.some(([k, v]) => k === "sync" && v === "local")) return true;
  return isSyncConflictItem(key, text);
}

/** @param {string} text */
export const hasControlChars = (text) => BAD_CONTROL.test(text);

/**
 * Key with case and Unicode normalization removed. Two keys with the same fold name one file on a
 * case-insensitive or normalizing filesystem.
 * @param {string} key
 */
export const foldKey = (key) => key.normalize("NFC").toLowerCase().normalize("NFC");

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Why a key from the server cannot be written safely on every platform, or null. Applies to pulled
 * records only: a local file with such a name is the user's own business.
 * @param {string} key
 * @returns {"portability" | null}
 */
function portabilityProblem(key) {
  for (const part of key.split("/")) {
    if (Buffer.byteLength(part) > 255) return "portability";
    if (part.endsWith(".") || part.endsWith(" ")) return "portability";
    if (WINDOWS_RESERVED.test(part.split(".")[0])) return "portability";
  }
  return null;
}

/**
 * Resolves a key under the bundle root, refusing symlinks anywhere on the way.
 * @param {string} root @param {string} key
 * @returns {string | null}
 */
export function safeConceptPath(root, key) {
  if (!isConceptKey(key)) return null;
  const abs = resolve(root, ...key.split("/"));
  if (!abs.startsWith(resolve(root) + sep)) return null;
  let cur = resolve(root);
  for (const part of key.split("/")) {
    cur = join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      return abs; // the rest does not exist yet, so nothing below can be a link
    }
    if (st.isSymbolicLink()) return null;
  }
  return abs;
}

/** Longest absolute path a pulled record may be written to. */
const MAX_PATH_BYTES = 1024;

/**
 * Why a pulled key cannot be a file under `root`, or null.
 * @param {string} root @param {string} key
 * @returns {"key" | "portability" | null}
 */
export function pathProblem(root, key) {
  const abs = safeConceptPath(root, key);
  if (!abs) return "key";
  return portabilityProblem(key) || Buffer.byteLength(abs) > MAX_PATH_BYTES ? "portability" : null;
}

/**
 * Whether a parent directory of `key` exists as something other than a directory, which would
 * make writing the key fail. Only looks at what is on disk now.
 * @param {string} root @param {string} key
 */
export function parentBlocked(root, key) {
  let cur = resolve(root);
  const parts = key.split("/");
  for (let i = 0; i < parts.length - 1; i += 1) {
    cur = join(cur, parts[i]);
    try {
      if (!lstatSync(cur).isDirectory()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** True when an error says that nothing is at the path, as opposed to "could not look". */
export const isAbsent = (err) => err?.code === "ENOENT" || err?.code === "ENOTDIR";

/**
 * Reads a synced file. `text` is null and `invalid` unset only when the file is absent; `invalid` is
 * set for a file that is not valid UTF-8, is too large to send or could not be read. A directory
 * or link at the path counts as invalid.
 * @param {string} abs
 * @returns {{ text: string | null, invalid?: "encoding" | "size" | "type" | "unreadable" }}
 */
export function readConceptFile(abs) {
  let buf;
  try {
    const st = lstatSync(abs);
    if (!st.isFile()) return { text: null, invalid: "type" };
    if (st.size > MAX_CONCEPT_BYTES) return { text: null, invalid: "size" };
    buf = retryTransient(() => readFileSync(abs));
  } catch (err) {
    return isAbsent(err) ? { text: null } : { text: null, invalid: "unreadable" };
  }
  const text = buf.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(buf)) return { text: null, invalid: "encoding" };
  return { text };
}

/** `lstat` of a path; null when nothing is there, false when it could not be read. @param {string} abs */
function readStat(abs) {
  try {
    return lstatSync(abs);
  } catch (err) {
    return isAbsent(err) ? null : false;
  }
}

/**
 * Every synced path that exists on disk right now, from the directories alone. This walk is the only
 * answer to "is the file gone?", so everything it cannot be sure about counts as present: a link, a
 * folder or a device with a record's name is in `keys`, and a folder it could not look into (or
 * that became a link) is in `hidden`. `complete` is false when the bundle folder itself is missing:
 * an unmounted disk or a moved folder is not a person deleting every record.
 * @param {string} root
 * @returns {{ keys: Set<string>, files: Set<string>, hidden: string[], complete: boolean }}
 */
export function walkConcepts(root) {
  const keys = new Set();
  const files = new Set();
  const hidden = [];
  try {
    if (!statSync(root).isDirectory()) return { keys, files, hidden, complete: false };
  } catch {
    return { keys, files, hidden, complete: false };
  }
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(root, ...rel.split("/")), { withFileTypes: true });
    } catch (err) {
      if (!isAbsent(err)) hidden.push(rel);
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith(".") || isTimeSidecarName(e.name)) continue;
      const next = `${rel}/${e.name}`;
      if (isConceptKey(next)) {
        keys.add(next);
        if (e.isFile()) files.add(next);
      }
      if (e.isDirectory()) walk(next);
      else if (!e.isFile()) hidden.push(next);
    }
  };
  for (const dir of [...Object.keys(KIND_BY_DIR), "status"]) {
    const st = readStat(join(root, dir));
    if (st === null) continue;
    if (!st || !st.isDirectory()) hidden.push(dir);
    else if (dir !== "status") walk(dir);
    else {
      const current = readStat(join(root, "status", "current.md"));
      if (current !== null) keys.add(STATUS_KEY);
      if (current && current.isFile()) files.add(STATUS_KEY);
    }
  }
  return { keys, files, hidden, complete: true };
}

/**
 * Which folder is at `root` right now, or null when there is none. A folder that was moved away and
 * made again has the same path but another identity.
 * @param {string} root @returns {string | null}
 */
export function folderId(root) {
  try {
    const st = statSync(root, { bigint: true });
    // Disks without a creation time report the change time instead, which says nothing.
    return st.isDirectory() ? `${st.ino} ${st.birthtimeNs > 0n && st.birthtimeNs !== st.ctimeNs ? st.birthtimeNs : "-"}` : null;
  } catch {
    return null;
  }
}

/** Whether two answers of {@link folderId} are the same folder. @param {string | null} a @param {string | null} b */
export function sameFolder(a, b) {
  if (a === null || b === null) return false;
  const [inoA, bornA] = a.split(" ");
  const [inoB, bornB] = b.split(" ");
  return inoA === inoB && (bornA === "-" || bornB === "-" || bornA === bornB);
}

/**
 * Whether the bundle holds exactly this path. On a disk that ignores case, opening `sub/foo.md` also
 * finds `Sub/Foo.md`, which is another record. A folder that cannot be listed counts as yes.
 * @param {string} root @param {string} key
 */
export function hasEntry(root, key) {
  const parts = key.split("/");
  try {
    return parts.every((name, i) => readdirSync(join(root, ...parts.slice(0, i))).includes(name));
  } catch (err) {
    return !isAbsent(err);
  }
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

/**
 * Whether a key that the walk did not list is really gone, so its record may be deleted.
 * @param {ReturnType<typeof walkConcepts>} walked @param {string} root @param {string} key
 */
export function isGone(walked, root, key) {
  if (!walked.complete || walked.keys.has(key)) return false;
  if (walked.hidden.some((dir) => key === dir || key.startsWith(`${dir}/`))) return false;
  // Looked at again at the last moment, because the file may have been created since the walk.
  return !hasEntry(root, key);
}

/**
 * What a sync needs to know about one file, read from its text.
 * @param {string} key @param {ReturnType<typeof readConceptFile>} got
 * @returns {{ skip?: true, reason?: string, hash?: string } & Partial<ReturnType<typeof classifyText>>}
 * `skip`: never synced. `reason`: cannot be sent, and why.
 */
function conceptFacts(key, got) {
  if (got.text === null) return got.invalid ? { reason: got.invalid } : { skip: true };
  if ((key === STATUS_KEY && isUnderivedStatus(got.text)) || isLocalOnly(key, got.text)) return { skip: true };
  if (BAD_CONTROL.test(got.text)) return { reason: "control" };
  return { hash: sha256(got.text), ...classifyText(key, got.text) };
}

/**
 * @typedef {{
 *   fileFacts: (path: string, stamp: [number, number, number]) => any,
 *   setFileFacts: (path: string, stamp: [number, number, number], facts: any) => void,
 *   lastFacts: (path: string) => any,
 * }} FileCache What is known about unchanged files (the sync ledger).
 */

/**
 * Every syncable file in the bundle with its hash and classification. A file whose stamp the cache
 * knows is not read. Which files exist always comes from the walk, never from the cache.
 * @param {string} root
 * @param {FileCache | null} [cache] Without one, every file is read.
 * @returns {{ files: Array<{ key: string, kind: string, hash: string } & ReturnType<typeof classifyText>>, unsendable: Array<{ key: string, reason: string }>, walked: ReturnType<typeof walkConcepts> }}
 */
export function listLocalConcepts(root, cache = null) {
  const walked = walkConcepts(root);
  const files = [];
  const unsendable = [];
  for (const key of walked.keys) if (!walked.files.has(key)) unsendable.push({ key, reason: "type" });
  for (const key of walked.files) {
    const abs = join(root, ...key.split("/"));
    // Taken before the read, so an edit in between makes the stored stamp stale, never wrong.
    const st = readStat(abs);
    if (st === null) continue;
    const stamp = st ? fileStamp(st) : null;
    let facts = stamp && cache ? cache.fileFacts(key, stamp) : null;
    if (!facts) {
      const got = readConceptFile(abs);
      facts = conceptFacts(key, got);
      if (stamp && got.invalid !== "unreadable") cache?.setFileFacts(key, stamp, facts);
    }
    if (facts.reason) unsendable.push({ key, reason: facts.reason });
    else if (!facts.skip) files.push({ key, kind: kindForKey(key), hash: facts.hash, own: facts.own, explicit: facts.explicit, at: facts.at });
  }
  return { files, unsendable, walked };
}

/**
 * Validates a pulled live record before anything is written. Returns a reason on failure.
 * @param {{ key?: unknown, kind?: unknown, hash?: unknown, body?: unknown }} c
 * @returns {string | null}
 */
export function pulledConceptProblem(c) {
  if (!isConceptKey(c.key)) return "key";
  if (kindForKey(c.key) !== c.kind) return "kind";
  if (typeof c.body !== "string" || typeof c.hash !== "string") return "body";
  if (Buffer.byteLength(c.body) > MAX_CONCEPT_BYTES) return "size";
  if (BAD_CONTROL.test(c.body)) return "control";
  if (sha256(c.body) !== c.hash) return "hash";
  return null;
}

/**
 * Free path for a copy of `key` under `dir`. An existing copy is never overwritten: a numeric
 * suffix is added before `.md`, so a second conflict on one file keeps both copies.
 * @param {string} root @param {string} key @param {string} dir Folder under the bundle.
 * @returns {{ rel: string, dest: string }} Bundle-relative and absolute path; its folder exists.
 */
function freeCopyPath(root, key, dir) {
  const stem = key.slice(0, -3);
  let rel = `${dir}/${key}`;
  for (let n = 2; existsSync(join(root, ...rel.split("/"))); n += 1) rel = `${dir}/${stem}-${n}.md`;
  const dest = join(root, ...rel.split("/"));
  mkdirSync(dirname(dest), { recursive: true });
  return { rel, dest };
}

/**
 * Copies the local version to `conflicts/<key>`. It is a copy and not a move, so a write that
 * fails afterwards (a full disk) never leaves the record missing, which would read as a delete.
 * @param {string} root @param {string} key @param {string} abs
 * @returns {string} The bundle-relative path of the copy.
 */
export function copyToConflicts(root, key, abs) {
  const { rel, dest } = freeCopyPath(root, key, CONFLICTS_DIR);
  retryTransient(() => copyFileSync(abs, dest));
  return rel;
}

/**
 * Writes pulled bytes at a key, replacing whatever is there atomically.
 * @param {string} root @param {string} key @param {string} text
 */
export function writeConceptFile(root, key, text) {
  const abs = safeConceptPath(root, key);
  if (!abs) throw new Error(`unsafe path: ${key}`);
  mkdirSync(dirname(abs), { recursive: true });
  writeAtomic(abs, text);
}

/**
 * Removes a synced file because another device deleted it. The file is moved to
 * `conflicts/deleted/<key>` so a wrong delete can be undone, and any directories it leaves empty
 * go (never the kind directories).
 * @param {string} root @param {string} key
 * @returns {string | null} Where the copy went, or null when the path was not safe.
 */
export function removeConceptFile(root, key) {
  const abs = safeConceptPath(root, key);
  if (!abs) return null;
  const { rel: copy, dest } = freeCopyPath(root, key, DELETED_DIR);
  retryTransient(() => renameSync(abs, dest));
  const parts = key.split("/");
  for (let n = parts.length - 1; n > 1; n -= 1) {
    try {
      rmdirSync(join(root, ...parts.slice(0, n)));
    } catch {
      break;
    }
  }
  return copy;
}

/**
 * Raises the one `verify` item for a conflicted path. A repeat conflict on the same path reuses
 * an open item and reopens a resolved one, so repeated syncs never pile up duplicates.
 * @param {string} root @param {string} key @param {string} copyRel Where this device kept its version.
 * @returns {boolean} Whether a new or reopened item was written.
 */
export function raiseConflictItem(root, key, copyRel) {
  const title = `${SYNC_CONFLICT_PREFIX}${key}`;
  const body =
    `Two devices changed ${key} before they synced. The synced version is at ${key}. ` +
    `The device that found the conflict kept its own version at ${copyRel} (that folder is never synced or searched). ` +
    "Compare the two, keep what matters, delete the copy, then resolve this item.";
  const existing = findAttention(root, { title });
  if (existing && existing.status !== "resolved") return false;
  try {
    if (existing) updateAttention(root, existing.path, { status: "open", body });
    else {
      // The default slug is cut at 60 characters, so long paths could collide. Hash the key instead.
      const slug = `sync-conflict-${slugify(key).slice(0, 36)}-${sha256(key).slice(0, 8)}`;
      writeAttention(root, { title, kind: "verify", tags: ["sync"], body, visibility: "private", slug, syncLocal: true });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Number of conflict copies waiting under `conflicts/`.
 * @param {string} root
 * @returns {number}
 */
export function countConflictCopies(root) {
  const walk = (dir) => {
    let n = 0;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const e of entries) {
      if (e.isDirectory()) n += walk(join(dir, e.name));
      else if (e.isFile() && e.name.endsWith(".md")) n += 1;
    }
    return n;
  };
  // Files removed by a delete from another device are a safety net, not a conflict to resolve.
  return walk(join(root, CONFLICTS_DIR)) - walk(join(root, DELETED_DIR));
}
