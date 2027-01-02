/**
 * Write-time hints: records that look like the new one, and guards. Wraps a write command. Without a
 * decision-model key the check compares titles, needs no network and stays synchronous. The write is
 * never blocked or altered, only annotated.
 */
import { getJev } from "./jev.mjs";
import { findSimilar, titleTwins } from "./jev-assist.mjs";
import { detectSupersessionCandidates } from "./evidence.mjs";
import { withBundleMeta } from "./meta-cache.mjs";
import { CMD } from "./pkg.mjs";
import { guardTexts, writeGuards } from "./guards.mjs";
import { resolveBundle } from "./resolve.mjs";
import { resolveWriteBundle } from "./scope.mjs";
import { catalogRoot } from "./heartbeat.mjs";
import { withTeam } from "./team-surface.mjs";
import { cmdJournal } from "../commands/journal.mjs";
import { cmdDecide } from "../commands/decide.mjs";
import { cmdNote } from "../commands/note.mjs";
import { cmdAttention } from "../commands/attention.mjs";
import { cmdPark } from "../commands/park.mjs";
import { cmdHandoff } from "../commands/handoff.mjs";

/** @param {string} kind @param {any} args */
function keyOf(kind, args) {
  if (kind === "handoff") return null; // a session summary is never a duplicate of a concept file
  const f = args.flags || {};
  if (kind !== "journal" && kind !== "note" && f.path) return null; // updating a known file
  const title = kind === "park" ? f.attention || f.title : f.title;
  return typeof title === "string" && title.trim() ? { title: title.trim(), body: typeof f.body === "string" ? f.body : "" } : null;
}

/** The bundle a write goes to, before it is written. @param {any} args @param {string | null} home @param {NodeJS.ProcessEnv} env */
function targetBundle(args, home, env) {
  // The store that gets the record decides which records are compared and which `.env` values are secret.
  const resolved = args.flags?.project
    ? resolveWriteBundle(args)
    : resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) return null;
  return { data: resolved.data, root: args.flags?.project ? resolved.data.root : catalogRoot(resolved.data) };
}

/** @typedef {{ similar: Array<{ path: string, type: string, title: string, score: number }>, proposeSupersede: Array<{ path: string, type: string, title: string, confidence: "high" | "medium", reason: string, score: number }>, guard: Awaited<ReturnType<typeof writeGuards>> }} Hints */

/**
 * Runs the write and adds the hints to what it prints.
 * @param {(args: any, io?: any) => number | Promise<number>} handler
 * @param {any} args
 * @param {any} io
 * @param {Hints} hints
 */
function runWithHints(handler, args, io, { similar, proposeSupersede = [], guard }) {
  if (similar.length === 0 && proposeSupersede.length === 0 && !guard) return handler(args, io);
  const out = io.stdout ?? process.stdout;
  let buf = "";
  const capture = {
    write(chunk) {
      buf += chunk;
      return true;
    },
  };
  const rows = similar.map((s) => ({ ...s, score: Math.round(s.score * 100) / 100 }));
  const print = (/** @type {number} */ code) => {
    let parsed = null;
    if (args.json) {
      try {
        parsed = JSON.parse(buf);
      } catch {
        parsed = null;
      }
    }
    const selfPath = parsed?.data?.path || null;
    const supersedeRows = proposeSupersede
      .filter((p) => !selfPath || p.path !== selfPath)
      .map((p) => ({
        ...p,
        command: `${CMD} supersede ${p.path} --by ${selfPath || "<new-path>"}`,
      }));
    if (parsed && parsed.ok && parsed.data && typeof parsed.data === "object") {
      if (rows.length) parsed.data.similar = rows;
      if (supersedeRows.length) parsed.data.proposeSupersede = supersedeRows;
      if (guard) parsed.data.guard = guard;
      out.write(`${JSON.stringify(parsed)}\n`);
      return code;
    }
    out.write(buf);
    if (code === 0 && !args.json) {
      if (rows.length) {
        const lines = rows.map((s) => `  [${s.type}] ${s.title} (${s.path}) ${s.score}`);
        out.write(`similar to existing (update it instead of adding?):\n${lines.join("\n")}\n`);
      }
      if (supersedeRows.length) {
        const lines = supersedeRows.map((p) => `  [${p.type}] ${p.title} (${p.path}) -> ${p.command}`);
        out.write(`possible supersession (review and run to link; nothing auto-changed):\n${lines.join("\n")}\n`);
      }
      if (guard) out.write(`${guard.notes.map((n) => `note: ${n}`).join("\n")}\n`);
    }
    return code;
  };
  const code = handler(args, { ...io, stdout: capture });
  return code instanceof Promise ? code.then(print) : print(code);
}

/**
 * @param {string} kind
 * @param {(args: any, io?: any) => number | Promise<number>} handler
 */
export function withSimilar(kind, handler) {
  return (args, io = {}) => {
    const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
    const env = args.env ?? process.env;
    const on = getJev(home, env, { cwd: args.cwd, root: args.dir }) !== null;
    const key = keyOf(kind, args);
    const texts = on ? guardTexts(kind, args.flags) : null;
    const isMarkable = kind === "decide" || kind === "note";
    const rawTags = typeof args.flags?.tag === "string"
      ? args.flags.tag.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean)
      : [];
    const local = (/** @type {string | null | undefined} */ root) => {
      if (!root || !key) return { similar: [], proposeSupersede: [] };
      return withBundleMeta({ home, env }, () => ({
        similar: titleTwins({ root, kind, title: key.title }),
        proposeSupersede: isMarkable
          ? detectSupersessionCandidates(root, {
              title: key.title,
              body: key.body,
              type: kind === "note" ? "Note" : "Decision",
              tags: rawTags,
              selfPath: typeof args.flags?.path === "string" ? args.flags.path : null,
            })
          : [],
      }));
    };
    if (!on) {
      let localHints = { similar: [], proposeSupersede: [] };
      try {
        localHints = key ? local(targetBundle(args, home, env)?.root) : localHints;
      } catch {
        // a hint must never stop a write
      }
      return runWithHints(handler, args, io, { ...localHints, guard: null });
    }
    if (!key && !texts) return handler(args, io);

    return (async () => {
      /** @type {Hints} */
      let hints = { similar: [], proposeSupersede: [], guard: null };
      try {
        const target = targetBundle(args, home, env);
        const jev = getJev(home, env, { cwd: args.cwd, root: target ? target.data.root : args.dir });
        const proposeSupersede =
          isMarkable && target?.root && key
            ? withBundleMeta({ home, env }, () =>
                detectSupersessionCandidates(target.root, {
                  title: key.title,
                  body: key.body,
                  type: kind === "note" ? "Note" : "Decision",
                  tags: rawTags,
                  selfPath: typeof args.flags?.path === "string" ? args.flags.path : null,
                }),
              )
            : [];
        // Personal-slice content stays local unless the user allowed it.
        if (!jev || !target || !jev.mayRead(target.data.root)) {
          hints = { ...local(target?.root), guard: null };
        } else {
          const [similar, guard] = await Promise.all([
            target.root && key ? findSimilar({ jev, root: target.root, title: key.title, body: key.body }).catch(() => []) : [],
            texts ? writeGuards({ jev, kind, texts }).catch(() => null) : null,
          ]);
          hints = { similar, proposeSupersede, guard };
        }
      } catch {
        hints = { similar: [], proposeSupersede: [], guard: null };
      }
      return runWithHints(handler, args, io, hints);
    })();
  };
}

export const cmdJournalS = withTeam("write", "journal", withSimilar("journal", cmdJournal));
export const cmdDecideS = withTeam("write", "decide", withSimilar("decide", cmdDecide));
export const cmdNoteS = withTeam("write", "note", withSimilar("note", cmdNote));
export const cmdAttentionS = withTeam("write", "attention", withSimilar("attention", cmdAttention));
export const cmdParkS = withTeam("write", "park", withSimilar("park", cmdPark));
export const cmdHandoffS = withTeam("write", "handoff", withSimilar("handoff", cmdHandoff));
