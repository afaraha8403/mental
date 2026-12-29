import { createHash } from "node:crypto";
import { DurableObject } from "cloudflare:workers";
import { sha256Hex } from "./crypto";
import { HEAD_LENGTH, noteRow, type NoteRow, searchText } from "./note-text";
import { github } from "./platform-github";
import { type TeamRefusal, teamAccess } from "./repo-access";
import { withoutT3Refs } from "./t3-refs";
import { teamSpace } from "./team-sync";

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
  // Not used any more: from when several people wrote to one space.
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
  // Finds the oldest tombstone without reading live records (every cold start asks), and remembers
  // up to which seq deletes were purged, so a device that was away longer can read everything again.
  `CREATE INDEX IF NOT EXISTS records_deleted_at ON records (updated_at) WHERE deleted = 1;
  CREATE INDEX IF NOT EXISTS retractions_at ON retractions (updated_at);
  INSERT OR IGNORE INTO meta (k, v) VALUES ('purged_seq', '0');`,
  // The hash of what other people get, when that differs from what the author wrote. For a journal
  // entry it is also the key they get, so a delete must still know it when the body is gone.
  `ALTER TABLE records ADD COLUMN shared_hash TEXT;
  ALTER TABLE retractions ADD COLUMN shared_hash TEXT;
  CREATE INDEX records_shared ON records (author_id, shared_hash) WHERE shared_hash IS NOT NULL;`,
  // In a team space: a copy that belongs to an earlier join than min_generation came too late. The
  // source columns say from which join, and from which seq of the author's own space, a copy is.
  // In a person's own space: shared_from is the join under which its author agreed to share a record, or
  // 0 (REPLACED) when a newer version of the same journal entry has taken its place.
  // outbox holds the keys whose copy or withdrawal the team space has not confirmed. Up to marks_from,
  // "private" can also mean that the CLI did not say what the author wants.
  `CREATE TABLE authors (author_id TEXT NOT NULL PRIMARY KEY, min_generation INTEGER NOT NULL);
  ALTER TABLE records ADD COLUMN source_generation INTEGER;
  ALTER TABLE records ADD COLUMN source_seq INTEGER;
  ALTER TABLE records ADD COLUMN shared_from INTEGER;
  CREATE TABLE outbox (key TEXT NOT NULL PRIMARY KEY, seq INTEGER NOT NULL, withdraw INTEGER NOT NULL, refused TEXT);
  INSERT INTO meta (k, v) SELECT 'marks_from', v FROM meta WHERE k = 'last_seq';`,
];
/** The step above that added `shared_hash`. Records from before it get theirs right after it. */
const SHARED_HASH_VERSION = 6;

const KINDS = ["hop", "decision", "attention", "note", "status", "presence"] as const;
/** What teammates can get. A status lists the titles of private notes, and presence goes to the team space directly. */
const SHARED_KINDS: ReadonlySet<string> = new Set(["hop", "decision", "attention", "note"]);
const MAX_KEY_LENGTH = 512;
/** Most earlier versions one journal entry may name. */
const MAX_REPLACES = 50;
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
/**
 * Body bytes, counted as JSON, after which an answer carries no further bodies. JSON makes a body of
 * control characters six times larger, and a client refuses answers over 8 MiB: counting raw bytes
 * would let one teammate's records stop everyone else's sync for good.
 */
export const ANSWER_BYTE_BUDGET = 4 * 1024 * 1024;

/** Lines of the outbox that go to the team space in one call. The bodies also stay under {@link ANSWER_BYTE_BUDGET}. */
const OUTBOX_BATCH = 200;
const FIRST_RETRY_MS = 60 * 1000;
const LAST_RETRY_MS = 60 * 60 * 1000;
/** When only a person can end what stops the copies. Their next sync tries at once. */
const STOPPED_RETRY_MS = 6 * 60 * 60 * 1000;

/** Message of the error a retired space throws. */
export const RETIRED = "space_retired";

/** The verified caller, passed by the Worker after D1 authorization. */
export interface Principal {
  accountId: string;
  deviceId: string;
}

/** The project a person's own space belongs to. `join`: the generation of the join that is in force now, or null. */
export interface OwnSpace {
  projectId: string;
  join: number | null;
}

/**
 * Outcome of one pushed change. `visibility` and `shared_from` are what the space stored: a new version of a
 * private journal entry stays private.
 */
export type PushResult =
  | { key: string; status: "ok"; seq: number; visibility: string; shared_from: number | null }
  | { key: string | null; status: "rejected"; code: "bad_request" }
  | { key: string; status: "rejected"; code: "quota_exceeded" }
  | {
      key: string;
      status: "conflict";
      /** `body` is also null for a live record when the answer is full; the caller gets it by pulling. */
      server: { hash: string | null; body: string | null; deleted: boolean; seq: number; visibility: string | null; shared_from: number | null };
    };

/** One shared note on its way from its author's own space to a team space. `seq` is its seq in the own space. */
export interface SharedCopy {
  key: string;
  kind: string;
  hash: string;
  body?: string;
  deleted?: boolean;
  seq: number;
}
/** What a team space did with a {@link SharedCopy}. `late`: the join it belongs to is over. */
export type CopyResult = "ok" | "late" | "bad_request" | "quota_exceeded";

/** What still has to reach the team space, and why it has not. */
export interface Waiting {
  copies: number;
  withdrawals: number;
  reason: TeamRefusal | "team_space_full" | "retrying" | null;
}
/** Why a note cannot be shared by {@link SyncSpace.share}. */
export type ShareRefusal = "not_found" | "private";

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
  /** Only on the caller's own records: the join under which they are shared. */
  shared_from?: number | null;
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
  sharedHash: string | null;
  /** The join under which a new record is shared, as the computer that wrote it knows it. */
  join: number | null;
  /** The seq that the sender last saw of this record. */
  baseSeq: number | null;
  /** Keys of the versions that this record takes the place of. */
  replaces: string[];
}

/** A record as the database returns it: `deleted` is 0 or 1. */
type StoredChange = Omit<ChangeRecord, "deleted"> & { deleted: number };

type StoredRow = {
  kind: string;
  visibility: string;
  hash: string;
  bytes: number | null;
  deleted: number;
  seq: number;
  shared_hash: string | null;
  shared_from: number | null;
  source_generation: number | null;
  source_seq: number | null;
};

/** `shared_from` of a record whose place a newer version took. Joins count from 1. */
const REPLACED = 0;

/** Whether teammates get this record while its author is joined under `shared_from`. */
const isShared = (r: { kind: string; visibility: string; deleted: number | boolean; shared_from: number | null } | undefined): boolean =>
  r !== undefined && !r.deleted && r.visibility === "team" && !!r.shared_from && SHARED_KINDS.has(r.kind);

const COUNTERS = ["last_seq", "stored_bytes", "live_keys", "total_rows", "purged_seq"] as const;
/** The running numbers of a space, read once per call and written back once. */
type Counters = Record<(typeof COUNTERS)[number], number>;

/** A {@link NoteRow} with what decides who gets the note. */
export interface ListedNote extends NoteRow {
  author_id: string;
  /** 1 when its author marked it private. */
  marked_private: number;
  shared_from: number | null;
  /** The key of its copy in the team space. */
  team_key: string;
  /** With `written_at`, its place in the list. */
  seq: number;
}

/** What a list of notes is narrowed to. All of `words`, in lower case, must be in the title, the tags or the text. */
export interface NoteFilter {
  author?: string;
  kinds?: string[];
  status?: string;
  tag?: string;
  words?: string[];
}

/** `author`: only what this account wrote, `except`: only what others did. `join`: only what its author could share under that join and has not. */
export interface NoteQuery {
  author?: string;
  except?: string;
  join?: number | null;
  filter?: NoteFilter;
  /** The `next` of the page before. */
  before?: string | null;
  limit: number;
}

/** What there is to choose from in a list, before its {@link NoteFilter}. */
export interface NoteSummary {
  total: number;
  kinds: Record<string, number>;
  /** Of decisions and attention items. */
  statuses: Record<string, number>;
  /** The most used, the first one most. */
  tags: { tag: string; count: number }[];
  authors: Record<string, number>;
  /** Notes written on each of the last {@link SUMMARY_DAYS} days (UTC) that has any. */
  days: Record<string, number>;
  /** When something was synced last. */
  last_at: number | null;
}

export interface NoteList {
  notes: ListedNote[];
  next: string | null;
  summary: NoteSummary;
}

/** SQL for {@link ListedNote.marked_private}. A journal entry from before the marks were sent says nothing about privacy. */
const MARKED_PRIVATE = "(visibility = 'private' AND NOT (kind = 'hop' AND seq <= (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'marks_from')))";
/** SQL for the records that a list of notes shows. */
const LISTED = "deleted = 0 AND kind IN ('hop', 'decision', 'attention', 'note')";
/** Most records that a list reads, the last synced ones, and most characters of text that a search reads. */
const LIST_ROWS = 5000;
const SEARCH_CHARS = 32 * 1024 * 1024;
const SUMMARY_DAYS = 84;
const SUMMARY_TAGS = 20;

/** One page of records, oldest change first. */
type Page = { changes: ChangeRecord[]; last_seq: number; more: boolean };

/**
 * The join under which a pushed record is shared, or null. A new version takes over the answer of the ones it
 * replaces, and an edit that of the record itself. Only a new record can bring its own, and only for the
 * join that is in force.
 */
function answerFor(change: ParsedChange, cur: StoredRow | undefined, replaced: StoredRow[], join: number | null): number | null {
  const before = replaced.map((r) => r.shared_from).filter((from) => from !== REPLACED);
  if (before.length > 0) return before.reduce((a, b) => (a === null || b === null ? null : Math.min(a, b)));
  if (cur && !cur.deleted) return cur.shared_from;
  return replaced.length === 0 && change.join === join ? join : null;
}

/** SQL for the deletes that nobody needs any more. */
const OLD_DELETES = "deleted = 1 AND updated_at < ? AND key NOT IN (SELECT key FROM outbox)";

const encoder = new TextEncoder();
/** The hash of the text that other people get, or null when it is the text itself. */
function sharedHash(kind: string, body: string | null): string | null {
  const shared = body === null ? body : withoutT3Refs(kind, body);
  return shared === null || shared === body ? null : createHash("sha256").update(shared).digest("hex");
}
/** The size of a body in an answer. */
export const jsonBytes = (body: string | null) => (body === null ? 0 : encoder.encode(JSON.stringify(body)).length);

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
  const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
  if (![c.join, c.base_seq].every((v) => v === undefined || v === null || count(v))) return null;
  const replaces = c.replaces ?? [];
  if (!Array.isArray(replaces) || replaces.length > MAX_REPLACES || !replaces.every((k) => typeof k === "string" && k.length <= MAX_KEY_LENGTH)) return null;
  const common = {
    key: c.key,
    kind: c.kind as string,
    visibility: c.visibility,
    base,
    join: (c.join ?? null) as number | null,
    baseSeq: (c.base_seq ?? null) as number | null,
    replaces: replaces as string[],
    keyBytes: encoder.encode(c.key).length,
  };

  if (c.deleted === true) {
    if (c.hash !== "-" || (c.body !== undefined && c.body !== null)) return null;
    return { ...common, hash: "-", body: null, bytes: 0, deleted: true, sharedHash: null };
  }
  if (typeof c.body !== "string" || typeof c.hash !== "string") return null;
  const bytes = encoder.encode(c.body);
  if (bytes.length > MAX_BODY_BYTES) return null;
  if (!HEX_HASH.test(c.hash) || c.hash !== (await sha256Hex(bytes))) return null;
  return { ...common, hash: c.hash, body: c.body, bytes: bytes.length, deleted: false, sharedHash: sharedHash(common.kind, c.body) };
}

/** The records of one space: a project of one person, or what the people of a repository share (see `teamSpace`). */
export class SyncSpace extends DurableObject<Env> {
  private needsMigrate = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      await this.arm();
    });
  }

  private migrate(): void {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    for (let version = this.schemaVersion(); version < MIGRATIONS.length; version++) {
      this.ctx.storage.transactionSync(() => {
        sql.exec(MIGRATIONS[version]);
        if (version + 1 === SHARED_HASH_VERSION) this.fillSharedHashes();
        sql.exec(
          "INSERT INTO meta (k, v) VALUES ('schema_version', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
          String(version + 1),
        );
      });
    }
    this.needsMigrate = false;
  }

  private fillSharedHashes(): void {
    const sql = this.ctx.storage.sql;
    const rows = sql.exec<{ id: number }>("SELECT rowid AS id FROM records WHERE instr(body, 'https://app.t3.codes/threads/') > 0").toArray();
    for (const { id } of rows) {
      const { kind, body } = sql.exec<{ kind: string; body: string }>("SELECT kind, body FROM records WHERE rowid = ?", id).one();
      sql.exec("UPDATE records SET shared_hash = ? WHERE rowid = ?", sharedHash(kind, body), id);
    }
    if (rows.length === 0) return;
    // Somebody can hold these records in their old form, which a later delete does not name. The next
    // read of everybody starts from zero.
    sql.exec("UPDATE meta SET v = CAST((SELECT CAST(v AS INTEGER) + 1 FROM meta WHERE k = 'last_seq') AS TEXT) WHERE k IN ('last_seq', 'purged_seq')");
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
   * A person's own space: applies pushed changes in order and returns one outcome per change. The
   * author, device and timestamp are stamped here from the verified principal;
   * any such fields the client sends are ignored.
   *
   * A new record is shared only when its computer named the join that is in force. An existing one keeps its answer: only {@link share} changes that. Copies and
   * withdrawals for the team space are noted in the same transaction, and {@link alarm} sends them.
   *
   * Hashes are computed before the synchronous write section so that no other
   * request can interleave with the batch.
   */
  async push(
    principal: Principal,
    changes: unknown[],
    own: OwnSpace,
  ): Promise<{ results: PushResult[]; last_seq: number }> {
    const parsed = await Promise.all(changes.map(parseChange));
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    let wroteTombstone = false;
    let noted = false;
    let conflictBytes = 0;
    const answer = this.counted((n) => {
      const results = parsed.map((change, index): PushResult => {
        if (!change) {
          const key = (changes[index] as { key?: unknown } | null)?.key;
          return { key: typeof key === "string" ? key : null, status: "rejected", code: "bad_request" };
        }
        const cur = this.storedRow(principal.accountId, change.key);
        const replaced = this.replacedBy(principal.accountId, change);
        // Kind and visibility are part of the record: a re-push that only flips
        // one of them is a real change, not a retry. So is an entry that takes back its place, when a person undoes an edit.
        if (
          cur &&
          !replaced.some((r) => r.shared_from) &&
          cur.hash === change.hash &&
          Boolean(cur.deleted) === change.deleted &&
          cur.kind === change.kind &&
          cur.visibility === change.visibility
        ) {
          return { key: change.key, status: "ok", seq: cur.seq, visibility: cur.visibility, shared_from: cur.shared_from };
        }
        // A mark can change without the text. So sharing a private record again must also name the version it saw.
        const unseen = cur !== undefined && !cur.deleted && cur.shared_from && cur.visibility === "private" && change.visibility === "team" && change.baseSeq !== cur.seq;
        // A tombstone stores hash "-", so `base` is simply the stored hash (null when absent).
        if (unseen || change.base !== (cur ? cur.hash : null)) {
          let body: string | null = null;
          if (cur && !cur.deleted && conflictBytes < ANSWER_BYTE_BUDGET) {
            body = sql.exec<{ body: string }>("SELECT body FROM records WHERE author_id = ? AND key = ?", principal.accountId, change.key).one().body;
            const bytes = jsonBytes(body);
            // The first body always fits, so a caller that asks again gets one further every time.
            if (conflictBytes > 0 && conflictBytes + bytes > ANSWER_BYTE_BUDGET) body = null;
            conflictBytes += bytes;
          }
          return {
            key: change.key,
            status: "conflict",
            server: cur
              ? { hash: cur.hash, body, deleted: Boolean(cur.deleted), seq: cur.seq, visibility: cur.visibility, shared_from: cur.shared_from }
              : { hash: null, body: null, deleted: false, seq: 0, visibility: null, shared_from: null },
          };
        }
        if (replaced.some((r) => r.shared_from && r.visibility === "private")) change.visibility = "private";
        const sharedFrom = answerFor(change, cur, replaced, own.join);
        const seq = this.store(n, principal, change, cur, now, { sharedFrom });
        if (seq === null) return { key: change.key, status: "rejected", code: "quota_exceeded" };
        if (change.deleted) wroteTombstone = true;
        const shared = isShared({ kind: change.kind, visibility: change.visibility, deleted: change.deleted, shared_from: sharedFrom });
        if (shared || isShared(cur)) {
          this.note(change.key, seq, !shared);
          noted = true;
        }
        // The new version has the answer now. The ones before it stay in the person's own space only.
        for (const old of replaced) {
          if (!old.shared_from || old.deleted) continue;
          sql.exec("UPDATE records SET shared_from = ?, seq = ? WHERE author_id = ? AND key = ?", REPLACED, (n.last_seq += 1), principal.accountId, old.key);
          if (!isShared(old)) continue;
          this.note(old.key, n.last_seq, true);
          noted = true;
        }
        return { key: change.key, status: "ok", seq, visibility: change.visibility, shared_from: sharedFrom };
      });
      if (noted) this.sendSoon(principal.accountId, own.projectId);
      return { results, last_seq: n.last_seq };
    });
    if (wroteTombstone || noted) await this.arm();
    return answer;
  }

  /** The stored versions that a new record takes the place of. */
  private replacedBy(accountId: string, change: ParsedChange): (StoredRow & { key: string })[] {
    if (change.deleted) return [];
    return change.replaces.flatMap((key) => {
      const row = key === change.key ? undefined : this.storedRow(accountId, key);
      return row ? [{ ...row, key }] : [];
    });
  }

  /** Notes that the team space must get the current version of a record, or lose it. */
  private note(key: string, seq: number, withdraw: boolean): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO outbox (key, seq, withdraw) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET seq = excluded.seq, withdraw = excluded.withdraw, refused = NULL`,
      key,
      seq,
      withdraw ? 1 : 0,
    );
  }

  /** Lets the outbox go out at once. */
  private sendSoon(accountId: string, projectId: string): void {
    this.setMeta({ outbox_owner: `${accountId} ${projectId}`, outbox_at: Date.now(), outbox_tries: 0 });
  }

  private setMeta(values: Record<string, string | number>): void {
    for (const [k, v] of Object.entries(values)) {
      this.ctx.storage.sql.exec("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v WHERE v != excluded.v", k, String(v));
    }
  }

  private meta(k: string): string | null {
    return this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v ?? null;
  }

  /**
   * A person's own space: shares records that were there before the join, because their author picked
   * them now. A record that its author marked private stays private.
   *
   * @returns The keys that are shared now, and why others are not.
   */
  async share(accountId: string, keys: string[], own: { projectId: string; join: number }): Promise<{ shared: string[]; refused: { key: string; reason: ShareRefusal }[] }> {
    const shared: string[] = [];
    const refused: { key: string; reason: ShareRefusal }[] = [];
    this.counted((n) => {
      const marksFrom = Number(this.meta("marks_from"));
      for (const key of new Set(keys)) {
        const row = this.storedRow(accountId, key);
        if (!row || row.deleted || !SHARED_KINDS.has(row.kind) || row.shared_from === REPLACED) refused.push({ key, reason: "not_found" });
        else if (row.visibility === "private" && !(row.kind === "hop" && row.seq <= marksFrom)) refused.push({ key, reason: "private" });
        else {
          shared.push(key);
          // A request that was on its way since an earlier join changes nothing.
          if ((row.shared_from ?? REPLACED) >= own.join) continue;
          this.ctx.storage.sql.exec("UPDATE records SET visibility = 'team', shared_from = ?, seq = ? WHERE author_id = ? AND key = ?", own.join, (n.last_seq += 1), accountId, key);
          this.note(key, n.last_seq, false);
        }
      }
      this.sendSoon(accountId, own.projectId);
    });
    await this.arm();
    return { shared, refused };
  }

  /** What the team space has not confirmed yet. */
  waiting(): Waiting {
    const lines = this.ctx.storage.sql.exec<{ withdraw: number; n: number; full: number }>("SELECT withdraw, COUNT(*) AS n, COUNT(refused) AS full FROM outbox GROUP BY withdraw").toArray();
    const count = (withdraw: number) => lines.find((l) => l.withdraw === withdraw)?.n ?? 0;
    const reason = lines.length === 0 ? null : lines.some((l) => l.full > 0) ? "team_space_full" : (this.meta("outbox_reason") as Waiting["reason"]);
    return { copies: count(0), withdrawals: count(1), reason: reason || null };
  }

  /** Tries the outbox again now. The person's own sync calls it when nothing stops the copies any more. */
  async retryOutbox(): Promise<void> {
    if (this.counters().retired || !this.meta("outbox_owner")) return;
    this.setMeta({ outbox_at: Date.now(), outbox_tries: 0 });
    await this.arm();
  }

  /**
   * Sends what the outbox holds: withdrawals first, because they need no right and nothing may delay them.
   * Each line stands for the version that the record has when it is sent. A line goes only when the
   * team space confirmed that version, so a call that broke off is repeated.
   */
  private async sendOutbox(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const [accountId, projectId] = (this.meta("outbox_owner") ?? "").split(" ");
    if (!projectId || sql.exec("SELECT 1 FROM outbox LIMIT 1").toArray().length === 0) return;
    let reason: Waiting["reason"] = null;
    try {
      reason = await this.sendLines(accountId, projectId);
    } catch (error) {
      console.error("sharing notes failed, retrying", projectId, error);
      reason = "retrying";
    }
    if (sql.exec("SELECT 1 FROM outbox LIMIT 1").toArray().length === 0) return this.setMeta({ outbox_reason: "", outbox_tries: 0 });
    // A push that came meanwhile set a time that is already due. Its lines are tried at once.
    if (Number(this.meta("outbox_at")) > this.startedAt) return;
    const tries = Number(this.meta("outbox_tries") ?? 0);
    const wait = reason === null || reason === "retrying" || reason === "unavailable" ? Math.min(FIRST_RETRY_MS * 2 ** tries, LAST_RETRY_MS) : STOPPED_RETRY_MS;
    this.setMeta({ outbox_reason: reason ?? "", outbox_at: Date.now() + wait, outbox_tries: Math.min(tries + 1, 10) });
  }

  /** @returns Why copies must wait, or null when the team space answered for every line. */
  private async sendLines(accountId: string, projectId: string): Promise<Waiting["reason"]> {
    const sql = this.ctx.storage.sql;
    const part = await this.env.DB.prepare(
      `SELECT p.repository_id, t.space_generation, m.generation FROM projects p
         JOIN team_syncs t ON t.repository_id = p.repository_id JOIN memberships m ON m.repository_id = p.repository_id AND m.account_id = p.owner_id
       WHERE p.id = ? AND p.owner_type = 'account' AND p.owner_id = ? AND p.deleted_at IS NULL`,
    )
      .bind(projectId, accountId)
      .first<{ repository_id: string; space_generation: number; generation: number }>();
    if (!part) return "not_joined";
    const author = { accountId, deviceId: "" };
    type Line = { key: string; seq: number };
    const lines = (withdraw: 0 | 1, after: number) => sql.exec<Line>("SELECT key, seq FROM outbox WHERE withdraw = ? AND seq > ? ORDER BY seq LIMIT ?", withdraw, after, OUTBOX_BATCH).toArray();
    const settle = (sent: Line[], results: CopyResult[]) =>
      sent.forEach(({ key, seq }, i) => {
        if (results[i] === "ok") sql.exec("DELETE FROM outbox WHERE key = ? AND seq = ?", key, seq);
        else if (results[i] !== "late") sql.exec("UPDATE outbox SET refused = ? WHERE key = ? AND seq = ?", results[i], key, seq);
      });

    for (let at = -1, some = lines(1, at); some.length > 0; some = lines(1, at)) {
      at = some[some.length - 1].seq;
      const sent: Line[] = [];
      const copies: SharedCopy[] = [];
      for (const line of some) {
        const row = this.storedRow(accountId, line.key);
        // Another entry that looks the same to teammates is still shared: they must keep it.
        if (!row || (row.kind === "hop" && this.sameIsShared(accountId, row.shared_hash ?? line.key, part.generation))) settle([line], ["ok"]);
        else {
          sent.push(line);
          copies.push({ key: row.kind === "hop" ? (row.shared_hash ?? line.key) : line.key, kind: row.kind, hash: "-", deleted: true, seq: line.seq });
        }
      }
      if (copies.length > 0) settle(sent, await teamSpace(this.env, part.repository_id, part.space_generation).copyIn(author, part.generation, copies));
    }

    if (lines(0, -1).length === 0) return null;
    const access = await teamAccess(this.env, github(this.env), accountId, part.repository_id, "share");
    if (!access.allowed) {
      // That join is over. The notes stay as the team has them. A newer join can have begun since it was read.
      if (access.reason === "not_joined" || access.reason === "removed") {
        sql.exec("DELETE FROM outbox WHERE withdraw = 0 AND key IN (SELECT key FROM records WHERE author_id = ? AND COALESCE(shared_from, 0) <= ?)", accountId, part.generation);
      }
      return access.reason;
    }
    for (let at = -1, some = lines(0, at); some.length > 0; some = lines(0, at)) {
      const sent: Line[] = [];
      const copies: SharedCopy[] = [];
      let bytes = 0;
      for (const line of some) {
        const row = sql.exec<{ kind: string; hash: string; body: string; shared_hash: string | null; shared_from: number | null }>("SELECT kind, hash, body, shared_hash, shared_from FROM records WHERE author_id = ? AND key = ?", accountId, line.key).one();
        if (row.shared_from !== access.generation) {
          // A line of a newer join waits for the next try, which reads that join.
          if ((row.shared_from ?? 0) < access.generation) settle([line], ["ok"]);
          at = line.seq;
          continue;
        }
        const body = row.shared_hash === null ? row.body : withoutT3Refs(row.kind, row.body);
        bytes += jsonBytes(body);
        if (copies.length > 0 && bytes > ANSWER_BYTE_BUDGET) break;
        at = line.seq;
        sent.push(line);
        copies.push({ key: row.kind === "hop" ? (row.shared_hash ?? line.key) : line.key, kind: row.kind, hash: row.shared_hash ?? row.hash, body, seq: line.seq });
      }
      if (copies.length > 0) settle(sent, await teamSpace(this.env, part.repository_id, access.spaceGeneration).copyIn(author, access.generation, copies));
    }
    return null;
  }

  /**
   * Whether the author shares a journal entry whose key for teammates is `key` under the join `generation`. One of
   * an earlier join says nothing: it can have been taken back when that join ended.
   */
  private sameIsShared(accountId: string, key: string, generation: number): boolean {
    const still = "deleted = 0 AND visibility = 'team' AND shared_from = ?3";
    return (
      this.ctx.storage.sql
        .exec(`SELECT 1 FROM records WHERE author_id = ?1 AND key = ?2 AND shared_hash IS NULL AND ${still} UNION ALL SELECT 1 FROM records WHERE author_id = ?1 AND shared_hash = ?2 AND ${still} LIMIT 1`, accountId, key, generation)
        .toArray().length > 0
    );
  }

  /**
   * Writes one record with the next seq and counts it. `source` says from where a copy is.
   *
   * @returns The new seq, or null when the space is full.
   */
  private store(n: Counters, author: Principal, change: ParsedChange, cur: StoredRow | undefined, now: number, { sharedFrom = null, source = null }: { sharedFrom?: number | null; source?: { generation: number; seq: number } | null }): number | null {
    // Every row, tombstones included, costs its key, a fixed overhead and its body.
    const rowCost = (body: number) => change.keyBytes + ROW_OVERHEAD_BYTES + body;
    const byteDelta = rowCost(change.bytes) - (cur ? rowCost(cur.bytes ?? 0) : 0);
    const keyDelta = (change.deleted ? 0 : 1) - (cur && !cur.deleted ? 1 : 0);
    const rowDelta = cur ? 0 : 1;
    // Only growth is refused, so a full space can always shrink.
    if (
      (byteDelta > 0 && n.stored_bytes + byteDelta > MAX_SPACE_BYTES) ||
      (keyDelta > 0 && n.live_keys + keyDelta > MAX_SPACE_KEYS) ||
      (rowDelta > 0 && n.total_rows + rowDelta > MAX_SPACE_ROWS)
    ) {
      return null;
    }
    n.stored_bytes += byteDelta;
    n.live_keys += keyDelta;
    n.total_rows += rowDelta;
    const seq = (n.last_seq += 1);
    this.ctx.storage.sql.exec(
      `INSERT INTO records (author_id, key, kind, visibility, hash, body, seq, deleted, device_id, updated_at, shared_hash, shared_from, source_generation, source_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (author_id, key) DO UPDATE SET kind = excluded.kind, visibility = excluded.visibility,
         hash = excluded.hash, body = excluded.body, seq = excluded.seq, deleted = excluded.deleted,
         device_id = excluded.device_id, updated_at = excluded.updated_at, shared_hash = excluded.shared_hash, shared_from = excluded.shared_from,
         source_generation = excluded.source_generation, source_seq = excluded.source_seq`,
      author.accountId,
      change.key,
      change.kind,
      change.visibility,
      change.hash,
      change.body,
      seq,
      change.deleted ? 1 : 0,
      author.deviceId,
      now,
      change.deleted ? (cur?.shared_hash ?? null) : change.sharedHash,
      sharedFrom,
      source?.generation ?? null,
      source?.seq ?? null,
    );
    return seq;
  }

  private storedRow(accountId: string, key: string): StoredRow | undefined {
    return this.ctx.storage.sql
      .exec<StoredRow>(
        "SELECT kind, visibility, hash, octet_length(body) AS bytes, deleted, seq, shared_hash, shared_from, source_generation, source_seq FROM records WHERE author_id = ? AND key = ?",
        accountId,
        key,
      )
      .toArray()[0];
  }

  /** When the running {@link alarm} began to read the outbox. */
  private startedAt = 0;

  /** Purges what is old, sends what the team space still has to get, and arms the next alarm. */
  async alarm(): Promise<void> {
    if (this.counters().retired) return;
    this.purge();
    this.startedAt = Date.now();
    if (Number(this.meta("outbox_at") ?? 0) <= this.startedAt) await this.sendOutbox();
    if (!this.counters().retired) await this.arm();
  }

  /**
   * Purges tombstones older than {@link TOMBSTONE_TTL_MS}, releases their quota and remembers the newest seq that was forgotten. A delete that the team space has not confirmed stays.
   */
  private purge(): void {
    const sql = this.ctx.storage.sql;
    this.counted((n) => {
      const cutoff = Date.now() - TOMBSTONE_TTL_MS;
      const old = sql
        .exec<{ n: number; bytes: number; seq: number | null }>(
          `SELECT COUNT(*) AS n, COALESCE(SUM(octet_length(key) + ?), 0) AS bytes, MAX(seq) AS seq
           FROM records WHERE ${OLD_DELETES}`,
          ROW_OVERHEAD_BYTES,
          cutoff,
        )
        .one();
      if (old.seq === null) return;
      sql.exec(`DELETE FROM records WHERE ${OLD_DELETES}`, cutoff);
      n.stored_bytes -= old.bytes;
      n.total_rows -= old.n;
      n.purged_seq = Math.max(n.purged_seq, old.seq);
    });
  }

  /**
   * Team spaces: tombstones every live record that one author shared under a join before `generation`, so the
   * computers of the others drop them and the normal 30-day purge then removes the rows. A request that comes
   * late takes nothing from a newer join. With `kind` only those. Idempotent.
   *
   * @returns The number of records that were live.
   */
  async eraseAuthor(authorId: string, generation: number, kind: string | null = null): Promise<number> {
    const sql = this.ctx.storage.sql;
    const erased = this.counted((n) => {
      const live = sql
        .exec<{ n: number; bytes: number }>(
          "SELECT COUNT(*) AS n, COALESCE(SUM(octet_length(body)), 0) AS bytes FROM records WHERE author_id = ?1 AND deleted = 0 AND (?2 IS NULL OR kind = ?2) AND COALESCE(source_generation, 0) < ?3",
          authorId,
          kind,
          generation,
        )
        .one();
      if (live.n === 0) return 0;
      // One statement hands out a distinct, increasing seq per record, in old seq order.
      sql.exec(
        `UPDATE records SET deleted = 1, body = NULL, hash = '-', updated_at = ?2, seq = ?3 + t.rn
         FROM (SELECT key AS k, ROW_NUMBER() OVER (ORDER BY seq) AS rn FROM records WHERE author_id = ?1 AND deleted = 0 AND (?4 IS NULL OR kind = ?4) AND COALESCE(source_generation, 0) < ?5) AS t
         WHERE records.author_id = ?1 AND records.key = t.k`,
        authorId,
        Date.now(),
        n.last_seq,
        kind,
        generation,
      );
      n.last_seq += live.n;
      n.stored_bytes -= live.bytes;
      n.live_keys -= live.n;
      return live.n;
    });
    if (erased > 0) await this.arm();
    return erased;
  }

  /**
   * Team spaces: from now on refuses every copy of this author's notes that belongs to an earlier join
   * than `generation`. It does not depend on how long that copy was on its way. The team no longer sees
   * what the author works on.
   */
  async closeAuthor(authorId: string, generation: number): Promise<void> {
    this.live();
    this.ctx.storage.sql.exec(
      `INSERT INTO authors (author_id, min_generation) VALUES (?, ?)
       ON CONFLICT (author_id) DO UPDATE SET min_generation = MAX(min_generation, excluded.min_generation)`,
      authorId,
      generation,
    );
    await this.eraseAuthor(authorId, generation, "presence");
  }

  /**
   * Team spaces: writes copies of an author's shared notes, in order. A copy that is older than the one
   * the space has is skipped, also when that one is a delete, so a late retry never brings a note back.
   * A withdrawal counts under any join: it can only take something away.
   *
   * @returns One outcome per copy.
   */
  async copyIn(author: Principal, generation: number, copies: SharedCopy[]): Promise<CopyResult[]> {
    const parsed = await Promise.all(copies.map((c) => parseChange({ ...c, visibility: "team", base: null })));
    const now = Date.now();
    const results = this.counted((n) => {
      const min = this.ctx.storage.sql.exec<{ g: number }>("SELECT min_generation AS g FROM authors WHERE author_id = ?", author.accountId).toArray()[0]?.g ?? 0;
      return parsed.map((change, i): CopyResult => {
        if (!change) return "bad_request";
        if (generation < min && !change.deleted) return "late";
        const { seq } = copies[i];
        const cur = this.storedRow(author.accountId, change.key);
        const [g, s] = [cur?.source_generation ?? -1, cur?.source_seq ?? -1];
        if (g > generation || (g === generation && s >= seq) || ((!cur || cur.deleted) && change.deleted)) return "ok";
        return this.store(n, author, change, cur, now, { source: { generation, seq } }) === null ? "quota_exceeded" : "ok";
      });
    });
    if (copies.some((c) => c.deleted)) await this.arm();
    return results;
  }

  /** Schedules the next {@link alarm}: for the outbox, or for when the oldest delete turns 30 days old. */
  private async arm(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const { oldest } = sql
      .exec<{ oldest: number | null }>(
        "SELECT MIN(updated_at) AS oldest FROM records WHERE deleted = 1 AND key NOT IN (SELECT key FROM outbox)",
      )
      .one();
    const times = oldest === null ? [] : [oldest + TOMBSTONE_TTL_MS];
    if (sql.exec("SELECT 1 FROM outbox LIMIT 1").toArray().length > 0) times.push(Number(this.meta("outbox_at") ?? 0));
    if (times.length === 0) return;
    const at = Math.max(Math.min(...times), Date.now());
    const set = await this.ctx.storage.getAlarm();
    if (set === null || at < set) await this.ctx.storage.setAlarm(at);
  }

  /**
   * A person's own space: returns their records with `seq > since`. When more remain, `last_seq` is the last returned
   * seq so the caller can page on; otherwise it is the space's newest seq.
   *
   * `purged_seq` is the newest delete this space has forgotten. A caller that last read before it
   * may still hold records that are gone, and learns of them only by reading from zero.
   */
  changes(principal: Principal, since: number, limit: number): Page & { purged_seq: number; waiting: Waiting } {
    const n = this.live();
    return { ...this.page(n, principal.accountId, since, limit, true), purged_seq: n.purged_seq, waiting: this.waiting() };
  }

  /**
   * Team spaces: like {@link changes}, but only what other people wrote. `budget`: the bytes that are left in the
   * answer. `whole`: whether the answer holds nothing else, so that a record of any size may go into it.
   */
  teamChanges(accountId: string, since: number, limit: number, budget: number, whole: boolean): Page & { purged_seq: number } {
    const n = this.live();
    return { ...this.page(n, accountId, since, limit, false, budget, whole), purged_seq: n.purged_seq };
  }

  /** Like {@link changes} for the data export. Pages by the same byte budget, so a caller loops until `more` is false. */
  exportPage(accountId: string, since: number, limit: number): Page {
    return this.page(this.live(), accountId, since, limit, true);
  }

  /** The notes that `query` asks for, the last written first, and the summary of all of them before the filter. */
  notes({ author, except, join = null, filter = {}, before, limit }: NoteQuery): NoteList {
    this.live();
    const { kinds, status, tag, words = [], author: wanted } = filter;
    const rows = this.ctx.storage.sql.exec<Omit<ListedNote, keyof NoteRow> & Record<string, SqlStorageValue> & { key: string; kind: string; updated_at: number; head: string }>(
      `SELECT key, kind, author_id, seq, updated_at, shared_from, CASE kind WHEN 'hop' THEN COALESCE(shared_hash, key) ELSE key END AS team_key,
         ${words.length > 0 ? "body" : `substr(body, 1, ${HEAD_LENGTH})`} AS head, ${MARKED_PRIVATE} AS marked_private
       FROM records INDEXED BY records_seq
       WHERE ${LISTED} AND (?1 IS NULL OR author_id = ?1) AND (?2 IS NULL OR author_id != ?2)
         AND (?3 IS NULL OR (COALESCE(shared_from, -1) NOT IN (${REPLACED}, ?3) AND NOT ${MARKED_PRIVATE})) ORDER BY seq DESC LIMIT ${LIST_ROWS}`,
      author ?? null,
      except ?? null,
      join,
    );
    const found: ListedNote[] = [];
    const summary: NoteSummary = { total: 0, kinds: {}, statuses: {}, tags: [], authors: {}, days: {}, last_at: null };
    const tags: Record<string, number> = {};
    const add = (counts: Record<string, number>, name: string) => (counts[name] = (counts[name] ?? 0) + 1);
    const firstDay = Date.now() - SUMMARY_DAYS * 24 * 60 * 60 * 1000;
    let read = 0;
    for (const { head, updated_at, ...record } of rows) {
      read += head.length;
      if (read > SEARCH_CHARS) break;
      const row = noteRow({ ...record, updated_at }, head, words);
      const at = row.written_at;
      summary.total++;
      summary.last_at ??= updated_at;
      add(summary.kinds, row.kind);
      add(summary.authors, record.author_id);
      if (row.status && (row.kind === "decision" || row.kind === "attention")) add(summary.statuses, row.status);
      for (const t of row.tags) add(tags, t);
      if (at > firstDay) add(summary.days, new Date(at).toISOString().slice(0, 10));
      if ((kinds && !kinds.includes(row.kind)) || (status && row.status !== status) || (tag && !row.tags.includes(tag)) || (wanted && record.author_id !== wanted)) continue;
      if (words.length > 0) {
        const text = searchText(row, head);
        if (!words.every((w) => text.includes(w))) continue;
      }
      found.push({ ...row, ...record });
    }
    summary.tags = Object.entries(tags)
      .map(([name, count]) => ({ tag: name, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, SUMMARY_TAGS);
    found.sort((a, b) => b.written_at - a.written_at || b.seq - a.seq);
    const [lastAt, lastSeq] = before?.split(".").map(Number) ?? [];
    const rest = before ? found.filter((n) => n.written_at < lastAt || (n.written_at === lastAt && n.seq < lastSeq)) : found;
    const notes = rest.slice(0, limit);
    const last = notes.at(-1);
    return { notes, next: last && rest.length > limit ? `${last.written_at}.${last.seq}` : null, summary };
  }

  /** One listed note of an author with its whole text, or null. */
  noteWithText(authorId: string, key: string): { note: ListedNote; body: string } | null {
    this.live();
    const [row] = this.ctx.storage.sql
      .exec<Omit<ListedNote, keyof NoteRow> & Record<string, SqlStorageValue> & { key: string; kind: string; updated_at: number; body: string }>(
        `SELECT key, kind, author_id, seq, updated_at, shared_from, CASE kind WHEN 'hop' THEN COALESCE(shared_hash, key) ELSE key END AS team_key, body, ${MARKED_PRIVATE} AS marked_private
         FROM records WHERE author_id = ?1 AND key = ?2 AND ${LISTED}`,
        authorId,
        key,
      )
      .toArray();
    if (!row) return null;
    const { body, updated_at, ...record } = row;
    return { note: { ...noteRow({ ...record, updated_at }, body), ...record }, body };
  }

  /** A team space: what each computer of the people said last about the work on it, the newest first. */
  presences(): { author_id: string; updated_at: number; body: string }[] {
    this.live();
    return this.ctx.storage.sql
      .exec<{ author_id: string; updated_at: number; body: string }>("SELECT author_id, updated_at, body FROM records WHERE kind = 'presence' AND deleted = 0 ORDER BY updated_at DESC LIMIT 500")
      .toArray();
  }

  /** A team space: which of `keys` it still has of one author. */
  liveKeys(authorId: string, keys: string[]): string[] {
    this.live();
    return this.ctx.storage.sql
      .exec<{ key: string }>("SELECT key FROM records WHERE author_id = ?1 AND deleted = 0 AND key IN (SELECT value FROM json_each(?2))", authorId, JSON.stringify(keys))
      .toArray()
      .map((r) => r.key);
  }

  /** One page of what the account wrote itself (`own`), or of what the others did. */
  private page(n: Counters, accountId: string, since: number, limit: number, own: boolean, budget = ANSWER_BYTE_BUDGET, whole = true): Page {
    // Read row by row and stopped as soon as the page is full: loading `limit` bodies of 1 MiB
    // each would exceed both the Durable Object memory and the 32 MiB RPC return cap. The index is
    // named because the planner otherwise sorts the whole rest of the space first.
    const records = this.ctx.storage.sql.exec<StoredChange>(
      `SELECT author_id, key, kind, visibility, hash, body, seq, deleted, device_id, updated_at${own ? ", shared_from" : ""}
       FROM records INDEXED BY records_seq WHERE seq > ?1 AND author_id ${own ? "=" : "!="} ?2 ORDER BY seq`,
      since,
      accountId,
    );
    const changes: ChangeRecord[] = [];
    let bytes = 0;
    for (const row of records) {
      const size = jsonBytes(row.body);
      if (changes.length === limit || ((changes.length > 0 || !whole) && bytes + size > budget)) {
        return { changes, last_seq: changes.at(-1)?.seq ?? since, more: true };
      }
      changes.push({ ...row, deleted: Boolean(row.deleted) });
      bytes += size;
    }
    return { changes, last_seq: n.last_seq, more: false };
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

  private counters(): { n: Counters; retired: boolean } {
    this.ready();
    const meta = new Map(
      this.ctx.storage.sql.exec<{ k: string; v: string }>("SELECT k, v FROM meta").toArray().map((r) => [r.k, r.v]),
    );
    return { n: Object.fromEntries(COUNTERS.map((k) => [k, Number(meta.get(k))])) as Counters, retired: meta.has("retired") };
  }

  /** The counters of a space in use. @throws {@link RETIRED} for one that was wiped for good. */
  private live(): Counters {
    const { n, retired } = this.counters();
    if (retired) throw new Error(RETIRED);
    return n;
  }

  /** Runs one synchronous transaction over a space in use and stores the counters it changed. */
  private counted<T>(work: (n: Counters) => T): T {
    return this.ctx.storage.transactionSync(() => {
      const n = this.live();
      const before = { ...n };
      const result = work(n);
      for (const k of COUNTERS) {
        if (n[k] !== before[k]) this.ctx.storage.sql.exec("UPDATE meta SET v = ? WHERE k = ?", String(n[k]), k);
      }
      return result;
    });
  }
}
