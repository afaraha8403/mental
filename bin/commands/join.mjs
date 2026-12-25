/**
 * `mental join <mtl_join_…> [--yes] [--binding <uuid>]` — onboard onto a team project from an invite.
 *
 * The join page of the dashboard hands out the ticket after the invited person accepts. This
 * command pairs the machine (or reuses the paired device), checks the repository against the
 * project's origins, binds it, and runs the first sync.
 */
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { getRemoteUrl, normalizeOrigin } from "../lib/git.mjs";
import { getBindingProProfile, loadBindings, markBindingTeamLinked, projectSliceDir } from "../lib/bindings.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { cleanServerText, createProClient, ProError, resolveProServer, resolveStoredServer } from "../lib/pro-client.mjs";
import { forgetLedger } from "../lib/pro-ledger.mjs";
import { acquireSyncLock, resolveProTarget, setTargetLink, syncBusy } from "../lib/pro-run.mjs";
import { ensureProjectInfo } from "../lib/pro-team.mjs";
import { chooseProfile, pinTarget, pinnedProfile } from "../lib/pro-profile.mjs";
import { DEFAULT_PROFILE, defaultProfileName, loadProCredentials, saveProCredentials, validProfileName } from "../lib/pro.mjs";
import { deviceGrant } from "./login.mjs";
import { formatPurge, formatSync, purgeLinkedProject, syncLinkedProject, syncReport } from "./sync.mjs";

/** The repository does not carry the project's origin, so nothing was bound. */
export const EXIT_JOIN_NO_MATCH = 3;

const TICKET_RE = /^mtl_join_[A-Za-z0-9]{32}$/;
const PROJECT_ID_RE = /^prj_[A-Za-z0-9]{20}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Same rule as the dashboard's `cloneCommand`: a strict host[:port]/path, because an admin chooses the
// origin and the clone line is meant to be pasted into a shell.
const CLONEABLE_RE = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d{1,5})?(?:\/[A-Za-z0-9._~-]+){1,4}$/i;
const INVITE_HINT = "Open this link in your browser first; it gives you a join ticket.";

/** Reads all of stdin, or "" when there is none. */
function readStdin() {
  try {
    return readFileSync(0, "utf8").trim();
  } catch {
    return "";
  }
}

/** Asks one question on a terminal. An empty answer comes back on end of input. */
function ask(stdin, stderr, question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, output: stderr });
    rl.on("close", () => resolve(""));
    rl.question(question, (answer) => {
      resolve(answer.trim());
      rl.close();
    });
  });
}

/** Whether the text is an invite code or link instead of a join ticket. Never echoed back. */
const looksLikeInvite = (text) => /mtl_inv_/.test(text) || /^https?:\/\//i.test(text) || text.includes("/join/");

/** @param {string} origin `host/path`, as stored on the project. */
const cloneLine = (origin) => (CLONEABLE_RE.test(origin) ? `git clone https://${origin.replace(/\.git$/, "")}.git` : null);

/**
 * @param {object} args
 * @param {{ stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, stdin?: NodeJS.ReadableStream, isTTY?: boolean }} [io]
 * @returns {Promise<number>}
 */
export async function cmdJoin(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;
  const env = args.env ?? process.env;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const cwd = args.cwd ?? process.cwd();
  const flags = args.flags ?? {};
  // A prompt needs a person: a terminal on both ends, and no --json (an agent never answers one).
  const interactive = Boolean(io.isTTY ?? process.stdout.isTTY) && Boolean(stdin?.isTTY) && !args.json;
  /** @type {string[]} */
  const warnings = [];
  const fail = (error, code = 1, data) => {
    printResult(stdout, { ...args, warnings, stderr }, false, data, error);
    return code;
  };
  if (!home) return fail({ code: "no-home", message: "HOME is unset; mental join needs a home directory." });

  const raw = args.rest?.[0];
  if (raw === undefined) {
    return fail({ code: "usage", message: "mental join needs the join ticket from the invite page.", hint: "mental join mtl_join_…  (or pipe it: printf %s \"$TICKET\" | mental join -)" }, EXIT_USAGE);
  }
  const ticket = (raw === "-" ? readStdin() : String(raw)).trim();
  if (!TICKET_RE.test(ticket)) {
    if (looksLikeInvite(ticket)) return fail({ code: "invite-link", message: INVITE_HINT, hint: "After you accept the invite, the page shows a command that starts with mtl_join_." }, EXIT_USAGE);
    return fail({ code: "usage", message: "The join ticket must look like mtl_join_ plus 32 letters or digits.", hint: INVITE_HINT }, EXIT_USAGE);
  }
  if (flags.binding !== undefined && (typeof flags.binding !== "string" || !UUID_RE.test(flags.binding))) {
    return fail({ code: "usage", message: "--binding must be a local project id (a UUID). `mental where` shows it." }, EXIT_USAGE);
  }

  if (flags.profile !== undefined && !validProfileName(flags.profile)) {
    return fail({ code: "usage", message: "--profile must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter or digit." }, EXIT_USAGE);
  }
  // Which identity redeems the ticket: --profile, else the profile the repo (or --binding) is pinned to,
  // else the default. A missing pinned profile is an error; only an explicit --profile (or no profile at
  // all) pairs a new one.
  const flagProfile = typeof flags.profile === "string" ? flags.profile : null;
  const pinnedHere = flagProfile
    ? null
    : typeof flags.binding === "string"
      ? getBindingProProfile(home, flags.binding)
      : (() => {
          const here = resolveProTarget({ cwd, home, env, dir: null, write: false });
          return here.ok ? (here.data.proProfile ?? null) : null;
        })();
  const profile = flagProfile ?? pinnedHere ?? defaultProfileName(home) ?? DEFAULT_PROFILE;
  if (pinnedHere) {
    const picked = chooseProfile(home, { pinned: pinnedHere });
    if (!picked.ok && picked.error.code !== "not-logged-in") return fail(picked.error);
    if (!picked.ok) return fail({ code: "profile_missing", message: `The Mental Pro profile "${pinnedHere}" is not on this machine (this project is pinned to it).`, hint: `Run \`mental login --profile ${pinnedHere}\` to sign in again, or \`mental join --profile <name>\` to use another profile.` });
  }
  const existing = loadProCredentials(home, profile);
  /** @type {{ id: string, name: string }} */
  let project;
  let client;
  let paired = false;
  try {
    if (existing) {
      const stored = resolveStoredServer(env, existing);
      if (stored.warning) warnings.push(stored.warning);
      client = createProClient({ server: stored.server, token: existing.token, reloadToken: () => loadProCredentials(home, profile)?.token ?? null });
      project = (await client.joinRedeem(ticket)).project;
    } else {
      const server = resolveProServer(env, null);
      const anon = createProClient({ server });
      const name = typeof flags.name === "string" && flags.name.trim() ? flags.name.trim().slice(0, 64) : hostname().slice(0, 64) || "device";
      let started = null;
      const grant = await deviceGrant(anon, {
        name,
        env,
        stderr,
        open: Boolean(io.isTTY ?? process.stdout.isTTY) && flags["no-open"] !== true,
        start: async () => {
          started = await anon.joinStart(ticket, name, process.platform);
          stderr.write(`Joining ${cleanServerText(started?.project?.name, 100)}. Approve this computer in the browser where you are signed in as the invited account.\n`);
          return started;
        },
      });
      client = createProClient({ server, token: grant.token });
      const me = await client.me();
      const saved = saveProCredentials(home, { server, deviceId: me.device?.id ?? grant.device_id, token: grant.token, ...(me.account?.id ? { accountId: String(me.account.id) } : {}) }, { profile });
      if (saved.aclApplied === false) {
        warnings.push(`Could not restrict ${saved.path} to your account; other local users may be able to read the token. Fix its permissions or run \`mental logout\`.`);
      }
      project = started?.project;
      paired = true;
    }
    if (!project || !PROJECT_ID_RE.test(String(project.id))) {
      throw new ProError("bad_response", "The server did not say which project this ticket is for.");
    }
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    const ticketGone = err.code === "gone" || err.code === "not_found" || err.code === "forbidden";
    const hint = ticketGone ? "The ticket is expired, already used, unknown, or belongs to another account. Open the invite link in your browser to get a new one." : err.hint;
    return fail({ code: err.code, message: err.message, ...(hint ? { hint } : {}) }, err.code === "usage" ? EXIT_USAGE : 1);
  }

  const afterTicket = `This computer is signed in and you are a member of the project, but this repo is not bound. Run \`mental project link --project ${project.id}\` inside the repository, then \`mental sync\`.`;
  let info;
  try {
    info = await ensureProjectInfo(client, { home, env, projectId: project.id, force: true });
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    return fail({ code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) });
  }
  const name = cleanServerText(info?.name ?? project.name, 100);
  const projectOrigins = (info?.origins ?? []).map((o) => normalizeOrigin(o)).filter(Boolean);
  const detail = { id: project.id, name, origins: projectOrigins };

  /** @param {string} message @param {string | null} [localOrigin] */
  const noMatch = (code, message, localOrigin = null) => {
    const clones = projectOrigins.map(cloneLine).filter(Boolean);
    const suggestion = clones.length
      ? `Suggested (check it is the repository you expect): ${clones[0]}\nThen run \`mental sync\` inside the clone.`
      : `The project is ${project.id}. Ask a teammate where its repository lives, clone it, then run \`mental sync\` inside the clone.`;
    return fail({ code, message, hint: suggestion }, EXIT_JOIN_NO_MATCH, { project: detail, paired, bound: false, localOrigin, suggestedClone: clones[0] ?? null });
  };

  // Which local project binds: --binding, else the repository here.
  const bindings = loadBindings(home).bindings;
  const matching = bindings.filter((b) => (b.origins ?? []).some((o) => projectOrigins.includes(o)));
  /** @type {import("../lib/pro-sync.mjs").ProTarget | null} */
  let target = null;
  if (typeof flags.binding === "string") {
    const b = matching.find((x) => x.id === flags.binding);
    if (!b) {
      return fail({ code: "binding-mismatch", message: `The local project ${flags.binding} does not have an origin of ${name}.`, hint: matching.length ? `Candidates: ${matching.map((m) => m.id).join(", ")}` : "No local project has that origin. Run the command inside the repository." }, EXIT_USAGE);
    }
    const gitRoot = (b.paths ?? []).find((p) => existsSync(p)) ?? null;
    target = {
      where: { root: projectSliceDir(home, b.id), id: b.id, mode: "home", reason: "--binding", gitRoot },
      localId: b.id, name: b.name, origin: b.origins?.[0] ?? null, serverProjectId: b.serverProjectId ?? null, personal: false, proProfile: b.proProfile ?? null,
    };
  } else {
    const resolved = resolveProTarget({ cwd, home, env, dir: null, write: true });
    if (!resolved.ok && resolved.error.code === "ambiguous-origin" && matching.length > 1) {
      const lines = matching.map((m, i) => `  ${i + 1}) ${m.name} — ${m.id}${m.paths?.[0] ? ` (${m.paths[0]})` : ""}`);
      const data = { project: detail, paired, bound: false, candidates: matching.map((m) => ({ id: m.id, name: m.name, paths: m.paths ?? [] })) };
      if (!interactive) {
        return fail({ code: "skipped-ambiguous", message: `Two local projects share the origin of ${name}, so none was bound.`, hint: `Run again with --binding <uuid>, or run it inside the right clone:\n${lines.join("\n")}` }, EXIT_USAGE, data);
      }
      stderr.write(`skipped-ambiguous: ${matching.length} local projects share the origin of ${name}:\n${lines.join("\n")}\n`);
      const n = Number.parseInt(await ask(stdin, stderr, "Which one? (number) "), 10);
      const b = matching[n - 1];
      if (!b) return fail({ code: "skipped-ambiguous", message: "No local project was chosen, so nothing was bound.", hint: "Run again with --binding <uuid>." }, EXIT_USAGE, data);
      const gitRoot = (b.paths ?? []).find((p) => existsSync(p)) ?? null;
      target = {
        where: { root: projectSliceDir(home, b.id), id: b.id, mode: "home", reason: "chosen", gitRoot },
        localId: b.id, name: b.name, origin: b.origins?.[0] ?? null, serverProjectId: b.serverProjectId ?? null, personal: false, proProfile: b.proProfile ?? null,
      };
    } else if (!resolved.ok) {
      return fail({ code: resolved.error.code, message: resolved.error.message, ...(resolved.error.hint ? { hint: resolved.error.hint } : {}) });
    } else if (resolved.data.personal || !resolved.data.where.gitRoot) {
      return noMatch("no-repo", "This directory is not a git repository, so there is nothing to bind.");
    } else {
      const here = resolved.data;
      const localOrigin = normalizeOrigin(getRemoteUrl(here.where.gitRoot, "origin", { env }));
      if (!localOrigin || !projectOrigins.includes(localOrigin)) {
        return noMatch("origin-mismatch", `This repository's origin (${localOrigin ?? "none"}) is not an origin of ${name}. Nothing was bound.`, localOrigin);
      }
      target = here;
    }
  }

  if (target.serverProjectId !== project.id) {
    if (flags.yes !== true) {
      if (!interactive) {
        return fail(
          { code: "confirm-required", message: `Binding this repo to ${name} needs a yes, and there is no terminal to ask.`, hint: `Run again with --yes, or run \`mental project link --project ${project.id}\` here. ${afterTicket}` },
          EXIT_USAGE,
          { project: detail, paired, bound: false },
        );
      }
      const replaces = target.serverProjectId ? ` It is linked to ${target.serverProjectId} now; that link is replaced.` : "";
      stderr.write(`Journal hops and every record not marked private will be shared with the team.${replaces}\n`);
      const answer = (await ask(stdin, stderr, `Bind this repo to ${name}? [y/N] `)).toLowerCase();
      if (answer !== "y" && answer !== "yes") {
        return fail({ code: "declined", message: "Nothing was bound.", hint: afterTicket }, 1, { project: detail, paired, bound: false });
      }
    }
  }

  const lock = await acquireSyncLock(home, target.localId, env);
  if (!lock) {
    const busy = syncBusy();
    return fail({ code: busy.code, message: busy.message, hint: `${busy.hint} ${afterTicket}` }, 1, { project: detail, paired, bound: false });
  }
  try {
    if (target.serverProjectId !== project.id) {
      if (target.serverProjectId) forgetLedger(home, target.localId, target.serverProjectId, env);
      // History before this moment stays private (Appendix C addendum 1).
      target = { ...setTargetLink(home, target, project.id), teamLinkedAt: markBindingTeamLinked(home, target.localId) };
    }
    if (pinnedProfile(home, target) !== profile) pinTarget(home, target, profile);
    const { r } = await syncLinkedProject({ home, env, client, target, serverProjectId: project.id, lock });
    const sync = {
      project: { id: target.localId, name: target.name, serverProjectId: project.id }, linked: "join", ...syncReport(r),
    };
    const data = { project: detail, paired, bound: true, binding: target.localId, sync };
    printResult(stdout, { ...args, warnings, stderr }, true, data, undefined, (d) => `joined ${d.project.name} (${d.project.id}) and bound this repo\n${formatSync(d.sync)}`);
    return 0;
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    if (err.purge) {
      printResult(stdout, { ...args, warnings, stderr }, true, purgeLinkedProject({ home, env, target, serverProjectId: project.id }), undefined, formatPurge);
      return 0;
    }
    return fail({ code: err.code, message: `Joined and bound ${name}, but the first sync failed: ${err.message}`, hint: "Run `mental sync` to retry." }, 1, { project: detail, paired, bound: true, binding: target.localId });
  } finally {
    lock.release();
  }
}
