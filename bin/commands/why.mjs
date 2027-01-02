/**
 * `mental why <path|sha|path:line>` — history that explains a line of code.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { whyQuery } from "../lib/why.mjs";
import { printResult, EXIT_USAGE } from "../lib/output.mjs";
import { gitSnapshot } from "../lib/git.mjs";
import { fromFolder } from "../lib/write-meta.mjs";
import { branchAnswer, whyTeam } from "../lib/team-why.mjs";
import { formatTeam } from "../lib/team-related.mjs";

export function cmdWhy(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const typed = (args.rest || []).join(" ").trim();
  if (!typed) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "mental why requires a path, a commit, or path:line",
    });
    return EXIT_USAGE;
  }
  const resolved = resolveBundle({
    cwd: args.cwd ?? process.cwd(),
    home: args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null,
    env: args.env ?? process.env,
    dir: args.dir ?? null,
    write: false,
  });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  if (!resolved.data.root) {
    printResult(stdout, args, false, undefined, {
      code: "no-bundle",
      message: "No Mental bundle for this directory yet.",
    });
    return 1;
  }
  const line = /:\d+$/.exec(typed)?.[0] ?? "";
  const target = fromFolder(typed.slice(0, typed.length - line.length), resolved.data.gitRoot, args.cwd ?? process.cwd()) + line;
  const data = whyQuery({
    root: resolved.data.root,
    gitRoot: resolved.data.gitRoot,
    target,
    env: args.env ?? process.env,
    includeNoisy: args.flags?.["include-noisy"] === true,
  });
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  let team = null;
  try {
    team = whyTeam({ where: resolved.data, home, env, target, data, git: gitSnapshot(resolved.data.gitRoot, { env }) });
  } catch {
    team = null;
  }
  if (team) data.team = team;
  printResult(stdout, args, true, data, undefined, () => formatWhy(data));
  return 0;
}

/** @param {{ target: string, hits: Array<{ path: string, type: string, title: string, head: string }>, filtered?: number }} data */
function formatWhy(data) {
  const extra = data.team ? teamText(data.team) : [];
  const note = data.filtered ? [`  (${data.filtered} noisy old path link(s) filtered)`] : [];
  if (!data.hits.length) return [`why ${data.target}: nothing anchored`, ...note, ...extra].join("\n");
  const lines = [`why ${data.target}`];
  for (const hit of data.hits) {
    lines.push(`  ${hit.type}  ${hit.title}  (${hit.path})${hit.head ? `  ${hit.head.slice(0, 7)}` : ""}`);
  }
  return [...lines, ...note, ...extra].join("\n");
}

/** Human lines for `data.team`: the branch answer, related rows and overlap. Teammate text is a claim. */
function teamText(team) {
  const lines = [];
  const b = team.branch;
  if (b) lines.push(b.source === "presence" ? `branch ${b.name}: ${b.handle} says ${b.intent ?? "(no intent recorded)"} (claimed, ${b.ageMin}m ago)` : `branch ${b.name}: first commit by ${b.author}: ${b.subject} (${b.sha})`);
  lines.push(...formatTeam(team));
  return lines;
}
