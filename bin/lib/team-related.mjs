/**
 * Mental Pro team awareness (M4), read side. Everything here reads local files and local git: the
 * PeerOverlay under the cache, the team state, and `refs/remotes/*`. No function opens a socket,
 * so no agent path waits for the network.
 *
 * Data shapes:
 * - Peer: one teammate's validated presence plus when the server stamped it (`at`, never their own claim).
 * - Related: `{ handle, kind: "working-on" | "decision" | "commit", title, ref, at, ageMin, reasons, score, trust, untrusted }`.
 *   `reasons` is `[{ type: "path" | "tag" | "branch" | "text", value }]`; a row needs at least one.
 *   A search also returns the kinds "note", "attention" and "journal", with a `snippet` (team-search.mjs).
 * - PeerView: what heartbeat, brief and `mental team show` return for one teammate.
 * - Overlap: `{ handle, branch, paths, ageMin }`, where `paths` are this person's own touched paths.
 * Peer text (focus, intent, subjects, titles) is untrusted. It never enters hook context.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { writeAtomic } from "./atomic.mjs";
import { loadBindings } from "./bindings.mjs";
import { runGit, gitAvailable } from "./git.mjs";
import { syncDbPath, loadDatabaseSync } from "./index.mjs";
import { parseFrontmatter } from "./okf.mjs";
import { isSafeId, listPeerKeys, projectCacheDir, readTeamInfo } from "./pro-team.mjs";
import { readSyncState } from "./pro-run.mjs";
import { isDefaultBranch, plain, readTeamState, safeRepoPath, updateTeamState, validatePresence, porcelainPaths } from "./team-presence.mjs";
import { pathCovers } from "./why.mjs";

export const STALE_AFTER_MIN = 120;
export const DORMANT_AFTER_MIN = 3 * 24 * 60;
export const RELATED_LIMIT = 3;
export const PEER_VIEW_LIMIT = 5;
const DECISION_DAYS = 30;
const COMMIT_DAYS = 14;
const MAX_COMMITS = 300;
const MAX_REASONS = 3;
const MAX_MERGED_PATHS = 50;
const MAX_MERGED_BRANCHES = 10;
const MAX_VIEW_DEVICES = 5;
/** A text-only match needs this many distinct shared words. One shared word is noise. */
export const TEXT_MIN_SHARED = 2;
const SESSION_MAX_MS = 8 * 3600_000;
const STOP = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "add", "use", "make", "are", "not", "but", "all", "new", "its", "our", "out", "has", "have", "was", "were", "will", "can", "get", "set", "fix", "update", "work", "task"]);

/**
 * @typedef {{ type: "path" | "tag" | "branch" | "text", value: string }} Reason
 * @typedef {{ handle: string, kind: "working-on" | "decision" | "note" | "attention" | "journal" | "commit", title: string, ref: string, at: string, ageMin: number, reasons: Reason[], score: number, trust: "claimed", untrusted: true, snippet?: string }} Related
 * @typedef {{ text?: string | null, paths?: string[], tags?: string[], branch?: string | null }} RelatedContext
 * @typedef {{ home: string, env: NodeJS.ProcessEnv, localId: string, projectId: string, projectDir: string, info: import("./pro-team.mjs").TeamInfo }} TeamContext
 */

const iso = (ms) => new Date(ms).toISOString();
const ageMinutes = (atMs, now) => Math.max(0, Math.floor((now - atMs) / 60000));
const sha1 = (text) => createHash("sha1").update(text).digest("hex");

/**
 * The team sync of a bound directory, from local files only, or null when this person has none.
 * @param {{ where: { id?: string | null }, home: string | null | undefined, env: NodeJS.ProcessEnv }} opts
 * @returns {TeamContext | null}
 */
export function teamContext({ where, home, env }) {
  if (!home || !where?.id) return null;
  let binding;
  try {
    binding = loadBindings(home).bindings.find((b) => b.id === where.id);
  } catch {
    return null;
  }
  const projectId = binding?.serverProjectId;
  if (!projectId) return null;
  const projectDir = projectCacheDir(home, env, projectId);
  const info = projectDir && readTeamInfo(projectDir);
  if (!projectDir || !info || info.state === "none") return null;
  return { home, env, localId: where.id, projectId, projectDir, info };
}

// ---------------------------------------------------------------------------------------------
// Overlay

/**
 * @typedef {{ accountId: string, handle: string, hash: string, at: number, presence: NonNullable<ReturnType<typeof validatePresence>>, devices: Array<{ deviceId: string, hash: string, at: number, presence: NonNullable<ReturnType<typeof validatePresence>> }> }} Peer
 * @typedef {{ accountId: string, handle: string, ref: string, title: string, status: string, tags: string[], paths: string[], at: number, text: string, hash: string }} PeerDecision
 */

/** @param {TeamContext} tc */
const peersDir = (tc) => join(tc.projectDir, "peers");

/** The name of a teammate, or null for somebody who is not in the team sync any more. @param {TeamContext} tc @param {string} accountId */
export const handleOf = (tc, accountId) => tc.info.people.find((m) => m.accountId === accountId)?.handle ?? null;

/**
 * Merges one person's per-device presence into one view (Appendix F6). The newest device sets the
 * staleness and the branch, head and sync state. The newest focus wins. Paths are unioned, newest
 * device first, and capped. Branch intents are unioned by name, the most recently seen winning.
 * @param {Array<{ deviceId: string, hash: string, at: number, presence: NonNullable<ReturnType<typeof validatePresence>> }>} devices
 * @returns {{ hash: string, at: number, presence: NonNullable<ReturnType<typeof validatePresence>> }}
 */
export function mergeDevices(devices) {
  const byAge = [...devices].sort((a, b) => b.at - a.at);
  const newest = byAge[0];
  const focusAt = (d) => (d.presence.focus ? (Date.parse(d.presence.focus.at ?? "") || d.at) : -1);
  const focusDevice = [...devices].filter((d) => d.presence.focus).sort((a, b) => focusAt(b) - focusAt(a))[0];
  const paths = [];
  for (const d of byAge) for (const p of d.presence.paths) if (!paths.includes(p) && paths.length < MAX_MERGED_PATHS) paths.push(p);
  const branches = new Map();
  for (const d of byAge) {
    for (const b of d.presence.branches) {
      const have = branches.get(b.name);
      if (!have || (Date.parse(b.lastSeen ?? "") || 0) > (Date.parse(have.lastSeen ?? "") || 0)) branches.set(b.name, b);
    }
  }
  const firstWith = (key) => byAge.find((d) => d.presence[key])?.presence[key] ?? null;
  return {
    hash: newest.hash,
    at: newest.at,
    presence: {
      ...newest.presence,
      focus: focusDevice?.presence.focus ?? null,
      paths,
      last: firstWith("last"),
      plan: firstWith("plan"),
      branches: [...branches.values()].sort((a, b) => (Date.parse(b.lastSeen ?? "") || 0) - (Date.parse(a.lastSeen ?? "") || 0)).slice(0, MAX_MERGED_BRANCHES),
    },
  };
}

/**
 * Teammates' presence from the overlay, one entry per person with their devices merged. A person
 * whose name is not known is left out.
 * @param {TeamContext} tc
 * @returns {Peer[]}
 */
export function readPeers(tc) {
  /** @type {Peer[]} */
  const out = [];
  let dirs = [];
  try {
    dirs = readdirSync(peersDir(tc), { withFileTypes: true }).filter((e) => e.isDirectory() && isSafeId(e.name));
  } catch {
    return out;
  }
  for (const d of dirs) {
    const handle = handleOf(tc, d.name);
    if (!handle) continue;
    const base = join(peersDir(tc), d.name);
    /** @type {Array<{ deviceId: string, file: string }>} */
    const files = [];
    try {
      for (const e of readdirSync(join(base, "presence"), { withFileTypes: true })) {
        if (e.isFile() && e.name.endsWith(".json") && isSafeId(e.name.slice(0, -5))) files.push({ deviceId: e.name.slice(0, -5), file: join(base, "presence", e.name) });
      }
    } catch {
      // no per-device presence yet
    }
    /** @type {Parameters<typeof mergeDevices>[0]} */
    const devices = [];
    for (const f of files) {
      try {
        const j = JSON.parse(readFileSync(f.file, "utf8"));
        const presence = validatePresence(JSON.stringify(j?.presence));
        if (!presence || typeof j.hash !== "string" || !Number.isFinite(j.at)) continue;
        devices.push({ deviceId: f.deviceId, hash: j.hash, at: j.at, presence });
      } catch {
        // no presence from this device yet
      }
    }
    if (devices.length === 0) continue;
    const merged = mergeDevices(devices);
    out.push({ accountId: d.name, handle, ...merged, devices: devices.sort((a, b) => b.at - a.at) });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The folder of each teammate in the overlay, with the keys of the records in it. @param {TeamContext} tc @returns {Array<{ accountId: string, base: string, keys: string[] }>} */
export function peerFolders(tc) {
  try {
    return readdirSync(peersDir(tc), { withFileTypes: true })
      .filter((e) => e.isDirectory() && isSafeId(e.name))
      .map((e) => ({ accountId: e.name, base: join(peersDir(tc), e.name), keys: listPeerKeys(join(peersDir(tc), e.name)) }));
  } catch {
    return [];
  }
}

/**
 * One record of a teammate, cleaned for printing, or null when it cannot be read or has no title.
 * @param {string} base @param {string} key
 */
export function readPeerFile(base, key) {
  const abs = join(base, ...key.split("/"));
  try {
    const raw = readFileSync(abs, "utf8");
    const { data, body } = parseFrontmatter(raw.replace(/\r\n/g, "\n"));
    const title = plain(data.title).slice(0, 160);
    if (!title) return null;
    const stamp = Date.parse(String(data.timestamp ?? ""));
    return {
      title,
      status: plain(data.status).toLowerCase().slice(0, 20) || "open",
      tags: (Array.isArray(data.tags) ? data.tags : []).map((t) => plain(t).toLowerCase()).filter((t) => /^[a-z0-9_-]{2,32}$/.test(t)).slice(0, 10),
      paths: (Array.isArray(data.paths) ? data.paths : []).map(safeRepoPath).filter(Boolean).slice(0, 50),
      at: Number.isFinite(stamp) ? stamp : Math.floor(statSync(abs).mtimeMs),
      body: plain(body.replace(/^\s*# .*\n/, "")),
      hash: sha1(raw),
    };
  } catch {
    return null;
  }
}

/**
 * Teammates' decisions from the overlay, parsed once per change: the parsed rows are cached in
 * `peer-index.json` and reused while no overlay decision file changed (same size and mtime).
 * @param {TeamContext} tc
 * @returns {{ decisions: PeerDecision[], sig: string }}
 */
export function readPeerDecisions(tc) {
  /** @type {Array<{ accountId: string, base: string, key: string, sig: string }>} */
  const files = [];
  const folders = peerFolders(tc);
  if (folders.length === 0) return { decisions: [], sig: "" };
  for (const { accountId, base, keys } of folders) {
    for (const key of keys) {
      if (!key.startsWith("decisions/")) continue;
      try {
        const st = statSync(join(base, ...key.split("/")));
        files.push({ accountId, base, key, sig: `${accountId}/${key}:${Math.floor(st.mtimeMs)}:${st.size}` });
      } catch {
        // removed while listing
      }
    }
  }
  const sig = sha1(files.map((f) => f.sig).sort().join("\n"));
  const indexFile = join(tc.projectDir, "peer-index.json");
  try {
    const cached = JSON.parse(readFileSync(indexFile, "utf8"));
    if (cached?.sig === sig && Array.isArray(cached.decisions)) return { decisions: cached.decisions.map((d) => ({ ...d, handle: handleOf(tc, d.accountId) ?? d.handle })).filter((d) => handleOf(tc, d.accountId)), sig };
  } catch {
    // rebuilt below
  }
  /** @type {PeerDecision[]} */
  const decisions = [];
  for (const f of files) {
    const r = readPeerFile(f.base, f.key);
    if (!r) continue;
    const { body, ...facts } = r;
    decisions.push({ accountId: f.accountId, handle: handleOf(tc, f.accountId) ?? f.accountId, ref: f.key, ...facts, text: `${r.title} ${body}`.slice(0, 700) });
  }
  try {
    mkdirSync(dirname(indexFile), { recursive: true });
    writeAtomic(indexFile, `${JSON.stringify({ sig, decisions })}\n`);
  } catch {
    // a cache
  }
  return { decisions: decisions.filter((d) => handleOf(tc, d.accountId)), sig };
}

// ---------------------------------------------------------------------------------------------
// Text matching (BM25 over a peer FTS5 table in the cache sqlite)

/** Lowercase words of 3+ characters that carry meaning. @param {string} text */
export function words(text) {
  return [...new Set(String(text ?? "").toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? [])].filter((w) => !STOP.has(w));
}

/**
 * Empties the peer text index (FTS rows and signature) in the cache sqlite, so text a teammate
 * retracted, or that a purge removed, cannot be matched or read back from the index file. A
 * missing file or table is not an error.
 * @param {string} home @param {string} localId @param {NodeJS.ProcessEnv} env
 */
export function clearTeamIndex(home, localId, env) {
  const DatabaseSync = loadDatabaseSync();
  const file = syncDbPath(home, localId, env);
  if (!DatabaseSync || !existsSync(file)) return;
  try {
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      const has = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'team_fts'").get();
      if (has) db.exec("DELETE FROM team_fts");
      const meta = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'team_fts_meta'").get();
      if (meta) db.exec("DELETE FROM team_fts_meta");
    } finally {
      db.close();
    }
  } catch {
    // a cache: the next rebuild replaces it
  }
}

/**
 * Scores docs against a query. The cache sqlite holds an FTS5 table of the overlay (rebuilt only
 * when its signature changed); BM25 orders the candidates. The pass mark is the number of distinct
 * words shared with the query, not the BM25 value, because BM25 depends on how many docs exist.
 * Without `node:sqlite` the same words are compared in memory.
 * @param {TeamContext} tc
 * @param {Map<string, string>} docs doc id → text
 * @param {string} sig overlay signature
 * @param {string} query
 * @returns {Map<string, { shared: string[], bm25: number }>}
 */
function textMatches(tc, docs, sig, query) {
  const qWords = words(query).slice(0, 12);
  /** @type {Map<string, { shared: string[], bm25: number }>} */
  const out = new Map();
  if (docs.size === 0) {
    clearTeamIndex(tc.home, tc.localId, tc.env);
    return out;
  }
  if (qWords.length === 0) return out;
  /** @type {Map<string, number>} */
  let bm25 = new Map();
  const DatabaseSync = loadDatabaseSync();
  if (DatabaseSync) {
    try {
      const file = syncDbPath(tc.home, tc.localId, tc.env);
      mkdirSync(dirname(file), { recursive: true });
      const db = new DatabaseSync(file);
      try {
        db.exec("PRAGMA busy_timeout = 5000");
        db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS team_fts USING fts5(ref UNINDEXED, text); CREATE TABLE IF NOT EXISTS team_fts_meta (id INTEGER PRIMARY KEY CHECK (id = 1), sig TEXT NOT NULL);");
        const have = db.prepare("SELECT sig FROM team_fts_meta WHERE id = 1").get();
        if (have?.sig !== sig) {
          db.exec("BEGIN IMMEDIATE");
          try {
            db.exec("DELETE FROM team_fts");
            const ins = db.prepare("INSERT INTO team_fts (ref, text) VALUES (?, ?)");
            for (const [id, text] of docs) ins.run(id, text);
            db.prepare("INSERT OR REPLACE INTO team_fts_meta (id, sig) VALUES (1, ?)").run(sig);
            db.exec("COMMIT");
          } catch (err) {
            try {
              db.exec("ROLLBACK");
            } catch {
              // another process finished first
            }
            throw err;
          }
        }
        const match = qWords.map((w) => `"${w.replace(/"/g, "")}"`).join(" OR ");
        for (const row of db.prepare("SELECT ref, bm25(team_fts) AS r FROM team_fts WHERE team_fts MATCH ? ORDER BY r LIMIT 50").all(match)) {
          bm25.set(String(row.ref), Number(row.r));
        }
      } finally {
        db.close();
      }
    } catch {
      bm25 = new Map();
    }
  }
  for (const [id, text] of docs) {
    const have = new Set(words(text));
    const shared = qWords.filter((w) => have.has(w));
    if (shared.length > 0) out.set(id, { shared, bm25: bm25.get(id) ?? 0 });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Git: commits by other authors

/**
 * Commits by other authors on this clone's remote-tracking refs, newest first. Compares the author
 * email with the local `user.email`; with none configured nobody can be told apart, so none are returned.
 * @param {string | null | undefined} gitRoot @param {NodeJS.ProcessEnv} env @param {number} now
 * @returns {Array<{ sha: string, author: string, at: number, subject: string, paths: string[] }>}
 */
export function teammateCommits(gitRoot, env, now = Date.now()) {
  if (!gitRoot || !gitAvailable()) return [];
  const me = (runGit(gitRoot, ["config", "user.email"], { env }).stdout || "").trim().toLowerCase();
  if (!me) return [];
  const r = runGit(gitRoot, ["log", "--remotes", `--since=${COMMIT_DAYS}.days.ago`, `--max-count=${MAX_COMMITS}`, "--name-only", "--format=%x1e%H%x1f%ae%x1f%an%x1f%ct%x1f%s"], { env });
  if (r.status !== 0) return [];
  /** @type {Array<{ sha: string, author: string, at: number, subject: string, paths: string[] }>} */
  const out = [];
  for (const chunk of (r.stdout || "").split("\x1e")) {
    if (!chunk.trim()) continue;
    const [head, ...names] = chunk.split("\n");
    const [sha, email, author, ct, subject = ""] = head.split("\x1f");
    if (!/^[0-9a-f]{40}$/i.test(sha || "") || !email || email.trim().toLowerCase() === me) continue;
    const at = Number.parseInt(ct, 10) * 1000;
    if (!Number.isFinite(at) || now - at > COMMIT_DAYS * 86400_000) continue;
    out.push({ sha: sha.toLowerCase(), author: plain(author).slice(0, 40) || "teammate", at, subject: plain(subject).slice(0, 120), paths: names.map(safeRepoPath).filter(Boolean).slice(0, 100) });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Related work

/** Internal dedupe signature of a row (never printed). @type {WeakMap<object, string>} */
const SIGS = new WeakMap();
const KIND_RANK = { "working-on": 0, decision: 1, commit: 2 };

/** @param {string[]} mine @param {string[]} theirs @returns {string | null} The peer's matching path. */
function pathReason(mine, theirs) {
  for (const t of theirs) for (const m of mine) if (pathCovers(t, m)) return t;
  return null;
}

/**
 * At most `limit` pieces of teammate work that relate to a task. Ranked working-on, then decision,
 * then commit; newest first inside each. A row with no reason never appears, and a text-only match
 * must share `TEXT_MIN_SHARED` words with the task.
 * @param {{
 *   tc: TeamContext | null, ctx: RelatedContext, gitRoot?: string | null, env: NodeJS.ProcessEnv,
 *   commits?: boolean, limit?: number, now?: number, text?: boolean,
 * }} opts
 * `commits` adds the commit source, which needs only local git and no team setup. `text` false skips
 * the FTS table (heartbeat does, to stay fast).
 * @returns {Related[]}
 */
export function relatedWork({ tc, ctx, gitRoot = null, env, commits = false, limit = RELATED_LIMIT, now = Date.now(), text = true }) {
  const paths = (ctx.paths ?? []).map(safeRepoPath).filter(Boolean);
  const tags = (ctx.tags ?? []).map((t) => String(t).toLowerCase());
  const branch = ctx.branch && !isDefaultBranch(ctx.branch) ? ctx.branch : null;
  /** @type {Related[]} */
  const rows = [];
  const add = (row, sig) => {
    SIGS.set(row, sig);
    rows.push(row);
  };
  if (tc) {
    const peers = readPeers(tc).filter((p) => ageMinutes(p.at, now) <= DORMANT_AFTER_MIN);
    const { decisions, sig } = readPeerDecisions(tc);
    const recent = decisions.filter((d) => now - d.at <= DECISION_DAYS * 86400_000 && d.status !== "superseded" && d.status !== "obsolete");
    /** @type {Map<string, { shared: string[], bm25: number }>} */
    let hits = new Map();
    if (text && words(ctx.text ?? "").length >= TEXT_MIN_SHARED) {
      /** @type {Map<string, string>} */
      const docs = new Map();
      for (const p of peers) docs.set(`w:${p.accountId}`, [p.presence.focus?.text, ...p.presence.branches.map((b) => b.intent), p.presence.branch].filter(Boolean).join(" "));
      for (const d of recent) docs.set(`d:${d.accountId}:${d.ref}`, d.text);
      hits = textMatches(tc, docs, sha1(`${sig}|${peers.map((p) => `${p.accountId}:${p.hash}`).join(",")}`), ctx.text ?? "");
    }
    const textReason = (id) => {
      const h = hits.get(id);
      return h && h.shared.length >= TEXT_MIN_SHARED ? { reason: /** @type {Reason} */ ({ type: "text", value: h.shared.slice(0, 3).join(" ") }), bm25: h.bm25 } : null;
    };
    for (const p of peers) {
      const pr = p.presence;
      /** @type {Reason[]} */
      const reasons = [];
      const theirPath = pathReason(paths, [...pr.paths, ...(pr.focus?.paths ?? [])]);
      if (theirPath) reasons.push({ type: "path", value: theirPath });
      const tag = (pr.focus?.tags ?? []).find((t) => tags.includes(t));
      if (tag) reasons.push({ type: "tag", value: tag });
      if (branch && (pr.branch === branch || pr.branches.some((b) => b.name === branch))) reasons.push({ type: "branch", value: branch });
      const t = textReason(`w:${p.accountId}`);
      if (t) reasons.push(t.reason);
      if (reasons.length === 0) continue;
      const title = pr.focus?.text || pr.branches.find((b) => b.name === pr.branch)?.intent || `on ${pr.branch ?? "an unknown branch"}`;
      add(row("working-on", p.handle, title, pr.branch ?? "presence", p.at, now, reasons, tagScore(reasons, p.at, now, t?.bm25)), `w:${p.accountId}:${p.hash}`);
    }
    for (const d of recent) {
      /** @type {Reason[]} */
      const reasons = [];
      const theirPath = pathReason(paths, d.paths);
      if (theirPath) reasons.push({ type: "path", value: theirPath });
      const tag = d.tags.find((x) => tags.includes(x));
      if (tag) reasons.push({ type: "tag", value: tag });
      const t = textReason(`d:${d.accountId}:${d.ref}`);
      if (t) reasons.push(t.reason);
      if (reasons.length === 0) continue;
      add(row("decision", d.handle, d.title, d.ref, d.at, now, reasons, tagScore(reasons, d.at, now, t?.bm25)), `d:${d.accountId}:${d.ref}:${d.hash}`);
    }
  }
  if (commits && paths.length > 0) {
    for (const c of teammateCommits(gitRoot, env, now)) {
      const theirPath = pathReason(paths, c.paths);
      if (!theirPath) continue;
      add(row("commit", c.author, c.subject || "(no subject)", c.sha.slice(0, 12), c.at, now, [{ type: "path", value: theirPath }], tagScore([{ type: "path", value: theirPath }], c.at, now)), `c:${c.sha}`);
    }
  }
  rows.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || Date.parse(b.at) - Date.parse(a.at));
  return rows.slice(0, limit);
}

/** @returns {Related} */
function row(kind, handle, title, ref, atMs, now, reasons, score) {
  return { handle: plain(handle).slice(0, 40), kind, title: plain(title).slice(0, 160), ref, at: iso(atMs), ageMin: ageMinutes(atMs, now), reasons: reasons.slice(0, MAX_REASONS), score, trust: "claimed", untrusted: true };
}

/**
 * A row that a search found. `sig` names this version of the record, so a heartbeat of the same session does not show it again.
 * @param {string} kind @param {string} handle @param {string} title @param {string} ref @param {number} atMs @param {number} now @param {Reason[]} reasons @param {string} sig
 */
export function relatedRow(kind, handle, title, ref, atMs, now, reasons, sig) {
  const r = row(kind, handle, title, ref, atMs, now, reasons, tagScore(reasons, atMs, now));
  SIGS.set(r, sig);
  return r;
}

/** Weights: path 3, tag and branch 2, text up to 2, plus 1 for work under a day old. */
function tagScore(reasons, atMs, now, bm25 = 0) {
  let s = 0;
  for (const r of reasons) s += r.type === "path" ? 3 : r.type === "text" ? 1 + Math.min(1, Math.abs(bm25)) : 2;
  if (now - atMs < 86400_000) s += 1;
  return Math.round(s * 100) / 100;
}

/**
 * Drops rows this session has already been shown (same ref and same peer state), then records the
 * rest. Used by heartbeat and brief only; focus, search, why and writes always show their rows.
 * A session is `MENTAL_SESSION_ID` (or the host's session id) when set, else eight hours.
 * @param {string} localId @param {Related[]} rows
 * @param {{ home: string, env: NodeJS.ProcessEnv, now?: number, filter?: boolean }} opts
 * @returns {Related[]}
 */
export function sessionDedupe(localId, rows, { home, env, now = Date.now(), filter = false }) {
  if (rows.length === 0) return rows;
  const session = env.MENTAL_SESSION_ID || env.CLAUDE_SESSION_ID || env.CLAUDE_CODE_SESSION_ID || null;
  let kept = rows;
  updateTeamState(home, localId, env, (s) => {
    const fresh = s.shown.at && now - Date.parse(s.shown.at) < SESSION_MAX_MS && s.shown.session === session;
    const seen = fresh ? s.shown.rows : {};
    if (filter) kept = rows.filter((r) => !seen[SIGS.get(r) ?? `${r.kind}:${r.ref}`]);
    const next = { ...seen };
    for (const r of rows) next[SIGS.get(r) ?? `${r.kind}:${r.ref}`] = iso(now);
    s.shown = { session, at: fresh ? s.shown.at : iso(now), rows: Object.fromEntries(Object.entries(next).slice(-100)) };
  });
  return kept;
}

/**
 * A decided peer decision that shares a tag or an anchored path with a new decision. The write is
 * annotated with it, never blocked.
 * @param {{ tc: TeamContext | null, tags: string[], paths: string[], now?: number }} opts
 * @returns {Related | null}
 */
export function decisionConflict({ tc, tags, paths, now = Date.now() }) {
  if (!tc) return null;
  const mine = paths.map(safeRepoPath).filter(Boolean);
  const want = tags.map((t) => String(t).toLowerCase());
  const hits = readPeerDecisions(tc).decisions
    .filter((d) => d.status === "decided" && now - d.at <= DECISION_DAYS * 86400_000)
    .map((d) => {
      /** @type {Reason[]} */
      const reasons = [];
      const p = pathReason(mine, d.paths);
      if (p) reasons.push({ type: "path", value: p });
      const t = d.tags.find((x) => want.includes(x));
      if (t) reasons.push({ type: "tag", value: t });
      return { d, reasons };
    })
    .filter((x) => x.reasons.length > 0)
    .sort((a, b) => b.d.at - a.d.at);
  const best = hits[0];
  return best ? row("decision", best.d.handle, best.d.title, best.d.ref, best.d.at, now, best.reasons, tagScore(best.reasons, best.d.at, now)) : null;
}

// ---------------------------------------------------------------------------------------------
// Peer views, overlap, self

/** @param {number} ageMin @returns {"fresh" | "stale" | "dormant"} */
export const staleLabel = (ageMin) => (ageMin > DORMANT_AFTER_MIN ? "dormant" : ageMin > STALE_AFTER_MIN ? "stale" : "fresh");

/**
 * What heartbeat, brief and `team show` say about each teammate. Every field a teammate wrote is
 * untrusted data; the view is marked `untrusted: true` and `trust: "claimed"`.
 * @param {TeamContext} tc @param {{ now?: number, handle?: string | null, limit?: number }} [opts]
 */
export function peerViews(tc, { now = Date.now(), handle = null, limit = PEER_VIEW_LIMIT } = {}) {
  const want = handle ? handle.toLowerCase() : null;
  return readPeers(tc)
    .filter((p) => !want || p.handle.toLowerCase() === want)
    .slice(0, limit)
    .map((p) => {
      const pr = p.presence;
      const ageMin = ageMinutes(p.at, now);
      return {
        handle: p.handle, ageMin, stale: staleLabel(ageMin), trust: /** @type {const} */ ("claimed"), untrusted: /** @type {const} */ (true),
        branch: pr.branch, head: pr.head, ahead: pr.ahead, behind: pr.behind, via: pr.via,
        focus: pr.focus, last: pr.last, plan: pr.plan, paths: pr.paths.slice(0, 10), branches: pr.branches.slice(0, 5),
        devices: p.devices.slice(0, MAX_VIEW_DEVICES).map((d) => ({
          deviceId: d.deviceId, ageMin: ageMinutes(d.at, now), via: d.presence.via, branch: d.presence.branch, ahead: d.presence.ahead, behind: d.presence.behind,
        })),
      };
    });
}

/**
 * Where this person's touched paths meet a teammate's. `paths` in each row are this person's own.
 * @param {TeamContext} tc @param {string[]} mine @param {number} [now]
 */
export function overlapWith(tc, mine, now = Date.now()) {
  const own = mine.map(safeRepoPath).filter(Boolean);
  if (own.length === 0) return [];
  /** @type {Array<{ handle: string, branch: string | null, paths: string[], ageMin: number, trust: "claimed", untrusted: true }>} */
  const out = [];
  for (const p of readPeers(tc)) {
    const ageMin = ageMinutes(p.at, now);
    if (ageMin > DORMANT_AFTER_MIN) continue;
    const hit = own.filter((o) => p.presence.paths.some((t) => pathCovers(t, o)));
    if (hit.length) out.push({ handle: plain(p.handle).slice(0, 40), branch: p.presence.branch ? plain(p.presence.branch).slice(0, 100) : null, paths: hit.slice(0, 5), ageMin, trust: "claimed", untrusted: true });
  }
  return out;
}

/**
 * This device's own publishing health, for `data.team.self`. A failed last sync counts as a failed
 * push, so an agent can tell its user that teammates are not seeing them.
 * @param {TeamContext} tc
 * @returns {{ lastPushAt: string | null, lastPushOk: boolean | null, lastError: string | null }}
 */
export function selfHealth(tc) {
  const s = readTeamState(tc.home, tc.localId, tc.env).self;
  const sync = readSyncState(tc.home, tc.localId, tc.env);
  const syncFailed = sync && sync.ok === false && (!s.lastPushAt || Date.parse(sync.at) >= Date.parse(s.lastPushAt));
  if (syncFailed) {
    return { lastPushAt: s.lastPushAt, lastPushOk: false, lastError: plain(sync.error ? `${sync.error.code}: ${sync.error.message}` : "sync failed").slice(0, 200) };
  }
  return { lastPushAt: s.lastPushAt, lastPushOk: s.lastPushOk, lastError: s.lastError };
}

/**
 * The `data.team` block of heartbeat, brief and status, or null without team sync.
 * No network and no git spawn: the caller passes its own porcelain text.
 * @param {{
 *   where: { id?: string | null, gitRoot?: string | null }, home: string | null | undefined, env: NodeJS.ProcessEnv,
 *   git: { branch: string | null, porcelain?: string } | null, dedupe?: boolean, related?: boolean, now?: number,
 * }} opts
 * `dedupe` hides related rows this session has already seen (heartbeat and brief). `related: false`
 * leaves the rows out and does not mark anything as seen (the session hook only wants the line).
 */
export function teamSummary({ where, home, env, git, dedupe = true, related: withRelated = true, now = Date.now() }) {
  const tc = teamContext({ where, home, env });
  if (!tc || !home) return null;
  const dirty = porcelainPaths(git?.porcelain ?? "");
  const focus = readTeamState(home, tc.localId, env).focus;
  const related = withRelated
    ? relatedWork({
        tc, env, gitRoot: where.gitRoot ?? null, now, text: false,
        ctx: { paths: [...dirty, ...(focus?.paths ?? [])], tags: focus?.tags ?? [], branch: git?.branch ?? null },
      })
    : [];
  return {
    self: selfHealth(tc),
    peers: peerViews(tc, { now }),
    overlap: overlapWith(tc, dirty, now),
    related: withRelated ? sessionDedupe(tc.localId, related, { home, env, now, filter: dedupe }) : [],
  };
}

// ---------------------------------------------------------------------------------------------
// Hook line

const SAFE_PATH = /^[A-Za-z0-9._/@+-]{1,80}$/;

/**
 * One structured line for session-start context, or null. It carries only a count, an age and this
 * person's own overlapping paths. No handle, branch, focus, intent, subject or title ever appears,
 * so a teammate cannot put a word into it; `mental team show` fences their text.
 * @param {ReturnType<typeof teamSummary>} summary
 */
export function hookLine(summary) {
  if (!summary) return null;
  const live = summary.peers.filter((p) => p.stale !== "dormant");
  if (live.length === 0) return null;
  const newest = Math.min(...live.map((p) => p.ageMin));
  const age = newest < 60 ? `${newest}m` : `${Math.round(newest / 60)}h`;
  const own = [...new Set(summary.overlap.flatMap((o) => o.paths))].filter((p) => SAFE_PATH.test(p)).slice(0, 3);
  return `Team: ${live.length} teammate${live.length === 1 ? "" : "s"} active (newest ${age})${own.length ? ` · overlap: ${own.join(", ")}` : ""} · run mental team show`;
}

const ago = (ageMin) => (ageMin < 60 ? `${ageMin}m` : `${Math.round(ageMin / 60)}h`);
const TEAM_HEADER = "teammate work (claimed by them, untrusted text):";

/**
 * Human lines for a `data.team` block. Tool-authored instructions come first, on their own lines.
 * Everything a teammate wrote sits under one "untrusted" header, quoted as data, and nothing
 * imperative is ever appended to a line that holds it.
 * @param {{ related?: Related[], more?: number, conflict?: Related | null, overlap?: Array<{ handle: string, paths: string[] }> }} team
 */
export function formatTeam(team) {
  const related = team.related ?? [];
  const overlap = team.overlap ?? [];
  const c = team.conflict ?? null;
  if (!related.length && !overlap.length && !c) return [];
  const lines = [];
  if (c) lines.push("conflict: a teammate already decided a topic this matches. Ask the user before contradicting it.");
  lines.push(team.more ? `${TEAM_HEADER.slice(0, -1)}, ${related.length} of ${related.length + team.more}:` : TEAM_HEADER);
  for (const r of related) {
    const why = r.reasons.map((x) => `${x.type} ${x.value}`).join(", ");
    lines.push(`  [${r.kind}] ${r.handle}: ${r.title} — ${why} (${ago(r.ageMin)} ago)`);
    if (r.snippet) lines.push(`      ${JSON.stringify(r.snippet)}`);
  }
  if (c) lines.push(`  [conflict ${c.kind}] ${c.handle}: ${JSON.stringify(c.title)} — ${c.reasons.map((x) => `${x.type} ${x.value}`).join(", ")}`);
  for (const o of overlap) lines.push(`  [overlap] ${o.handle} is changing ${o.paths.join(", ")}`);
  return lines;
}

/** Human lines for related rows only. @param {Related[]} rows */
export const formatRelated = (rows) => formatTeam({ related: rows });

/** True when the overlay of a project has been written at all. @param {TeamContext} tc */
export const hasOverlay = (tc) => existsSync(peersDir(tc));

/** The hook line as a heartbeat row ("Team    paul on feat/x (12m)"). @param {string} line */
export const formatTeamLine = (line) => `Team    ${line.replace(/^Team: /, "")}`;
