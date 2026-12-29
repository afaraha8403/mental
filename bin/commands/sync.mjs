/**
 * `mental sync [--project <id>] [--background] [--confirm-deletes] [--accept-deletes | --keep-restored]` — push and pull journal hops,
 * decisions, attention, notes and status with Mental Pro.
 */
import { forgetLedger } from "../lib/pro-ledger.mjs";
import { BACKGROUND_INTERVAL_MS, acquireSyncLock, failedState, readSyncState, resolveProTarget, setTargetLink, syncBusy, waitForBackgroundTurn, writeSyncState } from "../lib/pro-run.mjs";
import { getRemoteUrl, normalizeOrigin } from "../lib/git.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { createProClient, formatGraceDate, ProError, resolveStoredServer } from "../lib/pro-client.mjs";
import { syncIcon } from "../lib/pro-icon.mjs";
import { proLog } from "../lib/pro-log.mjs";
import { linkPersonal, linkRepoByOrigin, verifyProject } from "../lib/pro-link.mjs";
import { RESTORED_DELETED, syncHops } from "../lib/pro-sync.mjs";
import { publishPresence } from "../lib/team-presence.mjs";
import { projectCacheDir } from "../lib/pro-team.mjs";
import { chooseProfile, pinTarget } from "../lib/pro-profile.mjs";
import { loadProCredentials, proEnabled, saveProSnapshot } from "../lib/pro.mjs";
import { rotateIfDue } from "../lib/pro-rotate.mjs";

const SERVER_PROJECT_RE = /^prj_[A-Za-z0-9]{20}$/;
/** A background run reads every file, not just the changed ones, this often. */
const FULL_CHECK_MS = 24 * 60 * 60_000;

/** What a person does who has not joined the team sync. */
export const JOIN_HINT = "Run `mental team join`";

/**
 * What a person should know about the team sync: that it stopped, that they can join, or that notes wait.
 * @param {import("../lib/pro-team.mjs").TeamInfo | null | undefined} t
 * @returns {string[]}
 */
export function teamLines(t) {
  if (!t) return [];
  const lines = [];
  if (t.reason === "not_joined") lines.push(`${t.repository} has team sync, and you have not joined. Nothing of yours is shared. ${JOIN_HINT} to look at it.`);
  else if (t.reason === "folder") lines.push("The folder with your teammates' notes could not be emptied. The next sync tries again.");
  else if (t.state !== "on" && t.reason !== "off") lines.push(`team sync of ${t.repository}: ${t.message ?? t.reason}.${t.url ? ` Open ${t.url}` : ""}`);
  const { copies, withdrawals, reason } = t.waiting;
  const why = { team_space_full: "the team's space is full", retrying: "Mental tries again soon", null: "on their way" }[String(reason)] ?? "team sync is stopped";
  if (withdrawals) lines.push(`${withdrawals} note(s) that you took back are still with the team (${why})`);
  if (copies) lines.push(`${copies} of your note(s) have not reached the team yet (${why})`);
  return lines;
}

/**
 * Human text of one sync result.
 * @param {any} d
 */
export function formatSync(d) {
  const lines = [`synced ${d.project.name} (${d.project.serverProjectId}): pushed ${d.pushed}, pulled ${d.pulled}`];
  if (d.linked !== "existing-link") lines.push(`linked: ${d.linked}`);
  const r = d.records;
  if (r?.deletedRemote) lines.push(`deleted on the server: ${r.deletedRemote}`);
  if (r?.deletedLocal) lines.push(`deleted here (deleted on another device): ${r.deletedLocal}`);
  if (r?.restored) lines.push(`kept the server's edited copy instead of deleting: ${r.restored}`);
  if (r?.conflicts) lines.push(`conflicts: ${r.conflicts} — your version is under conflicts/, see the "Sync conflict" attention item(s)`);
  if (d.paused) lines.push(`pushes paused: Pro ended${d.paused.graceUntil ? `; syncing is read-only until ${formatGraceDate(d.paused.graceUntil)}` : ""}; pulls still work. ${d.paused.count} record(s) wait to be sent when Pro is active again.`);
  if (d.deletesHeld) lines.push(`${d.deletesHeld} delete(s) held back, not sent. Run \`mental sync --confirm-deletes\` if you meant to delete them.`);
  if (d.pullDeletesHeld) lines.push(`pull_deletes_held: ${d.pullDeletesHeld} delete(s) from other devices not applied here. Run \`mental sync --confirm-deletes\` to apply them (the files move to conflicts/deleted/).`);
  if (d.peers && (d.peers.written || d.peers.removed)) lines.push(`teammates: ${d.peers.written} record(s) stored, ${d.peers.removed} removed (read-only cache outside your project files)`);
  if (d.icon) lines.push(`repository picture: ${d.icon}`);
  lines.push(...teamLines(d.team));
  if (d.rejected) lines.push(`rejected by server or invalid: ${d.rejected}`);
  for (const x of (d.rejectedRecords ?? []).slice(0, 20)) lines.push(`rejected ${x.key} (${x.reason})`);
  if ((d.rejectedRecords ?? []).length > 20) lines.push(`…and ${d.rejectedRecords.length - 20} more rejected records`);
  if (d.quotaExceeded?.count) lines.push(`quota exceeded: ${d.quotaExceeded.count} record(s) not stored on the server (keys ${d.quotaExceeded.keys.join(", ")}); local files untouched`);
  if (d.partial) lines.push(`pull stopped early (${d.partial}); run \`mental sync\` again to continue`);
  for (const h of d.held) lines.push(`held back ${h.date} ${h.time ?? ""} (${h.kinds.join(", ")}) — never sent`.replace("  ", " "));
  const restored = (d.heldRecords ?? []).filter((h) => h.kinds.includes(RESTORED_DELETED));
  for (const h of (d.heldRecords ?? []).filter((x) => !restored.includes(x))) lines.push(`held back ${h.path} (${h.kinds.join(", ")}) — never sent`);
  for (const h of restored) lines.push(`held back ${h.path} (${RESTORED_DELETED}) — restored from a backup, but another device deleted it`);
  if (restored.length) lines.push(`${restored.length} restored file(s) held. Run \`mental sync --accept-deletes\` to apply the delete (the files move to conflicts/deleted/), or \`mental sync --keep-restored\` to keep them and re-create the records.`);
  return lines.join("\n");
}

/**
 * One sync of a linked project. The caller holds the project's sync lock.
 * Presence is published by background runs only, which the CLI starts itself after commands and
 * `mental focus`; a manual foreground `mental sync` leaves it alone.
 * @param {{ home: string, env: NodeJS.ProcessEnv, client: ReturnType<typeof createProClient>, target: import("../lib/pro-run.mjs").ProTarget, serverProjectId: string, lock: import("../lib/pro-run.mjs").SyncLock, confirmDeletes?: boolean, acceptDeletes?: boolean, keepRestored?: boolean, background?: boolean, full?: boolean }} opts
 * @throws {ProError}
 */
export async function syncLinkedProject({ home, env, client, target, serverProjectId, lock, confirmDeletes = false, acceptDeletes = false, keepRestored = false, background = false, full = true }) {
  const { root, gitRoot } = target.where;
  const r = await syncHops({
    home, env, localId: target.localId, root, gitRoot, serverProjectId, client, lock, full,
    concepts: { personal: target.personal, confirmDeletes, acceptDeletes, keepRestored },
    restoredAt: target.restoredAt ?? null,
    projectDir: target.personal ? null : projectCacheDir(home, env, serverProjectId),
  });
  if (background && r.team?.state === "on") {
    await publishPresence({ home, env, localId: target.localId, root, gitRoot, shared: r.shared, scope: r.scope, serverProjectId, client, lock });
  }
  return r;
}

/**
 * @param {object} args
 * @param {{ stdout?: NodeJS.WritableStream }} [io]
 * @returns {Promise<number>}
 */
export async function cmdSync(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const env = args.env ?? process.env;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const cwd = args.cwd ?? process.cwd();
  const background = args.flags?.background === true;
  // A background run never confirms deletes: only a person typing the flag does.
  const confirmDeletes = !background && args.flags?.["confirm-deletes"] === true;
  // Settling restored files is a person's decision too, so a background run never does it.
  const acceptDeletes = !background && args.flags?.["accept-deletes"] === true;
  const keepRestored = !background && args.flags?.["keep-restored"] === true;
  /** @type {string[]} */
  const warnings = [];
  const log = home && proEnabled(home) ? proLog(home, env, background ? "sync --background" : "sync") : () => {};
  // A background run has no screen: the log is the only place that says why it stopped.
  const fail = (error, code = 1, stack = undefined) => {
    log({ event: "sync", ok: false, code: error.code, message: error.message, stack });
    printResult(stdout, { ...args, warnings }, false, undefined, error);
    return background ? 0 : code;
  };

  if (acceptDeletes && keepRestored) {
    return fail({ code: "usage", message: "--accept-deletes and --keep-restored cannot be used together.", hint: "Pick one: apply the deletes, or keep the restored files." }, EXIT_USAGE);
  }
  const flagProject = args.flags?.project;
  if (flagProject !== undefined && (typeof flagProject !== "string" || !SERVER_PROJECT_RE.test(flagProject))) {
    return fail({ code: "usage", message: "--project must be a Pro project id like prj_… (20 letters or digits).", hint: "mental sync --project prj_xxxxxxxxxxxxxxxxxxxx" }, EXIT_USAGE);
  }
  if (!home || !proEnabled(home)) {
    return fail({ code: "not-logged-in", message: "Not logged in to Mental Pro.", hint: "Run `mental login`." });
  }
  let resolved = resolveProTarget({ cwd, home, env, dir: args.dir ?? null, write: !background });
  if (!resolved.ok) return fail(resolved.error);
  const localId = resolved.data.localId;
  const afterWrite = background && (await waitForBackgroundTurn(home, localId, env));
  // A background run that found another one leaves the work to it, unless a write waits to be sent.
  const lock = await acquireSyncLock(home, localId, env, background ? { waitMs: afterWrite ? BACKGROUND_INTERVAL_MS : 0 } : {});
  if (!lock) {
    const busy = syncBusy();
    if (!background) return fail({ code: busy.code, message: busy.message, hint: busy.hint });
    log({ event: "sync", ok: true, skipped: busy.code });
    return 0;
  }
  try {
    // The run that just ended may have linked, unlinked or restored this project.
    resolved = resolveProTarget({ cwd, home, env, dir: args.dir ?? null });
    if (!resolved.ok) return fail(resolved.error);
    return await run(resolved.data);
  } finally {
    lock.release();
  }

  /** @param {import("../lib/pro-run.mjs").ProTarget} target */
  async function run(target) {
    // The binding's pinned profile, else the default. Never another profile's token.
    const choice = chooseProfile(home, { pinned: target.proProfile ?? null });
    if (!choice.ok) return fail(choice.error, choice.error.code === "usage" ? EXIT_USAGE : 1);
    const { creds, name: profile } = choice;
    const prev = readSyncState(home, localId, env);
    const age = Date.now() - Date.parse(prev?.fullAt ?? "");
    const full = !background || !(age >= 0 && age < FULL_CHECK_MS);
    /** @type {import("../lib/pro-run.mjs").SyncState} */
    let state = { at: new Date().toISOString(), mode: background ? "background" : "foreground", ok: false, error: null, serverProjectId: target.serverProjectId, pushed: 0, pulled: 0, rejected: 0, held: [], heldRecords: [], deletesHeld: 0, pullDeletesHeld: 0, rejectedRecords: [], quotaExceeded: { count: 0, keys: [] }, partial: null, fullAt: prev?.fullAt ?? null, icon: prev?.serverProjectId === target.serverProjectId ? (prev?.icon ?? null) : null };
    /** @param {ProError} err */
    const failRun = (err, stack = undefined) => {
      writeSyncState(home, localId, env, failedState(prev, state, err));
      return fail({ code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) }, err.code === "project-ambiguous" ? EXIT_USAGE : 1, stack);
    };
    let server;
    try {
      const resolvedServer = resolveStoredServer(env, creds);
      server = resolvedServer.server;
      if (resolvedServer.warning && !background) warnings.push(resolvedServer.warning);
    } catch (err) {
      if (!(err instanceof ProError)) throw err;
      return fail({ code: err.code, message: err.message }, EXIT_USAGE);
    }
    if (!choice.pinned) pinTarget(home, target, profile);
    // Renew the token when it is 7 days old, before the first request that uses it (Appendix F7).
    let token = creds.token;
    try {
      const renewed = await rotateIfDue({ home, profile, server, log });
      token = renewed.creds.token;
      if (renewed.warning && !background) warnings.push(renewed.warning);
    } catch (err) {
      if (!(err instanceof ProError)) throw err;
      return failRun(err);
    }
    const base = createProClient({ server, token, reloadToken: () => loadProCredentials(home, profile)?.token ?? null, log });
    /** @type {Promise<any> | null} */
    let asked = null;
    // Who the account is does not change during one run, so it is asked at most once.
    const client = { ...base, me: () => (asked ??= base.me()) };
    /** Refreshes the cached Pro state that `mental pro status` shows. Best effort, foreground only. */
    const refreshPro = async () => {
      if (background) return;
      try {
        saveProSnapshot(home, profile, (await client.me()).pro);
      } catch {
        // the cache stays as it was
      }
    };
    try {
      // Same check as `project link --project`: the project must be visible here and of the right kind.
      if (flagProject) await verifyProject(client, flagProject, { personal: target.personal });
      let serverProjectId = flagProject ?? target.serverProjectId;
      let linked = flagProject ? "flag" : "existing-link";
      if (!serverProjectId) {
        if (background) throw new ProError("not-linked", "Project is not linked yet. Run `mental sync` once in the foreground.");
        let found;
        if (target.personal) {
          found = await linkPersonal(client, { name: target.name, create: false });
        } else {
          const { gitRoot } = target.where;
          const origin = target.origin ?? normalizeOrigin(gitRoot ? getRemoteUrl(gitRoot, "origin", { env }) : null);
          found = await linkRepoByOrigin(client, { name: target.name, origin, create: true });
        }
        serverProjectId = found.id;
        linked = found.how;
      }
      if (serverProjectId !== target.serverProjectId) {
        if (target.serverProjectId) forgetLedger(home, localId, target.serverProjectId, env);
        target = setTargetLink(home, target, serverProjectId);
      }
      state.serverProjectId = serverProjectId;
      const r = await syncLinkedProject({ home, env, client, target, serverProjectId, lock, confirmDeletes, acceptDeletes, keepRestored, background, full });
      // The same rhythm as the check of every file: always by hand, once a day in the background.
      const icon = full && !target.personal && target.where.gitRoot
        ? await syncIcon({ gitRoot: target.where.gitRoot, env, client, serverProjectId, sent: serverProjectId === prev?.serverProjectId ? state.icon : null })
        : { sent: state.icon, path: null };
      state = { ...state, icon: icon.sent, ok: true, pushed: r.pushed, pulled: r.pulled, rejected: r.rejected, held: r.held, heldRecords: r.heldRecords, deletesHeld: r.deletesHeld, pullDeletesHeld: r.pullDeletesHeld, rejectedRecords: r.rejectedRecords, records: r.records, quotaExceeded: r.quotaExceeded, partial: r.partial, paused: r.paused, fullAt: full ? state.at : state.fullAt };
      writeSyncState(home, localId, env, state);
      log({ event: "sync", ok: true, project: serverProjectId, linked, pushed: r.pushed, pulled: r.pulled, rejected: r.rejected, held: r.held.length + r.heldRecords.length, deletes_held: r.deletesHeld + r.pullDeletesHeld, partial: r.partial ?? undefined, paused: r.paused?.reason, ms: Date.now() - Date.parse(state.at) });
      await refreshPro();
      printResult(stdout, { ...args, warnings }, true, { project: { id: localId, name: target.name, serverProjectId }, linked, ...syncReport(r), ...(icon.path ? { icon: icon.path } : {}), profile }, undefined, formatSync);
      return 0;
    } catch (error) {
      // A failure on this computer (a full disk) is reported and recorded like one of the server's.
      const err = error instanceof ProError ? error : new ProError("local_error", `Sync stopped: ${error?.message ?? error}. Nothing was lost; the next sync continues.`);
      if (err.code === "pro_required" || err.code === "pro_lapsed") await refreshPro();
      return failRun(err, error === err ? undefined : error?.stack);
    }
  }
}

/** The part of a sync result that commands print. @param {Awaited<ReturnType<typeof syncHops>>} r */
export const syncReport = (r) => ({
  pushed: r.pushed, pulled: r.pulled, rejected: r.rejected, rejectedRecords: r.rejectedRecords, held: r.held, heldRecords: r.heldRecords,
  deletesHeld: r.deletesHeld, pullDeletesHeld: r.pullDeletesHeld, reconcile: r.reconcile, records: r.records,
  quotaExceeded: r.quotaExceeded, partial: r.partial, lastSeq: r.lastSeq, peers: r.peers, team: r.team, paused: r.paused ?? null,
});
