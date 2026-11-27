/**
 * Mental Pro team presence (M4): what this person is doing right now, published as one `presence`
 * record in a team project's space, and the strict reader for what teammates published.
 *
 * Data shapes:
 * - Presence: `{ v: 1, updatedAt, via, branch, head: { sha, subject }, ahead, behind, paths, focus,
 *   last, plan, branches }`. Every free-text field passes `redactPresenceText` before it leaves.
 * - TeamState: `<cache>/<uuid>.team.json`, a rebuildable cache: the local focus, the branch intent
 *   map, the shown-row ledger and the last publish outcome. Never synced.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withFileLock, writeAtomic } from "./atomic.mjs";
import { gitAvailable, runGit } from "./git.mjs";
import { latestJournalHandoff } from "./okf.mjs";
import { hopIsHistory } from "./pro-sync.mjs";
import { ProError } from "./pro-client.mjs";
import { sha256 } from "./pro-concepts.mjs";
import { loadEnvSecretValues, redactText, scanForUpload } from "./redact.mjs";
import { sanitizeVia } from "./via.mjs";
import { cacheMentalDir } from "./watermark.mjs";

/** The key one device of an older CLI published presence under: one record per account. */
export const PRESENCE_KEY = "presence";
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Record key of one device's presence (Appendix F6). One key per device, so two devices of one
 * person never overwrite each other.
 * @param {string} deviceId
 */
export const presenceKey = (deviceId) => `presence/${deviceId}`;

/**
 * Splits a presence record key. Server data is untrusted, so only the legacy key and
 * `presence/<safe device id>` pass.
 * @param {unknown} key
 * @returns {{ deviceId: string | null } | null} `deviceId` is null for the legacy key.
 */
export function parsePresenceKey(key) {
  if (key === PRESENCE_KEY) return { deviceId: null };
  if (typeof key !== "string" || !key.startsWith("presence/")) return null;
  const id = key.slice("presence/".length);
  return DEVICE_ID_RE.test(id) ? { deviceId: id } : null;
}
/** Presence that did not change is sent again after this long, so teammates see a live person. */
export const PRESENCE_REFRESH_MS = 15 * 60_000;
/** A focus set with `mental focus` counts for this long; after that the resume line stands in. */
const FOCUS_TTL_MS = 3 * 24 * 3600_000;
const MAX_PATHS = 50;
const MAX_BRANCHES = 10;
const MAX_TAGS = 10;
const MAX_PATH_CHARS = 200;
const MAX_PRESENCE_BYTES = 32 * 1024;
const TEXT_CAP = { focus: 200, last: 200, intent: 200, subject: 120, branch: 100 };
const DEFAULT_BRANCHES = new Set(["main", "master", "trunk", "develop", "HEAD"]);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const now0 = () => new Date();

/** @param {string} s @param {number} max */
const clip = (s, max) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s);

// Format characters (bidi overrides, zero-width, tag characters) are invisible to a reader but not
// to a model: tag characters spell hidden text, bidi overrides reorder what a person sees.
const INVISIBLE = /[\p{Cf}\u{E0000}-\u{E007F}]/gu;
const LINE_SEP = /[\u2028\u2029]/g;

/** Control, invisible format and tag characters out, whitespace collapsed. @param {unknown} v */
export const plain = (v) => String(v ?? "").replace(LINE_SEP, " ").replace(CONTROL, " ").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();

/**
 * Makes one free-text field safe to publish. A credential shape is replaced inline; a field that
 * still trips the upload scan (a home path, an invite link, "password is …") is replaced whole.
 * The cut to `max` characters happens after redaction, so a secret is never cut in half.
 * @param {unknown} text
 * @param {number} max
 * @param {string[]} envValues
 * @returns {string}
 */
export function redactPresenceText(text, max, envValues = []) {
  const redacted = redactText(plain(text), { envValues }).text;
  const scan = scanForUpload(redacted, { envValues });
  return clip(scan.hit ? `[REDACTED:${scan.kinds.join(",")}]` : redacted, max);
}

/**
 * A repo-relative POSIX path, or null. No absolute path, drive letter, `..`, backslash or control
 * character ever passes, so a path cannot name a place outside the repository.
 * @param {unknown} raw
 */
export function safeRepoPath(raw) {
  if (typeof raw !== "string") return null;
  const p = raw.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!p || p.length > MAX_PATH_CHARS || HAS_CONTROL.test(p)) return null;
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.startsWith("~")) return null;
  if (p.split("/").some((seg) => seg === ".." || seg === "")) return null;
  return p;
}

/** Paths from `git status --porcelain` lines (the part after the status columns). @param {string} porcelain */
export function porcelainPaths(porcelain) {
  /** @type {string[]} */
  const out = [];
  for (const line of String(porcelain || "").split(/\r?\n/)) {
    if (line.length < 4) continue;
    let p = line.slice(3).trim();
    const arrow = p.indexOf(" -> ");
    if (arrow >= 0) p = p.slice(arrow + 4).trim();
    p = p.replace(/^"|"$/g, "");
    const safe = safeRepoPath(p);
    if (safe) out.push(safe);
    if (out.length >= 200) break;
  }
  return out;
}

/** A tag slug list: comma or repeat separated, 2–32 characters each, at most `MAX_TAGS`. @param {unknown} raw */
export function normalizeTags(raw) {
  const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  /** @type {string[]} */
  const out = [];
  for (const item of list) {
    for (const part of String(item).split(",")) {
      const slug = part.trim().toLowerCase().replace(/\s+/g, "-");
      if (TAG_RE.test(slug) && slug.length >= 2 && !out.includes(slug)) out.push(slug);
    }
  }
  return out.slice(0, MAX_TAGS);
}

// ---------------------------------------------------------------------------------------------
// TeamState (local cache)

/**
 * @typedef {{ text: string, at: string, paths: string[], tags: string[], branch: string | null }} LocalFocus
 * @typedef {{
 *   focus: LocalFocus | null,
 *   via: string | null,
 *   branches: Record<string, { intent: string | null, firstSeen: string, lastSeen: string }>,
 *   self: { lastPushAt: string | null, lastPushOk: boolean | null, lastError: string | null, lastHash: string | null },
 *   shown: { session: string | null, at: string | null, rows: Record<string, string> },
 * }} TeamState
 */

/** @returns {TeamState} */
const blankState = () => ({
  focus: null,
  via: null,
  branches: {},
  self: { lastPushAt: null, lastPushOk: null, lastError: null, lastHash: null },
  shown: { session: null, at: null, rows: {} },
});

/** @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env */
const statePath = (home, id, env) => join(cacheMentalDir(home, env), `${id}.team.json`);

/**
 * Reads the local team state. A missing or unreadable file is a blank state.
 * @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env
 * @returns {TeamState}
 */
export function readTeamState(home, id, env) {
  const blank = blankState();
  try {
    const j = JSON.parse(readFileSync(statePath(home, id, env), "utf8"));
    if (!j || typeof j !== "object") return blank;
    return {
      focus: j.focus && typeof j.focus.text === "string" ? j.focus : null,
      via: typeof j.via === "string" ? j.via : null,
      branches: j.branches && typeof j.branches === "object" ? j.branches : {},
      self: { ...blank.self, ...(j.self && typeof j.self === "object" ? j.self : {}) },
      shown: { ...blank.shown, ...(j.shown && typeof j.shown === "object" ? j.shown : {}) },
    };
  } catch {
    return blank;
  }
}

/**
 * Read-modify-write of the team state under a lock. A cache that cannot be written is ignored.
 * @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env
 * @param {(state: TeamState) => void} mutate
 * @returns {TeamState}
 */
export function updateTeamState(home, id, env, mutate) {
  const file = statePath(home, id, env);
  try {
    return withFileLock(`${file}.lock`, () => {
      const state = readTeamState(home, id, env);
      mutate(state);
      writeAtomic(file, `${JSON.stringify(state)}\n`);
      return state;
    });
  } catch {
    const state = readTeamState(home, id, env);
    mutate(state);
    return state;
  }
}

/**
 * Stores the focus of `mental focus`.
 * @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env
 * @param {{ text: string, paths: string[], tags: string[], branch: string | null, via?: string | null }} focus
 */
export function storeFocus(home, id, env, { text, paths, tags, branch, via = null }) {
  return updateTeamState(home, id, env, (s) => {
    s.focus = { text, at: now0().toISOString(), paths, tags, branch };
    if (via) s.via = via;
  });
}

// ---------------------------------------------------------------------------------------------
// Git facts

/**
 * The branch teammates branch from: `origin/main`, `origin/master`, `main`, `master`, else origin's HEAD.
 * @param {string} gitRoot @param {NodeJS.ProcessEnv} env
 * @returns {string | null} A full ref name.
 */
export function defaultBaseRef(gitRoot, env) {
  const r = runGit(
    gitRoot,
    ["for-each-ref", "--format=%(refname)", "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/HEAD"],
    { env },
  );
  if (r.status !== 0) return null;
  const have = new Set((r.stdout || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  for (const ref of ["refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/HEAD"]) {
    if (have.has(ref)) return ref;
  }
  return null;
}

/** @param {string} gitRoot @param {NodeJS.ProcessEnv} env */
function headFacts(gitRoot, env) {
  const r = runGit(gitRoot, ["log", "-1", "--format=%H%x1f%s"], { env });
  if (r.status !== 0) return null;
  const [sha, subject = ""] = (r.stdout || "").replace(/\n$/, "").split("\x1f");
  return /^[0-9a-f]{40}$/i.test(sha || "") ? { sha: sha.toLowerCase(), subject } : null;
}

/** @param {string} gitRoot @param {NodeJS.ProcessEnv} env */
function aheadBehind(gitRoot, env) {
  const r = runGit(gitRoot, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], { env });
  if (r.status !== 0) return { ahead: 0, behind: 0 };
  const [behind, ahead] = (r.stdout || "").trim().split(/\s+/).map((n) => Number.parseInt(n, 10));
  return { ahead: Number.isInteger(ahead) ? ahead : 0, behind: Number.isInteger(behind) ? behind : 0 };
}

/** Paths changed on the current branch since it left the default branch. */
function branchChangedPaths(gitRoot, branch, env) {
  const base = defaultBaseRef(gitRoot, env);
  if (!base || !branch || base.endsWith(`/${branch}`)) return [];
  const r = runGit(gitRoot, ["diff", "--name-only", `${base}...HEAD`], { env });
  if (r.status !== 0) return [];
  return (r.stdout || "").split(/\r?\n/).map(safeRepoPath).filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// Build

/** @typedef {ReturnType<typeof validatePresence>} Presence */

/**
 * Builds this person's presence. Every free-text field is redacted on its own, so one hit loses one
 * field, never the whole snapshot. Nothing absolute, no hours, no config and no private record
 * text is ever included.
 * The journal's latest hop stands in for a missing focus (`resume`) and supplies `last` and `plan`
 * only when that hop is itself team-visible: dated after `teamLinkedAt`, or opted in. Without a
 * `teamLinkedAt` nothing from the journal is published.
 * @param {{ home: string, env: NodeJS.ProcessEnv, localId: string, root: string | null, gitRoot: string | null, teamLinkedAt?: string | null, git?: { branch: string | null, porcelain: string } | null, now?: Date }} opts
 * @returns {{ body: object, contentHash: string, wire: string, hash: string } | null} Null without git.
 */
export function buildPresence({ home, env, localId, root, gitRoot, teamLinkedAt = null, git = null, now = now0() }) {
  if (!gitRoot || !gitAvailable()) return null;
  const envValues = loadEnvSecretValues(gitRoot);
  const state = readTeamState(home, localId, env);
  const snap = git ?? { branch: null, porcelain: "" };
  let branch = snap.branch;
  let porcelain = snap.porcelain;
  if (!git) {
    const st = runGit(gitRoot, ["status", "-sb", "--porcelain", "--untracked-files=all"], { env });
    const lines = (st.stdout || "").split(/\r?\n/);
    const head = lines[0] || "";
    if (st.status === 0 && head.startsWith("## ")) {
      const rest = head.slice(3).trim();
      branch = rest.startsWith("HEAD (no branch)") ? "HEAD" : rest.split("...")[0].trim() || null;
      porcelain = lines.slice(1).join("\n");
    }
  }
  const latest = root ? latestJournalHandoff(root) : null;
  const hopIsTeam = Boolean(
    latest?.when?.date && latest.heading && teamLinkedAt && !hopIsHistory({ date: latest.when.date, heading: latest.heading, explicitTeam: latest.explicitTeam }, teamLinkedAt),
  );
  const handoff = latest && hopIsTeam ? { ...latest, resume: latest.resumeInLast ? latest.resume : null } : { resume: null, outcome: null, when: null, against: null };

  /** @type {string[]} */
  const paths = [];
  for (const p of [...porcelainPaths(porcelain), ...branchChangedPaths(gitRoot, branch, env)]) {
    // A path that redaction would change carries a secret shape; leaving it out is safer than editing it.
    if (paths.includes(p) || redactText(p, { envValues }).text !== p || scanForUpload(p, { envValues }).hit) continue;
    paths.push(p);
    if (paths.length >= MAX_PATHS) break;
  }

  const fresh = state.focus && now.getTime() - Date.parse(state.focus.at) < FOCUS_TTL_MS ? state.focus : null;
  /** @type {object | null} */
  let focus = null;
  if (fresh) {
    focus = {
      text: redactPresenceText(fresh.text, TEXT_CAP.focus, envValues),
      at: fresh.at,
      paths: fresh.paths.map(safeRepoPath).filter(Boolean).filter((p) => redactText(p, { envValues }).text === p).slice(0, MAX_PATHS),
      tags: normalizeTags(fresh.tags),
      source: "focus",
    };
  } else if (handoff.resume) {
    focus = { text: redactPresenceText(handoff.resume, TEXT_CAP.focus, envValues), at: handoffTime(handoff, now), paths: [], tags: [], source: "resume" };
  }
  const last = handoff.outcome ? redactPresenceText(handoff.outcome, TEXT_CAP.last, envValues) : null;
  const plan = safeRepoPath(handoff.against ?? "");

  const nowIso = now.toISOString();
  const branches = { ...state.branches };
  if (branch && branch !== "HEAD") {
    const prev = branches[branch];
    branches[branch] = {
      intent: focus?.text ?? last ?? prev?.intent ?? null,
      firstSeen: prev?.firstSeen ?? nowIso,
      lastSeen: nowIso,
    };
  }
  const kept = Object.entries(branches).sort((a, b) => String(b[1].lastSeen).localeCompare(String(a[1].lastSeen))).slice(0, MAX_BRANCHES);
  if (branch && branch !== "HEAD") {
    updateTeamState(home, localId, env, (s) => {
      s.branches = Object.fromEntries(kept);
    });
  }
  const branchRows = [];
  for (const [name, b] of kept) {
    const safe = redactPresenceText(name, TEXT_CAP.branch, envValues);
    if (safe !== name) continue;
    branchRows.push({ name, intent: b.intent ? redactPresenceText(b.intent, TEXT_CAP.intent, envValues) : null, firstSeen: b.firstSeen, lastSeen: b.lastSeen });
  }

  const head = headFacts(gitRoot, env);
  const { ahead, behind } = aheadBehind(gitRoot, env);
  const body = {
    v: 1,
    updatedAt: nowIso,
    via: sanitizeVia(state.via) ?? "cli",
    branch: branch && redactPresenceText(branch, TEXT_CAP.branch, envValues) === branch ? branch : null,
    head: head ? { sha: head.sha, subject: redactPresenceText(head.subject, TEXT_CAP.subject, envValues) } : null,
    ahead,
    behind,
    paths,
    focus,
    last,
    plan,
    branches: branchRows,
  };
  // `updatedAt` and each branch's `lastSeen` change on every build; they do not count as a change.
  const { updatedAt: _omit, ...rest } = body;
  const stable = { ...rest, branches: branchRows.map(({ lastSeen: _seen, ...b }) => b) };
  const contentHash = createHash("sha256").update(JSON.stringify(stable)).digest("hex");
  const wire = JSON.stringify(body);
  return { body, contentHash, wire, hash: sha256(wire) };
}

/** A resume line's own time, else now. @param {{ when: { date: string, time: string | null } | null }} handoff @param {Date} now */
function handoffTime(handoff, now) {
  const w = handoff.when;
  if (!w?.date) return now.toISOString();
  const t = Date.parse(`${w.date}T${w.time && /^\d{1,2}:\d{2}$/.test(w.time) ? w.time.padStart(5, "0") : "00:00"}:00`);
  return Number.isFinite(t) ? new Date(Math.min(t, now.getTime())).toISOString() : now.toISOString();
}

// ---------------------------------------------------------------------------------------------
// Publish

/**
 * Sends this person's presence when it changed (or after `PRESENCE_REFRESH_MS`), and records the
 * outcome in the team state. A server error other than a purge is recorded, never thrown, so a
 * failed presence cannot fail the sync that carried it.
 * @param {{
 *   home: string, env: NodeJS.ProcessEnv, localId: string, root: string | null, gitRoot: string | null, teamLinkedAt?: string | null,
 *   serverProjectId: string, client: ReturnType<import("./pro-client.mjs").createProClient>,
 *   ledger: ReturnType<typeof import("./pro-sync.mjs").openLedger>, force?: boolean, now?: Date,
 * }} opts
 * @returns {Promise<{ sent: boolean, reason?: string }>}
 * @throws {ProError} Only a purge (403 with `purge`).
 */
export async function publishPresence({ home, env, localId, root, gitRoot, teamLinkedAt = null, serverProjectId, client, ledger, force = false, now = now0() }) {
  const built = buildPresence({ home, env, localId, root, gitRoot, teamLinkedAt, now });
  if (!built) return { sent: false, reason: "no-git" };
  const self = readTeamState(home, localId, env).self;
  const lastAt = self.lastPushAt ? Date.parse(self.lastPushAt) : 0;
  const unchanged = self.lastHash === built.contentHash && self.lastPushOk === true;
  if (!force && unchanged && now.getTime() - lastAt < PRESENCE_REFRESH_MS) return { sent: false, reason: "unchanged" };
  // Fields were redacted one by one; this is the backstop. The head sha is hex that the scan would misread.
  const { head, ...rest } = built.body;
  if (scanForUpload(JSON.stringify({ ...rest, head: head ? { subject: head.subject } : null }), { envValues: loadEnvSecretValues(gitRoot) }).hit) {
    record(home, localId, env, now, false, "held: presence tripped the upload scan", null);
    return { sent: false, reason: "held" };
  }
  try {
    const deviceId = (await client.me())?.device?.id;
    if (typeof deviceId !== "string" || !DEVICE_ID_RE.test(deviceId)) {
      record(home, localId, env, now, false, "rejected: the server did not name this device", null);
      return { sent: false, reason: "rejected" };
    }
    const key = presenceKey(deviceId);
    // The first publish of the per-device key also tombstones the legacy one-per-account key, once:
    // the ledger row for it reads "-" afterwards.
    const targets = [
      { key, base: ledger.get(key)?.baseHash ?? null, done: false },
      { key: PRESENCE_KEY, base: ledger.get(PRESENCE_KEY)?.baseHash ?? null, done: ledger.get(PRESENCE_KEY)?.baseHash === "-", legacy: true },
    ];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const todo = targets.filter((t) => !t.done);
      if (todo.length === 0) break;
      const res = await client.push(
        serverProjectId,
        todo.map((t) => (t.legacy ? { key: t.key, kind: "presence", visibility: "team", base: t.base, hash: "-", deleted: true } : { key: t.key, kind: "presence", visibility: "team", base: t.base, hash: built.hash, body: built.wire })),
      );
      const results = Array.isArray(res.results) ? res.results : [];
      for (const t of todo) {
        const r = results.find((x) => x?.key === t.key);
        if (r?.status === "ok" && Number.isSafeInteger(r.seq)) {
          ledger.set(t.key, t.legacy ? "-" : built.hash, r.seq, "team");
          t.done = true;
        } else if (r?.status === "conflict" && r.server?.hash && Number.isSafeInteger(r.server.seq)) {
          // Another device of this person wrote since; the newer write wins, and a tombstone is already what the legacy key wants.
          if (t.legacy && r.server.deleted === true) {
            ledger.set(t.key, "-", r.server.seq, "team");
            t.done = true;
          } else t.base = r.server.deleted === true ? "-" : String(r.server.hash);
        } else if (!t.legacy) {
          record(home, localId, env, now, false, `rejected: ${r?.code ?? r?.status ?? "no result"}`, null);
          return { sent: false, reason: "rejected" };
        } else t.done = true;
      }
    }
    if (targets[0].done) {
      record(home, localId, env, now, true, null, built.contentHash);
      return { sent: true };
    }
    return { sent: false, reason: "conflict" };
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    if (err.purge) throw err;
    record(home, localId, env, now, false, `${err.code}: ${err.message}`.slice(0, 200), null);
    return { sent: false, reason: "error" };
  }
}

/** @param {string} home @param {string} id @param {NodeJS.ProcessEnv} env @param {Date} now @param {boolean} ok @param {string | null} error @param {string | null} hash */
function record(home, id, env, now, ok, error, hash) {
  updateTeamState(home, id, env, (s) => {
    s.self = { lastPushAt: now.toISOString(), lastPushOk: ok, lastError: error, lastHash: ok ? hash : s.self.lastHash };
  });
}

// ---------------------------------------------------------------------------------------------
// Strict reader for teammates' presence

/**
 * Parses and normalizes a teammate's presence. Server data is untrusted: the shape is checked
 * field by field, unknown keys (including the dropped `decisions`) are discarded, text loses its
 * control characters and is cut to its cap, and anything of the wrong type becomes empty.
 * @param {unknown} text
 */
export function validatePresence(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_PRESENCE_BYTES) return null;
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || Array.isArray(j) || j.v !== 1) return null;
  const str = (v, max) => {
    const s = plain(v);
    return s ? clip(s, max) : null;
  };
  const int = (v) => (Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000 ? v : 0);
  const iso = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
  const pathList = (v, cap) => (Array.isArray(v) ? v.map(safeRepoPath).filter(Boolean).slice(0, cap) : []);
  const branch = str(j.branch, TEXT_CAP.branch);
  const f = j.focus && typeof j.focus === "object" ? j.focus : null;
  const focusText = f ? str(f.text, TEXT_CAP.focus) : null;
  const sha = typeof j.head?.sha === "string" && /^[0-9a-f]{7,40}$/i.test(j.head.sha) ? j.head.sha.toLowerCase() : null;
  return {
    v: 1,
    updatedAt: iso(j.updatedAt),
    via: sanitizeVia(typeof j.via === "string" ? j.via : null) ?? null,
    branch,
    head: sha ? { sha, subject: str(j.head.subject, TEXT_CAP.subject) } : null,
    ahead: int(j.ahead),
    behind: int(j.behind),
    paths: pathList(j.paths, MAX_PATHS),
    focus: focusText
      ? { text: focusText, at: iso(f.at), paths: pathList(f.paths, MAX_PATHS), tags: normalizeTags(f.tags), source: f.source === "resume" ? "resume" : "focus" }
      : null,
    last: str(j.last, TEXT_CAP.last),
    plan: safeRepoPath(j.plan ?? ""),
    branches: (Array.isArray(j.branches) ? j.branches : [])
      .filter((b) => b && typeof b === "object" && typeof b.name === "string" && str(b.name, TEXT_CAP.branch))
      .slice(0, MAX_BRANCHES)
      .map((b) => ({ name: /** @type {string} */ (str(b.name, TEXT_CAP.branch)), intent: str(b.intent, TEXT_CAP.intent), firstSeen: iso(b.firstSeen), lastSeen: iso(b.lastSeen) })),
  };
}

/** Branch names that say nothing about shared work. @param {string | null | undefined} name */
export const isDefaultBranch = (name) => !name || DEFAULT_BRANCHES.has(name);
