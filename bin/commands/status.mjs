/**
 * `mental status` — derive git + latest Resume + open/deferred decisions + notes.
 * Writes `status/current.md` as a disposable cache. OKF files remain SoT.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../lib/atomic.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { primeGlance, withBundleMeta } from "../lib/meta-cache.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { refreshIndex } from "../lib/index.mjs";
import { gitSnapshot } from "../lib/git.mjs";
import {
  bundleName,
  capHeartbeatAttention,
  ensureSkeleton,
  latestJournalHandoff,
  listNotes,
  listOpenAttention,
  listOpenDecisions,
  localDate,
  renderStatus,
} from "../lib/okf.mjs";
import { printResult } from "../lib/output.mjs";
import { hookLine, teamSummary } from "../lib/team-related.mjs";

const STATUS_FILE = "status/current.md";
const STATUS_CAP = 20;

function compactAttention(a) {
  return {
    path: a.path,
    title: a.title,
    status: a.status,
    ...(a.kind ? { kind: a.kind } : {}),
    ...(a.from ? { from: a.from } : {}),
  };
}

function compactDecision(d) {
  return { path: d.path, title: d.title, status: d.status };
}

function compactNote(n) {
  const desc = n.description && n.description !== n.title ? n.description.slice(0, 120) : "";
  return { path: n.path, title: n.title, status: n.status, ...(desc ? { description: desc } : {}) };
}

function formatGit(git, gitRoot) {
  if (!gitRoot) return "Not a git repository.";
  const branch = git.branch || "(unknown branch)";
  const dirty = git.dirty ? "uncommitted changes" : "clean";
  const recent = git.recent.length ? git.recent.map((l) => `  ${l}`).join("\n") : "  (no commits)";
  return `${branch}; ${dirty}\n${recent}`;
}

function formatHuman(data) {
  const airItems = data.attention.filter((a) => a.status !== "later");
  const laterItems = data.attention.filter((a) => a.status === "later");
  const formatAtt = (a) => {
    const tag = a.kind || a.status;
    return `  - [${tag}] ${a.title} (${a.path})`;
  };
  const air = airItems.length === 0 ? "  none" : airItems.map(formatAtt).join("\n");
  const later = laterItems.length === 0 ? "  none" : laterItems.map(formatAtt).join("\n");
  const dec =
    data.openDecisions.length === 0
      ? "  none"
      : data.openDecisions.map((d) => `  - [${d.status}] ${d.title} (${d.path})`).join("\n");
  const notes =
    data.notes.length === 0
      ? "  none"
      : data.notes.map((n) => `  - ${n.title} (${n.path})`).join("\n");
  const laterBlock = laterItems.length ? [`later:`, later] : [];
  return [
    `root:    ${data.root}`,
    `mode:    ${data.mode}`,
    `git:     ${data.git.branch || "—"} ${data.git.dirty ? "(dirty)" : "(clean)"}`,
    `resume:  ${data.resume || "—"}`,
    `against: ${data.against || "—"}`,
    `now:     ${data.latestOutcome || "—"}`,
    `in the air:`,
    air,
    ...laterBlock,
    `unsettled:`,
    dec,
    `notes:`,
    notes,
  ].join("\n");
}

/**
 * Everything `mental status` reports, without writing anything.
 * @param {{ where: import("../lib/resolve.mjs").WhereData, home: string | null, env: NodeJS.ProcessEnv }} ctx
 */
function readStatus({ where, home, env }) {
  const root = catalogRoot(where);
  const git = gitSnapshot(where.gitRoot, { env });
  const okf = withBundleMeta({ home, env }, () => {
    if (!root) return { name: "", handoff: null, openDecisions: [], attention: [], notes: [] };
    primeGlance(root);
    return {
      name: bundleName(root, where.id || "project"),
      handoff: latestJournalHandoff(root),
      openDecisions: listOpenDecisions(root),
      attention: listOpenAttention(root),
      notes: listNotes(root),
    };
  });
  // One structured line for the session hook; never any teammate free text.
  let teamLine = null;
  try {
    teamLine = hookLine(teamSummary({ where, home, env, git, related: false }));
  } catch {
    teamLine = null;
  }
  return {
    name: okf.name,
    git: { branch: git.branch, dirty: git.dirty, recent: git.recent },
    resume: okf.handoff?.resume || "No journal yet — start work, then `mental journal` at the task boundary.",
    latestOutcome: okf.handoff?.outcome || "No journal sections yet.",
    against: okf.handoff?.against || null,
    attention: okf.attention,
    openDecisions: okf.openDecisions,
    notes: okf.notes,
    teamLine,
  };
}

/** @param {object} where @param {object | undefined} indexed @param {ReturnType<typeof readStatus>} status @param {boolean} [full] */
function statusPayload(where, indexed, { name, teamLine, ...status }, full = false) {
  const attentionCount = status.attention.length;
  const needYouCount = status.attention.filter((a) => a.status !== "later" && a.status !== "resolved").length;
  const openDecisionCount = status.openDecisions.length;
  const noteCount = status.notes.length;
  if (full) {
    return {
      ...where,
      ...(indexed ? { indexed } : {}),
      ...status,
      attentionCount,
      needYouCount,
      openDecisionCount,
      noteCount,
      truncated: false,
      statusFile: STATUS_FILE,
      ...(teamLine ? { teamLine } : {}),
    };
  }
  const attOrdered = capHeartbeatAttention(status.attention, STATUS_CAP);
  const attention = attOrdered.map(compactAttention);
  const openDecisions = status.openDecisions.slice(0, STATUS_CAP).map(compactDecision);
  const notes = status.notes.slice(0, STATUS_CAP).map(compactNote);
  const truncated =
    attentionCount > attention.length ||
    openDecisionCount > openDecisions.length ||
    noteCount > notes.length;
  return {
    ...where,
    ...(indexed ? { indexed } : {}),
    git: { branch: status.git.branch, dirty: status.git.dirty, recent: status.git.recent.slice(0, 3) },
    resume: status.resume,
    latestOutcome: status.latestOutcome,
    against: status.against,
    attention,
    openDecisions,
    notes,
    attentionCount,
    needYouCount,
    openDecisionCount,
    noteCount,
    truncated,
    ...(truncated ? { hint: "Compact view; pass --full for all items or use `mental list`." } : {}),
    statusFile: STATUS_FILE,
    ...(teamLine ? { teamLine } : {}),
  };
}

/**
 * Prints the `mental status` JSON for the session-start hook. It is read-only: hosts run that hook
 * for every session and some people run it for every subagent, so it must not create a binding,
 * write `status/current.md` or touch the search index.
 * @param {{ dir?: string | null, cwd?: string, home?: string | null, env?: NodeJS.ProcessEnv }} args
 * @param {{ write: (chunk: string) => unknown }} stdout
 */
export function printSessionStatus(args, stdout) {
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const asJson = { ...args, json: true };
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) return printResult(stdout, asJson, false, undefined, resolved.error);
  const { data: where } = resolved;
  printResult(stdout, asJson, true, statusPayload(where, undefined, readStatus({ where, home, env })));
}

/** Writes the snapshot unless only its timestamp would change, so repeated calls do not churn a synced file. */
function writeSnapshot(root, render, now) {
  const file = join(root, STATUS_FILE);
  let current = "";
  try {
    current = readFileSync(file, "utf8");
  } catch {
    // first snapshot
  }
  const written = current.match(/^timestamp: "?([^"\r\n]+)"?$/m)?.[1];
  if (written && render(written) === current) return;
  writeAtomic(file, render(now.toISOString()));
}

/**
 * @param {{ json: boolean, dir?: string, cwd?: string, home?: string, env?: NodeJS.ProcessEnv }} args
 * @returns {number}
 */
export function cmdStatus(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: true });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }

  const { data: where } = resolved;
  const now = new Date();
  // `bundleName` reads index.md, so it runs only for a bundle that still needs its first files.
  if (!existsSync(join(where.root, "index.md")) || !existsSync(join(where.root, STATUS_FILE))) {
    ensureSkeleton(where.root, { name: bundleName(where.root, where.id || "project"), now });
  }
  const status = readStatus({ where, home, env });
  writeSnapshot(
    where.root,
    (ts) =>
      renderStatus({
        name: status.name,
        date: localDate(now),
        ts,
        now: status.latestOutcome,
        inFlight: formatGit(status.git, where.gitRoot),
        decisions: status.openDecisions.map((d) => ({ title: d.title, file: d.file, status: d.status })),
        attention: status.attention.map((a) => ({ title: a.title, file: a.file, status: a.status, kind: a.kind })),
        notes: status.notes.map((n) => ({ title: n.title, file: n.file, status: n.status, description: n.description })),
        resume: status.resume,
        against: status.against,
      }),
    now,
  );
  printResult(stdout, args, true, statusPayload(where, refreshIndex(where, home, env), status, args.flags?.full === true), undefined, formatHuman);
  return 0;
}
