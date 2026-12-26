/**
 * Sync ledger of Mental Pro: what this computer and the server last agreed on, in the rebuildable
 * sqlite cache (`<uuid>.sqlite`). Pure local storage; nothing here opens a socket.
 *
 * Data shapes, all per server project unless noted:
 * - `sync_ledger`: key → `baseHash` (the hash both sides last agreed on, `"-"` for a tombstone),
 *   `seq`, `visibility`, `sharedFrom` (the join under which teammates get it, null when they do not, 0
 *   when a newer version took its place) and `teamAsked`. For a private hop, `teamAsked` means that its
 *   day already said `visibility: team` here when the private record arrived: someone asked for
 *   privacy elsewhere, and only a new mark may undo that.
 * - `sync_baseline`: keys that were on this computer before it knew of the join, and that the server
 *   does not have yet. They are never shared by themselves.
 * - `sync_state.last_seq`: the pull cursor.
 * - `sync_inbox`: records that were pulled but not applied yet (deletes waiting for the end of the
 *   pull or for a confirmation, records the disk refused). The cursor may move past them.
 * - `sync_held`: files a restore brought back that the server had deleted.
 * - `sync_info`: small facts: `account`, `reconcile` (the unfinished re-read), `restored`, `purged`
 *   (the server's purge mark when that re-read began), `root` (which folder the rows describe),
 *   `guard` (how many live records there were when deletes were held), `join` (the join that the
 *   baseline belongs to), `team` (where the next read of the teammates' notes goes on; without it the
 *   teammates' folder says nothing and is emptied).
 * - `sync_seen`: keys met so far by an unfinished re-read.
 * - `sync_files` (per bundle): what one version of a file says, so an unchanged file is not read again.
 *   It lives in this database on purpose: ledger and cache are always lost together.
 */
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { isSettled, sameStamp } from "./file-stamp.mjs";
import { loadDatabaseSync, syncDbPath } from "./index.mjs";
import { ProError } from "./pro-client.mjs";

/** Bump when the meaning of a cached file fact changes; older rows are then ignored. */
const FILE_FACTS_VERSION = 3;
/** Finished pages are written at most this often; the last one is always written. */
const FLUSH_GAP_MS = 250;
const TABLES = ["sync_ledger", "sync_state", "sync_held", "sync_meta", "sync_inbox", "sync_info", "sync_seen", "sync_baseline"];
/** The stamp of no file. @type {[number, number, number]} */
const NEVER = [-1, -1, -1];
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sync_ledger (project TEXT NOT NULL, key TEXT NOT NULL, base_hash TEXT NOT NULL, seq INTEGER NOT NULL, visibility TEXT NOT NULL DEFAULT 'private', shared_from INTEGER, team_asked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project, key));
CREATE TABLE IF NOT EXISTS sync_state (project TEXT PRIMARY KEY, last_seq INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sync_held (project TEXT NOT NULL, key TEXT NOT NULL, seq INTEGER NOT NULL, visibility TEXT NOT NULL, PRIMARY KEY (project, key));
CREATE TABLE IF NOT EXISTS sync_meta (project TEXT PRIMARY KEY, completed_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_inbox (project TEXT NOT NULL, author TEXT NOT NULL, key TEXT NOT NULL, reason TEXT NOT NULL, change TEXT NOT NULL, PRIMARY KEY (project, author, key));
CREATE TABLE IF NOT EXISTS sync_info (project TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (project, k));
CREATE TABLE IF NOT EXISTS sync_seen (project TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (project, key));
CREATE TABLE IF NOT EXISTS sync_baseline (project TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (project, key));
CREATE TABLE IF NOT EXISTS sync_files (path TEXT PRIMARY KEY, version INTEGER NOT NULL, mtime REAL NOT NULL, ctime REAL NOT NULL, size INTEGER NOT NULL, facts TEXT NOT NULL);
`;

/**
 * True for a sequence number a server may legitimately send: a non-negative safe integer.
 * `Number.isInteger` alone accepts 1e300, which would poison the stored cursor for good.
 * @param {unknown} n
 */
export function isSeq(n) {
  return Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;
}

/** @param {string} what Which number was bad. @returns {ProError} */
export function malformedSeq(what) {
  return new ProError("bad_response", `The server sent a malformed sequence number (${what}). Nothing was stored from it.`);
}

const cacheError = (err) => new ProError("cache_error", `Mental could not use its local sync cache (${err?.message ?? err}). Nothing was lost; the next sync tries again.`);

/** Adds the columns that older caches lack. Each step runs once. @param {import("node:sqlite").DatabaseSync} db */
function upgrade(db) {
  const has = (name) => db.prepare("PRAGMA table_info(sync_ledger)").all().some((c) => c.name === name);
  if (has("visibility") && has("shared_from")) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // A cache from the M1 CLI has no visibility column. That CLI pulled every change and ignored
    // the record kinds it did not know, so its cursor is past records this CLI must fetch.
    if (!has("visibility")) {
      db.exec("ALTER TABLE sync_ledger ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'");
      db.exec("UPDATE sync_state SET last_seq = 0");
    }
    if (!has("shared_from")) {
      db.exec("ALTER TABLE sync_ledger ADD COLUMN shared_from INTEGER");
      db.exec("ALTER TABLE sync_ledger ADD COLUMN team_asked INTEGER NOT NULL DEFAULT 0");
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Opens the database and reads it, moving a damaged one aside once.
 * @template T
 * @param {string} file
 * @param {(db: import("node:sqlite").DatabaseSync | null) => T} read
 * @returns {{ db: import("node:sqlite").DatabaseSync | null, stored: T }}
 */
function openDatabase(file, read) {
  const DatabaseSync = loadDatabaseSync();
  if (!DatabaseSync) return { db: null, stored: read(null) };
  mkdirSync(dirname(file), { recursive: true });
  for (let attempt = 0; ; attempt += 1) {
    let db = null;
    try {
      db = new DatabaseSync(file);
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec(SCHEMA);
      upgrade(db);
      return { db, stored: read(db) };
    } catch (err) {
      try {
        db?.close();
      } catch {
        // already unusable
      }
      const code = Number(err?.errcode) & 0xff;
      if (attempt > 0 || (code !== SQLITE_CORRUPT && code !== SQLITE_NOTADB)) throw cacheError(err);
      try {
        renameSync(file, `${file}.damaged`);
      } catch (moveErr) {
        throw cacheError(moveErr);
      }
    }
  }
}

/**
 * @typedef {{ baseHash: string, seq: number, visibility: "team" | "private", sharedFrom: number | null, teamAsked: boolean }} LedgerRow
 * @typedef {{ author: string, key: string, reason: string, change: any }} InboxItem
 */

const inboxId = (author, key) => `${author}\n${key}`;

/** Everything stored for one server project. @param {import("node:sqlite").DatabaseSync | null} db @param {string} project */
function readStored(db, project) {
  const select = (sql) => db?.prepare(sql).all(project) ?? [];
  const team = (v) => /** @type {"team" | "private"} */ (v === "team" ? "team" : "private");
  /** @type {Map<string, InboxItem>} */
  const inbox = new Map();
  for (const r of select("SELECT author, key, reason, change FROM sync_inbox WHERE project = ?")) {
    inbox.set(inboxId(r.author, r.key), { author: String(r.author), key: String(r.key), reason: String(r.reason), change: JSON.parse(String(r.change)) });
  }
  return {
    /** @type {Map<string, LedgerRow>} */
    rows: new Map(
      select("SELECT key, base_hash, seq, visibility, shared_from, team_asked FROM sync_ledger WHERE project = ?").map((r) => [
        String(r.key),
        { baseHash: String(r.base_hash), seq: Number(r.seq), visibility: team(r.visibility), sharedFrom: r.shared_from === null ? null : Number(r.shared_from), teamAsked: Number(r.team_asked) === 1 },
      ]),
    ),
    held: new Map(select("SELECT key, seq, visibility FROM sync_held WHERE project = ?").map((r) => [String(r.key), { seq: Number(r.seq), visibility: team(r.visibility) }])),
    info: new Map(select("SELECT k, v FROM sync_info WHERE project = ?").map((r) => [String(r.k), String(r.v)])),
    seen: new Set(select("SELECT key FROM sync_seen WHERE project = ?").map((r) => String(r.key))),
    baseline: new Set(select("SELECT key FROM sync_baseline WHERE project = ?").map((r) => String(r.key))),
    inbox,
    cursor: Number(select("SELECT last_seq FROM sync_state WHERE project = ?")[0]?.last_seq ?? 0),
    completedAt: select("SELECT completed_at FROM sync_meta WHERE project = ?")[0]?.completed_at ?? null,
  };
}

/**
 * Opens the ledger of one server project. Everything is read into memory once and written back in
 * one transaction by `checkpoint` and `close`, so only the process that holds the sync lock may use it.
 * Without `node:sqlite` it is a store that forgets (`persistent` is false): hop sync stays correct
 * because every step is idempotent, but concept sync is skipped, because without a base hash every
 * edit would look like a conflict. A damaged database is moved to `<file>.damaged` and rebuilt.
 * @param {string} home
 * @param {string} localId
 * @param {string} serverProjectId
 * @param {NodeJS.ProcessEnv} env
 * @param {{ check: () => void } | null} [lock] The sync lock. A run that lost it must not write its
 * older view over the one of the run that took over, so every write asks first and is dropped.
 * @throws {ProError} `cache_error` when the database exists but cannot be used (locked, disk full).
 */
export function openLedger(home, localId, serverProjectId, env, lock = null) {
  const { db, stored } = openDatabase(syncDbPath(home, localId, env), (d) => readStored(d, serverProjectId));
  const { rows, held, info, seen, inbox, baseline } = stored;
  let { cursor, completedAt } = stored;
  /** @type {Map<string, { stamp: [number, number, number], facts: any }> | null} */
  let files = null;
  const loadFiles = () => {
    if (files) return files;
    files = new Map();
    try {
      for (const r of db?.prepare("SELECT path, mtime, ctime, size, facts FROM sync_files WHERE version = ?").all(FILE_FACTS_VERSION) ?? []) {
        files.set(String(r.path), { stamp: [Number(r.mtime), Number(r.ctime), Number(r.size)], facts: JSON.parse(String(r.facts)) });
      }
    } catch {
      files.clear();
    }
    return files;
  };

  /** Work for the next write, by a key that makes a later write replace an earlier one. */
  /** @type {Map<string, [string, ...any[]]>} */
  let dirty = new Map();
  const later = (id, sql, ...params) => {
    if (db) dirty.set(id, [sql, ...params]);
  };
  let flushedAt = 0;
  const flush = () => {
    if (!db || dirty.size === 0) return;
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        lock?.check();
        const statements = new Map();
        for (const [sql, ...params] of dirty.values()) {
          let st = statements.get(sql);
          if (!st) statements.set(sql, (st = db.prepare(sql)));
          st.run(...params);
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    } catch (err) {
      if (!(err instanceof ProError)) throw cacheError(err);
      dirty = new Map();
      throw err;
    }
    dirty = new Map();
    flushedAt = Date.now();
  };

  const ledger = {
    persistent: db !== null,
    /** @param {string} key @returns {LedgerRow | null} */
    get: (key) => rows.get(key) ?? null,
    /**
     * @param {string} key @param {string} baseHash @param {number} seq @param {"team" | "private"} [visibility]
     * @param {{ sharedFrom?: number | null, teamAsked?: boolean }} [team]
     */
    set(key, baseHash, seq, visibility = "private", { sharedFrom = null, teamAsked = false } = {}) {
      if (!isSeq(seq)) throw malformedSeq("ledger");
      const was = rows.get(key);
      if (was && was.baseHash === baseHash && was.seq === seq && was.visibility === visibility && was.sharedFrom === sharedFrom && was.teamAsked === teamAsked) return;
      rows.set(key, { baseHash, seq, visibility, sharedFrom, teamAsked });
      later(`row ${key}`, "INSERT OR REPLACE INTO sync_ledger (project, key, base_hash, seq, visibility, shared_from, team_asked) VALUES (?, ?, ?, ?, ?, ?, ?)", serverProjectId, key, baseHash, seq, visibility, sharedFrom, teamAsked ? 1 : 0);
    },
    /** Forgets one key. @param {string} key */
    drop(key) {
      if (rows.delete(key)) later(`row ${key}`, "DELETE FROM sync_ledger WHERE project = ? AND key = ?", serverProjectId, key);
    },
    /** Whether the server holds a live record of this key, as far as this computer knows. @param {string} key */
    isLive: (key) => rows.has(key) && rows.get(key)?.baseHash !== "-",
    /** Every row of this project, by key. */
    all: () => new Map(rows),
    lastSeq: () => cursor,
    /** @param {number} seq */
    setLastSeq(seq) {
      if (!isSeq(seq)) throw malformedSeq("cursor");
      if (seq === cursor) return;
      cursor = seq;
      later("cursor", "INSERT OR REPLACE INTO sync_state (project, last_seq) VALUES (?, ?)", serverProjectId, seq);
    },
    /** @param {string} key */
    isHeld: (key) => held.has(key),
    heldAll: () => [...held].map(([key, h]) => ({ key, seq: h.seq, visibility: /** @type {"team" | "private"} */ (h.visibility) })),
    /** @param {string} key @param {number} seq @param {"team" | "private"} visibility */
    hold(key, seq, visibility) {
      if (!isSeq(seq)) throw malformedSeq("held");
      const was = held.get(key);
      if (was && was.seq === seq && was.visibility === visibility) return;
      held.set(key, { seq, visibility });
      later(`held ${key}`, "INSERT OR REPLACE INTO sync_held (project, key, seq, visibility) VALUES (?, ?, ?, ?)", serverProjectId, key, seq, visibility);
    },
    /** @param {string} key */
    unhold(key) {
      if (held.delete(key)) later(`held ${key}`, "DELETE FROM sync_held WHERE project = ? AND key = ?", serverProjectId, key);
    },
    /** Records pulled but not applied yet, oldest first. */
    inboxAll: () => [...inbox.values()].sort((a, b) => a.change.seq - b.change.seq),
    /** @param {string} author @param {string} key */
    inboxHas: (author, key) => inbox.has(inboxId(author, key)),
    /** @param {string} author @param {string} key @returns {InboxItem | null} */
    inboxGet: (author, key) => inbox.get(inboxId(author, key)) ?? null,
    /** @param {string} author Empty for this account's own records. @param {any} change @param {string} reason */
    inboxPut(author, change, reason) {
      const id = inboxId(author, change.key);
      const was = inbox.get(id);
      if (was && was.reason === reason && was.change.seq === change.seq) return;
      inbox.set(id, { author, key: change.key, reason, change });
      later(`inbox ${id}`, "INSERT OR REPLACE INTO sync_inbox (project, author, key, reason, change) VALUES (?, ?, ?, ?, ?)", serverProjectId, author, change.key, reason, JSON.stringify(change));
    },
    /** @param {string} author @param {string} key */
    inboxDrop(author, key) {
      const id = inboxId(author, key);
      if (inbox.delete(id)) later(`inbox ${id}`, "DELETE FROM sync_inbox WHERE project = ? AND author = ? AND key = ?", serverProjectId, author, key);
    },
    /** @param {"account" | "reconcile" | "restored" | "purged" | "root" | "guard" | "join" | "team"} k @returns {string | null} */
    info: (k) => info.get(k) ?? null,
    /** @param {"account" | "reconcile" | "restored" | "purged" | "root" | "guard" | "join" | "team"} k @param {string | null} v */
    setInfo(k, v) {
      if ((info.get(k) ?? null) === v) return;
      if (v === null) {
        info.delete(k);
        later(`info ${k}`, "DELETE FROM sync_info WHERE project = ? AND k = ?", serverProjectId, k);
      } else {
        info.set(k, v);
        later(`info ${k}`, "INSERT OR REPLACE INTO sync_info (project, k, v) VALUES (?, ?, ?)", serverProjectId, k, v);
      }
    },
    inboxClear() {
      for (const { author, key } of [...inbox.values()]) ledger.inboxDrop(author, key);
    },
    /** @param {string} key */
    inBaseline: (key) => baseline.has(key),
    /** Notes that a key must not be shared by itself. @param {string} key */
    addBaseline(key) {
      if (baseline.has(key)) return;
      baseline.add(key);
      later(`baseline ${key}`, "INSERT OR IGNORE INTO sync_baseline (project, key) VALUES (?, ?)", serverProjectId, key);
    },
    /** @param {string} key */
    dropBaseline(key) {
      if (baseline.delete(key)) later(`baseline ${key}`, "DELETE FROM sync_baseline WHERE project = ? AND key = ?", serverProjectId, key);
    },
    baseline: () => [...baseline],
    /** Keys met by the unfinished re-read. */
    seen: () => seen,
    /** @param {string} key */
    markSeen(key) {
      if (seen.has(key)) return;
      seen.add(key);
      later(`seen ${key}`, "INSERT OR IGNORE INTO sync_seen (project, key) VALUES (?, ?)", serverProjectId, key);
    },
    clearSeen() {
      if (seen.size === 0) return;
      flush();
      seen.clear();
      later("seen", "DELETE FROM sync_seen WHERE project = ?", serverProjectId);
    },
    /** ISO time the last first read or re-read finished, or null. */
    completedAt: () => (completedAt === null ? null : String(completedAt)),
    /** @param {string} at */
    markCompleted(at) {
      completedAt = at;
      later("completed", "INSERT OR REPLACE INTO sync_meta (project, completed_at) VALUES (?, ?)", serverProjectId, at);
    },
    /**
     * What is known about one version of a file, or null when the file changed or is too new to
     * trust. Only speeds a sync up: whether a file exists is never answered from here.
     * @param {string} path @param {[number, number, number]} stamp
     */
    fileFacts(path, stamp) {
      const hit = loadFiles().get(path);
      return hit && sameStamp(hit.stamp, stamp) ? hit.facts : null;
    },
    /** What was known about the last version of a file that was read. @param {string} path */
    lastFacts: (path) => loadFiles().get(path)?.facts ?? null,
    /** @param {string} path @param {[number, number, number]} stamp @param {any} facts */
    setFileFacts(path, stamp, facts) {
      if (!db) return;
      // Too new to trust for reading less, but it still says what an edit replaces.
      if (!isSettled(stamp)) stamp = NEVER;
      const known = loadFiles().get(path);
      if (known && sameStamp(known.stamp, stamp) && JSON.stringify(known.facts) === JSON.stringify(facts)) return;
      loadFiles().set(path, { stamp, facts });
      later(`file ${path}`, "INSERT OR REPLACE INTO sync_files (path, version, mtime, ctime, size, facts) VALUES (?, ?, ?, ?, ?, ?)", path, FILE_FACTS_VERSION, ...stamp, JSON.stringify(facts));
    },
    /** Forgets files that are gone. @param {(path: string) => boolean} exists */
    pruneFiles(exists) {
      for (const path of [...loadFiles().keys()]) {
        if (exists(path)) continue;
        loadFiles().delete(path);
        later(`file ${path}`, "DELETE FROM sync_files WHERE path = ?", path);
      }
    },
    /** Forgets everything about this server project except the file cache. */
    reset() {
      dirty = new Map();
      rows.clear();
      held.clear();
      inbox.clear();
      info.clear();
      seen.clear();
      baseline.clear();
      cursor = 0;
      completedAt = null;
      for (const t of TABLES) later(`reset ${t}`, `DELETE FROM ${t} WHERE project = ?`, serverProjectId);
      flush();
    },
    /** Writes finished work, unless it was written a moment ago. @throws {ProError} `cache_error`. */
    checkpoint() {
      if (Date.now() - flushedAt >= FLUSH_GAP_MS || Date.now() < flushedAt) flush();
    },
    flush,
    close() {
      try {
        flush();
      } finally {
        try {
          db?.close();
        } catch {
          // nothing left to write
        }
      }
    },
  };
  return ledger;
}

/**
 * Forgets everything the ledger knows about one server project (`mental project unlink`).
 * Local files and server data are untouched. Call it under the project's sync lock.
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
      for (const table of TABLES) {
        try {
          db.prepare(`DELETE FROM ${table} WHERE project = ?`).run(serverProjectId);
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
