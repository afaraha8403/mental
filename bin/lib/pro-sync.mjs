/**
 * Mental Pro sync: journal hops (M1) and decision, attention, note and status files (M2). Pure
 * local logic plus calls through `pro-client.mjs`. Nothing here opens a socket itself.
 *
 * Data shapes:
 * - Wire body of a hop: `<YYYY-MM-DD>\n<heading>\n<normalized body>` (LF only).
 *   Its sha256 is both the record `hash` and the record `key`, so a key is
 *   `sha256(fileDate + "\n" + hopIdentity)`.
 * - SyncLedger: table `sync_ledger(project, key, base_hash, seq)` plus
 *   `sync_state(project, last_seq)` in the rebuildable sqlite cache.
 * - SyncState: `<cache>/<uuid>.pro-sync.json`, the last run's outcome, read by `pro status`.
 */
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withFileLock, writeAtomic } from "./atomic.mjs";
import { getPersonalRestoredAt, getPersonalServerProject, loadBindings, markBindingPurged, markBindingTeamLinked, setBindingServerProject, setPersonalServerProject } from "./bindings.mjs";
import { syncDbPath, loadDatabaseSync, reindexBundle } from "./index.mjs";
import { hopIdentity, journalHops, parseFrontmatter, stringifyFrontmatter } from "./okf.mjs";
import {
  STATUS_KEY,
  foldKey,
  isConceptKey,
  isSyncConflictItem,
  kindForKey,
  listLocalConcepts,
  moveToConflicts,
  parentBlocked,
  portabilityProblem,
  pulledConceptProblem,
  raiseConflictItem,
  readConceptFile,
  removeConceptFile,
  safeConceptPath,
  sha256,
  visibilityOf,
  writeConceptFile,
} from "./pro-concepts.mjs";
import { ProError } from "./pro-client.mjs";
import { ensurePeerDir, isSafeId, listPeerKeys, removePeerFile, safeMkdirs } from "./pro-team.mjs";
import { chooseProfile } from "./pro-profile.mjs";
import { loadEnvSecretValues, scanForUpload } from "./redact.mjs";
import { parsePresenceKey, validatePresence } from "./team-presence.mjs";
import { resolveBundle } from "./resolve.mjs";
import { cacheMentalDir } from "./watermark.mjs";

/** Minimum gap between two background sync spawns for one project. */
export const BACKGROUND_INTERVAL_MS = 60_000;
/** At most one forced (`mental focus`) background sync per project in this window. */
const FORCED_FLOOR_MS = 10_000;

/** A background lock older than this belongs to a crashed run. */
const LOCK_STALE_MS = 120_000;
const PUSH_BATCH = 500;
/** The server accepts 4 MB per push; stay under it so one large record cannot sink a batch. */
const PUSH_BATCH_BYTES = 3_500_000;
const MASS_DELETE_COUNT = 20;
const MASS_DELETE_FRACTION = 0.25;
/** A fraction of the project is only a mass delete once at least this many records go. */
const MASS_DELETE_FLOOR = 5;
const MAX_REJECTED_KEYS = 100;
/** Longest absolute path a pulled record may be written to. */
const MAX_PATH_BYTES = 1024;
const PULL_PAGE_LIMIT = 500;
const PULL_LIMIT_FLOOR = 50;
/** A hostile or broken server cannot keep one sync pulling forever. */
const MAX_PULL_PAGES = 1000;
const MAX_PULL_BYTES = 256 * 1024 * 1024;
const MAX_HOP_BYTES = 1024 * 1024;
const MAX_QUOTA_KEYS = 100;
// C0 except \n and \t, DEL, and C1. A pulled heading or body with these could move the cursor or
// rewrite the screen when printed, so it is refused instead of cleaned.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
/** Reason on a held record: a restore brought back a file the server had already deleted. */
export const RESTORED_DELETED = "restored_deleted";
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
 * Every hop in the bundle's dated journal files. A hop that cannot be sent (control characters, a
 * malformed heading) is left out of the result and, when `invalid` is given, listed there.
 * @param {string} root
 * @param {Array<{ date: string, time: string | null, kinds: string[] }>} [invalid]
 * @returns {Array<{ date: string, heading: string, wire: string, key: string, text: string }>}
 */
export function listLocalHops(root, invalid) {
  const dir = join(root, "journal");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const m = name.match(DATED_FILE_RE);
    if (!m) continue;
    const { data, body } = parseFrontmatter(lf(readFileSync(join(dir, name), "utf8")));
    const explicitTeam = String(data.visibility ?? "").trim().toLowerCase() === "team";
    for (const hop of journalHops(body)) {
      const wire = hopWireBody(m[1], hop);
      const parsed = parseHopWire(wire);
      if (!parsed) {
        const bad = wire.includes("\r") || CONTROL_CHARS.test(wire) ? "control" : "invalid";
        invalid?.push({ date: m[1], time: String(hop.heading).match(/^\d{1,2}:\d{2}/)?.[0] ?? null, kinds: [bad] });
        continue;
      }
      out.push({ date: m[1], heading: parsed.heading, wire, key: hopKey(wire), text: `${parsed.heading}\n${parsed.rest}`, explicitTeam });
    }
  }
  return out;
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
 * Adds a pulled hop to `journal/<date>.md` in heading-time order.
 * Inserting a hop that is already there changes no byte. The frontmatter timestamp
 * moves only when a hop is added. Never writes a "(from backup)" heading.
 * @param {string} root
 * @param {string} wire
 * @param {{ now?: Date }} [opts]
 * @returns {{ added: boolean, invalid?: boolean, path?: string }}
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
      return { added: true, path: relPath };
    }
    const raw = readFileSync(file, "utf8");
    const crlf = raw.includes("\r\n");
    const { data, body } = parseFrontmatter(lf(raw));
    const key = hopKey(wire);
    if (journalHops(body).some((h) => hopKey(hopWireBody(date, h)) === key)) return { added: false, path: relPath };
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
    data.timestamp = now.toISOString();
    const text = stringifyFrontmatter(data, nextBody);
    writeAtomic(file, crlf ? text.replace(/\n/g, "\r\n") : text);
    return { added: true, path: relPath };
  });
}

/**
 * Removes one hop, by record key, from the dated journal files of a PeerOverlay folder. A journal
 * file left with no hop is deleted. An unknown key changes nothing.
 * @param {string} root
 * @param {string} key
 * @returns {boolean} Whether a hop was removed.
 */
export function removeHop(root, key) {
  const dir = join(root, "journal");
  if (!/^[0-9a-f]{64}$/.test(key)) return false;
  try {
    if (!lstatSync(dir).isDirectory()) return false;
  } catch {
    return false;
  }
  for (const name of readdirSync(dir)) {
    const m = name.match(DATED_FILE_RE);
    if (!m) continue;
    const file = join(dir, name);
    try {
      if (!lstatSync(file).isFile()) continue;
    } catch {
      continue;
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
      const text = stringifyFrontmatter(data, parts.join("## "));
      writeAtomic(file, crlf ? text.replace(/\n/g, "\r\n") : text);
      return true;
    });
    if (removed) return true;
  }
  return false;
}

/**
 * Sync ledger in the rebuildable sqlite cache. Without `node:sqlite` it is a no-op store
 * (`persistent` is false): hop sync stays correct because every step is idempotent, but concept
 * sync is skipped, because without a base hash every edit would look like a conflict.
 * A row's `baseHash` is the hash both sides last agreed on, or `"-"` when the server holds a tombstone.
 * @param {string} home
 * @param {string} localId
 * @param {string} serverProjectId
 * @param {NodeJS.ProcessEnv} env
 */
export function openLedger(home, localId, serverProjectId, env) {
  const DatabaseSync = loadDatabaseSync();
  /** @type {import("node:sqlite").DatabaseSync | null} */
  let db = null;
  if (DatabaseSync) {
    try {
      const file = syncDbPath(home, localId, env);
      mkdirSync(dirname(file), { recursive: true });
      db = new DatabaseSync(file);
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec(
        "CREATE TABLE IF NOT EXISTS sync_ledger (project TEXT NOT NULL, key TEXT NOT NULL, base_hash TEXT NOT NULL, seq INTEGER NOT NULL, visibility TEXT NOT NULL DEFAULT 'private', PRIMARY KEY (project, key));" +
          "CREATE TABLE IF NOT EXISTS sync_state (project TEXT PRIMARY KEY, last_seq INTEGER NOT NULL);" +
          "CREATE TABLE IF NOT EXISTS sync_held (project TEXT NOT NULL, key TEXT NOT NULL, seq INTEGER NOT NULL, visibility TEXT NOT NULL, PRIMARY KEY (project, key));" +
          "CREATE TABLE IF NOT EXISTS sync_meta (project TEXT PRIMARY KEY, completed_at TEXT NOT NULL);",
      );
      // A cache from the M1 CLI has no visibility column. That CLI pulled every change and ignored
      // the record kinds it did not know, so its cursor is past records this CLI must fetch. The
      // column and the cursor reset change together, once; re-applying what is already local is idempotent.
      if (!db.prepare("PRAGMA table_info(sync_ledger)").all().some((c) => c.name === "visibility")) {
        db.exec("BEGIN IMMEDIATE");
        try {
          db.exec("ALTER TABLE sync_ledger ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'");
          db.exec("UPDATE sync_state SET last_seq = 0");
          db.exec("COMMIT");
        } catch {
          try {
            db.exec("ROLLBACK");
          } catch {
            // another process finished the migration first
          }
        }
      }
    } catch {
      db = null;
    }
  }
  const getRow = db?.prepare("SELECT base_hash, seq, visibility FROM sync_ledger WHERE project = ? AND key = ?");
  const setRow = db?.prepare("INSERT OR REPLACE INTO sync_ledger (project, key, base_hash, seq, visibility) VALUES (?, ?, ?, ?, ?)");
  const toRow = (row) => ({ baseHash: String(row.base_hash), seq: Number(row.seq), visibility: row.visibility === "team" ? "team" : "private" });
  return {
    persistent: db !== null,
    /** @param {string} key @returns {{ baseHash: string, seq: number, visibility: "team" | "private" } | null} */
    get(key) {
      const row = getRow?.get(serverProjectId, key);
      return row ? toRow(row) : null;
    },
    /** @param {string} key @param {string} baseHash @param {number} seq @param {"team" | "private"} [visibility] */
    set(key, baseHash, seq, visibility = "private") {
      if (!isSeq(seq)) throw malformedSeq("ledger");
      setRow?.run(serverProjectId, key, baseHash, seq, visibility);
    },
    /** Every row of this project, by key. */
    all() {
      const out = new Map();
      for (const row of db?.prepare("SELECT key, base_hash, seq, visibility FROM sync_ledger WHERE project = ?").all(serverProjectId) ?? []) {
        out.set(String(row.key), toRow(row));
      }
      return out;
    },
    lastSeq() {
      const row = db?.prepare("SELECT last_seq FROM sync_state WHERE project = ?").get(serverProjectId);
      return row ? Number(row.last_seq) : 0;
    },
    /** @param {number} seq */
    setLastSeq(seq) {
      if (!isSeq(seq)) throw malformedSeq("cursor");
      db?.prepare("INSERT OR REPLACE INTO sync_state (project, last_seq) VALUES (?, ?)").run(serverProjectId, seq);
    },
    /** Files a restore brought back that the server holds a tombstone for (Appendix F4). */
    heldAll() {
      return (db?.prepare("SELECT key, seq, visibility FROM sync_held WHERE project = ?").all(serverProjectId) ?? []).map((r) => ({
        key: String(r.key), seq: Number(r.seq), visibility: /** @type {"team" | "private"} */ (r.visibility === "team" ? "team" : "private"),
      }));
    },
    /** @param {string} key @param {number} seq @param {"team" | "private"} visibility */
    hold(key, seq, visibility) {
      if (!isSeq(seq)) throw malformedSeq("held");
      db?.prepare("INSERT OR REPLACE INTO sync_held (project, key, seq, visibility) VALUES (?, ?, ?, ?)").run(serverProjectId, key, seq, visibility);
    },
    /** @param {string} key */
    unhold(key) {
      db?.prepare("DELETE FROM sync_held WHERE project = ? AND key = ?").run(serverProjectId, key);
    },
    /** ISO time the last sync finished its pull, or null. */
    completedAt() {
      const row = db?.prepare("SELECT completed_at FROM sync_meta WHERE project = ?").get(serverProjectId);
      return row ? String(row.completed_at) : null;
    },
    /** @param {string} at */
    markCompleted(at) {
      db?.prepare("INSERT OR REPLACE INTO sync_meta (project, completed_at) VALUES (?, ?)").run(serverProjectId, at);
    },
    close() {
      try {
        db?.close();
      } catch {
        // cache only
      }
    },
  };
}

/**
 * True for a sequence number a server may legitimately send: a non-negative safe integer.
 * `Number.isInteger` alone accepts 1e300, which would poison the stored cursor for good.
 * @param {unknown} n
 */
export function isSeq(n) {
  return Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;
}

/** @param {string} what @returns {ProError} */
function malformedSeq(what) {
  return new ProError("bad_response", `The server sent a malformed sequence number (${what}). Nothing was stored from it.`);
}

/**
 * Forgets everything the ledger knows about one server project (`mental project unlink`).
 * Local files and server data are untouched.
 * @param {string} home @param {string} localId @param {string} serverProjectId @param {NodeJS.ProcessEnv} env
 */
export function forgetLedger(home, localId, serverProjectId, env) {
  const DatabaseSync = loadDatabaseSync();
  const file = syncDbPath(home, localId, env);
  if (!DatabaseSync || !existsSync(file)) return;
  try {
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      for (const sql of ["DELETE FROM sync_ledger WHERE project = ?", "DELETE FROM sync_state WHERE project = ?", "DELETE FROM sync_held WHERE project = ?", "DELETE FROM sync_meta WHERE project = ?"]) {
        try {
          db.prepare(sql).run(serverProjectId);
        } catch {
          // table not created yet: nothing to forget
        }
      }
    } finally {
      db.close();
    }
  } catch {
    // cache only
  }
}

/**
 * @typedef {{ date: string, time: string | null, kinds: string[] }} HeldHop
 * @typedef {{ path: string, kinds: string[] }} HeldRecord
 * @typedef {{ key: string, reason: string }} RejectedRecord
 * @typedef {{
 *   at: string,
 *   mode: "foreground" | "background",
 *   ok: boolean,
 *   error: { code: string, message: string } | null,
 *   serverProjectId: string | null,
 *   pushed: number,
 *   pulled: number,
 *   rejected: number,
 *   held: HeldHop[],
 *   heldRecords?: HeldRecord[],
 *   deletesHeld?: number,
 *   pullDeletesHeld?: number,
 *   rejectedRecords?: RejectedRecord[],
 *   records?: ConceptCounts,
 *   quotaExceeded?: { count: number, keys: string[] },
 *   partial?: "stalled" | "limit" | null,
 * }} SyncState
 */

/** @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env */
const cachePath = (home, id, env, suffix) => join(cacheMentalDir(home, env), `${id}.pro-sync.${suffix}`);

/**
 * Last recorded sync outcome for a project, or null.
 * @param {string} home
 * @param {string} id
 * @param {NodeJS.ProcessEnv} env
 * @returns {SyncState | null}
 */
export function readSyncState(home, id, env) {
  try {
    return JSON.parse(readFileSync(cachePath(home, id, env, "json"), "utf8"));
  } catch {
    return null;
  }
}

/** @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env @param {SyncState} state */
export function writeSyncState(home, id, env, state) {
  try {
    writeAtomic(cachePath(home, id, env, "json"), `${JSON.stringify(state)}\n`);
  } catch {
    // state is a convenience; a read-only cache must not fail a sync
  }
}

/**
 * @typedef {{
 *   personal?: boolean,
 *   confirmDeletes?: boolean,
 *   acceptDeletes?: boolean,
 *   keepRestored?: boolean,
 * }} ConceptOptions
 * `personal` makes every record private. `confirmDeletes` lets held deletes through.
 * `acceptDeletes` and `keepRestored` settle restored files the server deleted (Appendix F4).
 *
 * @typedef {{
 *   pushed: number, pulled: number, deletedLocal: number, deletedRemote: number,
 *   conflicts: number, restored: number,
 * }} ConceptCounts
 */

/** Splits changes into requests of at most 500 changes and about 3.5 MB of bodies. */
function* pushBatches(changes) {
  let batch = [];
  let bytes = 0;
  for (const c of changes) {
    const size = typeof c.body === "string" ? Buffer.byteLength(c.body) : 0;
    if (batch.length > 0 && (batch.length >= PUSH_BATCH || bytes + size > PUSH_BATCH_BYTES)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(c);
    bytes += size;
  }
  if (batch.length > 0) yield batch;
}

/**
 * Whether a number of deletes crosses the mass-delete guard: more than 20, or at least 5 and more
 * than 25% of the live concept records. Hops never count. Applies to pushed and pulled deletes.
 * @param {number} deletes @param {number} liveConcepts
 */
export function deletesNeedConfirmation(deletes, liveConcepts) {
  return deletes > MASS_DELETE_COUNT || (deletes >= MASS_DELETE_FLOOR && deletes > liveConcepts * MASS_DELETE_FRACTION);
}

/** Terminal-safe version of a key that came from the server. */
// eslint-disable-next-line no-control-regex
const printable = (key) => String(key).replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 512);

/**
 * Pushes unsent local hops and changed concept files, then pulls and applies the server's changes.
 * @param {{
 *   home: string, env: NodeJS.ProcessEnv, localId: string, root: string, gitRoot: string | null,
 *   serverProjectId: string, client: ReturnType<import("./pro-client.mjs").createProClient>, pageLimit?: number,
 *   concepts?: ConceptOptions | null,
 *   restoredAt?: string | null,
 *   team?: { projectDir: string, linkedAt?: string | null } | null,
 * }} opts
 * `pageLimit` is the first `changes` page size (default 500); tests lower it.
 * `team` marks a team project: hops go out as `team`, and records that other members wrote are
 * written to the PeerOverlay under `team.projectDir` instead of the bundle.
 * `concepts` turns on decision, attention, note and status sync; without it only hops sync.
 * @returns {Promise<{ pushed: number, pulled: number, rejected: number, rejectedRecords: RejectedRecord[], held: HeldHop[], heldRecords: HeldRecord[], deletesHeld: number, pullDeletesHeld: number, reconcile: boolean, records: ConceptCounts, lastSeq: number, quotaExceeded: { count: number, keys: string[] }, partial: "stalled" | "limit" | null, peers: { written: number, removed: number, presence: number, authors: string[] } }>}
 * `pushed` and `pulled` count hops and concept files together. `quotaExceeded.count` is every
 * record the server refused with `quota_exceeded`; `keys` lists the first 100.
 * `partial` says why the pull stopped before the server had nothing more.
 * `reconcile` says this run pulled first and held restored files that the server had deleted.
 * @throws {import("./pro-client.mjs").ProError}
 */
export async function syncHops({ home, env, localId, root, gitRoot, serverProjectId, client, pageLimit = PULL_PAGE_LIMIT, concepts = null, team = null, restoredAt = null }) {
  const ledger = openLedger(home, localId, serverProjectId, env);
  try {
    const envValues = loadEnvSecretValues(gitRoot);
    const conceptsOn = Boolean(concepts) && ledger.persistent;
    const personal = concepts?.personal === true;
    /** @type {HeldHop[]} */
    const held = [];
    /** @type {HeldRecord[]} */
    const heldRecords = [];
    /** @type {ConceptCounts} */
    const records = { pushed: 0, pulled: 0, deletedLocal: 0, deletedRemote: 0, conflicts: 0, restored: 0 };
    let deletesHeld = 0;
    let pullDeletesHeld = 0;
    let rejected = 0;
    /** @type {RejectedRecord[]} */
    const rejectedRecords = [];
    /** Counts a refused record and names it (first 100), so the user can see what was left out. */
    const reject = (key, reason) => {
      rejected += 1;
      if (rejectedRecords.length < MAX_REJECTED_KEYS) rejectedRecords.push({ key: printable(key), reason });
    };
    /** Keys by case- and Unicode-folded form, for refusing a pulled key that names an existing file. */
    const foldIndex = new Map();
    const remember = (key) => {
      const f = foldKey(key);
      const set = foldIndex.get(f) ?? new Set();
      set.add(key);
      foldIndex.set(f, set);
    };
    const collides = (key) => [...(foldIndex.get(foldKey(key)) ?? [])].some((k) => k !== key);
    let touchedLocal = false;
    const acceptDeletes = concepts?.acceptDeletes === true;
    const keepRestored = concepts?.keepRestored === true && !acceptDeletes;
    /** Keys of restored files the server deleted that this run must not push (Appendix F4). */
    const heldKeys = new Set();
    /**
     * Settles a restored file that meets a server tombstone, with no ledger row or a row of "-". `--accept-deletes`
     * moves it to conflicts/deleted/, `--keep-restored` lets it be re-created, otherwise it is held.
     * @returns {"accepted" | "kept" | "held"}
     */
    const settleRestored = (key, seq, vis) => {
      if (acceptDeletes) {
        removeConceptFile(root, key);
        ledger.set(key, "-", seq, vis);
        ledger.unhold(key);
        heldKeys.delete(key);
        records.deletedLocal += 1;
        touchedLocal = true;
        return "accepted";
      }
      if (keepRestored) {
        ledger.set(key, "-", seq, vis);
        ledger.unhold(key);
        heldKeys.delete(key);
        return "kept";
      }
      ledger.hold(key, seq, vis);
      heldKeys.add(key);
      return "held";
    };
    // Reconcile mode (Appendix F4): this project was restored since its last completed sync, or has no
    // ledger yet. It pulls first, so a record another device deleted is seen before anything is pushed.
    let reconcile = false;
    if (conceptsOn) {
      for (const h of ledger.heldAll()) {
        const abs = safeConceptPath(root, h.key);
        const cur = abs ? readConceptFile(abs) : { text: null };
        if (cur.text === null && !cur.invalid) {
          ledger.set(h.key, "-", h.seq, h.visibility);
          ledger.unhold(h.key);
        } else settleRestored(h.key, h.seq, h.visibility);
      }
      const stamp = Date.parse(restoredAt ?? "");
      const done = Date.parse(ledger.completedAt() ?? "");
      const rows = ledger.all();
      const local = listLocalConcepts(root);
      reconcile = heldKeys.size > 0 || (rows.size === 0 && local.files.length > 0) || (Number.isFinite(stamp) && !(stamp <= done));
      if (reconcile) {
        for (const key of rows.keys()) remember(key);
        for (const key of local.present) remember(key);
      }
    }
    /** @type {Array<{ key: string, kind: string, visibility: string, base: string | null, hash: string, body?: string, deleted?: true }>} */
    const outgoing = [];
    /** Builds the push list. Runs after any reconcile pull, so it sees the ledger that pull left. */
    const buildOutgoing = () => {
      /** @type {HeldHop[]} */
      const unsendableHops = [];
      for (const hop of listLocalHops(root, unsendableHops)) {
        if (ledger.get(hop.key)) continue;
        const scan = scanForUpload(hop.text, { envValues });
        if (scan.hit) {
          // The title can carry the secret, so a held hop is named by date and time only.
          held.push({ date: hop.date, time: hop.heading.match(/^\d{1,2}:\d{2}/)?.[0] ?? null, kinds: scan.kinds });
          continue;
        }
        const hopVisibility = team && !hopIsHistory(hop, team.linkedAt) ? "team" : "private";
        outgoing.push({ key: hop.key, kind: "hop", visibility: hopVisibility, base: null, hash: hop.key, body: hop.wire });
      }
      held.push(...unsendableHops);

      if (conceptsOn) {
        const rows = ledger.all();
        const local = listLocalConcepts(root);
        for (const key of rows.keys()) remember(key);
        for (const key of local.present) remember(key);
        for (const f of local.files) {
          const row = rows.get(f.key);
          if (row && row.baseHash === f.hash) continue;
          if (heldKeys.has(f.key)) continue;
          // A file the ledger already calls deleted that reappears in reconcile mode came back from a restore.
          if (reconcile && row?.baseHash === "-" && settleRestored(f.key, row.seq, row.visibility) !== "kept") continue;
          // The key is sent too, so it is scanned with the body.
          const scan = scanForUpload(`${f.key}\n${f.text}`, { envValues });
          if (scan.hit) {
            heldRecords.push({ path: f.key, kinds: scan.kinds });
            continue;
          }
          outgoing.push({ key: f.key, kind: f.kind, visibility: visibilityOf(f.key, f.text, { personal, teamLinkedAt: team?.linkedAt ?? null }), base: row ? row.baseHash : null, hash: f.hash, body: f.text });
        }
        for (const u of local.unsendable) heldRecords.push({ path: u.key, kinds: [u.reason] });
        if (local.complete) {
          const tombstones = [];
          for (const [key, row] of rows) {
            if (row.baseHash === "-" || !isConceptKey(key) || local.present.has(key)) continue;
            tombstones.push({ key, kind: kindForKey(key), visibility: row.visibility, base: row.baseHash, hash: "-", deleted: /** @type {const} */ (true) });
          }
          const live = [...rows].filter(([key, r]) => r.baseHash !== "-" && isConceptKey(key)).length;
          if (tombstones.length > 0 && !concepts?.confirmDeletes && deletesNeedConfirmation(tombstones.length, live)) deletesHeld = tombstones.length;
          // First in line, so a full space can never starve a delete behind creates it refuses.
          else outgoing.unshift(...tombstones);
        }
      }

    };

    let pushed = 0;
    const quotaExceeded = { count: 0, keys: /** @type {string[]} */ ([]) };

    /** Settles a concept the server holds differently from this device. Neither side is lost. */
    const settleConflict = (key, server) => {
      const abs = safeConceptPath(root, key);
      const problem = pulledConceptProblem({ key, kind: kindForKey(key), hash: server.hash, body: server.body });
      if (!abs || problem) {
        reject(key, problem ?? "key");
        return;
      }
      const vis = visibilityOf(key, server.body, { personal });
      const cur = readConceptFile(abs);
      if (cur.text === server.body) {
        ledger.set(key, server.hash, server.seq, vis);
        return;
      }
      const exists = cur.text !== null || Boolean(cur.invalid);
      // Status is a disposable snapshot and sync notices are regenerable; a clash on either is
      // settled by taking the server's version, which loses nothing worth keeping.
      const silent = key === STATUS_KEY || isSyncConflictItem(key, server.body) || (cur.text !== null && isSyncConflictItem(key, cur.text));
      let copy = null;
      if (exists && !silent) copy = moveToConflicts(root, key, abs);
      writeConceptFile(root, key, server.body);
      ledger.set(key, server.hash, server.seq, vis);
      touchedLocal = true;
      records.pulled += 1;
      if (copy) {
        records.conflicts += 1;
        raiseConflictItem(root, key, copy);
      }
    };

    /** @returns {object | null} A change to send again, when the conflict is only a recreate. */
    const resolvePushConflict = (change, server) => {
      if (server.deleted === true) {
        // A file that meets a tombstone in reconcile mode came back from a backup.
        if (reconcile && !change.deleted && settleRestored(change.key, server.seq, change.visibility) !== "kept") return null;
        ledger.set(change.key, "-", server.seq, change.visibility);
        return change.deleted ? null : { ...change, base: "-" };
      }
      const problem = pulledConceptProblem({ key: change.key, kind: change.kind, hash: server.hash, body: server.body });
      if (problem) {
        reject(change.key, problem);
        return null;
      }
      const vis = visibilityOf(change.key, server.body, { personal });
      if (change.deleted) {
        // The server's copy was edited after this device last saw it. The edit wins over the delete.
        writeConceptFile(root, change.key, server.body);
        ledger.set(change.key, server.hash, server.seq, vis);
        touchedLocal = true;
        records.restored += 1;
        return null;
      }
      if (server.hash === change.hash) {
        ledger.set(change.key, server.hash, server.seq, change.visibility);
        return null;
      }
      settleConflict(change.key, server);
      return null;
    };

    /** Set when the server answers 402 `pro_lapsed` (grace period): pushes stop, the pull below still runs. */
    let paused = null;
    const pushOrPause = async (batch) => {
      try {
        return await client.push(serverProjectId, batch);
      } catch (err) {
        if (!(err instanceof ProError) || err.code !== "pro_lapsed") throw err;
        paused = { reason: "pro_lapsed", graceUntil: err.graceUntil, count: outgoing.length };
        return null;
      }
    };
    const runPush = async () => {
      let pending = outgoing;
      for (let round = 0; round < 2 && pending.length > 0; round += 1) {
        /** @type {typeof outgoing} */
        const retries = [];
        for (const whole of pushBatches(pending)) {
          // Once the space is full, only deletes still go out: they free room and are never refused.
          const batch = quotaExceeded.count > 0 ? whole.filter((c) => c.deleted) : whole;
          if (batch.length === 0) continue;
          const res = await pushOrPause(batch);
          if (!res) break;
          const sent = new Map(batch.map((c) => [c.key, c]));
          for (const r of Array.isArray(res.results) ? res.results : []) {
            const change = typeof r?.key === "string" ? sent.get(r.key) : undefined;
            if (!change) continue;
            if (r.status === "ok" && !isSeq(r.seq)) throw malformedSeq("push result");
            if (r.status === "conflict" && r.server?.hash && !isSeq(r.server.seq)) throw malformedSeq("push conflict");
            if (r.status === "ok") {
              ledger.set(change.key, change.deleted ? "-" : change.hash, r.seq, change.visibility === "team" ? "team" : "private");
              if (change.deleted) records.deletedRemote += 1;
              else {
                pushed += 1;
                if (change.kind !== "hop") records.pushed += 1;
              }
            } else if (r.status === "conflict" && r.server?.hash) {
              if (change.kind === "hop") {
                // A hop key is its own content hash, so a conflict means the server already holds it.
                ledger.set(change.key, r.server.hash, r.server.seq);
              } else {
                const again = resolvePushConflict(change, r.server);
                if (again) retries.push(again);
              }
            } else {
              if (r.status === "rejected" && r.code === "quota_exceeded") {
                rejected += 1;
                quotaExceeded.count += 1;
                if (quotaExceeded.keys.length < MAX_QUOTA_KEYS) quotaExceeded.keys.push(change.key);
              } else reject(change.key, typeof r.code === "string" ? r.code : "rejected");
            }
          }
        }
        pending = paused ? [] : retries;
      }
    };

    let myAccount = null;
    /** Pulled concept records are applied only when this account wrote them (teams arrive in M3). */
    const isMine = async (c) => {
      if (typeof c.author_id !== "string") return false;
      myAccount ??= String((await client.me())?.account?.id ?? "");
      return myAccount !== "" && c.author_id === myAccount;
    };

    const peers = { written: 0, removed: 0, presence: 0, authors: /** @type {Set<string>} */ (new Set()) };
    /** Fold indexes of what each peer folder already holds, built on first use. */
    const peerFolds = new Map();

    /**
     * Writes one record of another team member into the PeerOverlay. Never touches the bundle or the
     * ledger: the overlay is a read-only cache that is never pushed.
     */
    const applyPeer = (c) => {
      if (!team) return;
      if (!isSafeId(c.author_id)) {
        reject(c.key, "author");
        return;
      }
      peers.authors.add(c.author_id);
      // Another member's status is private by definition.
      if (c.kind === "status") return;
      if (c.visibility !== "team") {
        reject(c.key, "visibility");
        return;
      }
      const dir = ensurePeerDir(team.projectDir, c.author_id);
      if (!dir) {
        reject(c.key, "overlay");
        return;
      }
      if (c.kind === "presence") {
        applyPeerPresence(dir, c);
        return;
      }
      if (c.kind === "hop") {
        if (c.deleted === true) {
          // A retraction can name a hop this device never held: that is a no-op, and never a mass delete.
          if (c.hash !== "-") reject(c.key, "invalid");
          else if (removeHop(dir, c.key)) peers.removed += 1;
          return;
        }
        if (typeof c.body !== "string") return;
        if (c.key !== c.hash || sha256(c.body) !== c.hash || Buffer.byteLength(c.body) > MAX_HOP_BYTES) {
          reject(c.key, "invalid");
          return;
        }
        try {
          safeMkdirs(dir, ["journal"]);
        } catch {
          reject(c.key, "overlay");
          return;
        }
        const r = insertHop(dir, c.body);
        if (r.invalid) reject(c.key, "invalid");
        else if (r.added) peers.written += 1;
        return;
      }
      if (c.kind !== "decision" && c.kind !== "attention" && c.kind !== "note") return;
      if (c.deleted === true) {
        if (c.hash !== "-" || kindForKey(c.key) !== c.kind) {
          reject(c.key, "invalid");
          return;
        }
        if (removePeerFile(dir, c.key)) peers.removed += 1;
        return;
      }
      const problem = pulledConceptProblem(c);
      if (problem) {
        reject(c.key, problem);
        return;
      }
      const abs = safeConceptPath(dir, c.key);
      if (!abs) {
        reject(c.key, "key");
        return;
      }
      if (portabilityProblem(c.key) || Buffer.byteLength(abs) > MAX_PATH_BYTES) {
        reject(c.key, "portability");
        return;
      }
      let folds = peerFolds.get(c.author_id);
      if (!folds) {
        folds = new Map();
        for (const k of listPeerKeys(dir)) folds.set(foldKey(k), k);
        peerFolds.set(c.author_id, folds);
      }
      const held = folds.get(foldKey(c.key));
      if (held !== undefined && held !== c.key) {
        reject(c.key, "collision");
        return;
      }
      if (parentBlocked(dir, c.key)) {
        reject(c.key, "blocked");
        return;
      }
      // A record that asks for privacy in its own text never lands here, whatever the server labelled it.
      if (visibilityOf(c.key, c.body) !== "team") {
        reject(c.key, "private");
        return;
      }
      const cur = readConceptFile(abs);
      if (cur.invalid === "type") {
        reject(c.key, "type");
        return;
      }
      folds.set(foldKey(c.key), c.key);
      if (cur.text === c.body) return;
      writeConceptFile(dir, c.key, c.body);
      peers.written += 1;
    };

    /**
     * Stores a teammate's presence as `presence.json` in their overlay folder: the strictly validated
     * body plus the server's own timestamp and hash (the author's `updatedAt` is only a claim).
     */
    const applyPeerPresence = (dir, c) => {
      // One file per device (`presence/<deviceId>.json`); the legacy account-wide key keeps `presence.json`.
      const pk = parsePresenceKey(c.key);
      if (!pk) {
        reject(c.key, "key");
        return;
      }
      const file = pk.deviceId ? join(dir, "presence", `${pk.deviceId}.json`) : join(dir, "presence.json");
      if (c.deleted === true) {
        try {
          unlinkSync(file);
          peers.presence += 1;
        } catch {
          // none stored
        }
        return;
      }
      if (typeof c.body !== "string" || sha256(c.body) !== c.hash) {
        reject(c.key, "invalid");
        return;
      }
      const presence = validatePresence(c.body);
      if (!presence) {
        reject(c.key, "invalid");
        return;
      }
      if (pk.deviceId) {
        try {
          safeMkdirs(dir, ["presence"]);
        } catch {
          reject(c.key, "overlay");
          return;
        }
      }
      try {
        if (JSON.parse(readFileSync(file, "utf8"))?.hash === c.hash) return;
      } catch {
        // not stored yet
      }
      const at = Number.isFinite(c.updated_at) && c.updated_at > 0 ? Math.min(c.updated_at, Date.now()) : Date.now();
      writeAtomic(file, `${JSON.stringify({ hash: c.hash, at, presence })}\n`);
      peers.presence += 1;
    };

    /** Deletes from other devices, held back until the whole pull is known (see the end of the loop). */
    let pendingDeletes = [];

    /** Applies one pulled concept record to the bundle (Appendix B, "Applying a pulled change"). */
    const applyPulledConcept = async (c) => {
      if (!(await isMine(c))) return;
      const vis = c.visibility === "team" ? "team" : "private";
      if (c.deleted === true) {
        if (c.hash !== "-" || kindForKey(c.key) !== c.kind) {
          reject(c.key, "invalid");
          return;
        }
      } else {
        const problem = pulledConceptProblem(c);
        if (problem) {
          reject(c.key, problem);
          return;
        }
      }
      const abs = safeConceptPath(root, c.key);
      if (!abs) {
        reject(c.key, "key");
        return;
      }
      if (portabilityProblem(c.key) || Buffer.byteLength(abs) > MAX_PATH_BYTES) {
        reject(c.key, "portability");
        return;
      }
      if (collides(c.key)) {
        reject(c.key, "collision");
        return;
      }
      if (parentBlocked(root, c.key)) {
        reject(c.key, "blocked");
        return;
      }
      remember(c.key);
      if (c.deleted !== true && heldKeys.delete(c.key)) ledger.unhold(c.key);
      const row = ledger.get(c.key);
      const base = row ? row.baseHash : null;
      const cur = readConceptFile(abs);
      if (cur.invalid === "type") {
        reject(c.key, "type");
        return;
      }
      const exists = cur.text !== null || Boolean(cur.invalid);
      const curHash = cur.text !== null ? sha256(cur.text) : cur.invalid ? `!${cur.invalid}` : null;
      if (c.deleted === true) {
        if (exists && curHash === base) {
          pendingDeletes.push({ key: c.key, seq: c.seq, vis });
          return;
        }
        // A restored file the server deleted is never re-created on its own (Appendix F4).
        if (reconcile && exists) {
          settleRestored(c.key, c.seq, vis);
          return;
        }
        // A changed local file stays. The ledger now says "tombstoned", so the next push recreates it.
        ledger.set(c.key, "-", c.seq, vis);
        return;
      }
      if (row && base === c.hash) {
        ledger.set(c.key, base, c.seq, vis);
        return;
      }
      if (exists && curHash === c.hash) {
        ledger.set(c.key, c.hash, c.seq, vis);
        return;
      }
      if (!exists || curHash === base) {
        writeConceptFile(root, c.key, c.body);
        ledger.set(c.key, c.hash, c.seq, vis);
        records.pulled += 1;
        touchedLocal = true;
        return;
      }
      settleConflict(c.key, { hash: c.hash, body: c.body, seq: c.seq });
    };

    /** One full pull from the stored cursor. Reconcile mode runs it twice: before and after the push. */
    const runPull = async () => {
      pullDeletesHeld = 0;
      pendingDeletes = [];
      let since = ledger.lastSeq();
      let pulled = 0;
      let limit = Math.max(1, pageLimit);
      let pages = 0;
      let bytes = 0;
      /** @type {"stalled" | "limit" | null} */
      let partial = null;
      for (;;) {
        if (pages >= MAX_PULL_PAGES || bytes >= MAX_PULL_BYTES) {
          partial = "limit";
          break;
        }
        pages += 1;
        let res;
        try {
          res = await client.changes(serverProjectId, since, limit);
        } catch (err) {
          // One retry with a smaller page: a server that 500s on a big page often copes with half.
          if (!(err instanceof ProError) || err.status !== 500) throw err;
          limit = Math.max(PULL_LIMIT_FLOOR, Math.floor(limit / 2));
          res = await client.changes(serverProjectId, since, limit);
        }
        const changes = Array.isArray(res.changes) ? res.changes : [];
        // Checked before anything is applied, so one bad page changes neither the cursor nor the ledger.
        if (!isSeq(res.last_seq)) throw malformedSeq("last_seq");
        for (const c of changes) if (!isSeq(c?.seq)) throw malformedSeq("change seq");
        const before = since;
        for (const c of changes) {
          since = Math.max(since, c.seq);
          if (typeof c.body === "string") bytes += Buffer.byteLength(c.body);
          // One record that cannot be applied is named and skipped. Letting it throw would leave the
          // cursor behind it, and the same record would stop every later sync.
          try {
            if (team && !(await isMine(c))) {
              applyPeer(c);
              continue;
            }
            if (conceptsOn && (c.kind === "decision" || c.kind === "attention" || c.kind === "note" || c.kind === "status")) {
              await applyPulledConcept(c);
              continue;
            }
            if (c.kind !== "hop" || c.deleted || typeof c.body !== "string") continue;
            if (c.key !== c.hash || sha256(c.body) !== c.hash || Buffer.byteLength(c.body) > MAX_HOP_BYTES) {
              reject(c.key, "invalid");
              continue;
            }
            const r = insertHop(root, c.body);
            if (r.invalid) {
              reject(c.key, "invalid");
              continue;
            }
            if (r.added) {
              pulled += 1;
              touchedLocal = true;
            }
            ledger.set(c.key, c.hash, c.seq);
          } catch (err) {
            // A broken connection or cache is not this record's fault: stop, so the cursor stays put.
            if (err instanceof ProError || err?.code === "ERR_SQLITE_ERROR") throw err;
            reject(c.key, "error");
          }
        }
        if (!res.more || changes.length === 0) {
          since = Math.max(since, res.last_seq);
          break;
        }
        if (since <= before) {
          partial = "stalled";
          break;
        }
      }
      let storedSince = since;
      if (pendingDeletes.length > 0) {
        const live = [...ledger.all()].filter(([key, r]) => r.baseHash !== "-" && isConceptKey(key)).length;
        if (!concepts?.confirmDeletes && deletesNeedConfirmation(pendingDeletes.length, live)) {
          pullDeletesHeld = pendingDeletes.length;
          // The held tombstones must come again on the next pull, so the cursor stops just before the first.
          storedSince = Math.max(0, Math.min(since, ...pendingDeletes.map((d) => d.seq)) - 1);
        } else {
          for (const d of pendingDeletes) {
            removeConceptFile(root, d.key);
            ledger.set(d.key, "-", d.seq, d.vis);
            records.deletedLocal += 1;
            touchedLocal = true;
          }
        }
      }
      ledger.setLastSeq(storedSince);
      return { pulled, partial, storedSince };
    };

    let pulled = 0;
    if (reconcile) pulled += (await runPull()).pulled;
    buildOutgoing();
    await runPush();
    const tail = await runPull();
    pulled += tail.pulled;
    const { partial, storedSince } = tail;
    // A pull that stopped early has not seen every tombstone, so reconcile mode must run again.
    if (conceptsOn && partial === null) ledger.markCompleted(new Date().toISOString());
    for (const h of ledger.heldAll()) heldRecords.push({ path: h.key, kinds: [RESTORED_DELETED] });
    if (touchedLocal && !personal) reindexBundle({ root, id: localId, home, env });
    return {
      pushed, pulled: pulled + records.pulled, rejected, rejectedRecords, held, heldRecords, deletesHeld, pullDeletesHeld, reconcile, records, lastSeq: storedSince, quotaExceeded, partial, paused,
      peers: { written: peers.written, removed: peers.removed, presence: peers.presence, authors: [...peers.authors] },
    };
  } finally {
    ledger.close();
  }
}

/**
 * Takes the per-project background lock. Returns a release function, or null when another
 * run holds it.
 * @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env
 * @returns {(() => void) | null}
 */
export function acquireBackgroundLock(home, id, env) {
  const lock = cachePath(home, id, env, "lock");
  mkdirSync(dirname(lock), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lock, "wx");
      writeFileSync(fd, `${process.pid}\n`);
      closeSync(fd);
      return () => {
        try {
          unlinkSync(lock);
        } catch {
          // already gone
        }
      };
    } catch (err) {
      if (err?.code !== "EEXIST") return null;
      try {
        if (Date.now() - statSync(lock).mtimeMs < LOCK_STALE_MS) return null;
        unlinkSync(lock);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * What a sync run works on: a git-bound project, or the non-git personal bundle.
 * @typedef {{
 *   where: import("./resolve.mjs").WhereData,
 *   localId: string,
 *   name: string,
 *   origin: string | null,
 *   serverProjectId: string | null,
 *   personal: boolean,
 *   teamLinkedAt?: string | null,
 *   purgedFrom?: string | null,
 *   proProfile?: string | null,
 *   restoredAt?: string | null,
 * }} ProTarget
 */

/** Id used for the personal bundle's cache files. A UUID binding can never equal it. */
export const PERSONAL_LOCAL_ID = "personal";

/**
 * Resolves the bundle for a Pro command.
 * @param {{ cwd: string, home: string, env: NodeJS.ProcessEnv, dir?: string | null, write?: boolean }} ctx
 * @returns {{ ok: true, data: ProTarget } | { ok: false, error: { code: string, message: string, hint?: string } }}
 */
export function resolveProTarget({ cwd, home, env, dir = null, write = false }) {
  const resolved = resolveBundle({ cwd, home, env, dir, write });
  if (!resolved.ok) return resolved;
  const where = resolved.data;
  if (where.id) {
    const binding = loadBindings(home).bindings.find((b) => b.id === where.id);
    if (binding) {
      return { ok: true, data: { where, localId: where.id, name: binding.name, origin: binding.origins?.[0] ?? null, serverProjectId: binding.serverProjectId ?? null, personal: false, teamLinkedAt: binding.teamLinkedAt ?? null, purgedFrom: binding.purgedFrom ?? null, proProfile: binding.proProfile ?? null, restoredAt: binding.restoredAt ?? null } };
    }
  } else if (where.mode === "personal") {
    return { ok: true, data: { where, localId: PERSONAL_LOCAL_ID, name: "personal", origin: null, serverProjectId: getPersonalServerProject(home), personal: true, proProfile: loadBindings(home).personal?.proProfile ?? null, restoredAt: getPersonalRestoredAt(home) } };
  }
  return { ok: false, error: { code: "no-project", message: "This directory is not bound to a Mental project.", hint: "Run `mental where` inside a git repository first." } };
}

/**
 * Stores or clears the link from a target to a Pro project.
 * @param {string} home @param {ProTarget} target @param {string | null} serverProjectId
 */
export function setTargetLink(home, target, serverProjectId) {
  if (target.personal) setPersonalServerProject(home, serverProjectId);
  else setBindingServerProject(home, target.localId, serverProjectId);
}

/** Removes the last-run state file of a project. @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env */
export function clearSyncState(home, id, env) {
  try {
    unlinkSync(cachePath(home, id, env, "json"));
  } catch {
    // none recorded
  }
}

/**
 * Starts a detached `mental sync --background` after a successful command, at most once per
 * 60 s per project. Does nothing without valid credentials and a linked project. Never throws
 * and never waits: the calling command's output and exit code are not affected.
 * `force` skips the 60 s gap (`mental focus` wants its claim out now) but keeps a 10 s floor and never starts while a run holds the lock.
 * @param {{ cwd: string, home: string | null, env: NodeJS.ProcessEnv, dir?: string | null, force?: boolean }} ctx
 * @returns {boolean} Whether a process was spawned.
 */
export function maybeStartBackgroundSync({ cwd, home, env, dir = null, force = false }) {
  try {
    if (!home || env.MENTAL_PRO_BACKGROUND === "0") return false;
    const target = resolveProTarget({ cwd, home, env, dir });
    if (!target.ok || !target.data.serverProjectId) return false;
    // Only the pinned profile counts: a project pinned to a missing profile never syncs as another.
    if (!chooseProfile(home, { pinned: target.data.proProfile }).ok) return false;
    const id = target.data.localId;
    const stamp = cachePath(home, id, env, "stamp");
    if (!force && existsSync(stamp) && Date.now() - statSync(stamp).mtimeMs < BACKGROUND_INTERVAL_MS) return false;
    if (force) {
      // A forced start still has a floor: a loop of `mental focus` must not spawn a process per call.
      // The run that holds the lock, or the next trigger after the floor, carries the change.
      const forced = cachePath(home, id, env, "forced");
      if (existsSync(forced) && Date.now() - statSync(forced).mtimeMs < FORCED_FLOOR_MS) return false;
      const lock = cachePath(home, id, env, "lock");
      if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs < LOCK_STALE_MS) return false;
      mkdirSync(dirname(forced), { recursive: true });
      writeFileSync(forced, `${new Date().toISOString()}\n`);
    }
    mkdirSync(dirname(stamp), { recursive: true });
    writeFileSync(stamp, `${new Date().toISOString()}\n`);
    utimesSync(stamp, new Date(), new Date());
    const cli = fileURLToPath(new URL("../cli.mjs", import.meta.url));
    const args = [cli, "sync", "--background"];
    if (dir) args.push("--dir", dir);
    spawn(process.execPath, args, { cwd, env, detached: true, stdio: "ignore", windowsHide: true }).unref();
    return true;
  } catch {
    return false;
  }
}
