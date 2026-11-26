/**
 * `mental pro status` — what Mental Pro is doing on this machine. Never touches the network.
 */
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { ProError, resolveStoredServer } from "../lib/pro-client.mjs";
import { countConflictCopies } from "../lib/pro-concepts.mjs";
import { BACKGROUND_INTERVAL_MS, readSyncState, resolveProTarget } from "../lib/pro-sync.mjs";
import { overlayCounts, readProjectInfo } from "../lib/pro-team.mjs";
import { loadProCredentials } from "../lib/pro.mjs";

/** @param {any} d */
function formatStatus(d) {
  if (!d.loggedIn) return "Mental Pro: not logged in (run `mental login`).";
  const lines = [`Mental Pro: logged in to ${d.server} (device ${d.deviceId}).`];
  if (!d.project) lines.push("project: none bound here");
  else {
    lines.push(`project: ${d.project.name} → ${d.project.serverProjectId ?? "not linked (run `mental sync`)"}`);
    if (d.team) {
      lines.push(`team project: ${d.team.name} — ${d.team.memberCount} member(s)`);
      if (d.team.overlay.length === 0) lines.push("teammate records here: none yet");
      for (const o of d.team.overlay) lines.push(`teammate ${o.handle}: ${o.records} record(s) in the read-only overlay`);
    }
    const s = d.lastSync;
    if (!s) lines.push("last sync: never");
    else if (s.ok) lines.push(`last sync: ${s.at} (${s.mode}) pushed ${s.pushed}, pulled ${s.pulled}`);
    else lines.push(`last sync FAILED: ${s.at} (${s.mode}) ${s.error?.code}: ${s.error?.message}`);
    if (s?.quotaExceeded?.count) lines.push(`quota rejections: ${s.quotaExceeded.count} record(s) not stored on the server (keys ${s.quotaExceeded.keys.join(", ")}); local files untouched`);
    if (d.conflicts) lines.push(`conflicts: ${d.conflicts} copy(ies) under conflicts/ — compare with the synced files, then delete the copies`);
    if (d.deletesHeld) lines.push(`held deletes: ${d.deletesHeld} — run \`mental sync --confirm-deletes\` to send them`);
    if (d.pullDeletesHeld) lines.push(`pull_deletes_held: ${d.pullDeletesHeld} — deletes from other devices not applied; run \`mental sync --confirm-deletes\` to apply them`);
    for (const x of d.rejectedRecords ?? []) lines.push(`rejected ${x.key} (${x.reason}) — not applied`);
    for (const h of d.held) lines.push(`held back ${h.date} ${h.time ?? ""} (${h.kinds.join(", ")}) — never sent`.replace("  ", " "));
    for (const h of d.heldRecords) lines.push(`held back ${h.path} (${h.kinds.join(", ")}) — never sent`);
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
  const creds = home ? loadProCredentials(home) : null;
  if (!creds) {
    printResult(stdout, args, true, { loggedIn: false, server: null, deviceId: null, project: null, lastSync: null, team: null, held: [], heldRecords: [], deletesHeld: 0, pullDeletesHeld: 0, rejectedRecords: [], conflicts: 0, quotaRejections: 0 }, undefined, formatStatus);
    return 0;
  }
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
  const resolved = resolveProTarget({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null });
  const target = resolved.ok ? resolved.data : null;
  const lastSync = target ? readSyncState(home, target.localId, env) : null;
  const info = target?.serverProjectId ? readProjectInfo(home, env, target.serverProjectId) : null;
  const team =
    info?.ownerType === "team" && target?.serverProjectId
      ? {
          name: info.name,
          memberCount: info.members.length,
          overlay: overlayCounts(home, env, target.serverProjectId).map((o) => ({
            handle: info.members.find((m) => m.accountId === o.accountId)?.handle ?? o.accountId,
            accountId: o.accountId,
            records: o.records,
          })),
        }
      : null;
  const data = {
    loggedIn: true,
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
