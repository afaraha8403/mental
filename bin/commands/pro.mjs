/**
 * `mental pro status` — what Mental Pro is doing on this machine. Never touches the network.
 */
import { loadBindings } from "../lib/bindings.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { ProError, resolveStoredServer } from "../lib/pro-client.mjs";
import { BACKGROUND_INTERVAL_MS, readSyncState } from "../lib/pro-sync.mjs";
import { loadProCredentials } from "../lib/pro.mjs";
import { resolveBundle } from "../lib/resolve.mjs";

/** @param {any} d */
function formatStatus(d) {
  if (!d.loggedIn) return "Mental Pro: not logged in (run `mental login`).";
  const lines = [`Mental Pro: logged in to ${d.server} (device ${d.deviceId}).`];
  if (!d.project) lines.push("project: none bound here");
  else {
    lines.push(`project: ${d.project.name} → ${d.project.serverProjectId ?? "not linked (run `mental sync`)"}`);
    const s = d.lastSync;
    if (!s) lines.push("last sync: never");
    else if (s.ok) lines.push(`last sync: ${s.at} (${s.mode}) pushed ${s.pushed}, pulled ${s.pulled}`);
    else lines.push(`last sync FAILED: ${s.at} (${s.mode}) ${s.error?.code}: ${s.error?.message}`);
    if (s?.quotaExceeded?.count) lines.push(`quota exceeded: ${s.quotaExceeded.count} hop(s) not stored on the server (keys ${s.quotaExceeded.keys.join(", ")}); local files untouched`);
    for (const h of d.held) lines.push(`held back ${h.date} ${h.time ?? ""} (${h.kinds.join(", ")}) — never sent`.replace("  ", " "));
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
    printResult(stdout, args, true, { loggedIn: false, server: null, deviceId: null, project: null, lastSync: null, held: [] }, undefined, formatStatus);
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
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  const where = resolved.ok ? resolved.data : null;
  const binding = where?.id ? loadBindings(home).bindings.find((b) => b.id === where.id) : null;
  const lastSync = binding ? readSyncState(home, binding.id, env) : null;
  const data = {
    loggedIn: true,
    server,
    deviceId: creds.deviceId,
    project: binding ? { id: binding.id, name: binding.name, serverProjectId: binding.serverProjectId ?? null } : null,
    lastSync,
    held: lastSync?.held ?? [],
    backgroundIntervalMs: BACKGROUND_INTERVAL_MS,
  };
  printResult(stdout, { ...args, warnings }, true, data, undefined, formatStatus);
  return 0;
}
