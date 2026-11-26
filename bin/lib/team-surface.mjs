/**
 * Team awareness on the commands an agent already runs (M4): `search` and every write add
 * `data.team` when a teammate's work relates to it. Only annotates; the command's own result,
 * exit code and side effects are never changed. Reads the overlay cache only: no network.
 */
import { gitAnchor } from "./git.mjs";
import { catalogRoot } from "./heartbeat.mjs";
import { resolveBundle } from "./resolve.mjs";
import { decisionConflict, formatRelated, overlapWith, relatedWork, sessionDedupe, teamContext } from "./team-related.mjs";
import { normalizeTags } from "./team-presence.mjs";

const homeOf = (args) => args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;

/** Words of a query that could be tags, so `search sync` finds a teammate's decision tagged `sync`. @param {string} q */
const tagGuesses = (q) => normalizeTags(String(q).toLowerCase().split(/[^a-z0-9_-]+/).filter(Boolean));

/**
 * The `data.team` block for one surface, or null when there is nothing to say.
 * @param {"search" | "write"} surface
 * @param {string} kind Command name.
 * @param {any} args
 */
export function teamBlock(surface, kind, args) {
  const home = homeOf(args);
  const env = args.env ?? process.env;
  if (!home) return null;
  let resolved;
  try {
    resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  } catch {
    return null;
  }
  if (!resolved?.ok || !catalogRoot(resolved.data)) return null;
  const where = resolved.data;
  const tc = teamContext({ where, home, env });
  if (!tc) return null;
  const f = args.flags ?? {};
  /** @type {Record<string, unknown>} */
  const team = {};
  if (surface === "search") {
    const q = Array.isArray(args.queries) ? args.queries.join(" ") : (args.rest ?? []).join(" ");
    const related = relatedWork({ tc, env, ctx: { text: q, tags: tagGuesses(q) } });
    if (related.length) team.related = sessionDedupe(tc.localId, related, { home, env });
  } else {
    const title = String(kind === "park" ? f.attention || f.title || "" : f.title || "");
    const text = [title, f.body, f.resume, f.outcome, f.description].filter((x) => typeof x === "string").join(" ");
    const tags = normalizeTags(typeof f.tag === "string" ? f.tag : []);
    const mine = gitAnchor(where.gitRoot, { env })?.paths ?? [];
    const related = relatedWork({ tc, env, ctx: { text, tags, paths: mine } });
    if (related.length) team.related = sessionDedupe(tc.localId, related, { home, env });
    const overlap = overlapWith(tc, mine);
    if (overlap.length) team.overlap = overlap;
    if (kind === "decide") {
      const conflict = decisionConflict({ tc, tags, paths: mine });
      if (conflict) team.conflict = conflict;
    }
  }
  return Object.keys(team).length ? team : null;
}

/** Human lines for a `data.team` block. @param {Record<string, any>} team */
function teamLines(team) {
  const lines = formatRelated(team.related ?? []);
  if (team.conflict) lines.push(`conflict: ${team.conflict.handle} already decided "${team.conflict.title}" (${team.conflict.reasons.map((r) => `${r.type} ${r.value}`).join(", ")}) — ask before contradicting it`);
  for (const o of team.overlap ?? []) lines.push(`overlap: ${o.handle} is changing ${o.paths.join(", ")}`);
  return lines;
}

/**
 * Wraps a command so its result carries `data.team` when teammate work relates to it. With nothing
 * to add the handler runs untouched and stays synchronous.
 * @param {"search" | "write"} surface
 * @param {string} kind Command name (`decide` also gets `conflict`).
 * @param {(args: any, io?: any) => number | Promise<number>} handler
 */
export function withTeam(surface, kind, handler) {
  return (args, io = {}) => {
    let team = null;
    try {
      team = teamBlock(surface, kind, args);
    } catch {
      team = null;
    }
    if (!team) return handler(args, io);
    return (async () => {
      const out = io.stdout ?? process.stdout;
      let buf = "";
      const code = await handler(args, {
        ...io,
        stdout: {
          write(chunk) {
            buf += chunk;
            return true;
          },
        },
      });
      let parsed = null;
      if (args.json) {
        try {
          parsed = JSON.parse(buf);
        } catch {
          parsed = null;
        }
      }
      if (parsed && parsed.ok && parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)) {
        parsed.data.team = team;
        out.write(`${JSON.stringify(parsed)}\n`);
      } else {
        out.write(buf);
        if (code === 0 && !args.json) out.write(`${teamLines(team).join("\n")}\n`);
      }
      return code;
    })();
  };
}
