/**
 * `mental sync [--project <id>] [--background]` — push and pull journal hops with Mental Pro.
 */
import { loadBindings, setBindingServerProject } from "../lib/bindings.mjs";
import { getRemoteUrl, normalizeOrigin } from "../lib/git.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { createProClient, ProError, resolveStoredServer } from "../lib/pro-client.mjs";
import { acquireBackgroundLock, readSyncState, syncHops, writeSyncState } from "../lib/pro-sync.mjs";
import { loadProCredentials } from "../lib/pro.mjs";
import { resolveBundle } from "../lib/resolve.mjs";

const SERVER_PROJECT_RE = /^prj_[A-Za-z0-9]{20}$/;

/**
 * Finds or creates the server project for a binding's git origin.
 * @param {ReturnType<typeof createProClient>} client
 * @param {{ name: string, origin: string | null }} want
 * @returns {Promise<{ id: string, how: "existing" | "created" }>}
 * @throws {ProError} `no-origin` or `project-ambiguous`.
 */
async function linkByOrigin(client, { name, origin }) {
  if (!origin) {
    throw new ProError("no-origin", "This project has no git origin, so Mental cannot match it to a Pro project.");
  }
  const { projects } = await client.listProjects(origin);
  const matches = Array.isArray(projects) ? projects : [];
  if (matches.length === 1) return { id: matches[0].id, how: "existing" };
  if (matches.length > 1) {
    const err = new ProError("project-ambiguous", `${matches.length} Pro projects match ${origin}.`);
    err.hint = `Pick one with --project <id>: ${matches.map((p) => `${p.id} (${p.name})`).join(", ")}`;
    throw err;
  }
  const { project } = await client.createProject({ name, kind: "repo", origin });
  return { id: project.id, how: "created" };
}

/** @param {{ project: { name: string, serverProjectId: string }, linked: string, pushed: number, pulled: number, rejected: number, held: Array<{ date: string, time: string | null, kinds: string[] }> }} d */
function formatSync(d) {
  const lines = [`synced ${d.project.name} (${d.project.serverProjectId}): pushed ${d.pushed}, pulled ${d.pulled}`];
  if (d.linked !== "existing-link") lines.push(`linked: ${d.linked}`);
  if (d.rejected) lines.push(`rejected by server or invalid: ${d.rejected}`);
  if (d.quotaExceeded?.count) lines.push(`quota exceeded: ${d.quotaExceeded.count} hop(s) not stored on the server (keys ${d.quotaExceeded.keys.join(", ")}); local files untouched`);
  if (d.partial) lines.push(`pull stopped early (${d.partial}); run \`mental sync\` again to continue`);
  for (const h of d.held) lines.push(`held back ${h.date} ${h.time ?? ""} (${h.kinds.join(", ")}) — never sent`.replace("  ", " "));
  return lines.join("\n");
}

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
  /** @type {string[]} */
  const warnings = [];
  const fail = (error, code = 1) => {
    printResult(stdout, { ...args, warnings }, false, undefined, error);
    return background ? 0 : code;
  };

  const flagProject = args.flags?.project;
  if (flagProject !== undefined && (typeof flagProject !== "string" || !SERVER_PROJECT_RE.test(flagProject))) {
    return fail({ code: "usage", message: "--project must be a Pro project id like prj_… (20 letters or digits).", hint: "mental sync --project prj_xxxxxxxxxxxxxxxxxxxx" }, EXIT_USAGE);
  }
  const creds = home ? loadProCredentials(home) : null;
  if (!creds) {
    return fail({ code: "not-logged-in", message: "Not logged in to Mental Pro.", hint: "Run `mental login`." });
  }
  const resolved = resolveBundle({ cwd, home, env, dir: args.dir ?? null, write: !background });
  if (!resolved.ok) return fail(resolved.error);
  const where = resolved.data;
  const binding = where.id ? loadBindings(home).bindings.find((b) => b.id === where.id) : null;
  if (!where.id || !binding) {
    return fail({ code: "no-project", message: "This directory is not bound to a Mental project.", hint: "Run `mental where` inside a git repository first." });
  }

  const release = background ? acquireBackgroundLock(home, where.id, env) : () => {};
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
  const client = createProClient({ server, token: creds.token });
  /** @type {import("../lib/pro-sync.mjs").SyncState} */
  const state = { at: new Date().toISOString(), mode: background ? "background" : "foreground", ok: false, error: null, serverProjectId: binding.serverProjectId ?? null, pushed: 0, pulled: 0, rejected: 0, held: [], quotaExceeded: { count: 0, keys: [] }, partial: null };
  try {
    let serverProjectId = flagProject ?? binding.serverProjectId ?? null;
    let linked = flagProject ? "flag" : "existing-link";
    if (!serverProjectId) {
      if (background) throw new ProError("not-linked", "Project is not linked yet. Run `mental sync` once in the foreground.");
      const origin = binding.origins?.[0] ?? normalizeOrigin(where.gitRoot ? getRemoteUrl(where.gitRoot, "origin", { env }) : null);
      const found = await linkByOrigin(client, { name: binding.name, origin });
      serverProjectId = found.id;
      linked = found.how;
    }
    if (serverProjectId !== binding.serverProjectId) setBindingServerProject(home, where.id, serverProjectId);
    state.serverProjectId = serverProjectId;
    const r = await syncHops({ home, env, localId: where.id, root: where.root, gitRoot: where.gitRoot, serverProjectId, client });
    Object.assign(state, { ok: true, pushed: r.pushed, pulled: r.pulled, rejected: r.rejected, held: r.held, quotaExceeded: r.quotaExceeded, partial: r.partial });
    writeSyncState(home, where.id, env, state);
    const data = { project: { id: where.id, name: binding.name, serverProjectId }, linked, pushed: r.pushed, pulled: r.pulled, rejected: r.rejected, held: r.held, quotaExceeded: r.quotaExceeded, partial: r.partial, lastSeq: r.lastSeq };
    printResult(stdout, { ...args, warnings }, true, data, undefined, formatSync);
    return 0;
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    const prev = readSyncState(home, where.id, env);
    state.error = { code: err.code, message: err.message };
    state.held = prev?.held ?? [];
    writeSyncState(home, where.id, env, state);
    return fail({ code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) }, err.code === "project-ambiguous" ? EXIT_USAGE : 1);
  } finally {
    release();
  }
}
