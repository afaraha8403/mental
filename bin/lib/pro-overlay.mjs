/**
 * Writes teammates' records into the PeerOverlay (see `pro-team.mjs`). It never touches the bundle or
 * the ledger: the overlay is a read-only cache that is never pushed, so it can be rebuilt any time.
 */
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { foldKey, isAbsent, kindForKey, parentBlocked, pathProblem, pulledConceptProblem, readConceptFile, safeConceptPath, sha256, visibilityOf, writeConceptFile } from "./pro-concepts.mjs";
import { MAX_HOP_BYTES, insertHop, removeHop } from "./pro-hops.mjs";
import { clearPeers, ensurePeerDir, isSafeId, listPeerKeys, removePeerFile, safeMkdirs } from "./pro-team.mjs";
import { parsePresenceKey, validatePresence } from "./team-presence.mjs";

/**
 * @param {string} projectDir `<cache>/pro/<projectId>`
 * @returns {{ counts: { written: number, removed: number, presence: number, cleared: boolean, authors: Set<string> }, apply: (c: any) => string | null, clear: () => boolean }}
 * `apply` stores one pulled record of another member and returns why it was refused, or null.
 * `clear` empties the overlay before a re-read fills it again; false when something could not be removed.
 */
export function createOverlay(projectDir) {
  const counts = { written: 0, removed: 0, presence: 0, cleared: false, authors: /** @type {Set<string>} */ (new Set()) };
  /** What each peer folder already holds, by folded key; built on first use. */
  const folds = new Map();
  const foldsOf = (dir, author) => {
    let known = folds.get(author);
    if (!known) folds.set(author, (known = new Map(listPeerKeys(dir).map((k) => [foldKey(k), k]))));
    return known;
  };

  const applyHop = (dir, c) => {
    if (c.deleted === true) {
      // A retraction can name a hop this device never held: that is a no-op, and never a mass delete.
      if (c.hash !== "-") return "invalid";
      if (removeHop(dir, c.key)) counts.removed += 1;
      return null;
    }
    if (typeof c.body !== "string") return null;
    if (c.key !== c.hash || sha256(c.body) !== c.hash || Buffer.byteLength(c.body) > MAX_HOP_BYTES) return "invalid";
    try {
      safeMkdirs(dir, ["journal"]);
    } catch {
      return "overlay";
    }
    const r = insertHop(dir, c.body);
    if (r.added) counts.written += 1;
    return r.invalid ? "invalid" : null;
  };

  /** The validated body plus the server's own timestamp and hash: the author's `updatedAt` is only a claim. */
  const applyPresence = (dir, c) => {
    // One file per device (`presence/<deviceId>.json`); the legacy account-wide key keeps `presence.json`.
    const pk = parsePresenceKey(c.key);
    if (!pk) return "key";
    const file = pk.deviceId ? join(dir, "presence", `${pk.deviceId}.json`) : join(dir, "presence.json");
    if (c.deleted === true) {
      try {
        unlinkSync(file);
        counts.presence += 1;
      } catch (err) {
        if (!isAbsent(err)) return "overlay";
      }
      return null;
    }
    if (typeof c.body !== "string" || sha256(c.body) !== c.hash) return "invalid";
    const presence = validatePresence(c.body);
    if (!presence) return "invalid";
    if (pk.deviceId) {
      try {
        safeMkdirs(dir, ["presence"]);
      } catch {
        return "overlay";
      }
    }
    try {
      if (JSON.parse(readFileSync(file, "utf8"))?.hash === c.hash) return null;
    } catch {
      // not stored yet
    }
    const at = Number.isFinite(c.updated_at) && c.updated_at > 0 ? Math.min(c.updated_at, Date.now()) : Date.now();
    writeAtomic(file, `${JSON.stringify({ hash: c.hash, at, presence })}\n`);
    counts.presence += 1;
    return null;
  };

  const applyConcept = (dir, c) => {
    if (c.deleted === true) {
      if (c.hash !== "-" || kindForKey(c.key) !== c.kind) return "invalid";
      const gone = removePeerFile(dir, c.key);
      if (gone === "failed") return "overlay";
      if (gone === "removed") counts.removed += 1;
      foldsOf(dir, c.author_id).delete(foldKey(c.key));
      return null;
    }
    const problem = pulledConceptProblem(c) ?? pathProblem(dir, c.key);
    if (problem) return problem;
    const known = foldsOf(dir, c.author_id);
    const other = known.get(foldKey(c.key));
    if (other !== undefined && other !== c.key) return "collision";
    if (parentBlocked(dir, c.key)) return "blocked";
    // A record that asks for privacy in its own text never lands here, whatever the server labelled it.
    if (visibilityOf(c.key, c.body) !== "team") return "private";
    const cur = readConceptFile(/** @type {string} */ (safeConceptPath(dir, c.key)));
    if (cur.invalid === "type") return "type";
    known.set(foldKey(c.key), c.key);
    if (cur.text === c.body) return null;
    writeConceptFile(dir, c.key, c.body);
    counts.written += 1;
    return null;
  };

  return {
    counts,
    clear() {
      folds.clear();
      counts.cleared = true;
      try {
        clearPeers(projectDir);
        return true;
      } catch {
        return false;
      }
    },
    apply(c) {
      if (!isSafeId(c.author_id)) return "author";
      counts.authors.add(c.author_id);
      // Another member's status is private by definition.
      if (c.kind === "status") return null;
      if (c.visibility !== "team") return "visibility";
      const dir = ensurePeerDir(projectDir, c.author_id);
      if (!dir) return "overlay";
      if (c.kind === "presence") return applyPresence(dir, c);
      if (c.kind === "hop") return applyHop(dir, c);
      if (c.kind === "decision" || c.kind === "attention" || c.kind === "note") return applyConcept(dir, c);
      return null;
    },
  };
}
