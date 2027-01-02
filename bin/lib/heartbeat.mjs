/**
 * TTY no-args surface: print where you left off, then exit.
 * Not a standing session. UUID / root / index live on `where` and `doctor`.
 */
import { resolveBundle } from "./resolve.mjs";
import { gitSnapshot, worktreeNameOf } from "./git.mjs";
import {
  ATTENTION_HEARTBEAT_CAP,
  DECISION_HEARTBEAT_CAP,
  capHeartbeatAttention,
  latestJournalHandoff,
  listDecidedGuardrails,
  listOpenAttention,
  splitAttention,
  listOpenDecisions,
  localDate,
  recentSessionResumes,
} from "./okf.mjs";
import { primeGlance, withBundleMeta } from "./meta-cache.mjs";
import { brandMark } from "./output.mjs";
import { heartbeatDelta, countParkHopsSinceMs, localDayStartMs } from "./delta.mjs";
import { readWatermark } from "./watermark.mjs";
import { isFeatureOn } from "./config.mjs";
import { failureItems } from "./failures.mjs";
import { heartbeatTrack } from "./time.mjs";
import { scanExpired, scanStale, STALE_DAYS_DEFAULT } from "./stale.mjs";
import { openAttentionFingerprint, readTriageCache } from "./triage.mjs";
import { PERSONAL_LOCAL_ID, syncProblem } from "./pro-run.mjs";
import { formatTeamLine, hookLine, teamSummary } from "./team-related.mjs";

export { ATTENTION_HEARTBEAT_CAP, DECISION_HEARTBEAT_CAP };

/** Max stale rows listed per kind on the default compact heartbeat; `--full` lists up to 5. */
export const STALE_HEARTBEAT_CAP = 2;
const STALE_FULL_CAP = 5;
const COMPACT_ATTENTION_CAP = 5;
const COMPACT_DECISION_CAP = 3;
const COMPACT_GUARDRAIL_CAP = 3;
const COMPACT_REF_CAP = 1;
const COMPACT_TITLE_MAX = 80;

function trimTitle(s) {
  const t = String(s || "");
  return t.length > COMPACT_TITLE_MAX ? `${t.slice(0, COMPACT_TITLE_MAX - 1)}…` : t;
}

/** Repeated failures listed on the heartbeat. `mental distill` has the rest. */
const FAILURE_CAP = 2;

/**
 * Open/deferred decisions and open/later attention older than `days`, oldest first.
 * @param {string | null} root
 * @param {Date} [now]
 * @param {number} [days]
 * @param {number} [cap]
 * @param {boolean} [compact]
 */
export function collectStale(root, now = new Date(), days = STALE_DAYS_DEFAULT, cap = STALE_HEARTBEAT_CAP, compact = false) {
  const empty = { days, count: 0, decisions: [], attention: [] };
  if (!root) return empty;
  const scan = scanStale(root, { days, now });
  const rows = (items) =>
    items
      .slice()
      .sort((a, b) => a.ageMs - b.ageMs)
      .map((i) => ({
        path: i.path,
        title: compact ? trimTitle(i.title) : i.title,
        status: i.status,
        ageDays: Math.floor((now.getTime() - i.ageMs) / 86400000),
      }));
  const decisions = rows(scan.decisions);
  const attention = rows(scan.attention);
  return {
    days,
    count: decisions.length + attention.length,
    decisions: decisions.slice(0, cap),
    attention: attention.slice(0, cap),
  };
}

/** JSON keys agents may pass to `--fields`. */
export const HEARTBEAT_JSON_FIELDS = [
  "id",
  "mode",
  "git",
  "gitRoot",
  "handoff",
  "sessions",
  "against",
  "attention",
  "openDecisions",
  "attentionCount",
  "needYouCount",
  "freshEyesCount",
  "agingCount",
  "directionCount",
  "openDecisionCount",
  "needsEyes",
  "needsEyesCount",
  "later",
  "laterCount",
  "guardrails",
  "guardrailCount",
  "hopsToday",
  "delta",
  "stale",
  "triage",
  "expired",
  "failures",
  "track",
  "team",
  "sync",
];

/**
 * Home mode without a UUID is `~/.mental/projects` (parent), not a bundle.
 * Glance (search/list/show) must not walk that parent.
 * @param {{ id?: string | null, mode?: string }} where
 */
export function isBundleRoot(where) {
  if (where.mode === "env" || where.mode === "local" || where.mode === "personal") return true;
  return Boolean(where.id);
}

/**
 * Catalog root for search/list/show, or null when unbound home.
 * @param {{ id?: string | null, mode?: string, root?: string }} where
 * @returns {string | null}
 */
export function catalogRoot(where) {
  return isBundleRoot(where) && where.root ? where.root : null;
}

/**
 * @param {{ date: string, time?: string | null }} when
 * @param {Date} [now]
 */
export function formatWhen(when, now = new Date()) {
  if (!when?.date) return null;
  const today = localDate(now);
  if (when.date === today) return when.time || "today";
  const [y, m, d] = when.date.split("-").map(Number);
  const then = new Date(y, m - 1, d);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((start.getTime() - then.getTime()) / 86400000);
  if (days === 1) return "yesterday";
  if (days > 1 && days < 14) return `${days}d ago`;
  return when.date;
}

/**
 * @param {object} args
 * @param {{ pingTrack?: boolean, where?: object | null, team?: boolean, full?: boolean }} [opts]
 *        Dashboard HTTP passes pingTrack: false so polling does not refresh last_seen, and
 *        team: false so a panel poll never uses up the teammate rows an agent should see once.
 */
export function collectHeartbeat(args, { pingTrack = true, where: whereOverride = null, team = true, full = Boolean(args?.flags?.full) } = {}) {
  let where = whereOverride;
  if (!where) {
    const resolved = resolveBundle({
      cwd: args.cwd ?? process.cwd(),
      home: args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null,
      env: args.env ?? process.env,
      dir: args.dir ?? null,
      write: false,
    });
    if (!resolved.ok) return { ok: false, error: resolved.error };
    where = resolved.data;
  }

  const git = gitSnapshot(where.gitRoot, { env: args.env ?? process.env });
  const root = isBundleRoot(where) && where.root ? where.root : null;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  return withBundleMeta({ home, env: args.env ?? process.env }, () => {
    if (root) primeGlance(root);
    return collectHeartbeatBody(args, where, git, root, { pingTrack, team, full });
  });
}

function compactGit(git) {
  const dirtyCount = git.porcelain ? git.porcelain.trim().split(/\r?\n/).filter(Boolean).length : 0;
  return {
    branch: git.branch,
    dirty: git.dirty,
    ...(dirtyCount > 0 ? { dirtyCount } : {}),
    recent: (git.recent || []).slice(0, 3),
  };
}

function compactAttentionRow(a) {
  return {
    path: a.path,
    title: trimTitle(a.title),
    status: a.status,
    ...(a.kind ? { kind: a.kind } : {}),
    ...(a.from ? { from: a.from } : {}),
  };
}

function compactRefRow(a) {
  return { path: a.path, title: trimTitle(a.title), status: a.status };
}

function compactDecisionRow(d) {
  return { path: d.path, title: trimTitle(d.title), status: d.status };
}

function compactGuardrailRow(g) {
  const { file, timestamp, status, title, ...rest } = g;
  return { ...rest, title: trimTitle(title) };
}

const COMPACT_SESSION_KEY_MAX = 36;
const COMPACT_SESSION_RESUME_MAX = 64;

function trimText(s, max) {
  const t = String(s || "");
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function compactSessionRow(s) {
  return {
    key: trimText(s.key, COMPACT_SESSION_KEY_MAX),
    ...(s.branch ? { branch: trimText(s.branch, COMPACT_SESSION_KEY_MAX) } : {}),
    ...(s.worktree ? { worktree: trimText(s.worktree, COMPACT_SESSION_KEY_MAX) } : {}),
    ...(s.via ? { via: s.via } : {}),
    resume: trimText(s.resume, COMPACT_SESSION_RESUME_MAX),
    when: s.when?.time ? `${s.when.date} ${s.when.time}` : s.when?.date || null,
    ...(s.current ? { current: true } : {}),
  };
}

function collectHeartbeatBody(args, where, git, root, { pingTrack, team, full }) {
  const handoff = root
    ? latestJournalHandoff(root)
    : { resume: null, outcome: null, file: null, when: null, against: null, via: null };
  const openDecisions = root ? listOpenDecisions(root) : [];
  const attentionAll = root ? listOpenAttention(root) : [];
  const attCap = full ? ATTENTION_HEARTBEAT_CAP : COMPACT_ATTENTION_CAP;
  const attentionFull = capHeartbeatAttention(attentionAll, attCap);
  const needsEyesAll = attentionAll.filter((a) => a.kind === "verify");
  const laterAll = attentionAll.filter((a) => a.status === "later");
  const split = splitAttention(attentionAll);
  const guardrailsAll = root ? listDecidedGuardrails(root) : [];
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const wm = where.id && home ? readWatermark(home, where.id, env) : null;
  const delta = heartbeatDelta(root, wm?.at ?? null);
  const hopsToday = root ? countParkHopsSinceMs(root, localDayStartMs()) : 0;

  const decCap = full ? DECISION_HEARTBEAT_CAP : COMPACT_DECISION_CAP;
  const staleCap = full ? STALE_FULL_CAP : STALE_HEARTBEAT_CAP;
  const attention = full ? attentionFull : attentionFull.map(compactAttentionRow);
  const needsEyes = full ? needsEyesAll.slice(0, ATTENTION_HEARTBEAT_CAP) : needsEyesAll.slice(0, COMPACT_REF_CAP).map(compactRefRow);
  const later = full ? laterAll.slice(0, ATTENTION_HEARTBEAT_CAP) : laterAll.slice(0, COMPACT_REF_CAP).map(compactRefRow);

  /** @type {Record<string, unknown>} */
  const data = {
    id: where.id ?? null,
    mode: where.mode,
    git: full ? git : compactGit(git),
    gitRoot: where.gitRoot,
    handoff,
    against: handoff.against ?? null,
    attention,
    openDecisions: (full ? openDecisions : openDecisions.map(compactDecisionRow)).slice(0, decCap),
    attentionCount: attentionAll.length,
    needYouCount: split.needYou,
    freshEyesCount: split.freshEyes,
    agingCount: split.aging,
    directionCount: split.directions,
    openDecisionCount: openDecisions.length,
    needsEyes,
    needsEyesCount: needsEyesAll.length,
    later,
    laterCount: laterAll.length,
    guardrails: (full ? guardrailsAll : guardrailsAll.map(compactGuardrailRow)).slice(0, full ? DECISION_HEARTBEAT_CAP : COMPACT_GUARDRAIL_CAP),
    guardrailCount: guardrailsAll.length,
    hopsToday,
    delta,
    stale: collectStale(root, new Date(), STALE_DAYS_DEFAULT, staleCap, !full),
  };
  const expired = root ? scanExpired(root) : [];
  if (expired.length) data.expired = { count: expired.length, items: expired.slice(0, staleCap) };

  // Parallel sessions: show per-branch/worktree/session resume points when >1 distinct session is active
  // (or when the latest overall handoff belongs to a different branch/worktree than this checkout).
  if (root) {
    const currentWorktree = worktreeNameOf(where.gitRoot);
    const rawSessions = recentSessionResumes(root, {
      currentBranch: git.branch,
      currentWorktree,
      cap: full ? 8 : 3,
    });
    const differsFromCurrent =
      rawSessions.length === 1 &&
      Boolean(
        (git.branch && rawSessions[0].branch && rawSessions[0].branch !== git.branch) ||
        (currentWorktree && rawSessions[0].worktree !== currentWorktree),
      );
    if (rawSessions.length >= 2 || differsFromCurrent) {
      data.sessions = full ? rawSessions : rawSessions.map(compactSessionRow);
    }
  }

  // Compact triage summary: aged30 computed in-memory (0.1ms); likelyDone read from idle/triage cache (0 git spawns).
  if (root) {
    const cutoff30 = Date.now() - 30 * 86_400_000;
    const aged30 = attentionAll.reduce((n, a) => {
      const ms = a.timestamp ? Date.parse(a.timestamp) : NaN;
      return !Number.isNaN(ms) && ms < cutoff30 ? n + 1 : n;
    }, 0);
    const shortHead = Array.isArray(git.recent) && git.recent[0] ? String(git.recent[0]).split(/\s+/)[0] : null;
    const openFingerprint = openAttentionFingerprint(attentionAll.map((a) => a.path));
    const cachedTriage = readTriageCache({ root, home, env, gitHead: shortHead, openFingerprint });
    const likelyDone = cachedTriage?.likelyDone || 0;
    if (aged30 > 0 || likelyDone > 0) {
      data.triage = {
        aged30,
        ...(likelyDone > 0 ? { likelyDone } : {}),
      };
    }
  }

  const failures = root ? failureItems({ where: { ...where, root }, home, env }) : [];
  if (failures.length) data.failures = { count: failures.length, items: failures.slice(0, FAILURE_CAP).map((f) => ({ message: f.body, why: f.why })) };

  if (team && root) {
    const summary = teamSummary({ where, home, env, git });
    if (summary) data.team = summary;
  }
  const sync = home && root ? syncProblem(home, where.id ?? PERSONAL_LOCAL_ID, env) : null;
  if (sync) data.sync = sync;

  if (root && home && isBundleRoot(where) && isFeatureOn(home, "track", where.id || null)) {
    const track = heartbeatTrack(root, {
      pingFocused: pingTrack,
      hopsToday,
      hopToday: Boolean(handoff?.when?.date && handoff.when.date === localDate()),
    });
    if (track.ok) data.track = track.data;
  }

  return { ok: true, data };
}

function formatAirItem(a) {
  const tag = a.kind || a.status || "open";
  return `  [${tag}] ${a.title}`;
}

function extraLine(shown, total) {
  if (total <= shown) return "";
  return `\n  (+${total - shown} more)`;
}

/**
 * @param {Extract<ReturnType<typeof collectHeartbeat>, { ok: true }>["data"]} data
 * @param {Date} [now]
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ plain?: boolean, flags?: Record<string, string | boolean> }} [args]
 */
export function formatHeartbeat(data, now = new Date(), env = process.env, args = {}) {
  const resume =
    data.handoff.resume ||
    "No journal yet — start work, then `mental journal` at the task boundary.";
  const outcome = data.handoff.outcome || "—";
  const stale = data.handoff.when ? formatWhen(data.handoff.when, now) : null;
  const nowLine = stale ? `${outcome}  (${stale})` : outcome;
  const gitLine = data.gitRoot
    ? `${data.git.branch || "(unknown)"} ${data.git.dirty ? "(dirty)" : "(clean)"}`
    : "not a git repo";
  const recent = data.git.recent?.[0] ? `\n        ${data.git.recent[0]}` : "";
  const against = data.against || data.handoff?.against;
  const attention = data.attention ?? [];
  const attentionTotal = data.attentionCount ?? attention.length;
  const shown = attention.slice(0, ATTENTION_HEARTBEAT_CAP);
  const eyes = shown.filter((a) => a.kind === "verify");
  const laterShown = shown.filter((a) => a.status === "later" && a.kind !== "verify");
  const rest = shown.filter((a) => a.kind !== "verify" && a.status !== "later");
  const eyesTotal = data.needsEyesCount ?? eyes.length;
  const laterTotal = data.laterCount ?? laterShown.length;
  const extraEyes =
    eyes.length && rest.length === 0 && laterShown.length === 0 ? extraLine(eyes.length, attentionTotal) : "";
  const extraLater = !rest.length && laterShown.length ? extraLine(shown.length, attentionTotal) : "";
  const extraAir =
    rest.length || (eyes.length === 0 && laterShown.length === 0)
      ? extraLine(shown.length, attentionTotal)
      : "";
  const eyesBlock =
    eyesTotal > 0
      ? ["Needs eyes", eyes.length === 0 ? "  none" : eyes.map(formatAirItem).join("\n") + extraEyes]
      : [];
  const laterBlock =
    laterTotal > 0
      ? [
          "Later",
          laterShown.length === 0
            ? "  none"
            : laterShown.map(formatAirItem).join("\n") + extraLater,
        ]
      : [];
  const air = attentionTotal === 0 ? "  none" : rest.map(formatAirItem).join("\n") + extraAir || "  none";
  const decisions = data.openDecisions ?? [];
  const decisionTotal = data.openDecisionCount ?? decisions.length;
  const shownDecisions = decisions.slice(0, DECISION_HEARTBEAT_CAP);
  const extraDec = extraLine(shownDecisions.length, decisionTotal);
  const open =
    decisionTotal === 0
      ? "  none"
      : shownDecisions.map((d) => `  [${d.status}] ${d.title}`).join("\n") + extraDec;
  const guardrails = data.guardrails ?? [];
  const guardTotal = data.guardrailCount ?? guardrails.length;
  const shownGuard = guardrails.slice(0, DECISION_HEARTBEAT_CAP);
  const settled =
    guardTotal === 0
      ? []
      : ["Settled", shownGuard.map((g) => `  ${g.title}${g.expired ? " (past its date)" : ""}`).join("\n") + extraLine(shownGuard.length, guardTotal)];
  const parks = data.hopsToday ?? data.delta?.parks ?? 0;
  const staleData = data.stale;
  const staleBlock =
    staleData && staleData.count > 0
      ? [
          `Stale (> ${staleData.days}d) — resolve, decide, or supersede`,
          ...[...(staleData.decisions ?? []), ...(staleData.attention ?? [])].map(
            (s) => `  [${s.status}] ${s.title} (${s.ageDays}d)`,
          ),
          ...(staleData.count >
          (staleData.decisions?.length ?? 0) + (staleData.attention?.length ?? 0)
            ? [`  (+${staleData.count - (staleData.decisions?.length ?? 0) - (staleData.attention?.length ?? 0)} more — mental doctor)`]
            : []),
        ]
      : [];

  const expiredBlock = data.expired
    ? [
        "Past its date — confirm with a new --until, or mark obsolete",
        data.expired.items.map((e) => `  ${e.title} (${e.until})`).join("\n") + extraLine(data.expired.items.length, data.expired.count),
      ]
    : [];

  const failureBlock = data.failures
    ? [
        "Keeps failing — write down the fix with mental distill",
        data.failures.items.map((f) => `  ${f.message} (${f.why})`).join("\n") + extraLine(data.failures.items.length, data.failures.count),
      ]
    : [];

  const sessionsBlock =
    Array.isArray(data.sessions) && data.sessions.length > 0
      ? [
          "Sessions",
          ...data.sessions.map((s) => {
            const label = s.branch && s.worktree ? `${s.branch}@${s.worktree}` : s.branch || s.worktree || s.key;
            const mark = s.current ? "*" : " ";
            const whenStr = typeof s.when === "string" ? s.when : formatWhen(s.when, now) || "";
            return ` ${mark}[${label}] ${s.resume}${whenStr ? ` (${whenStr})` : ""}`;
          }),
        ]
      : [];

  const lines = [`${brandMark(env, args)} ${resume}`];
  if (against) lines.push(`Against ${against}`);
  // Structured facts only: a teammate's own words never reach the human heartbeat.
  const teamText = data.team ? hookLine(data.team) : null;
  const syncWarn = data.sync ? `Sync    ${data.sync.message} (${data.sync.code})` : null;
  const selfWarn = !syncWarn && data.team?.self?.lastPushOk === false ? `Team    your teammates do not see what you do now: ${data.team.self.lastError ?? "the last try failed"}` : null;
  lines.push("", `Now     ${nowLine}`, `Git     ${gitLine}${recent}`, `Hops    ${parks}`, ...(teamText ? [formatTeamLine(teamText)] : []), ...(selfWarn ? [selfWarn] : []), ...(syncWarn ? [syncWarn] : []), ...sessionsBlock, ...eyesBlock, "In the air", air, ...laterBlock, "Unsettled", open, ...settled, ...staleBlock, ...expiredBlock, ...failureBlock);
  return lines.join("\n");
}
