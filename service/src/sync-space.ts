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
];

const KINDS = ["hop", "decision", "attention", "note", "status", "presence"] as const;
const MAX_KEY_LENGTH = 512;
const MAX_BODY_BYTES = 1024 * 1024;
const HEX_HASH = /^[0-9a-f]{64}$/;
/** Most live body bytes one space may hold. */
export const MAX_SPACE_BYTES = 256 * 1024 * 1024;
/** Most live (not deleted) keys one space may hold. */
export const MAX_SPACE_KEYS = 200_000;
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
  const common = { key: c.key, kind: c.kind as string, visibility: c.visibility, base };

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
    ctx.blockConcurrencyWhile(async () => this.migrate());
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
        const oldBytes = cur && !cur.deleted ? (cur.bytes ?? 0) : 0;
        const byteDelta = change.bytes - oldBytes;
        const keyDelta = (change.deleted ? 0 : 1) - (cur && !cur.deleted ? 1 : 0);
        // Only growth is refused, so a full space can always shrink.
        if (
          (byteDelta > 0 && this.counter("stored_bytes") + byteDelta > MAX_SPACE_BYTES) ||
          (keyDelta > 0 && this.counter("live_keys") + keyDelta > MAX_SPACE_KEYS)
        ) {
          return { key: change.key, status: "rejected", code: "quota_exceeded" };
        }
        this.addToCounter("stored_bytes", byteDelta);
        this.addToCounter("live_keys", keyDelta);
        const seq = this.nextSeq();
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
    return { results, last_seq: this.lastSeq() };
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
    const where = ownOnly
      ? "seq > ? AND author_id = ?"
      : "seq > ? AND (visibility = 'team' OR author_id = ?)";
    // Size the page from lengths alone: loading `limit` bodies of 1 MiB each
    // would exceed both the Durable Object memory and the 32 MiB RPC return cap.
    const sizes = sql
      .exec<{ seq: number; bytes: number }>(
        `SELECT seq, LENGTH(CAST(body AS BLOB)) AS bytes FROM records WHERE ${where} ORDER BY seq ASC LIMIT ?`,
        since,
        accountId,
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
               FROM records WHERE ${where} AND seq <= ? ORDER BY seq ASC`,
              since,
              accountId,
              lastSeq,
            )
            .toArray()
            .map((r) => ({ ...r, deleted: Boolean(r.deleted) }));
    return { changes: page, last_seq: more ? lastSeq : this.lastSeq(), more };
  }

  /** Deletes every byte this space stores. The next call starts from an empty schema. */
  async deleteAll(): Promise<void> {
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

  private counter(name: "stored_bytes" | "live_keys"): number {
    return Number(
      this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", name).one().v,
    );
  }

  private addToCounter(name: "stored_bytes" | "live_keys", delta: number): void {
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
