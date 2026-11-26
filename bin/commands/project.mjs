/**
 * `mental project link|unlink` — tie a bundle to a Mental Pro project, or forget the tie.
 */
import { getRemoteUrl, normalizeOrigin } from "../lib/git.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { createProClient, ProError, resolveStoredServer } from "../lib/pro-client.mjs";
import { linkPersonal, linkRepoByOrigin, verifyProject } from "../lib/pro-link.mjs";
import { markBindingTeamLinked } from "../lib/bindings.mjs";
import { clearSyncState, forgetLedger, resolveProTarget, setTargetLink } from "../lib/pro-sync.mjs";
import { loadProCredentials } from "../lib/pro.mjs";

const SERVER_PROJECT_RE = /^prj_[A-Za-z0-9]{20}$/;
const MAX_NAME = 200;

/**
 * @param {object} args
 * @param {{ stdout?: NodeJS.WritableStream }} [io]
 * @returns {Promise<number>}
 */
export async function cmdProject(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const env = args.env ?? process.env;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const cwd = args.cwd ?? process.cwd();
  /** @type {string[]} */
  const warnings = [];
  const fail = (error, code = 1) => {
    printResult(stdout, { ...args, warnings }, false, undefined, error);
    return code;
  };
  const sub = args.rest?.[0];
  if (sub !== "link" && sub !== "unlink") {
    return fail({ code: "usage", message: `Unknown project subcommand: ${sub ?? "(none)"}`, hint: "mental project link | mental project unlink" }, EXIT_USAGE);
  }
  if (!home) return fail({ code: "no-home", message: "HOME is unset." });
  const flagProject = args.flags?.project;
  const flagName = args.flags?.name;
  const create = args.flags?.create === true;
  if (sub === "link") {
    if (flagProject !== undefined && (typeof flagProject !== "string" || !SERVER_PROJECT_RE.test(flagProject))) {
      return fail({ code: "usage", message: "--project must be a Pro project id like prj_… (20 letters or digits)." }, EXIT_USAGE);
    }
    if (flagProject !== undefined && create) {
      return fail({ code: "usage", message: "--project and --create cannot be combined: --project links to an existing project, --create makes a new one." }, EXIT_USAGE);
    }
    if (flagName !== undefined && (typeof flagName !== "string" || !flagName.trim() || flagName.length > MAX_NAME)) {
      return fail({ code: "usage", message: `--name must be 1 to ${MAX_NAME} characters.` }, EXIT_USAGE);
    }
    if (flagName !== undefined && !create) {
      return fail({ code: "usage", message: "--name only applies together with --create." }, EXIT_USAGE);
    }
  }

  const resolved = resolveProTarget({ cwd, home, env, dir: args.dir ?? null, write: sub === "link" });
  if (!resolved.ok) return fail(resolved.error);
  const target = resolved.data;

  if (sub === "unlink") {
    const was = target.serverProjectId;
    if (was) {
      forgetLedger(home, target.localId, was, env);
      clearSyncState(home, target.localId, env);
      setTargetLink(home, target, null);
    }
    printResult(stdout, args, true, { unlinked: Boolean(was), project: { id: target.localId, name: target.name, serverProjectId: was } }, undefined, (d) =>
      d.unlinked ? `unlinked ${d.project.name} from ${d.project.serverProjectId}. Local files and server data are untouched.` : `${d.project.name} was not linked.`,
    );
    return 0;
  }

  const creds = loadProCredentials(home);
  if (!creds) return fail({ code: "not-logged-in", message: "Not logged in to Mental Pro.", hint: "Run `mental login`." });
  let server;
  try {
    const r = resolveStoredServer(env, creds);
    server = r.server;
    if (r.warning) warnings.push(r.warning);
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    return fail({ code: err.code, message: err.message }, EXIT_USAGE);
  }
  const client = createProClient({ server, token: creds.token });
  try {
    const name = typeof flagName === "string" ? flagName.trim() : target.name;
    let id;
    let how;
    let ownerType = "account";
    if (flagProject) {
      const found = await verifyProject(client, flagProject, { personal: target.personal });
      id = flagProject;
      how = "flag";
      ownerType = found.owner_type ?? "account";
    } else if (target.personal) {
      ({ id, how } = create ? await createOnly(client, { name, kind: "personal" }) : await linkPersonal(client, { name, create: false }));
    } else {
      const origin = target.origin ?? normalizeOrigin(target.where.gitRoot ? getRemoteUrl(target.where.gitRoot, "origin", { env }) : null);
      ({ id, how, ownerType = "account" } = create ? await createOnly(client, { name, kind: "repo", origin }) : await linkRepoByOrigin(client, { name, origin, create: false }));
    }
    if (id !== target.serverProjectId) {
      if (target.serverProjectId) forgetLedger(home, target.localId, target.serverProjectId, env);
      setTargetLink(home, target, id);
    }
    // History before this moment stays private (Appendix C addendum 1).
    if (ownerType === "team" && !target.personal) markBindingTeamLinked(home, target.localId);
    printResult(stdout, { ...args, warnings }, true, { project: { id: target.localId, name: target.name, serverProjectId: id }, linked: how }, undefined, (d) =>
      `linked ${d.project.name} to ${d.project.serverProjectId} (${d.linked}). Run \`mental sync\`.`,
    );
    return 0;
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    return fail({ code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) }, err.code === "project-ambiguous" ? EXIT_USAGE : 1);
  }
}

/** `--create`: always makes a project. A second personal project is the server's 409. */
async function createOnly(client, { name, kind, origin }) {
  try {
    const { project } = await client.createProject({ name, kind, ...(origin ? { origin } : {}) });
    return { id: project.id, how: "created" };
  } catch (err) {
    if (err instanceof ProError && err.code === "conflict" && kind === "personal") {
      err.hint = "This account already has a personal project. Run `mental project link` without --create.";
    }
    throw err;
  }
}
