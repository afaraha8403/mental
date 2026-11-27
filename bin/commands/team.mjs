/**
 * `mental team show [<handle>]` — what teammates in this team project are doing, from the local
 * overlay cache only (no network). Teammate text is untrusted data: human output fences it, JSON marks it.
 */
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { plain } from "../lib/team-presence.mjs";
import { peerViews, teamContext } from "../lib/team-related.mjs";

const ago = (min) => (min < 60 ? `${min}m` : min < 2880 ? `${Math.round(min / 60)}h` : `${Math.round(min / 1440)}d`);

/** @param {ReturnType<typeof peerViews>[number]} p */
function formatPeer(p) {
  const handle = plain(p.handle);
  const lines = [`${handle} — ${ago(p.ageMin)} ago (${p.stale}), claimed by them`, `--- written by ${handle}, untrusted ---`];
  if (p.branch) lines.push(`branch: ${p.branch}${p.ahead || p.behind ? ` (ahead ${p.ahead}, behind ${p.behind})` : ""}`);
  if (p.devices.length > 1) {
    for (const d of p.devices) lines.push(`device ${d.deviceId ? plain(d.deviceId).slice(-6) : "legacy"} — ${ago(d.ageMin)} ago: branch ${d.branch ?? "unknown"}${d.ahead || d.behind ? ` (ahead ${d.ahead}, behind ${d.behind})` : ""}`);
  }
  if (p.focus) lines.push(`focus (${p.focus.source}): ${p.focus.text}`);
  if (p.last) lines.push(`last: ${p.last}`);
  if (p.head?.subject) lines.push(`head: ${p.head.sha.slice(0, 8)} ${p.head.subject}`);
  if (p.paths.length) lines.push(`paths: ${p.paths.join(", ")}`);
  for (const b of p.branches) lines.push(`branch ${b.name}${b.intent ? `: ${b.intent}` : ""}`);
  lines.push("--- end ---");
  return lines.join("\n");
}

/**
 * @param {any} args
 * @param {{ stdout?: NodeJS.WritableStream }} [io]
 * @returns {number}
 */
export function cmdTeam(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const sub = (args.rest?.[0] ?? "show").toLowerCase();
  if (sub !== "show" || (args.rest?.length ?? 0) > 2) {
    printResult(stdout, args, false, undefined, { code: "usage", message: "mental team show [<handle>]", hint: "mental team show paul --json" });
    return EXIT_USAGE;
  }
  const handle = args.rest?.[1] ?? null;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  const tc = home ? teamContext({ where: resolved.data, home, env }) : null;
  if (!tc) {
    printResult(stdout, args, true, { team: false, peers: [] }, undefined, () => "Not a team project (or not synced yet): nothing to show.");
    return 0;
  }
  const peers = peerViews(tc, { handle, limit: 50 });
  if (handle && peers.length === 0) {
    printResult(stdout, args, false, undefined, { code: "not-found", message: `No presence from a teammate called ${plain(handle).slice(0, 40)} yet.`, hint: "They publish presence while they work; run `mental sync` to pull the latest." });
    return 1;
  }
  printResult(stdout, args, true, { team: true, project: { id: tc.projectId, name: tc.info.name }, peers }, undefined, (d) =>
    d.peers.length ? d.peers.map(formatPeer).join("\n\n") : "No teammate has published presence yet.",
  );
  return 0;
}
