/**
 * Mental Pro hop sync (M1): journal hops only. Pure local logic plus calls through
 * `pro-client.mjs`. Nothing here opens a socket itself.
 *
 * Data shapes:
 * - Wire body of a hop: `<YYYY-MM-DD>\n<heading>\n<normalized body>` (LF only).
 *   Its sha256 is both the record `hash` and the record `key`, so a key is
 *   `sha256(fileDate + "\n" + hopIdentity)`.
 * - SyncLedger: table `sync_ledger(project, key, base_hash, seq)` plus
 *   `sync_state(project, last_seq)` in the rebuildable sqlite cache.
 * - SyncState: `<cache>/<uuid>.pro-sync.json`, the last run's outcome, read by `pro status`.
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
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
import { loadBindings } from "./bindings.mjs";
import { indexPath, loadDatabaseSync, reindexBundle } from "./index.mjs";
import { hopIdentity, journalHops, parseFrontmatter, stringifyFrontmatter } from "./okf.mjs";
import { ProError } from "./pro-client.mjs";
import { loadProCredentials } from "./pro.mjs";
import { loadEnvSecretValues, scanForUpload } from "./redact.mjs";
import { resolveBundle } from "./resolve.mjs";
import { cacheMentalDir } from "./watermark.mjs";

/** Minimum gap between two background sync spawns for one project. */
export const BACKGROUND_INTERVAL_MS = 60_000;
/** A background lock older than this belongs to a crashed run. */
const LOCK_STALE_MS = 120_000;
const PUSH_BATCH = 500;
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
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATED_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.md$/;

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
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
 * Every hop in the bundle's dated journal files.
 * @param {string} root
 * @returns {Array<{ date: string, heading: string, wire: string, key: string, text: string }>}
 */
export function listLocalHops(root) {
  const dir = join(root, "journal");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const m = name.match(DATED_FILE_RE);
    if (!m) continue;
    const { body } = parseFrontmatter(lf(readFileSync(join(dir, name), "utf8")));
    for (const hop of journalHops(body)) {
      const wire = hopWireBody(m[1], hop);
      const parsed = parseHopWire(wire);
      if (!parsed) continue;
      out.push({ date: m[1], heading: parsed.heading, wire, key: hopKey(wire), text: `${parsed.heading}\n${parsed.rest}` });
    }
  }
  return out;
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
 * Sync ledger in the rebuildable sqlite cache. Without `node:sqlite` it is a no-op store:
 * sync stays correct because every step is idempotent, it just resends and rescans.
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
      const file = indexPath(home, localId, env);
      mkdirSync(dirname(file), { recursive: true });
      db = new DatabaseSync(file);
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec(
        "CREATE TABLE IF NOT EXISTS sync_ledger (project TEXT NOT NULL, key TEXT NOT NULL, base_hash TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (project, key));" +
          "CREATE TABLE IF NOT EXISTS sync_state (project TEXT PRIMARY KEY, last_seq INTEGER NOT NULL);",
      );
    } catch {
      db = null;
    }
  }
  const getRow = db?.prepare("SELECT base_hash, seq FROM sync_ledger WHERE project = ? AND key = ?");
  const setRow = db?.prepare("INSERT OR REPLACE INTO sync_ledger (project, key, base_hash, seq) VALUES (?, ?, ?, ?)");
  return {
    /** @param {string} key @returns {{ baseHash: string, seq: number } | null} */
    get(key) {
      const row = getRow?.get(serverProjectId, key);
      return row ? { baseHash: String(row.base_hash), seq: Number(row.seq) } : null;
    },
    /** @param {string} key @param {string} baseHash @param {number} seq */
    set(key, baseHash, seq) {
      setRow?.run(serverProjectId, key, baseHash, seq);
    },
    lastSeq() {
      const row = db?.prepare("SELECT last_seq FROM sync_state WHERE project = ?").get(serverProjectId);
      return row ? Number(row.last_seq) : 0;
    },
    /** @param {number} seq */
    setLastSeq(seq) {
      db?.prepare("INSERT OR REPLACE INTO sync_state (project, last_seq) VALUES (?, ?)").run(serverProjectId, seq);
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
 * @typedef {{ date: string, time: string | null, kinds: string[] }} HeldHop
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
 * Pushes unsent local hops, then pulls and inserts new ones.
 * @param {{
 *   home: string, env: NodeJS.ProcessEnv, localId: string, root: string, gitRoot: string | null,
 *   serverProjectId: string, client: ReturnType<import("./pro-client.mjs").createProClient>, pageLimit?: number,
 * }} opts
 * `pageLimit` is the first `changes` page size (default 500); tests lower it.
 * @returns {Promise<{ pushed: number, pulled: number, rejected: number, held: HeldHop[], lastSeq: number, quotaExceeded: { count: number, keys: string[] }, partial: "stalled" | "limit" | null }>}
 * `quotaExceeded.count` is every hop the server refused with `quota_exceeded`; `keys` lists the first 100.
 * `partial` says why the pull stopped before the server had nothing more.
 * @throws {import("./pro-client.mjs").ProError}
 */
export async function syncHops({ home, env, localId, root, gitRoot, serverProjectId, client, pageLimit = PULL_PAGE_LIMIT }) {
  const ledger = openLedger(home, localId, serverProjectId, env);
  try {
    const envValues = loadEnvSecretValues(gitRoot);
    /** @type {HeldHop[]} */
    const held = [];
    /** @type {Array<{ key: string, kind: string, visibility: string, base: null, hash: string, body: string }>} */
    const outgoing = [];
    for (const hop of listLocalHops(root)) {
      if (ledger.get(hop.key)) continue;
      const scan = scanForUpload(hop.text, { envValues });
      if (scan.hit) {
        // The title can carry the secret, so a held hop is named by date and time only.
        held.push({ date: hop.date, time: hop.heading.match(/^\d{1,2}:\d{2}/)?.[0] ?? null, kinds: scan.kinds });
        continue;
      }
      outgoing.push({ key: hop.key, kind: "hop", visibility: "private", base: null, hash: hop.key, body: hop.wire });
    }

    let pushed = 0;
    let rejected = 0;
    const quotaExceeded = { count: 0, keys: /** @type {string[]} */ ([]) };
    for (let i = 0; i < outgoing.length; i += PUSH_BATCH) {
      const batch = outgoing.slice(i, i + PUSH_BATCH);
      const res = await client.push(serverProjectId, batch);
      const quotaBefore = quotaExceeded.count;
      for (const r of Array.isArray(res.results) ? res.results : []) {
        if (r.status === "ok" && Number.isInteger(r.seq)) {
          ledger.set(r.key, r.key, r.seq);
          pushed += 1;
        } else if (r.status === "conflict" && r.server?.hash && Number.isInteger(r.server.seq)) {
          // A hop key is its own content hash, so a conflict means the server already holds it.
          ledger.set(r.key, r.server.hash, r.server.seq);
        } else {
          rejected += 1;
          if (r.status === "rejected" && r.code === "quota_exceeded" && typeof r.key === "string") {
            quotaExceeded.count += 1;
            if (quotaExceeded.keys.length < MAX_QUOTA_KEYS) quotaExceeded.keys.push(r.key);
          }
        }
      }
      // A full space refuses every later batch too. Sending them would only hammer the server.
      if (quotaExceeded.count > quotaBefore) break;
    }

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
      const before = since;
      for (const c of changes) {
        if (!Number.isInteger(c.seq)) continue;
        since = Math.max(since, c.seq);
        if (typeof c.body === "string") bytes += Buffer.byteLength(c.body);
        if (c.kind !== "hop" || c.deleted || typeof c.body !== "string") continue;
        if (c.key !== c.hash || sha256(c.body) !== c.hash || Buffer.byteLength(c.body) > MAX_HOP_BYTES) {
          rejected += 1;
          continue;
        }
        const r = insertHop(root, c.body);
        if (r.invalid) {
          rejected += 1;
          continue;
        }
        if (r.added) pulled += 1;
        ledger.set(c.key, c.hash, c.seq);
      }
      if (!res.more || changes.length === 0) {
        if (Number.isInteger(res.last_seq)) since = Math.max(since, res.last_seq);
        break;
      }
      if (since <= before) {
        partial = "stalled";
        break;
      }
    }
    ledger.setLastSeq(since);
    if (pulled > 0) reindexBundle({ root, id: localId, home, env });
    return { pushed, pulled, rejected, held, lastSeq: since, quotaExceeded, partial };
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
 * Starts a detached `mental sync --background` after a successful command, at most once per
 * 60 s per project. Does nothing without valid credentials and a linked project. Never throws
 * and never waits: the calling command's output and exit code are not affected.
 * @param {{ cwd: string, home: string | null, env: NodeJS.ProcessEnv, dir?: string | null }} ctx
 * @returns {boolean} Whether a process was spawned.
 */
export function maybeStartBackgroundSync({ cwd, home, env, dir = null }) {
  try {
    if (!home || env.MENTAL_PRO_BACKGROUND === "0" || !loadProCredentials(home)) return false;
    const resolved = resolveBundle({ cwd, home, env, dir, write: false });
    const id = resolved.ok ? resolved.data.id : null;
    if (!id) return false;
    const binding = loadBindings(home).bindings.find((b) => b.id === id);
    if (!binding?.serverProjectId) return false;
    const stamp = cachePath(home, id, env, "stamp");
    if (existsSync(stamp) && Date.now() - statSync(stamp).mtimeMs < BACKGROUND_INTERVAL_MS) return false;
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
