import { DurableObject } from "cloudflare:workers";
import { sha256Hex } from "./crypto";

/**
 * Additive schema steps. The applied count is stored in `meta.schema_version`
 * because Durable Object SQLite rejects `PRAGMA user_version` with SQLITE_AUTH.
 * Never edit a shipped step: append a new one, because live objects have
 * already run the old one.
 */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE records (
    author_id TEXT NOT NULL,
    key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('hop','decision','attention','note','status','presence')),
    visibility TEXT NOT NULL CHECK (visibility IN ('team','private')),
    hash TEXT NOT NULL,
    body TEXT,
    seq INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    device_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (author_id, key)
  );
  CREATE INDEX records_seq ON records (seq);
  INSERT INTO meta (k, v) VALUES ('last_seq', '0');`,
  // Running totals so the push quota check is O(1). Seeded from existing rows
  // because spaces created before this step already hold records.
  `INSERT INTO meta (k, v) SELECT 'stored_bytes', CAST(COALESCE(SUM(LENGTH(CAST(body AS BLOB))), 0) AS TEXT) FROM records;
  INSERT INTO meta (k, v) SELECT 'live_keys', CAST(COUNT(*) AS TEXT) FROM records WHERE deleted = 0;`,
  // Keys, a fixed per-row overhead and tombstones now count toward the space
  // quota, and rows are capped. Re-seeds stored_bytes to the new definition
  // (body + key bytes + ROW_OVERHEAD_BYTES per row, tombstones included).
  `INSERT INTO meta (k, v) SELECT 'total_rows', CAST(COUNT(*) AS TEXT) FROM records;
  UPDATE meta SET v = (
    SELECT CAST(COALESCE(SUM(COALESCE(LENGTH(CAST(body AS BLOB)), 0) + LENGTH(CAST(key AS BLOB)) + 64), 0) AS TEXT) FROM records
  ) WHERE k = 'stored_bytes';`,
  // One row per (author, key) whose record was team-visible and then turned
  // private. Served to every other member as a tombstone, so their overlays drop
  // the record. The record row itself is then hidden from them by its visibility.
  `CREATE TABLE IF NOT EXISTS retractions (
    author_id TEXT NOT NULL,
    key TEXT NOT NULL,
    kind TEXT NOT NULL,
    seq INTEGER NOT NULL,
    device_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (author_id, key)
  );
  CREATE INDEX IF NOT EXISTS retractions_seq ON retractions (seq);`,
];

const KINDS = ["hop", "decision", "attention", "note", "status", "presence"] as const;
const MAX_KEY_LENGTH = 512;
const MAX_BODY_BYTES = 1024 * 1024;
const HEX_HASH = /^[0-9a-f]{64}$/;
/** Most bytes one space may hold: bodies, keys and per-row overhead, tombstones included. */
export const MAX_SPACE_BYTES = 256 * 1024 * 1024;
/** Most live (not deleted) keys one space may hold. */
export const MAX_SPACE_KEYS = 200_000;
/** Most rows (live and tombstones) one space may hold. */
export const MAX_SPACE_ROWS = 400_000;
/** Bytes counted per row on top of its key and body. Keep equal to the `64` in the re-seed migration. */
export const ROW_OVERHEAD_BYTES = 64;
/** Tombstones older than this are purged. A device offline longer may miss the deletion. */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Body bytes after which `changes` stops adding rows to a page. */
const PAGE_BYTE_BUDGET = 4 * 1024 * 1024;

/** Message of the error a retired space throws. */
export const RETIRED = "space_retired";

/** The verified caller, passed by the Worker after D1 authorization. */
export interface Principal {
  accountId: string;
  deviceId: string;
}

/** Outcome of one pushed change. */
export type PushResult =
  | { key: string; status: "ok"; seq: number }
  | { key: string | null; status: "rejected"; code: "bad_request" }
  | { key: string; status: "rejected"; code: "quota_exceeded" }
  | {
      key: string;
      status: "conflict";
      server: { hash: string | null; body: string | null; deleted: boolean; seq: number };
    };

/** One record as served by `changes`. */
export interface ChangeRecord {
  author_id: string;
  key: string;
  kind: string;
  visibility: string;
  hash: string;
  body: string | null;
  deleted: boolean;
  seq: number;
  device_id: string;
  updated_at: number;
}

interface ParsedChange {
  key: string;
  kind: string;
  visibility: string;
  base: string | null;
  hash: string;
  body: string | null;
  bytes: number;
  keyBytes: number;
  deleted: boolean;
}

type StoredRow = {
  kind: string;
  visibility: string;
  hash: string;
  body: string | null;
  bytes: number;
  deleted: number;
  seq: number;
};

/**
 * Validates one pushed change and checks the body hash. Returns null when any
 * field is bad, the body is over 1 MiB, or the hash does not match the body.
 */
async function parseChange(raw: unknown): Promise<ParsedChange | null> {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.key !== "string" || c.key.length < 1 || c.key.length > MAX_KEY_LENGTH) return null;
  if (!KINDS.includes(c.kind as (typeof KINDS)[number])) return null;
  if (c.visibility !== "team" && c.visibility !== "private") return null;
  const base = c.base ?? null;
  if (base !== null && !(typeof base === "string" && (base === "-" || HEX_HASH.test(base)))) {
    return null;
  }
  if (c.deleted !== undefined && typeof c.deleted !== "boolean") return null;
  const common = {
    key: c.key,
    kind: c.kind as string,
    visibility: c.visibility,
    base,
    keyBytes: new TextEncoder().encode(c.key).length,
  };

  if (c.deleted === true) {
    if (c.hash !== "-" || (c.body !== undefined && c.body !== null)) return null;
    return { ...common, hash: "-", body: null, bytes: 0, deleted: true };
  }
  if (typeof c.body !== "string" || typeof c.hash !== "string") return null;
  const bytes = new TextEncoder().encode(c.body);
  if (bytes.length > MAX_BODY_BYTES) return null;
  if (!HEX_HASH.test(c.hash) || c.hash !== (await sha256Hex(bytes))) return null;
  return { ...common, hash: c.hash, body: c.body, bytes: bytes.length, deleted: false };
}

/** One Durable Object per project: the append log and record store for a space. */
export class SyncSpace extends DurableObject<Env> {
  private needsMigrate = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      await this.armTombstoneAlarm();
    });
  }

  private migrate(): void {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    for (let version = this.schemaVersion(); version < MIGRATIONS.length; version++) {
      this.ctx.storage.transactionSync(() => {
        sql.exec(MIGRATIONS[version]);
        sql.exec(
          "INSERT INTO meta (k, v) VALUES ('schema_version', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
          String(version + 1),
        );
      });
    }
    this.needsMigrate = false;
  }

  /** Recreates the empty schema on first use after {@link deleteAll}. */
  private ready(): void {
    if (this.needsMigrate) this.migrate();
  }

  /** Returns the storage schema version this object has migrated to. */
  schemaVersion(): number {
    const row = this.ctx.storage.sql
      .exec<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")
      .toArray()[0];
    return row ? Number(row.v) : 0;
  }

  /**
   * Applies pushed changes in order and returns one outcome per change. The
   * author, device and timestamp are stamped here from the verified principal;
   * any such fields the client sends are ignored.
   *
   * Hashes are computed before the synchronous write section so that no other
   * request can interleave with the batch.
   */
  async push(
    principal: Principal,
    changes: unknown[],
  ): Promise<{ results: PushResult[]; last_seq: number }> {
    const parsed = await Promise.all(changes.map(parseChange));
    this.ready();
    this.assertLive();
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    let wroteTombstone = false;
    const results = this.ctx.storage.transactionSync(() =>
      parsed.map((change, index): PushResult => {
        if (!change) {
          const key = (changes[index] as { key?: unknown } | null)?.key;
          return { key: typeof key === "string" ? key : null, status: "rejected", code: "bad_request" };
        }
        const cur = sql
          .exec<StoredRow>(
            "SELECT kind, visibility, hash, body, LENGTH(CAST(body AS BLOB)) AS bytes, deleted, seq FROM records WHERE author_id = ? AND key = ?",
            principal.accountId,
            change.key,
          )
          .toArray()[0];
        // Kind and visibility are part of the record: a re-push that only flips
        // one of them is a real change, not a retry.
        if (
          cur &&
          cur.hash === change.hash &&
          Boolean(cur.deleted) === change.deleted &&
          cur.kind === change.kind &&
          cur.visibility === change.visibility
        ) {
          return { key: change.key, status: "ok", seq: cur.seq };
        }
        // A tombstone stores hash "-", so `base` is simply the stored hash (null when absent).
        if (change.base !== (cur ? cur.hash : null)) {
          return {
            key: change.key,
            status: "conflict",
            server: {
              hash: cur ? cur.hash : null,
              body: cur ? cur.body : null,
              deleted: cur ? Boolean(cur.deleted) : false,
              seq: cur ? cur.seq : 0,
            },
          };
        }
        // Every row, tombstones included, costs its key, a fixed overhead and its body.
        const rowCost = (body: number) => change.keyBytes + ROW_OVERHEAD_BYTES + body;
        const byteDelta = rowCost(change.bytes) - (cur ? rowCost(cur.bytes ?? 0) : 0);
        const keyDelta = (change.deleted ? 0 : 1) - (cur && !cur.deleted ? 1 : 0);
        const rowDelta = cur ? 0 : 1;
        // Only growth is refused, so a full space can always shrink.
        if (
          (byteDelta > 0 && this.counter("stored_bytes") + byteDelta > MAX_SPACE_BYTES) ||
          (keyDelta > 0 && this.counter("live_keys") + keyDelta > MAX_SPACE_KEYS) ||
          (rowDelta > 0 && this.counter("total_rows") + rowDelta > MAX_SPACE_ROWS)
        ) {
          return { key: change.key, status: "rejected", code: "quota_exceeded" };
        }
        this.addToCounter("stored_bytes", byteDelta);
        this.addToCounter("live_keys", keyDelta);
        this.addToCounter("total_rows", rowDelta);
        if (change.deleted) wroteTombstone = true;
        const seq = this.nextSeq();
        // A record that was visible to the team and is no longer must be withdrawn
        // from the peers that already hold it. A flip back to team supersedes it.
        if (cur?.visibility === "team" && change.visibility === "private") {
          wroteTombstone = true; // a retraction expires like a tombstone
          sql.exec(
            `INSERT INTO retractions (author_id, key, kind, seq, device_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (author_id, key) DO UPDATE SET kind = excluded.kind, seq = excluded.seq,
               device_id = excluded.device_id, updated_at = excluded.updated_at`,
            principal.accountId,
            change.key,
            change.kind,
            seq,
            principal.deviceId,
            now,
          );
        } else if (change.visibility === "team") {
          sql.exec("DELETE FROM retractions WHERE author_id = ? AND key = ?", principal.accountId, change.key);
        }
        sql.exec(
          `INSERT INTO records (author_id, key, kind, visibility, hash, body, seq, deleted, device_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (author_id, key) DO UPDATE SET kind = excluded.kind, visibility = excluded.visibility,
             hash = excluded.hash, body = excluded.body, seq = excluded.seq, deleted = excluded.deleted,
             device_id = excluded.device_id, updated_at = excluded.updated_at`,
          principal.accountId,
          change.key,
          change.kind,
          change.visibility,
          change.hash,
          change.body,
          seq,
          change.deleted ? 1 : 0,
          principal.deviceId,
          now,
        );
        return { key: change.key, status: "ok", seq };
      }),
    );
    if (wroteTombstone) await this.armTombstoneAlarm();
    return { results, last_seq: this.lastSeq() };
  }

  /** Purges tombstones and retractions older than {@link TOMBSTONE_TTL_MS}, releases the tombstones' quota and re-arms for the rest. */
  async alarm(): Promise<void> {
    this.ready();
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      const cutoff = Date.now() - TOMBSTONE_TTL_MS;
      sql.exec("DELETE FROM retractions WHERE updated_at < ?", cutoff);
      const old = sql
        .exec<{ n: number; bytes: number }>(
          `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(CAST(key AS BLOB)) + ?), 0) AS bytes
           FROM records WHERE deleted = 1 AND updated_at < ?`,
          ROW_OVERHEAD_BYTES,
          cutoff,
        )
        .one();
      if (old.n === 0) return;
      sql.exec("DELETE FROM records WHERE deleted = 1 AND updated_at < ?", cutoff);
      this.addToCounter("stored_bytes", -old.bytes);
      this.addToCounter("total_rows", -old.n);
    });
    await this.armTombstoneAlarm(true);
  }

  /**
   * Makes every team-visible record private, each with a new seq so the author's devices read it
   * again, and drops the retractions. Used when a personal project moves to a team: what was synced
   * before the move stays private, as history does for a project that is linked to a team
   * (Appendix C addendum 1). Idempotent.
   *
   * @returns The number of rows that were team-visible.
   */
  async hideHistory(): Promise<number> {
    this.ready();
    this.assertLive();
    const sql = this.ctx.storage.sql;
    return this.ctx.storage.transactionSync(() => {
      sql.exec("DELETE FROM retractions");
      const n = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM records WHERE visibility = 'team'").one().n;
      if (n === 0) return 0;
      const base = this.lastSeq();
      sql.exec(
        `UPDATE records SET visibility = 'private', seq = ?1 + t.rn
         FROM (SELECT author_id AS a, key AS k, ROW_NUMBER() OVER (ORDER BY seq) AS rn FROM records WHERE visibility = 'team') AS t
         WHERE records.author_id = t.a AND records.key = t.k`,
        base,
      );
      sql.exec("UPDATE meta SET v = ? WHERE k = 'last_seq'", String(base + n));
      return n;
    });
  }

  /**
   * Tombstones every live record of one author, so peers' overlays drop them and
   * the normal 30-day purge then removes the rows. Used when an account is
   * deleted and when an admin erases a removed member's records. Idempotent.
   *
   * @returns The number of records that were live.
   */
  async eraseAuthor(authorId: string): Promise<number> {
    this.ready();
    this.assertLive();
    const sql = this.ctx.storage.sql;
    const erased = this.ctx.storage.transactionSync(() => {
      const live = sql
        .exec<{ n: number; bytes: number }>(
          "SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(CAST(body AS BLOB))), 0) AS bytes FROM records WHERE author_id = ? AND deleted = 0",
          authorId,
        )
        .one();
      if (live.n === 0) return 0;
      const base = this.lastSeq();
      // One statement hands out a distinct, increasing seq per record, in old seq order.
      sql.exec(
        `UPDATE records SET deleted = 1, body = NULL, hash = '-', updated_at = ?2, seq = ?3 + t.rn
         FROM (SELECT key AS k, ROW_NUMBER() OVER (ORDER BY seq) AS rn FROM records WHERE author_id = ?1 AND deleted = 0) AS t
         WHERE records.author_id = ?1 AND records.key = t.k`,
        authorId,
        Date.now(),
        base,
      );
      sql.exec("UPDATE meta SET v = ? WHERE k = 'last_seq'", String(base + live.n));
      this.addToCounter("stored_bytes", -live.bytes);
      this.addToCounter("live_keys", -live.n);
      return live.n;
    });
    if (erased > 0) await this.armTombstoneAlarm();
    return erased;
  }

  /**
   * Account merge (Appendix F9): re-authors every live record of `fromId` as `toId`, then
   * withdraws the old copies. Work is done in chunks, each one atomic, and a record leaves the
   * live set as soon as its chunk commits, so a call that stops midway is finished by calling it
   * again. It never refuses a record for quota: a merge must lose nothing, and the counters stay
   * exact, so later pushes see the true totals.
   *
   * Per live record of `fromId` (oldest seq first):
   * - `toId` holds no live row at the key: the record moves to `toId` under the same key.
   * - `toId` holds the same hash: the copy of `fromId` is dropped (the content already exists).
   * - `toId` holds a different hash: a `status` or `presence` record is dropped (disposable
   *   snapshots; `toId`'s wins). Every other kind moves to `<name>.merged-<6 of the id>.md`, so
   *   both versions survive.
   * - Either way the old row ends: a `team` record becomes a tombstone with a new seq (peers drop
   *   it); a `private` record is deleted, because no other account could ever see its tombstone.
   *
   * A moved record keeps its kind, visibility, device and timestamp and gets a new seq. A
   * tombstone `toId` holds at the target key is replaced, because the content is worth more than
   * the old delete. Tombstones of `fromId` are left to the normal 30-day purge.
   *
   * A retired (deleted) space holds no records, so there is nothing to do and no error to handle.
   *
   * @returns How many records moved, were dropped as duplicates, and moved under a `.merged-` key.
   */
  async rewriteAuthor(fromId: string, toId: string): Promise<{ moved: number; dropped: number; renamed: number }> {
    this.ready();
    const result = { moved: 0, dropped: 0, renamed: 0 };
    if (fromId === toId) return result;
    const sql = this.ctx.storage.sql;
    const suffix = fromId.replace(/^acc_/, "").slice(0, 6);
    const enc = new TextEncoder();
    let armed = false;
    for (;;) {
      const finished = this.ctx.storage.transactionSync(() => {
        const rows = sql
          .exec<{ key: string; kind: string; visibility: string; hash: string; bytes: number }>(
            `SELECT key, kind, visibility, hash, LENGTH(CAST(body AS BLOB)) AS bytes FROM records
             WHERE author_id = ? AND deleted = 0 ORDER BY seq LIMIT 200`,
            fromId,
          )
          .toArray();
        if (rows.length === 0) return true;
        const holder = (key: string) =>
          sql.exec<{ hash: string; deleted: number }>("SELECT hash, deleted FROM records WHERE author_id = ? AND key = ?", toId, key).toArray()[0];
        for (const r of rows) {
          const bytes = r.bytes ?? 0;
          let target: string | null = r.key;
          const mine = holder(r.key);
          if (mine && !mine.deleted) {
            if (mine.hash === r.hash) target = null;
            else if (r.kind === "status" || r.kind === "presence") target = null;
            else {
              const base = r.key.replace(/\.md$/, "");
              for (let n = 1; ; n++) {
                const tag = `.merged-${suffix}${n > 1 ? `-${n}` : ""}.md`;
                const candidate = base.slice(0, MAX_KEY_LENGTH - tag.length) + tag;
                const held = holder(candidate);
                if (held && !held.deleted && held.hash === r.hash) {
                  target = null;
                  break;
                }
                if (!held || held.deleted) {
                  target = candidate;
                  break;
                }
              }
            }
          }
          if (target !== null) {
            const old = holder(target);
            const targetKeyBytes = enc.encode(target).length;
            sql.exec(
              `INSERT INTO records (author_id, key, kind, visibility, hash, body, seq, deleted, device_id, updated_at)
               SELECT ?1, ?2, kind, visibility, hash, body, ?3, 0, device_id, updated_at FROM records WHERE author_id = ?4 AND key = ?5
               ON CONFLICT (author_id, key) DO UPDATE SET kind = excluded.kind, visibility = excluded.visibility,
                 hash = excluded.hash, body = excluded.body, seq = excluded.seq, deleted = 0,
                 device_id = excluded.device_id, updated_at = excluded.updated_at`,
              toId,
              target,
              this.nextSeq(),
              fromId,
              r.key,
            );
            if (r.visibility === "team") sql.exec("DELETE FROM retractions WHERE author_id = ? AND key = ?", toId, target);
            this.addToCounter("stored_bytes", bytes);
            this.addToCounter("live_keys", 1);
            if (!old) {
              this.addToCounter("stored_bytes", targetKeyBytes + ROW_OVERHEAD_BYTES);
              this.addToCounter("total_rows", 1);
            }
            result.moved += 1;
            if (target !== r.key) result.renamed += 1;
          } else {
            result.dropped += 1;
          }
          const keyBytes = enc.encode(r.key).length;
          if (r.visibility === "team") {
            sql.exec(
              "UPDATE records SET deleted = 1, body = NULL, hash = '-', seq = ?, updated_at = ? WHERE author_id = ? AND key = ?",
              this.nextSeq(),
              Date.now(),
              fromId,
              r.key,
            );
            this.addToCounter("stored_bytes", -bytes);
            armed = true;
          } else {
            sql.exec("DELETE FROM records WHERE author_id = ? AND key = ?", fromId, r.key);
            this.addToCounter("stored_bytes", -(bytes + keyBytes + ROW_OVERHEAD_BYTES));
            this.addToCounter("total_rows", -1);
          }
          this.addToCounter("live_keys", -1);
        }
        return false;
      });
      if (finished) break;
    }
    if (armed) await this.armTombstoneAlarm();
    return result;
  }

  /** Schedules the purge for when the oldest tombstone or retraction turns 30 days old. No-op when one is already set. */
  private async armTombstoneAlarm(replace = false): Promise<void> {
    if (!replace && (await this.ctx.storage.getAlarm()) !== null) return;
    const row = this.ctx.storage.sql
      .exec<{ oldest: number | null }>(
        `SELECT MIN(t) AS oldest FROM (
           SELECT MIN(updated_at) AS t FROM records WHERE deleted = 1
           UNION ALL SELECT MIN(updated_at) FROM retractions)`,
      )
      .one();
    if (row.oldest === null) return;
    await this.ctx.storage.setAlarm(Math.max(row.oldest + TOMBSTONE_TTL_MS, Date.now() + 1000));
  }

  /**
   * Returns records with `seq > since` that the caller may see: team records
   * and the caller's own. When more remain, `last_seq` is the last returned
   * seq so the caller can page on; otherwise it is the space's newest seq.
   */
  changes(
    principal: Principal,
    since: number,
    limit: number,
  ): { changes: ChangeRecord[]; last_seq: number; more: boolean } {
    return this.page(principal.accountId, since, limit, false);
  }

  /**
   * Like {@link changes} for the data export: tombstones included, and with
   * `ownOnly` just the records the account itself wrote (its share of a team
   * space). Pages by the same byte budget, so a caller loops until `more` is false.
   */
  exportPage(
    accountId: string,
    since: number,
    limit: number,
    ownOnly: boolean,
  ): { changes: ChangeRecord[]; last_seq: number; more: boolean } {
    return this.page(accountId, since, limit, ownOnly);
  }

  private page(
    accountId: string,
    since: number,
    limit: number,
    ownOnly: boolean,
  ): { changes: ChangeRecord[]; last_seq: number; more: boolean } {
    this.ready();
    this.assertLive();
    const sql = this.ctx.storage.sql;
    // Retractions (a record that turned private) reach every member but its
    // author, as an ordinary tombstone. They never appear in an export.
    const feed = ownOnly
      ? `(SELECT author_id, key, kind, visibility, hash, body, seq, deleted, device_id, updated_at FROM records WHERE author_id = ?1)`
      : `(SELECT author_id, key, kind, visibility, hash, body, seq, deleted, device_id, updated_at FROM records
           WHERE visibility = 'team' OR author_id = ?1
         UNION ALL
         SELECT author_id, key, kind, 'team' AS visibility, '-' AS hash, NULL AS body, seq, 1 AS deleted, device_id, updated_at
           FROM retractions WHERE author_id != ?1)`;
    // Size the page from lengths alone: loading `limit` bodies of 1 MiB each
    // would exceed both the Durable Object memory and the 32 MiB RPC return cap.
    const sizes = sql
      .exec<{ seq: number; bytes: number }>(
        `SELECT seq, LENGTH(CAST(body AS BLOB)) AS bytes FROM ${feed} WHERE seq > ?2 ORDER BY seq ASC LIMIT ?3`,
        accountId,
        since,
        limit + 1,
      )
      .toArray();
    let count = 0;
    let budget = 0;
    for (const row of sizes.slice(0, limit)) {
      const bytes = row.bytes ?? 0;
      if (count > 0 && budget + bytes > PAGE_BYTE_BUDGET) break;
      budget += bytes;
      count++;
    }
    const more = sizes.length > count;
    const lastSeq = count > 0 ? sizes[count - 1].seq : since;
    const page =
      count === 0
        ? []
        : sql
            .exec<Omit<ChangeRecord, "deleted"> & { deleted: number }>(
              `SELECT author_id, key, kind, visibility, hash, body, seq, deleted, device_id, updated_at
               FROM ${feed} WHERE seq > ?2 AND seq <= ?3 ORDER BY seq ASC`,
              accountId,
              since,
              lastSeq,
            )
            .toArray()
            .map((r) => ({ ...r, deleted: Boolean(r.deleted) }));
    return { changes: page, last_seq: more ? lastSeq : this.lastSeq(), more };
  }

  /** Deletes every byte this space stores. The next call starts from an empty schema. */
  async deleteAll(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.needsMigrate = true;
  }

  /**
   * Wipes the space for good and marks it retired. Every later `push`, `changes`
   * and `exportPage` call throws {@link RETIRED}, so a request that was
   * authorized before the project was deleted cannot write into the emptied
   * space. Project ids are never reused, so the marker (one meta row, no
   * content) never needs clearing.
   */
  async retire(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.migrate();
    this.ctx.storage.sql.exec("INSERT INTO meta (k, v) VALUES ('retired', '1')");
  }

  private assertLive(): void {
    const row = this.ctx.storage.sql.exec("SELECT 1 AS yes FROM meta WHERE k = 'retired'").toArray()[0];
    if (row) throw new Error(RETIRED);
  }

  private lastSeq(): number {
    return Number(
      this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'last_seq'").one().v,
    );
  }

  private counter(name: "stored_bytes" | "live_keys" | "total_rows"): number {
    return Number(
      this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", name).one().v,
    );
  }

  private addToCounter(name: "stored_bytes" | "live_keys" | "total_rows", delta: number): void {
    if (delta === 0) return;
    this.ctx.storage.sql.exec(
      "UPDATE meta SET v = CAST(CAST(v AS INTEGER) + CAST(? AS INTEGER) AS TEXT) WHERE k = ?",
      delta,
      name,
    );
  }

  private nextSeq(): number {
    const seq = this.lastSeq() + 1;
    this.ctx.storage.sql.exec("UPDATE meta SET v = ? WHERE k = 'last_seq'", String(seq));
    return seq;
  }
}
