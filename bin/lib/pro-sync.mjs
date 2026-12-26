/**
 * Mental Pro sync engine: journal hops and decision, attention, note and status files. Local logic
 * plus calls through `pro-client.mjs`; nothing here opens a socket itself.
 *
 * One run, always in this order:
 * 1. Pull. Each page is applied and then stored together with the cursor, so a run that breaks off
 *    continues where it stopped. Whatever cannot be applied yet waits in the ledger's inbox.
 * 2. End a finished re-read (below) and settle the inbox: deletes from other devices, and records
 *    the disk refused earlier.
 * 3. Compare the files with the ledger and push what changed.
 * 4. Pull again, only when the push showed that someone else wrote in between.
 * A run with nothing to do is one request and no file reads.
 *
 * A re-read (`info.reconcile`) starts the pull at zero. It happens on the first sync, after a restore,
 * when this device was away for longer than the server keeps deletes, and when the server's own
 * history went backwards. It is stored, so a re-read that breaks off is still one on the next run.
 */
import { reindexBundle } from "./index.mjs";
import { classifyText } from "./okf.mjs";
import { ProError } from "./pro-client.mjs";
import {
  STATUS_KEY,
  copyToConflicts,
  foldKey,
  folderId,
  hasEntry,
  isConceptKey,
  isGone,
  isHistory,
  isSyncConflictItem,
  kindForKey,
  listLocalConcepts,
  parentBlocked,
  pathProblem,
  pulledConceptProblem,
  raiseConflictItem,
  readConceptFile,
  removeConceptFile,
  sameFolder,
  safeConceptPath,
  sha256,
  walkConcepts,
  writeConceptFile,
} from "./pro-concepts.mjs";
import { MAX_HOP_BYTES, headingTime, hasJournal, hopVisibility, hopsToSend, insertHop, journalFiles } from "./pro-hops.mjs";
import { isSeq, malformedSeq, openLedger } from "./pro-ledger.mjs";
import { createOverlay } from "./pro-overlay.mjs";
import { loadEnvSecretValues, scanForUpload } from "./redact.mjs";
import { dropPeerIndex } from "./pro-team.mjs";
import { PRESENCE_KEY } from "./team-presence.mjs";
import { clearTeamIndex } from "./team-related.mjs";

const PUSH_BATCH = 500;
/** Aim for small requests: each one that arrives is progress that a broken connection cannot undo. */
const PUSH_BATCH_BYTES = 1024 * 1024;
const PUSH_BATCH_BYTES_FLOOR = 128 * 1024;
const MASS_DELETE_COUNT = 20;
const MASS_DELETE_FRACTION = 0.25;
/** A fraction of the project is only a mass delete once at least this many records go. */
const MASS_DELETE_FLOOR = 5;
/** Losing every record at once is held from this many on: it is more often a moved folder than a wish. */
const MASS_DELETE_ALL_FLOOR = 3;
const MAX_REJECTED_KEYS = 100;
const PULL_PAGE_LIMIT = 500;
const PULL_LIMIT_FLOOR = 50;
/** A hostile or broken server cannot keep one sync pulling forever. */
const MAX_PULL_PAGES = 1000;
const MAX_PULL_BYTES = 256 * 1024 * 1024;
const MAX_QUOTA_KEYS = 100;
const HOP_KEY = /^[0-9a-f]{64}$/;
/** Reason on a held record: a restore brought back a file the server had already deleted. */
export const RESTORED_DELETED = "restored_deleted";
/** Reasons that can end by themselves, so the record is kept and tried again on every sync. */
const LOCAL_REASONS = new Set(["collision", "blocked", "type", "unreadable", "overlay", "error"]);
const CONCEPT_KINDS = new Set(["decision", "attention", "note", "status"]);

/**
 * @typedef {{
 *   personal?: boolean,
 *   confirmDeletes?: boolean,
 *   acceptDeletes?: boolean,
 *   keepRestored?: boolean,
 * }} ConceptOptions
 * `personal` marks the non-git bundle, which has no search index. `confirmDeletes` lets held deletes
 * through. `acceptDeletes` and `keepRestored` settle restored files the server deleted (Appendix F4).
 *
 * @typedef {{
 *   pushed: number, pulled: number, deletedLocal: number, deletedRemote: number,
 *   conflicts: number, restored: number,
 * }} ConceptCounts
 * @typedef {{ key: string, kind: string, visibility: "team" | "private", base: string | null, hash: string, body?: string, deleted?: true, history?: boolean }} Change
 * @typedef {import("./pro-run.mjs").HeldHop} HeldHop
 * @typedef {import("./pro-run.mjs").HeldRecord} HeldRecord
 * @typedef {import("./pro-run.mjs").RejectedRecord} RejectedRecord
 */

/**
 * The server says the project belongs to a team (or no longer does), and this run was started with
 * the other idea. Nothing of the answer was applied; the caller looks the project up and starts over.
 */
export class OwnerChanged extends Error {}

/** @param {Change} c What goes over the wire. */
const wireChange = ({ history: _history, ...c }) => c;

/**
 * Splits changes into requests. Sizes are counted as JSON, because that is what the server limits:
 * a body full of quotes or line breaks is up to twice its own size on the wire.
 * @param {Change[]} changes @param {() => number} maxBytes
 */
function* pushBatches(changes, maxBytes) {
  /** @type {Change[]} */
  let batch = [];
  let bytes = 0;
  for (const c of changes) {
    const size = Buffer.byteLength(JSON.stringify(wireChange(c))) + 1;
    if (batch.length > 0 && (batch.length >= PUSH_BATCH || bytes + size > maxBytes())) {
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
 * than 25% of the live concept records, or all of them when there are at least 3. Hops never count.
 * Applies to pushed and pulled deletes.
 * @param {number} deletes @param {number} liveConcepts
 */
export function deletesNeedConfirmation(deletes, liveConcepts) {
  return (
    deletes > MASS_DELETE_COUNT ||
    (deletes >= MASS_DELETE_FLOOR && deletes > liveConcepts * MASS_DELETE_FRACTION) ||
    (deletes >= MASS_DELETE_ALL_FLOOR && deletes >= liveConcepts)
  );
}

/** Terminal-safe version of a key that came from the server. */
// eslint-disable-next-line no-control-regex
const printable = (key) => String(key).replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 512);

const isTimeout = (err) => err instanceof ProError && err.code === "network" && err.timedOut;

/**
 * Pulls and applies the server's changes, then pushes unsent local hops and changed concept files.
 * The caller holds the project's sync lock.
 * @param {{
 *   home: string, env: NodeJS.ProcessEnv, localId: string, root: string, gitRoot: string | null,
 *   serverProjectId: string, client: ReturnType<import("./pro-client.mjs").createProClient>, pageLimit?: number,
 *   concepts?: ConceptOptions | null,
 *   restoredAt?: string | null,
 *   team?: { projectDir: string, linkedAt?: string | null, relink?: () => string | null } | null,
 *   full?: boolean,
 *   lock?: import("./pro-run.mjs").SyncLock | null,
 * }} opts
 * `pageLimit` is the first `changes` page size (default 500); tests lower it.
 * `team` marks a team project: records go out as `team` unless something keeps them private, and
 * records that other members wrote are written to the PeerOverlay under `team.projectDir` instead of
 * the bundle. Without it every record goes out `private`. `relink` moves the stored link time to now.
 * `concepts` turns on decision, attention, note and status sync; without it only hops sync.
 * `full` reads every file instead of trusting the stamps of unchanged ones.
 * @returns {Promise<{ pushed: number, pulled: number, rejected: number, rejectedRecords: RejectedRecord[], held: HeldHop[], heldRecords: HeldRecord[], deletesHeld: number, pullDeletesHeld: number, reconcile: boolean, records: ConceptCounts, lastSeq: number, quotaExceeded: { count: number, keys: string[] }, partial: "stalled" | "limit" | null, paused: { reason: string, graceUntil: number | null, count: number } | null, keptPrivate: number, accountId: string | null, deviceId: string | null, linkedAt: string | null, storedVisibility: (key: string) => "team" | "private" | null, peers: { written: number, removed: number, presence: number, authors: string[] } }>}
 * `pushed` and `pulled` count hops and concept files together. `quotaExceeded.count` is every
 * record the server refused with `quota_exceeded`; `keys` lists the first 100.
 * `partial` says why the pull stopped before the server had nothing more.
 * `reconcile` says this run re-read the project, or still holds restored files the server deleted.
 * `keptPrivate` counts edited records that stay private because they are older than the team link.
 * @throws {import("./pro-client.mjs").ProError}
 * @throws {OwnerChanged}
 */
export async function syncHops({ home, env, localId, root, gitRoot, serverProjectId, client, pageLimit = PULL_PAGE_LIMIT, concepts = null, team = null, restoredAt = null, full = false, lock = null }) {
  const ledger = openLedger(home, localId, serverProjectId, env, lock);
  const overlay = team ? createOverlay(team.projectDir) : null;
  try {
    let envValues = null;
    const scan = (text) => scanForUpload(text, { envValues: (envValues ??= loadEnvSecretValues(gitRoot)) });
    const conceptsOn = Boolean(concepts) && ledger.persistent;
    let linkedAt = team?.linkedAt ?? null;
    const acceptDeletes = concepts?.acceptDeletes === true;
    const keepRestored = concepts?.keepRestored === true && !acceptDeletes;
    /** @type {ConceptCounts} */
    const records = { pushed: 0, pulled: 0, deletedLocal: 0, deletedRemote: 0, conflicts: 0, restored: 0 };
    /** @type {HeldHop[]} */
    const held = [];
    /** @type {HeldRecord[]} */
    const heldRecords = [];
    let pushed = 0;
    let pulledHops = 0;
    let deletesHeld = 0;
    let pullDeletesHeld = 0;
    let keptPrivate = 0;
    /** Hops this run decided to keep private, sent or not. */
    const keptHops = new Set();
    let touchedLocal = false;
    let rejected = 0;
    /** @type {RejectedRecord[]} */
    const rejectedRecords = [];
    /** Counts a refused record and names it (first 100), so the user can see what was left out. */
    const reject = (key, reason) => {
      rejected += 1;
      if (rejectedRecords.length < MAX_REJECTED_KEYS) rejectedRecords.push({ key: printable(key), reason });
    };

    // ------------------------------------------------------------------ who the server says we are

    /** @type {string | null} */
    let accountId = null;
    /** @type {string | null} */
    let deviceId = null;
    /**
     * Learns the account from an answer, or asks once when the server does not say. A ledger
     * written for another account (or by a CLI that did not note the account) describes another set
     * of records, so it is dropped. With it goes the memory of what was private only because it was
     * old, so the team link starts again now: nothing written before is shared by itself.
     * @returns {Promise<boolean>} False when the ledger was dropped: the answer in hand was for an old cursor.
     */
    const meet = async (res) => {
      if (typeof res?.owner_type === "string" && (res.owner_type === "team") !== (team !== null)) throw new OwnerChanged();
      if (accountId !== null) return true;
      if (typeof res?.account_id === "string") {
        accountId = res.account_id;
        deviceId = typeof res.device_id === "string" ? res.device_id : null;
      } else if (conceptsOn || team) {
        const me = await client.me();
        accountId = String(me?.account?.id ?? "");
        deviceId = typeof me?.device?.id === "string" ? me.device.id : null;
      } else return true;
      const known = ledger.info("account");
      if (known !== accountId && (known !== null || ledger.lastSeq() > 0 || ledger.all().size > 0)) {
        if (team) linkedAt = team.relink?.() ?? new Date().toISOString();
        ledger.reset();
        ledger.setInfo("account", accountId);
        ledger.setInfo("root", folder);
        startReread("first");
        return false;
      }
      ledger.setInfo("account", accountId);
      return true;
    };
    const isMine = (c) => typeof c.author_id === "string" && accountId !== "" && c.author_id === accountId;
    /** In an account project a stranger's record can only be a mistake. Older servers name no account. */
    const isStranger = (c) => accountId !== null && typeof c.author_id === "string" && !isMine(c);

    // ------------------------------------------------------------------ re-reads

    /** @param {string} why `first`, `restore <time>`, `away` or `reset`. */
    const startReread = (why) => {
      ledger.clearSeen();
      // Everything the server still has is about to be delivered again. What it no longer has must
      // not come back from here, neither to the bundle nor to a teammate's folder.
      ledger.inboxClear();
      ledger.setInfo("reconcile", why);
      ledger.setInfo("purged", null);
      ledger.setLastSeq(0);
      if (!overlay) return;
      // Noted before it happens: when the folder refuses or the run ends here, a later run does it.
      ledger.setInfo("overlay", "stale");
      ledger.flush();
      if (overlay.clear()) ledger.setInfo("overlay", null);
    };
    /** The unfinished re-read. After a restore or a lost cache, a file can be older than a delete. */
    const reread = () => ledger.info("reconcile");
    const fromBackup = () => reread() === "first" || Boolean(reread()?.startsWith("restore "));
    /** The folder this run works on. Rows that describe another folder say nothing about this one. */
    const folder = conceptsOn ? folderId(root) : null;
    const isLost = () => {
      const known = ledger.info("root");
      if (folder !== null && (known === null || sameFolder(known, folder))) return false;
      const stored = [...ledger.all()].filter(([key, r]) => r.baseHash !== "-" && (isConceptKey(key) || HOP_KEY.test(key))).map(([key]) => key);
      if (folder === null) return stored.length > 0;
      const walked = walkConcepts(root);
      const journal = hasJournal(root);
      return stored.some((key) => (isConceptKey(key) ? isGone(walked, root, key) : !journal));
    };
    if (conceptsOn) {
      const done = ledger.completedAt();
      // A cache written before `restored` existed only knows that its last sync finished after the restore.
      const seenRestore = ledger.info("restored") ?? (done !== null && restoredAt !== null && Date.parse(restoredAt) <= Date.parse(done) ? restoredAt : null);
      if (restoredAt !== null && restoredAt !== seenRestore) {
        // A folder that was lost in between is empty again, so what this re-read already wrote is too.
        if (reread() !== `restore ${restoredAt}` || isLost()) startReread(`restore ${restoredAt}`);
      } else if (!reread()?.startsWith("restore ") && isLost()) {
        // The folder was moved, unmounted or made again. Its files are not deleted records: this is a
        // new, empty device that gets them back from the server.
        const account = ledger.info("account") ?? "unknown";
        const restored = ledger.info("restored");
        ledger.reset();
        ledger.setInfo("account", account);
        ledger.setInfo("restored", restored);
        startReread("first");
      } else if (done === null && reread() === null) startReread("first");
      ledger.setInfo("root", folder);
    }
    if (overlay && ledger.info("overlay") !== null && overlay.clear()) startReread(reread() ?? "away");

    /**
     * Settles a restored file that meets a server tombstone. `--accept-deletes` moves it to
     * conflicts/deleted/, `--keep-restored` lets it be re-created, otherwise it is held.
     */
    const settleRestored = (key, seq, vis) => {
      if (acceptDeletes) {
        removeConceptFile(root, key);
        ledger.set(key, "-", seq, vis);
        ledger.unhold(key);
        records.deletedLocal += 1;
        touchedLocal = true;
      } else if (keepRestored) {
        ledger.set(key, "-", seq, vis);
        ledger.unhold(key);
      } else ledger.hold(key, seq, vis);
    };
    if (conceptsOn) {
      for (const h of ledger.heldAll()) {
        const abs = safeConceptPath(root, h.key);
        const cur = abs && hasEntry(root, h.key) ? readConceptFile(abs) : { text: null };
        if (cur.text === null && !cur.invalid) {
          ledger.set(h.key, "-", h.seq, h.visibility);
          ledger.unhold(h.key);
        } else settleRestored(h.key, h.seq, h.visibility);
      }
    }
    let reconciled = conceptsOn && (reread()?.startsWith("restore ") || ledger.heldAll().length > 0);

    // ------------------------------------------------------------------ pull

    /** Existing record files by case- and Unicode-folded key, built when a pull first writes one. */
    let folds = null;
    const collisionsOf = (key) => {
      if (!folds) {
        folds = new Map();
        for (const k of walkConcepts(root).keys) folds.set(foldKey(k), (folds.get(foldKey(k)) ?? new Set()).add(k));
      }
      return [...(folds.get(foldKey(key)) ?? [])].filter((k) => k !== key);
    };
    const nowThere = (key) => {
      collisionsOf(key);
      folds.set(foldKey(key), (folds.get(foldKey(key)) ?? new Set()).add(key));
    };
    const nowGone = (key) => folds?.get(foldKey(key))?.delete(key);

    const write = (key, text) => {
      writeConceptFile(root, key, text);
      nowThere(key);
      touchedLocal = true;
    };
    /** Records in the ledger that this device and the server hold the same version. */
    const agree = (key, server, text) => {
      const facts = team ? classifyText(key, text) : null;
      const old = facts !== null && isHistory(facts, linkedAt, ledger.get(key));
      // Older servers do not say how a record in a conflict is stored.
      const vis = server.visibility === "team" || (server.visibility === undefined && facts?.own === "team" && !old) ? "team" : "private";
      ledger.set(key, server.hash, server.seq, vis, vis === "team" ? false : facts === null ? null : old || facts.own === "team");
    };

    /** Settles a record the server holds differently from this device. Neither side is lost. */
    const settleConflict = (key, server) => {
      const abs = /** @type {string} */ (safeConceptPath(root, key));
      const cur = readConceptFile(abs);
      if (cur.text !== server.body) {
        const exists = cur.text !== null || Boolean(cur.invalid);
        // Status is a disposable snapshot and sync notices are regenerable; a clash on either is
        // settled by taking the server's version, which loses nothing worth keeping.
        const silent = key === STATUS_KEY || isSyncConflictItem(key, server.body) || (cur.text !== null && isSyncConflictItem(key, cur.text));
        const copy = exists && !silent ? copyToConflicts(root, key, abs) : null;
        write(key, server.body);
        records.pulled += 1;
        if (copy) {
          records.conflicts += 1;
          raiseConflictItem(root, key, copy);
        }
      }
      agree(key, server, server.body);
    };

    /**
     * Applies a delete from another device to an unchanged file, or finds that there is nothing to
     * delete. @returns {boolean} False when the file is there and unchanged: it waits for the guard.
     */
    const settleDelete = (c) => {
      const vis = c.visibility === "team" ? "team" : "private";
      const cur = hasEntry(root, c.key) ? readConceptFile(/** @type {string} */ (safeConceptPath(root, c.key))) : { text: null };
      const exists = cur.text !== null || Boolean(cur.invalid);
      const base = ledger.get(c.key)?.baseHash ?? null;
      if (exists && cur.text !== null && sha256(cur.text) === base) return false;
      // A restored file the server deleted is never re-created on its own (Appendix F4). Any other
      // changed file stays: the ledger now says "deleted", so the next push creates it again.
      if (exists && fromBackup()) settleRestored(c.key, c.seq, vis);
      else ledger.set(c.key, "-", c.seq, vis);
      return true;
    };
    const applyDelete = (c) => {
      removeConceptFile(root, c.key);
      ledger.set(c.key, "-", c.seq, c.visibility === "team" ? "team" : "private");
      ledger.inboxDrop("", c.key);
      nowGone(c.key);
      records.deletedLocal += 1;
      touchedLocal = true;
    };

    /**
     * Applies one of this account's own records to the bundle (Appendix B, "Applying a pulled change").
     * @returns {string | null} Why it was refused, or `"wait"` for a delete that waits for the whole pull.
     */
    const applyConcept = (c) => {
      const problem = c.deleted === true ? (c.hash !== "-" || kindForKey(c.key) !== c.kind ? "invalid" : null) : pulledConceptProblem(c);
      if (problem) return problem;
      const place = pathProblem(root, c.key);
      if (place) return place;
      if (c.deleted === true) return settleDelete(c) ? null : "wait";
      if (collisionsOf(c.key).length > 0) return "collision";
      if (parentBlocked(root, c.key)) return "blocked";
      const abs = /** @type {string} */ (safeConceptPath(root, c.key));
      const cur = readConceptFile(abs);
      if (cur.invalid === "type" || cur.invalid === "unreadable") return cur.invalid;
      ledger.unhold(c.key);
      const row = ledger.get(c.key);
      const base = row && row.baseHash !== "-" ? row.baseHash : null;
      const exists = cur.text !== null || Boolean(cur.invalid);
      const curHash = cur.text !== null ? sha256(cur.text) : null;
      // Unchanged on the server since this device saw it. A file that is missing here was deleted by
      // the person and that delete is still to be sent, except after a restore, which removes files too.
      if (base === c.hash && (exists || !reread()?.startsWith("restore "))) agree(c.key, c, c.body);
      else if (curHash === c.hash) agree(c.key, c, c.body);
      else if (!exists || (base !== null && curHash === base)) {
        if (!exists && base !== null && base !== c.hash) records.restored += 1;
        write(c.key, c.body);
        agree(c.key, c, c.body);
        records.pulled += 1;
      } else settleConflict(c.key, c);
      return null;
    };

    const applyHop = (c) => {
      if (c.deleted === true || typeof c.body !== "string") return null;
      if (c.key !== c.hash || sha256(c.body) !== c.hash || Buffer.byteLength(c.body) > MAX_HOP_BYTES) return "invalid";
      const r = insertHop(root, c.body);
      if (r.invalid) return "invalid";
      if (r.added) {
        pulledHops += 1;
        touchedLocal = true;
      }
      const was = ledger.get(c.key);
      if (c.visibility === "team") ledger.set(c.key, c.hash, c.seq, "team");
      else ledger.set(c.key, c.hash, c.seq, "private", was?.visibility === "private" ? was.history : r.asks !== "team");
      return null;
    };

    /**
     * Applies one record, new or from the inbox. One record that cannot be applied is named and never
     * stops the others: letting it throw would leave the cursor behind it for good.
     * @param {any} c @param {{ settling?: boolean, mine?: boolean }} [opts] `settling`: the deletes of this pull
     * were applied already. Before that a name clash only waits: a rename that changes case is a
     * delete and a create of what one disk may hold as a single file.
     */
    const apply = (c, { settling = false, mine = overlay ? isMine(c) : !isStranger(c) } = {}) => {
      const author = mine ? "" : String(c.author_id);
      ledger.inboxDrop(author, c.key);
      if (mine && reread()) ledger.markSeen(c.key);
      let reason = null;
      try {
        if (!mine) reason = overlay ? overlay.apply(c) : null;
        else if (c.kind === "hop") reason = applyHop(c);
        else if (c.key === PRESENCE_KEY) ledger.set(c.key, c.deleted === true ? "-" : String(c.hash), c.seq, "team");
        else if (conceptsOn && CONCEPT_KINDS.has(c.kind) && (accountId === null || isMine(c))) reason = applyConcept(c);
      } catch (err) {
        // A broken cache is not this record's fault: stop, so the cursor stays put.
        if (err instanceof ProError) throw err;
        reason = "error";
      }
      if (reason === null) return;
      if (reason === "collision" && mine && !settling) reason = "wait";
      if (reason === "wait") ledger.inboxPut(author, c, reason);
      else {
        reject(c.key, reason);
        if (LOCAL_REASONS.has(reason)) ledger.inboxPut(author, c, reason);
      }
    };

    /** @returns {Promise<any>} One page, asked for again with a smaller limit when it was too much. */
    let limit = Math.max(1, pageLimit);
    const fetchPage = async (since) => {
      for (;;) {
        try {
          return await client.changes(serverProjectId, since, limit);
        } catch (err) {
          const tooMuch = err instanceof ProError && (err.status === 500 || err.code === "response_too_large" || isTimeout(err));
          if (!tooMuch || limit <= PULL_LIMIT_FLOOR) throw err;
          // A timeout costs many seconds, so the next try is the last one.
          limit = isTimeout(err) ? PULL_LIMIT_FLOOR : Math.max(PULL_LIMIT_FLOOR, Math.floor(limit / 4));
        }
      }
    };

    /** One pull from the stored cursor to the end. @returns {Promise<"stalled" | "limit" | null>} */
    const runPull = async () => {
      let pages = 0;
      let bytes = 0;
      for (;;) {
        if (pages >= MAX_PULL_PAGES || bytes >= MAX_PULL_BYTES) return "limit";
        pages += 1;
        const since = ledger.lastSeq();
        const res = await fetchPage(since);
        lock?.check();
        const changes = Array.isArray(res.changes) ? res.changes : [];
        // Checked before anything is applied, so one bad page changes neither the cursor nor the ledger.
        if (!isSeq(res.last_seq)) throw malformedSeq("last_seq");
        for (const c of changes) if (!isSeq(c?.seq)) throw malformedSeq("change seq");
        if (!(await meet(res))) continue;
        if (conceptsOn && since === 0 && isSeq(res.purged_seq)) ledger.setInfo("purged", String(res.purged_seq));
        if (conceptsOn && since > 0) {
          // The server has forgotten deletes this device never heard of. Only a full read shows them,
          // and a full read that already began after that purge is the one that shows them.
          if (isSeq(res.purged_seq) && since < res.purged_seq && (!reread() || res.purged_seq > Number(ledger.info("purged") ?? 0))) {
            startReread(reread() ?? "away");
            continue;
          }
          if (!res.more && changes.length === 0 && res.last_seq < since) {
            startReread("reset");
            continue;
          }
        }
        for (const c of changes) {
          if (typeof c.key !== "string") {
            reject("", "key");
            continue;
          }
          if (typeof c.body === "string") bytes += Buffer.byteLength(c.body);
          apply(c);
        }
        const at = changes.reduce((max, c) => Math.max(max, c.seq), since);
        ledger.setLastSeq(res.more ? at : Math.max(at, res.last_seq));
        ledger.checkpoint();
        if (!res.more) return null;
        if (at <= since) return "stalled";
      }
    };

    /** Live concept records, as both sides last agreed. */
    const liveConcepts = () => [...ledger.all()].filter(([key, r]) => r.baseHash !== "-" && isConceptKey(key)).length;
    /** Before this run added anything: new records must not make a mass delete look small. */
    const liveAtStart = Math.min(liveConcepts(), Number(ledger.info("guard") ?? Infinity));
    /** Deletes that are held stay held on the next run, also when the project grew meanwhile. */
    const mustConfirm = (deletes) => {
      if (concepts?.confirmDeletes || !deletesNeedConfirmation(deletes, liveAtStart)) return false;
      ledger.setInfo("guard", String(liveAtStart));
      return true;
    };

    /** Applies what waited for the whole pull: first deletes, then records that had no room before. */
    const settleInbox = (before) => {
      const deletes = [];
      const writes = [];
      for (const item of ledger.inboxAll()) {
        // Records refused in this same run were just tried.
        if (item.reason !== "wait") {
          if (before.has(item)) writes.push(item);
        } else if (item.change.deleted !== true) writes.push(item);
        else if (settleDelete(item.change)) ledger.inboxDrop("", item.key);
        else deletes.push(item.change);
      }
      pullDeletesHeld = mustConfirm(deletes.length) ? deletes.length : 0;
      for (const c of pullDeletesHeld > 0 ? [] : deletes) {
        try {
          applyDelete(c);
        } catch (err) {
          if (err instanceof ProError) throw err;
          reject(c.key, "error");
        }
      }
      for (const item of writes) if (pullDeletesHeld === 0 || item.reason !== "wait") apply(item.change, { settling: true, mine: item.author === "" });
    };

    /**
     * Ends a re-read that saw everything. Rows the server did not mention are records it no longer
     * has; what that means depends on why the project was read again.
     */
    const finishReread = () => {
      const why = reread();
      if (!why) return;
      const met = ledger.seen();
      const walked = walkConcepts(root);
      for (const [key, row] of ledger.all()) {
        if (met.has(key) || ledger.inboxHas("", key) || ledger.isHeld(key)) continue;
        const abs = isConceptKey(key) ? safeConceptPath(root, key) : null;
        if (!abs) {
          // A hop: sent again. Presence and unknown kinds: nothing depends on the row.
          ledger.drop(key);
          continue;
        }
        const cur = hasEntry(root, key) ? readConceptFile(abs) : { text: null };
        const unchanged = cur.text !== null && sha256(cur.text) === row.baseHash;
        if (cur.text === null && isGone(walked, root, key)) ledger.drop(key);
        else if (why.startsWith("restore ") && cur.text !== null) settleRestored(key, row.seq, row.visibility);
        else if (why === "away" && unchanged) ledger.inboxPut("", { key, kind: kindForKey(key), visibility: row.visibility, hash: "-", body: null, deleted: true, seq: row.seq }, "wait");
        else if (cur.text !== null) ledger.drop(key);
      }
      if (why.startsWith("restore ")) ledger.setInfo("restored", why.slice("restore ".length));
      ledger.setInfo("reconcile", null);
      ledger.clearSeen();
      ledger.markCompleted(new Date().toISOString());
    };

    // ------------------------------------------------------------------ push

    /** Whether a hop's record must be sent. */
    const hopNeedsPush = (hop, asks) => {
      const row = ledger.get(hop.key);
      if (!row) return true;
      if (team === null) return false;
      // Only what the file says outright changes a hop that is already stored: another device of
      // this person may have joined the team at another time and classify the same hop differently.
      // Two devices can say opposite things, so private always wins and team is asked for once.
      if (row.visibility === "team") return asks === "private";
      if (asks === "team") return row.history !== false;
      if (row.history === false) ledger.set(hop.key, row.baseHash, row.seq, "private");
      return false;
    };

    /** @returns {Change[]} Everything that must be sent. Deletes come first, so a full space cannot starve them. */
    const collectChanges = () => {
      if (folder !== null && !sameFolder(folder, folderId(root))) {
        throw new ProError("local_error", "The project folder was moved or replaced during the sync. Nothing was deleted; the next sync reads the project again.");
      }
      /** @type {Change[]} */
      const out = [];
      const cache = full ? { fileFacts: () => null, lastFacts: ledger.lastFacts, setFileFacts: ledger.setFileFacts } : ledger;
      const { hops, bad } = hopsToSend(root, cache, hopNeedsPush);
      for (const hop of hops) {
        const edited = hop.asks !== "team" && hop.replaces.some((key) => ledger.get(key)?.visibility === "private");
        const visibility = !team || edited ? "private" : hopVisibility(hop, hop.asks, linkedAt);
        if (visibility === "private") keptHops.add(hop.key);
        const found = scan(hop.text);
        // The title can carry the secret, so a held hop is named by date and time only.
        if (found.hit) held.push({ date: hop.date, time: headingTime(hop.heading), kinds: found.kinds });
        else out.push({ key: hop.key, kind: "hop", visibility, base: ledger.get(hop.key)?.baseHash ?? null, hash: hop.key, body: hop.wire });
      }
      held.push(...bad);
      if (!conceptsOn) return out;

      const local = listLocalConcepts(root, cache);
      const skip = new Set(ledger.heldAll().map((h) => h.key));
      for (const f of local.files) {
        const row = ledger.get(f.key);
        if ((row && row.baseHash === f.hash) || skip.has(f.key) || ledger.inboxHas("", f.key)) continue;
        const got = readConceptFile(/** @type {string} */ (safeConceptPath(root, f.key)));
        // Edited since it was listed: the next sync takes the whole edit.
        if (got.text === null || sha256(got.text) !== f.hash) continue;
        // The key is sent too, so it is scanned with the body.
        const found = scan(`${f.key}\n${got.text}`);
        if (found.hit) {
          heldRecords.push({ path: f.key, kinds: found.kinds });
          continue;
        }
        const history = team !== null && isHistory(f, linkedAt, row);
        if (history && f.own === "team" && row && row.baseHash !== "-") keptPrivate += 1;
        out.push({
          key: f.key, kind: f.kind, visibility: !team || history ? "private" : f.own, base: row ? row.baseHash : null, hash: f.hash, body: got.text,
          // An account project keeps everything private; if it moves to a team later, that is history.
          history: team ? history : true,
        });
      }
      for (const u of local.unsendable) heldRecords.push({ path: u.key, kinds: [u.reason] });
      /** @type {Change[]} */
      const deletes = [];
      for (const [key, row] of ledger.all()) {
        if (row.baseHash === "-" || !isConceptKey(key) || skip.has(key) || ledger.inboxHas("", key) || !isGone(local.walked, root, key)) continue;
        deletes.push({ key, kind: /** @type {string} */ (kindForKey(key)), visibility: row.visibility, base: row.baseHash, hash: "-", deleted: true });
      }
      if (mustConfirm(deletes.length)) deletesHeld = deletes.length;
      else out.unshift(...deletes);
      if (local.walked.complete) {
        const days = new Set(journalFiles(root));
        ledger.pruneFiles((path) => (path.startsWith("journal/") ? days.has(path.slice("journal/".length)) : local.walked.keys.has(path)));
      }
      return out;
    };

    /** Settles a push the server refused because it holds something else. @returns {Change | null} The change to send again. */
    const resolveConflict = (change, server) => {
      if (!server.hash) {
        // The server has no such record: its tombstone was purged, or it never had one.
        ledger.drop(change.key);
        return change.deleted || change.base === null ? null : { ...change, base: null };
      }
      if (change.kind === "hop") {
        // A hop key is its own content hash, so the server already holds this hop.
        ledger.set(change.key, server.hash, server.seq, server.visibility === "team" ? "team" : "private", server.visibility !== "team" && change.visibility === "team" ? false : null);
        return null;
      }
      if (server.deleted === true) {
        ledger.set(change.key, "-", server.seq, change.visibility);
        return change.deleted ? null : { ...change, base: "-" };
      }
      // Too many conflicts for one answer: the body comes with the pull that follows.
      if (typeof server.body !== "string") return null;
      // The same as when it had come with a pull. An edit elsewhere wins over a delete here.
      const { hash, seq, visibility, body } = server;
      apply({ key: change.key, kind: change.kind, author_id: accountId, hash, seq, visibility, body }, { settling: true, mine: true });
      return null;
    };

    const quotaExceeded = { count: 0, keys: /** @type {string[]} */ ([]) };
    /** Set when the server answers 402 `pro_lapsed` (grace period): pushes stop, pulls still work. */
    let paused = null;
    /** Sequence numbers this run's own push created. */
    const ownSeqs = new Set();
    let conflicted = false;
    let maxBytes = PUSH_BATCH_BYTES;

    const takeResult = (change, r) => {
      if (r.status === "ok") {
        if (!isSeq(r.seq)) throw malformedSeq("push result");
        ownSeqs.add(r.seq);
        ledger.set(change.key, change.hash, r.seq, change.visibility, change.kind === "hop" || change.deleted ? null : change.history);
        if (change.deleted) records.deletedRemote += 1;
        else {
          pushed += 1;
          if (change.kind !== "hop") records.pushed += 1;
        }
        return null;
      }
      if (r.status === "conflict" && r.server) {
        if (r.server.hash && !isSeq(r.server.seq)) throw malformedSeq("push conflict");
        conflicted = true;
        return resolveConflict(change, r.server);
      }
      if (r.status === "rejected" && r.code === "quota_exceeded") {
        rejected += 1;
        quotaExceeded.count += 1;
        if (quotaExceeded.keys.length < MAX_QUOTA_KEYS) quotaExceeded.keys.push(change.key);
      } else reject(change.key, typeof r.code === "string" ? r.code : "rejected");
      return null;
    };

    /** @param {Change[]} batch @returns {Promise<Change[]>} Changes to send again. */
    const sendBatch = async (batch) => {
      let res;
      try {
        res = await client.push(serverProjectId, batch.map(wireChange));
      } catch (err) {
        if (err instanceof ProError && err.code === "pro_lapsed") {
          paused = { reason: "pro_lapsed", graceUntil: err.graceUntil, count: 0 };
          return [];
        }
        // Too slow for this much at once. A batch that did arrive is answered as unchanged next time.
        if (!isTimeout(err) || maxBytes <= PUSH_BATCH_BYTES_FLOOR || batch.length === 1) throw err;
        maxBytes = Math.max(PUSH_BATCH_BYTES_FLOOR, Math.floor(maxBytes / 4));
        return send(batch);
      }
      lock?.check();
      const sent = new Map(batch.map((c) => [c.key, c]));
      const again = [];
      for (const r of Array.isArray(res.results) ? res.results : []) {
        const change = typeof r?.key === "string" ? sent.get(r.key) : undefined;
        if (!change) continue;
        sent.delete(r.key);
        const retry = takeResult(change, r);
        if (retry) again.push(retry);
      }
      ledger.flush();
      await meet(res);
      return again;
    };

    /** @param {Change[]} changes @returns {Promise<Change[]>} */
    const send = async (changes) => {
      const again = [];
      for (const whole of pushBatches(changes, () => maxBytes)) {
        if (paused) break;
        // Once the space is full, only deletes still go out: they free room and are never refused.
        const batch = quotaExceeded.count > 0 ? whole.filter((c) => c.deleted) : whole;
        if (batch.length > 0) again.push(...(await sendBatch(batch)));
      }
      return again;
    };

    /**
     * Moves the cursor over this run's own records when nobody else wrote in between, so they are
     * not downloaded again. @returns {boolean} False when a second pull is needed.
     */
    const skipOwnEcho = () => {
      const from = ledger.lastSeq();
      const fresh = [...ownSeqs].filter((s) => s > from).sort((a, b) => a - b);
      if (conflicted || fresh.some((s, i) => s !== from + 1 + i)) return false;
      if (fresh.length > 0) ledger.setLastSeq(fresh[fresh.length - 1]);
      return true;
    };

    // ------------------------------------------------------------------ the run

    const earlier = new Set(ledger.inboxAll());
    let partial = await runPull();
    if (reread() === "first" && conceptsOn && walkConcepts(root).keys.size > 0) reconciled = true;
    // Until a re-read has seen everything, a file here may be one that was deleted elsewhere.
    if (partial === null || !reread()) {
      if (conceptsOn && partial === null) {
        finishReread();
        settleInbox(earlier);
      }
      const changes = collectChanges();
      if (changes.length > 0) {
        lock?.check();
        const again = await send(changes);
        if (again.length > 0 && !paused) await send(again);
        if (paused) paused.count = changes.length;
        if (partial === null && !skipOwnEcho()) {
          partial = await runPull();
          if (conceptsOn && partial === null) {
            finishReread();
            settleInbox(new Set());
          }
        }
      }
    }
    if (partial === null && deletesHeld + pullDeletesHeld === 0) ledger.setInfo("guard", null);
    if (conceptsOn && folder === null) ledger.setInfo("root", folderId(root));
    ledger.flush();
    for (const h of ledger.heldAll()) heldRecords.push({ path: h.key, kinds: [RESTORED_DELETED] });
    if (touchedLocal && !concepts?.personal) reindexBundle({ root, id: localId, home, env });
    return {
      pushed, pulled: pulledHops + records.pulled, rejected, rejectedRecords, held, heldRecords, deletesHeld, pullDeletesHeld,
      reconcile: Boolean(reconciled) || ledger.heldAll().length > 0, records, lastSeq: ledger.lastSeq(), quotaExceeded, partial, paused, keptPrivate, accountId, deviceId, linkedAt,
      // After a run that did not see everything, a hop without a row may be one that is private elsewhere.
      storedVisibility: (key) => ledger.get(key)?.visibility ?? (keptHops.has(key) || partial !== null || reread() ? "private" : null),
      peers: overlay ? { ...overlay.counts, authors: [...overlay.counts.authors] } : { written: 0, removed: 0, presence: 0, authors: [] },
    };
  } finally {
    ledger.close();
    // What a teammate took back must not stay readable in the search index either.
    if (overlay && (overlay.counts.cleared || overlay.counts.removed > 0)) {
      clearTeamIndex(home, localId, env);
      dropPeerIndex(team.projectDir);
    }
  }
}
