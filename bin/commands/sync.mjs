/**
 * `mental sync [--project <id>] [--background] [--confirm-deletes] [--accept-deletes | --keep-restored]` — push and pull journal hops,
 * decisions, attention, notes and status with Mental Pro.
 */
import { markBindingPurged, markBindingTeamLinked } from "../lib/bindings.mjs";
import { getRemoteUrl, normalizeOrigin } from "../lib/git.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { createProClient, formatGraceDate, ProError, resolveStoredServer } from "../lib/pro-client.mjs";
import { linkPersonal, linkRepoByOrigin, verifyProject } from "../lib/pro-link.mjs";
import { RESTORED_DELETED, acquireBackgroundLock, clearSyncState, forgetLedger, openLedger, readSyncState, resolveProTarget, setTargetLink, syncHops, writeSyncState } from "../lib/pro-sync.mjs";
import { publishPresence } from "../lib/team-presence.mjs";
import { clearTeamIndex } from "../lib/team-related.mjs";
import { ensureProjectInfo, projectCacheDir, purgeProjectCache } from "../lib/pro-team.mjs";
import { chooseProfile, pinTarget } from "../lib/pro-profile.mjs";
import { loadProCredentials, proEnabled, saveProSnapshot } from "../lib/pro.mjs";
import { rotateIfDue } from "../lib/pro-rotate.mjs";
import { adoptAccountChange, mergeNotice } from "../lib/pro-account.mjs";

const SERVER_PROJECT_RE = /^prj_[A-Za-z0-9]{20}$/;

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
 * One sync of a linked project: learns whether it is a team project, then pushes and pulls.
 * Presence (M4) is published by background runs only, which the CLI starts itself after commands and
 * `mental focus`; a manual foreground `mental sync` leaves it alone.
 * @param {{ home: string, env: NodeJS.ProcessEnv, client: ReturnType<typeof createProClient>, target: import("../lib/pro-sync.mjs").ProTarget, serverProjectId: string, confirmDeletes?: boolean, acceptDeletes?: boolean, keepRestored?: boolean, background?: boolean }} opts
 * @throws {ProError} Including a 403 with `purge`, which the caller hands to `purgeLinkedProject`.
 */
export async function syncLinkedProject({ home, env, client, target, serverProjectId, confirmDeletes = false, acceptDeletes = false, keepRestored = false, background = false }) {
  // A personal bundle is never a team project, so it makes no extra request.
  let info = target.personal ? null : await ensureProjectInfo(client, { home, env, projectId: serverProjectId });
  const projectDir = projectCacheDir(home, env, serverProjectId);
  const isTeam = info?.ownerType === "team" && projectDir !== null;
  // Linking by origin or an older CLI may not have stamped the binding yet; stamping now only ever
  // keeps more history private (Appendix C addendum 1).
  const linkedAt = isTeam && !target.personal ? (target.teamLinkedAt ?? markBindingTeamLinked(home, target.localId)) : null;
  const r = await syncHops({
    home, env, localId: target.localId, root: target.where.root, gitRoot: target.where.gitRoot, serverProjectId, client,
    concepts: { personal: target.personal, confirmDeletes, acceptDeletes, keepRestored },
    restoredAt: target.restoredAt ?? null,
    team: isTeam ? { projectDir, linkedAt } : null,
  });
  // Presence is current state, so the pre-link history rule does not apply. Team projects only.
  if (background && isTeam && !target.personal) {
    const ledger = openLedger(home, target.localId, serverProjectId, env);
    try {
      await publishPresence({ home, env, localId: target.localId, root: target.where.root, gitRoot: target.where.gitRoot, teamLinkedAt: linkedAt, serverProjectId, client, ledger });
    } finally {
      ledger.close();
    }
  }
  // A teammate who joined since the cache was written has no handle yet.
  if (isTeam && info && r.peers.authors.some((a) => !info.members.some((m) => m.accountId === a))) {
    info = await ensureProjectInfo(client, { home, env, projectId: serverProjectId, force: true });
  }
  return { r, info, team: isTeam };
}

/**
 * The server said this account was removed from a project. Deletes what the team left on this
 * machine (the PeerOverlay and the info cache) and forgets the link. The user's own records, in
 * the bundle, are never touched.
 * @param {{ home: string, env: NodeJS.ProcessEnv, target: import("../lib/pro-sync.mjs").ProTarget, serverProjectId: string }} opts
 * @returns {{ purged: true, project: { id: string, name: string, serverProjectId: string } }}
 */
export function purgeLinkedProject({ home, env, target, serverProjectId }) {
  purgeProjectCache(home, env, serverProjectId);
  clearTeamIndex(home, target.localId, env);
  forgetLedger(home, target.localId, serverProjectId, env);
  clearSyncState(home, target.localId, env);
  if (target.serverProjectId === serverProjectId) {
    setTargetLink(home, target, null);
    // A plain `mental sync` must not link this repo to a project again on its own (addendum 2).
    if (!target.personal) markBindingPurged(home, target.localId, serverProjectId);
  }
  return { purged: true, project: { id: target.localId, name: target.name, serverProjectId } };
}

/** @param {{ project: { name: string, serverProjectId: string } }} d */
export const formatPurge = (d) =>
  `You were removed from the team project ${d.project.serverProjectId} (${d.project.name}). Deleted its teammate data from this machine and unlinked it. Your own records are untouched.`;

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
  const fail = (error, code = 1) => {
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
  const resolved = resolveProTarget({ cwd, home, env, dir: args.dir ?? null, write: !background });
  if (!resolved.ok) return fail(resolved.error);
  const target = resolved.data;
  const where = target.where;
  if (!flagProject && !target.serverProjectId && target.purgedFrom) {
    return fail({
      code: "purged",
      message: `This repo was removed from the team project ${target.purgedFrom}, so mental sync will not link it to a project on its own.`,
      hint: "Run `mental project link --create` for a personal project, or `mental join <ticket>` with a new invite.",
    }, EXIT_USAGE);
  }

  // The binding's pinned profile, else the default. Never another profile's token.
  const choice = chooseProfile(home, { pinned: target.proProfile ?? null });
  if (!choice.ok) return fail(choice.error, choice.error.code === "usage" ? EXIT_USAGE : 1);
  const { creds, name: profile } = choice;

  const release = background ? acquireBackgroundLock(home, target.localId, env) : () => {};
  if (!release) return 0;
  let server;
  try {
    const resolvedServer = resolveStoredServer(env, creds);
    server = resolvedServer.server;
    if (resolvedServer.warning && !background) warnings.push(resolvedServer.warning);
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    release();
    return fail({ code: err.code, message: err.message }, EXIT_USAGE);
  }
  if (!choice.pinned) pinTarget(home, target, profile);
  // Renew the token when it is 7 days old, before the first request that uses it (Appendix F7).
  let token = creds.token;
  try {
    const renewed = await rotateIfDue({ home, profile, server });
    token = renewed.creds.token;
    if (renewed.warning && !background) warnings.push(renewed.warning);
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    release();
    return fail({ code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) });
  }
  const client = createProClient({ server, token, reloadToken: () => loadProCredentials(home, profile)?.token ?? null });
  // A merged account (Appendix F9): this device's token now acts as the surviving account. Forget the
  // ledger and cursor of the profile's projects so this sync re-reads them. Best effort: a failing
  // `me` call fails the sync's own requests the same way.
  /** @type {any} */
  let accountMerged = null;
  try {
    const me = await client.me();
    accountMerged = adoptAccountChange({ home, env, profile, creds, me });
    if (accountMerged && !background) warnings.push(mergeNotice(accountMerged));
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
  }
  /** Refreshes the cached Pro state that `mental pro status` shows. Best effort, foreground only. */
  const refreshPro = async () => {
    if (background) return;
    try {
      saveProSnapshot(home, profile, (await client.me()).pro);
    } catch {
      // the cache stays as it was
    }
  };
  /** @type {import("../lib/pro-sync.mjs").SyncState} */
  const state = { at: new Date().toISOString(), mode: background ? "background" : "foreground", ok: false, error: null, serverProjectId: target.serverProjectId, pushed: 0, pulled: 0, rejected: 0, held: [], heldRecords: [], deletesHeld: 0, pullDeletesHeld: 0, rejectedRecords: [], quotaExceeded: { count: 0, keys: [] }, partial: null, ...(accountMerged ? { accountMerged: { ...accountMerged, at: new Date().toISOString() } } : {}) };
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
        const origin = target.origin ?? normalizeOrigin(where.gitRoot ? getRemoteUrl(where.gitRoot, "origin", { env }) : null);
        found = await linkRepoByOrigin(client, { name: target.name, origin, create: true });
      }
      serverProjectId = found.id;
      linked = found.how;
    }
    if (serverProjectId !== target.serverProjectId) setTargetLink(home, target, serverProjectId);
    state.serverProjectId = serverProjectId;
    const { r } = await syncLinkedProject({ home, env, client, target, serverProjectId, confirmDeletes, acceptDeletes, keepRestored, background });
    Object.assign(state, { ok: true, pushed: r.pushed, pulled: r.pulled, rejected: r.rejected, held: r.held, heldRecords: r.heldRecords, deletesHeld: r.deletesHeld, pullDeletesHeld: r.pullDeletesHeld, rejectedRecords: r.rejectedRecords, records: r.records, quotaExceeded: r.quotaExceeded, partial: r.partial, paused: r.paused });
    writeSyncState(home, target.localId, env, state);
    const data = {
      project: { id: target.localId, name: target.name, serverProjectId }, linked,
      pushed: r.pushed, pulled: r.pulled, rejected: r.rejected, rejectedRecords: r.rejectedRecords, held: r.held, heldRecords: r.heldRecords,
      deletesHeld: r.deletesHeld, pullDeletesHeld: r.pullDeletesHeld, reconcile: r.reconcile, records: r.records, quotaExceeded: r.quotaExceeded, partial: r.partial, lastSeq: r.lastSeq,
      peers: r.peers, paused: r.paused ?? null, profile,
    };
    await refreshPro();
    printResult(stdout, { ...args, warnings }, true, data, undefined, formatSync);
    return 0;
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    if (err.purge && state.serverProjectId) {
      const data = purgeLinkedProject({ home, env, target, serverProjectId: state.serverProjectId });
      printResult(stdout, { ...args, warnings }, true, data, undefined, formatPurge);
      return 0;
    }
    const prev = readSyncState(home, target.localId, env);
    state.error = { code: err.code, message: err.message };
    if (err.code === "pro_required" || err.code === "pro_lapsed") await refreshPro();
    state.held = prev?.held ?? [];
    state.heldRecords = prev?.heldRecords ?? [];
    state.deletesHeld = prev?.deletesHeld ?? 0;
    state.pullDeletesHeld = prev?.pullDeletesHeld ?? 0;
    state.rejectedRecords = prev?.rejectedRecords ?? [];
    writeSyncState(home, target.localId, env, state);
    return fail({ code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) }, err.code === "project-ambiguous" ? EXIT_USAGE : 1);
  } finally {
    release();
  }
}
