/**
 * `mental brief [--hops N] [--find WORD] [--since park|handoff] [--no-rank]` — one paste-ready continue packet (#63).
 * Read-only. Works without a key; a configured decision model only re-orders residue by relevance.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { collectHeartbeat, catalogRoot, formatWhen } from "../lib/heartbeat.mjs";
import { getJev } from "../lib/jev.mjs";
import { buildBrief, formatBrief, DEFAULT_HOPS, MAX_HOPS } from "../lib/brief.mjs";
import { withBundleMeta } from "../lib/meta-cache.mjs";
import { printResult } from "../lib/output.mjs";
import { gitFacts } from "../lib/git-facts.mjs";
import { T3_RESUME_PROMPT, t3Installed, t3PromptUrl, t3RepoParam } from "../lib/t3.mjs";

export async function cmdBrief(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const rawHops = args.flags?.hops;
  const hops = rawHops == null ? DEFAULT_HOPS : Number.parseInt(String(rawHops), 10);
  if (!Number.isInteger(hops) || hops < 1 || hops > MAX_HOPS) {
    printResult(stdout, args, false, undefined, { code: "usage", message: `--hops must be an integer from 1 to ${MAX_HOPS}` });
    return 1;
  }
  const find = typeof args.flags?.find === "string" ? args.flags.find : "";
  const since = args.flags?.since == null ? "" : String(args.flags.since).toLowerCase();
  if (since && since !== "park" && since !== "handoff") {
    printResult(stdout, args, false, undefined, { code: "usage", message: "--since must be park or handoff" });
    return 1;
  }

  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  const root = catalogRoot(resolved.data);
  if (!root) {
    printResult(stdout, args, false, undefined, { code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" });
    return 1;
  }
  let jev = args.flags?.["no-rank"] === true ? null : getJev(home, env, { cwd: args.cwd });
  if (jev && resolved.data.mode === "personal" && !jev.personal) jev = null;

  const built = withBundleMeta({ home, env }, () => {
    const hb = collectHeartbeat(args, { pingTrack: false, where: resolved.data });
    return hb.ok ? buildBrief({ root, hb: hb.data, jev, hops, find, since }) : hb;
  });
  if ("error" in built) {
    printResult(stdout, args, false, undefined, built.error);
    return 1;
  }
  const data = await built;
  const gitRoot = resolved.data.gitRoot;
  const t3 = t3Installed(env, home)
    ? { resumeLink: t3PromptUrl({ prompt: T3_RESUME_PROMPT, repo: gitRoot ? t3RepoParam(gitFacts(gitRoot, { home, env }).origin) : null }) }
    : null;
  printResult(stdout, args, true, { id: resolved.data.id ?? null, ...data, ...(t3 ? { t3 } : {}) }, undefined, (d) => formatBrief(d, (w) => formatWhen(w)));
  return 0;
}
