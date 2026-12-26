/**
 * `mental pro status` — what Mental Pro is doing on this machine. Never touches the network.
 */
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { formatGraceDate, ProError, resolveStoredServer } from "../lib/pro-client.mjs";
import { countConflictCopies } from "../lib/pro-concepts.mjs";
import { BACKGROUND_INTERVAL_MS, readSyncState, resolveProTarget } from "../lib/pro-run.mjs";
import { overlayCounts, projectCacheDir, readTeamInfo } from "../lib/pro-team.mjs";
import { chooseProfile } from "../lib/pro-profile.mjs";
import { loadProSnapshot, proEnabled } from "../lib/pro.mjs";
import { teamLines } from "./sync.mjs";

/**
 * The cached account Pro state as one line. It comes from the last sync, never from the network.
 * @param {{ active: boolean, graceUntil: number | null, at: string } | null} s
 */
function formatProState(s) {
  if (!s) return "Pro: unknown until the next `mental sync`.";
  const asOf = `(as of ${s.at.slice(0, 10)})`;
  if (s.active) return `Pro: active ${asOf}`;
  if (s.graceUntil && s.graceUntil > Date.now()) return `Pro: ended; syncing is read-only until ${formatGraceDate(s.graceUntil)}, pulls still work ${asOf}`;
  return `Pro: not active ${asOf}`;
}

/** @param {any} d */
function formatStatus(d) {
  if (!d.loggedIn) return "Mental Pro: not logged in (run `mental login`).";
  const lines = [`Mental Pro: logged in to ${d.server} as profile ${d.profile} (device ${d.deviceId}).`];
  lines.push(formatProState(d.proState));
  if (!d.project) lines.push("project: none bound here");
  else {
    lines.push(`project: ${d.project.name} → ${d.project.serverProjectId ?? "not linked (run `mental sync`)"}`);
    if (d.team) {
      if (d.team.state === "on") lines.push(`team sync: ${d.team.repository}`);
      lines.push(...teamLines(d.team));
      if (d.team.state === "on" && d.team.overlay.length === 0) lines.push("notes of teammates here: none yet");
      for (const o of d.team.overlay) lines.push(`teammate ${o.handle}: ${o.records} note(s) here, read-only`);
    }
    const s = d.lastSync;
    if (!s) lines.push("last sync: never");
    else if (s.ok) lines.push(`last sync: ${s.at} (${s.mode}) pushed ${s.pushed}, pulled ${s.pulled}`);
    else lines.push(`last sync FAILED: ${s.at} (${s.mode}) ${s.error?.code}: ${s.error?.message}`);
    if (s?.quotaExceeded?.count) lines.push(`quota rejections: ${s.quotaExceeded.count} record(s) not stored on the server (keys ${s.quotaExceeded.keys.join(", ")}); local files untouched`);
    if (s?.paused) lines.push(`pushes paused: Pro ended${s.paused.graceUntil ? `; read-only until ${formatGraceDate(s.paused.graceUntil)}` : ""}; ${s.paused.count} record(s) wait to be sent`);
    if (d.conflicts) lines.push(`conflicts: ${d.conflicts} copy(ies) under conflicts/ — compare with the synced files, then delete the copies`);
    if (d.deletesHeld) lines.push(`held deletes: ${d.deletesHeld} — run \`mental sync --confirm-deletes\` to send them`);
    if (d.pullDeletesHeld) lines.push(`pull_deletes_held: ${d.pullDeletesHeld} — deletes from other devices not applied; run \`mental sync --confirm-deletes\` to apply them`);
    for (const x of d.rejectedRecords ?? []) lines.push(`rejected ${x.key} (${x.reason}) — not applied`);
    for (const h of d.held) lines.push(`held back ${h.date} ${h.time ?? ""} (${h.kinds.join(", ")}) — never sent`.replace("  ", " "));
    for (const h of d.heldRecords) {
      if (h.kinds.includes("restored_deleted")) lines.push(`held back ${h.path} (restored_deleted) — restored from a backup, deleted on another device; run \`mental sync --accept-deletes\` or \`mental sync --keep-restored\``);
      else lines.push(`held back ${h.path} (${h.kinds.join(", ")}) — never sent`);
    }
  }
  return lines.join("\n");
}

/**
 * @param {object} args
 * @param {{ stdout?: NodeJS.WritableStream }} [io]
 * @returns {number}
 */
export function cmdPro(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const env = args.env ?? process.env;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const sub = args.rest?.[0] ?? "status";
  if (sub !== "status") {
    printResult(stdout, args, false, undefined, { code: "usage", message: `Unknown pro subcommand: ${sub}`, hint: "mental pro status" });
    return EXIT_USAGE;
  }
  if (!home || !proEnabled(home)) {
    printResult(stdout, args, true, { loggedIn: false, profile: null, proState: null, server: null, deviceId: null, project: null, lastSync: null, team: null, held: [], heldRecords: [], deletesHeld: 0, pullDeletesHeld: 0, rejectedRecords: [], conflicts: 0, quotaRejections: 0 }, undefined, formatStatus);
    return 0;
  }
  const resolved = resolveProTarget({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null });
  const target = resolved.ok ? resolved.data : null;
  const choice = chooseProfile(home, { pinned: target?.proProfile ?? null });
  if (!choice.ok) {
    printResult(stdout, args, false, undefined, choice.error);
    return 1;
  }
  const { creds, name: profile } = choice;
  /** @type {string[]} */
  const warnings = [];
  let server;
  try {
    const r = resolveStoredServer(env, creds);
    server = r.server;
    if (r.warning) warnings.push(r.warning);
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    printResult(stdout, args, false, undefined, { code: err.code, message: err.message });
    return EXIT_USAGE;
  }
  const lastSync = target ? readSyncState(home, target.localId, env) : null;
  const dir = target?.serverProjectId ? projectCacheDir(home, env, target.serverProjectId) : null;
  const info = dir && readTeamInfo(dir);
  const team = info
    ? {
        repository: info.repository, state: info.state, reason: info.reason, message: info.message, url: info.url, joined: info.join !== null, waiting: info.waiting,
        overlay: info.state === "none" ? [] : overlayCounts(home, env, target.serverProjectId).map((o) => ({
          handle: info.people.find((p) => p.accountId === o.accountId)?.handle ?? o.accountId,
          accountId: o.accountId,
          records: o.records,
        })),
      }
    : null;
  const data = {
    loggedIn: true,
    profile,
    proState: loadProSnapshot(home, profile),
    server,
    deviceId: creds.deviceId,
    project: target ? { id: target.localId, name: target.name, serverProjectId: target.serverProjectId } : null,
    lastSync,
    team,
    held: lastSync?.held ?? [],
    heldRecords: lastSync?.heldRecords ?? [],
    deletesHeld: lastSync?.deletesHeld ?? 0,
    pullDeletesHeld: lastSync?.pullDeletesHeld ?? 0,
    rejectedRecords: lastSync?.rejectedRecords ?? [],
    conflicts: target ? countConflictCopies(target.where.root) : 0,
    quotaRejections: lastSync?.quotaExceeded?.count ?? 0,
    backgroundIntervalMs: BACKGROUND_INTERVAL_MS,
  };
  printResult(stdout, { ...args, warnings }, true, data, undefined, formatStatus);
  return 0;
}
