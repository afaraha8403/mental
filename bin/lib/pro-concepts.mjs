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
  unlinkSync,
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
 * `team` or `private` for one record (Appendix B). A personal project is always private.
 * @param {string} key @param {string} text @param {{ personal?: boolean }} [opts]
 * @returns {"team" | "private"}
 */
export function visibilityOf(key, text, { personal = false } = {}) {
  if (personal) return "private";
  const { data } = parseFrontmatter(text);
  if (String(data.visibility ?? "").trim().toLowerCase() === "private") return "private";
  if (key.startsWith("attention/") && ["direction", "concern"].includes(String(data.kind ?? "").trim())) return "private";
  if (String(data.from ?? "").trim() !== "") return "private";
  if (String(data.redact ?? "").trim().toLowerCase() === "false") return "private";
  return "team";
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
 * @returns {string} The bundle-relative path of the copy.
 */
export function moveToConflicts(root, key, abs) {
  const stem = key.slice(0, -3);
  let rel = `${CONFLICTS_DIR}/${key}`;
  for (let n = 2; existsSync(join(root, ...rel.split("/"))); n += 1) rel = `${CONFLICTS_DIR}/${stem}-${n}.md`;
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
 * Deletes a synced file and any directories that it leaves empty (never the kind directories).
 * @param {string} root @param {string} key
 */
export function deleteConceptFile(root, key) {
  const abs = safeConceptPath(root, key);
  if (!abs) return;
  unlinkSync(abs);
  const parts = key.split("/");
  for (let n = parts.length - 1; n > 1; n -= 1) {
    try {
      rmdirSync(join(root, ...parts.slice(0, n)));
    } catch {
      break;
    }
  }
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
      writeAttention(root, { title, kind: "verify", tags: ["sync"], body, visibility: "private", slug });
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
  return walk(join(root, CONFLICTS_DIR));
}
