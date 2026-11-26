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
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { findAttention, parseFrontmatter, slugify, updateAttention, writeAttention } from "./okf.mjs";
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

/**
 * Frontmatter lines of a record, or null when it has none that parse. A UTF-8 BOM and leading blank
 * lines are skipped first, because editors add them and a parser that trips on them would let a
 * private record look public. Only used to classify; the stored bytes are never changed.
 * @param {string} text
 * @returns {string[] | null}
 */
function frontmatterLines(text) {
  const m = String(text).replace(/^\uFEFF/, "").replace(/^(?:[ \t]*\r?\n)+/, "").match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  return m ? m[1].split(/\r?\n/) : null;
}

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
 * `team` or `private` for one record (Appendix B). Fails closed: a record is `team` only when its
 * frontmatter parses and nothing in it asks for privacy, with keys and values compared without
 * regard to case or surrounding whitespace, and any duplicate key able to make it private.
 * A personal project is always private, and so is `status/current.md`, which lists the titles of
 * private records.
 *
 * `teamLinkedAt` (ISO time, team projects only) keeps history private (Appendix C addendum 1): a
 * record whose frontmatter `timestamp` is missing, unreadable or before that moment stays
 * `private` unless its frontmatter says `visibility: team`.
 * @param {string} key @param {string} text
 * @param {{ personal?: boolean, teamLinkedAt?: string | null }} [opts]
 * @returns {"team" | "private"}
 */
export function visibilityOf(key, text, { personal = false, teamLinkedAt = null } = {}) {
  if (personal || key === STATUS_KEY) return "private";
  const pairs = frontmatterPairs(text);
  if (!pairs) return "private";
  if (teamLinkedAt) {
    const cutoff = Date.parse(teamLinkedAt);
    const explicit = pairs.some(([k, v]) => k === "visibility" && v === "team");
    const stamp = pairs.find(([k]) => k === "timestamp")?.[1] ?? "";
    // normalizeValue lowercases, which is harmless for an ISO timestamp.
    const at = Date.parse(stamp.toUpperCase());
    if (!explicit && (!Number.isFinite(cutoff) || !Number.isFinite(at) || at < cutoff)) return "private";
  }
  for (const [k, v] of pairs) {
    if (k === "visibility" && v !== "team") return "private";
    if (k === "kind" && key.startsWith("attention/") && (v === "direction" || v === "concern")) return "private";
    if (k === "from") return "private";
    if (k === "redact" && ["false", "no", "off", "0"].includes(v)) return "private";
  }
  return "team";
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
export function portabilityProblem(key) {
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

/**
 * Reads a synced file. `text` is null when the file is absent; `invalid` is set for a file that
 * is not valid UTF-8 or is too large to send. A directory or link at the path counts as invalid.
 * @param {string} abs
 * @returns {{ text: string | null, invalid?: "encoding" | "size" | "type" }}
 */
export function readConceptFile(abs) {
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return { text: null };
  }
  if (!st.isFile()) return { text: null, invalid: "type" };
  if (st.size > MAX_CONCEPT_BYTES) return { text: null, invalid: "size" };
  const buf = readFileSync(abs);
  const text = buf.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(buf)) return { text: null, invalid: "encoding" };
  return { text };
}

/**
 * Every syncable file in the bundle, hashed. `present` holds every key that exists on disk,
 * including files that cannot be sent, so a file that cannot be read never turns into a delete.
 * `complete` is false when a directory could not be listed; deletes are skipped then.
 * @param {string} root
 * @returns {{ files: Array<{ key: string, kind: string, text: string, hash: string }>, present: Set<string>, unsendable: Array<{ key: string, reason: string }>, complete: boolean }}
 */
export function listLocalConcepts(root) {
  const files = [];
  const present = new Set();
  const unsendable = [];
  let complete = true;
  const visit = (key) => {
    const abs = safeConceptPath(root, key);
    if (!abs) return;
    const got = readConceptFile(abs);
    present.add(key);
    if (got.text === null) {
      if (got.invalid) unsendable.push({ key, reason: got.invalid });
      return;
    }
    if (key === STATUS_KEY && isUnderivedStatus(got.text)) return;
    if (isLocalOnly(key, got.text)) return;
    if (BAD_CONTROL.test(got.text)) {
      unsendable.push({ key, reason: "control" });
      return;
    }
    files.push({ key, kind: kindForKey(key), text: got.text, hash: sha256(got.text) });
  };
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(root, ...rel.split("/")), { withFileTypes: true });
    } catch (err) {
      if (err?.code !== "ENOENT") complete = false;
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith(".") || isTimeSidecarName(e.name)) continue;
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(next);
      else if (e.isFile() && isConceptKey(next)) visit(next);
    }
  };
  for (const dir of Object.keys(KIND_BY_DIR)) walk(dir);
  if (existsSync(join(root, "status", "current.md"))) visit(STATUS_KEY);
  return { files, present, unsendable, complete };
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
 * Moves the local version to `conflicts/<key>`. An existing copy is never overwritten: a numeric
 * suffix is added before `.md`, so a second conflict on one file keeps both copies.
 * @param {string} root @param {string} key @param {string} abs
 * @param {string} [dir] Folder under the bundle that receives the copy.
 * @returns {string} The bundle-relative path of the copy.
 */
export function moveToConflicts(root, key, abs, dir = CONFLICTS_DIR) {
  const stem = key.slice(0, -3);
  let rel = `${dir}/${key}`;
  for (let n = 2; existsSync(join(root, ...rel.split("/"))); n += 1) rel = `${dir}/${stem}-${n}.md`;
  const dest = join(root, ...rel.split("/"));
  mkdirSync(dirname(dest), { recursive: true });
  renameSync(abs, dest);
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
  const copy = moveToConflicts(root, key, abs, DELETED_DIR);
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
