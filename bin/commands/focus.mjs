/**
 * `mental focus "<task>" [--path <p>]... [--tag <t>]...` — say what you are starting. Stores the
 * focus locally, queues a presence push when this is a team project, and returns the teammate work
 * that relates to the task (`data.team.related`, at most 3 rows). With team off it still returns
 * `commit` rows from local git. No network call is made here.
 */
import { gitSnapshot } from "../lib/git.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { maybeStartBackgroundSync } from "../lib/pro-sync.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { sanitizeVia } from "../lib/via.mjs";
import { normalizeTags, porcelainPaths, safeRepoPath, storeFocus } from "../lib/team-presence.mjs";
import { formatRelated, overlapWith, relatedWork, sessionDedupe, teamContext } from "../lib/team-related.mjs";

const MAX_TEXT = 500;

const asList = (v) => (Array.isArray(v) ? v : v === undefined || v === true ? [] : [v]);

/**
 * @param {any} args
 * @param {{ stdout?: NodeJS.WritableStream }} [io]
 * @returns {number}
 */
export function cmdFocus(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const usage = (message) => {
    printResult(stdout, args, false, undefined, { code: "usage", message, hint: 'mental focus "<task>" --path <file> --tag <slug> --json' });
    return EXIT_USAGE;
  };
  const text = (args.rest ?? []).join(" ").replace(/\s+/g, " ").trim();
  if (!text) return usage("mental focus requires the task, in quotes");
  if (text.length > MAX_TEXT) return usage(`the task is at most ${MAX_TEXT} characters`);
  const rawPaths = asList(args.flags?.path);
  const paths = rawPaths.map((p) => safeRepoPath(String(p)));
  if (paths.some((p) => p === null)) return usage("--path must be a repo-relative path (no absolute path, no ..)");
  const rawTags = asList(args.flags?.tag).flatMap((t) => String(t).split(",")).map((t) => t.trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean);
  const tags = normalizeTags(rawTags);
  if (tags.length !== new Set(rawTags).size) return usage("--tag must be 2–32 characters of [a-z0-9_-]; give at most 10");
  let via;
  if (args.flags?.via !== undefined) {
    via = sanitizeVia(args.flags.via);
    if (via === null) return usage("--via must be a short client token (cursor, claude-code, copilot, codex, opencode, mcp, cli)");
  }

  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  const where = resolved.data;
  const git = gitSnapshot(where.gitRoot, { env });
  const tc = home ? teamContext({ where, home, env }) : null;
  const wanted = /** @type {string[]} */ (paths);
  const focus = { text, paths: wanted, tags, branch: git.branch };
  let at = new Date().toISOString();
  if (home && where.id) at = storeFocus(home, where.id, env, { ...focus, via: via ?? null }).focus?.at ?? at;

  const related = relatedWork({ tc, env, gitRoot: where.gitRoot, ctx: { text, paths: wanted, tags, branch: git.branch }, commits: true });
  const shown = home && where.id ? sessionDedupe(where.id, related, { home, env }) : related;
  const overlap = tc ? overlapWith(tc, [...wanted, ...porcelainPaths(git.porcelain)]) : [];
  const queued = Boolean(tc && home && maybeStartBackgroundSync({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, force: true }));
  const data = {
    id: where.id ?? null,
    focus: { text, at, paths: wanted, tags, branch: git.branch },
    team: { on: Boolean(tc), related: shown, ...(overlap.length ? { overlap } : {}), pushQueued: queued },
  };
  printResult(stdout, args, true, data, undefined, (d) => {
    const lines = [`focus: ${d.focus.text}${d.focus.paths.length ? ` (${d.focus.paths.join(", ")})` : ""}`];
    lines.push(...formatRelated(d.team.related));
    for (const o of d.team.overlap ?? []) lines.push(`overlap: ${o.handle} is changing ${o.paths.join(", ")}`);
    if (d.team.related.length === 0 && !d.team.overlap) lines.push(d.team.on ? "no teammate work relates to this" : "no recent commits by others touch these paths");
    return lines.join("\n");
  });
  return 0;
}
