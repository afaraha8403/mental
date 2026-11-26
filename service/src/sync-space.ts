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
];

const KINDS = ["hop", "decision", "attention", "note", "status", "presence"] as const;
const MAX_KEY_LENGTH = 512;
const MAX_BODY_BYTES = 1024 * 1024;
const HEX_HASH = /^[0-9a-f]{64}$/;

/** The verified caller, passed by the Worker after D1 authorization. */
export interface Principal {
  accountId: string;
  deviceId: string;
}

/** Outcome of one pushed change. */
export type PushResult =
  | { key: string; status: "ok"; seq: number }
  | { key: string | null; status: "rejected"; code: "bad_request" }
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
  deleted: boolean;
}

type StoredRow = { hash: string; body: string | null; deleted: number; seq: number };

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
    return { ...common, hash: "-", body: null, deleted: true };
  }
  if (typeof c.body !== "string" || typeof c.hash !== "string") return null;
  const bytes = new TextEncoder().encode(c.body);
  if (bytes.length > MAX_BODY_BYTES) return null;
  if (!HEX_HASH.test(c.hash) || c.hash !== (await sha256Hex(bytes))) return null;
  return { ...common, hash: c.hash, body: c.body, deleted: false };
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
            "SELECT hash, body, deleted, seq FROM records WHERE author_id = ? AND key = ?",
            principal.accountId,
            change.key,
          )
          .toArray()[0];
        if (cur && cur.hash === change.hash && Boolean(cur.deleted) === change.deleted) {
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
    this.ready();
    const rows = this.ctx.storage.sql
      .exec<Omit<ChangeRecord, "deleted"> & { deleted: number }>(
        `SELECT author_id, key, kind, visibility, hash, body, seq, deleted, device_id, updated_at
         FROM records WHERE seq > ? AND (visibility = 'team' OR author_id = ?)
         ORDER BY seq ASC LIMIT ?`,
        since,
        principal.accountId,
        limit + 1,
      )
      .toArray();
    const more = rows.length > limit;
    const page = (more ? rows.slice(0, limit) : rows).map((r) => ({
      ...r,
      deleted: Boolean(r.deleted),
    }));
    return {
      changes: page,
      last_seq: more ? page[page.length - 1].seq : this.lastSeq(),
      more,
    };
  }

  /** Deletes every byte this space stores. The next call starts from an empty schema. */
  async deleteAll(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.needsMigrate = true;
  }

  private lastSeq(): number {
    return Number(
      this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'last_seq'").one().v,
    );
  }

  private nextSeq(): number {
    const seq = this.lastSeq() + 1;
    this.ctx.storage.sql.exec("UPDATE meta SET v = ? WHERE k = 'last_seq'", String(seq));
    return seq;
  }
}
