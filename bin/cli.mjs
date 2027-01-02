#!/usr/bin/env node
/**
 * mental — local-first OKF continuity CLI.
 *
 * Layers (never invert): OKF files → resolver → CLI → index → skill/rule.
 * Agents use --json. They must not grep YAML.
 */
import { isCliEntry } from "./lib/entry.mjs";
import { parseArgv, usage, formatUsageShort, formatCommandHelp } from "./lib/args.mjs";
import { VERSION } from "./lib/pkg.mjs";
import { printResult, EXIT_USAGE, thrownErrorPayload, exitCodeForThrown } from "./lib/output.mjs";
import {
  DAILY_COMMANDS,
  getCommand,
  legalFlagHint,
  suggestCommands,
} from "./lib/catalog.mjs";
import { homeFromEnv } from "./lib/install-cli.mjs";
import { maybeAutoSetup } from "./lib/auto-setup.mjs";

/**
 * Command name → loader of its handler. A command's modules load only when that command runs, so a
 * short process (a hook ping fires on every tool call) does not pay for the whole CLI.
 * @type {Record<string, () => Promise<(args: object, io: object) => number | Promise<number>>>}
 */
export const COMMANDS = {
  where: async () => (await import("./commands/where.mjs")).cmdWhere,
  status: async () => (await import("./commands/status.mjs")).cmdStatus,
  journal: async () => (await import("./lib/similar.mjs")).cmdJournalS,
  decide: async () => (await import("./lib/similar.mjs")).cmdDecideS,
  note: async () => (await import("./lib/similar.mjs")).cmdNoteS,
  install: async () => (await import("./commands/install.mjs")).cmdInstall,
  doctor: async () => (await import("./commands/doctor.mjs")).cmdDoctor,
  local: async () => (await import("./commands/local.mjs")).cmdLocal,
  search: async () => {
    const [{ withTeam }, { cmdSearch }] = await Promise.all([
      import("./lib/team-surface.mjs"),
      import("./commands/search.mjs"),
    ]);
    return withTeam("search", "search", cmdSearch);
  },
  reindex: async () => (await import("./commands/reindex.mjs")).cmdReindex,
  list: async () => (await import("./commands/list.mjs")).cmdList,
  show: async () => (await import("./commands/show.mjs")).cmdShow,
  relink: async () => (await import("./commands/relink.mjs")).cmdRelink,
  retag: async () => (await import("./commands/retag.mjs")).cmdRetag,
  supersede: async () => (await import("./commands/supersede.mjs")).cmdSupersede,
  obsolete: async () => (await import("./commands/supersede.mjs")).cmdObsolete,
  correct: async () => (await import("./commands/correct.mjs")).cmdCorrect,
  failures: async () => (await import("./commands/failures.mjs")).cmdFailures,
  distill: async () => (await import("./commands/distill.mjs")).cmdDistill,
  triage: async () => (await import("./commands/triage.mjs")).cmdTriage,
  apply: async () => (await import("./commands/apply.mjs")).cmdApply,
  confirm: async () => (await import("./commands/confirm.mjs")).cmdConfirm,
  brief: async () => (await import("./commands/brief.mjs")).cmdBrief,
  extract: async () => (await import("./commands/extract.mjs")).cmdExtract,
  heartbeat: async () => (await import("./commands/heartbeat.mjs")).cmdHeartbeat,
  attention: async () => (await import("./lib/similar.mjs")).cmdAttentionS,
  remap: async () => (await import("./commands/remap.mjs")).cmdRemap,
  split: async () => (await import("./commands/split.mjs")).cmdSplit,
  move: async () => (await import("./commands/move.mjs")).cmdMove,
  new: async () => (await import("./commands/split.mjs")).cmdSplit,
  link: async () => (await import("./commands/link.mjs")).cmdLink,
  backup: async () => (await import("./commands/backup.mjs")).cmdBackup,
  restore: async () => (await import("./commands/restore.mjs")).cmdRestore,
  import: async () => (await import("./commands/import.mjs")).cmdImport,
  why: async () => (await import("./commands/why.mjs")).cmdWhy,
  trailer: async () => (await import("./commands/trailer.mjs")).cmdTrailer,
  uninstall: async () => (await import("./commands/uninstall.mjs")).cmdUninstall,
  hooks: async () => (await import("./commands/hooks.mjs")).cmdHooks,
  serve: async () => (await import("./commands/serve.mjs")).cmdServe,
  dashboard: async () => (await import("./commands/dashboard.mjs")).cmdDashboard,
  park: async () => (await import("./lib/similar.mjs")).cmdParkS,
  handoff: async () => (await import("./lib/similar.mjs")).cmdHandoffS,
  pulse: async () => (await import("./commands/pulse.mjs")).cmdPulse,
  option: async () => (await import("./commands/option.mjs")).cmdOption,
  track: async () => (await import("./commands/track.mjs")).cmdTrack,
  schema: async () => (await import("./commands/schema.mjs")).cmdSchema,
  completion: async () => (await import("./commands/completion.mjs")).cmdCompletion,
  auth: async () => (await import("./commands/auth.mjs")).cmdAuth,
  login: async () => (await import("./commands/login.mjs")).cmdLogin,
  logout: async () => (await import("./commands/login.mjs")).cmdLogout,
  sync: async () => (await import("./commands/sync.mjs")).cmdSync,
  project: async () => (await import("./commands/project.mjs")).cmdProject,
  pro: async () => (await import("./commands/pro.mjs")).cmdPro,
  profile: async () => (await import("./commands/profile.mjs")).cmdProfile,
  focus: async () => (await import("./commands/focus.mjs")).cmdFocus,
  team: async () => (await import("./commands/team.mjs")).cmdTeam,
};

/** Commands after which a linked, logged-in project syncs in the background. */
const BACKGROUND_SYNC_AFTER = new Set([
  "journal", "decide", "note", "attention", "park", "handoff", "supersede", "obsolete", "confirm", "apply", "heartbeat", "brief", "status",
]);

/** The ones among them that only look, so they may start a sync less often. */
const READ_COMMANDS = new Set(["heartbeat", "brief", "status"]);

function dailyHint() {
  return `Daily: ${DAILY_COMMANDS.join(", ")}. See mental --help.`;
}

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, home?: string, env?: NodeJS.ProcessEnv, stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, stdin?: NodeJS.ReadableStream, isTTY?: boolean }} [ctx]
 * @returns {Promise<number>}
 */
export async function run(argv, ctx = {}) {
  const stdout = ctx.stdout ?? process.stdout;
  const stderr = ctx.stderr ?? process.stderr;
  const env = ctx.env ?? process.env;
  const cwd = ctx.cwd ?? process.cwd();
  const home = ctx.home ?? homeFromEnv(env);
  const isTTY = ctx.isTTY ?? Boolean(stdout.isTTY);

  const args = parseArgv(argv);
  const io = { stdout, stderr, stdin: ctx.stdin ?? process.stdin, isTTY };
  const ctxArgs = { ...args, cwd, home, env, stderr };
  const humanTty = isTTY && !args.json;

  if (args.version && !args.command && !args.help) {
    stdout.write(`${VERSION}\n`);
    return 0;
  }

  const helpTarget =
    args.command === "help" ? args.rest[0] || null : args.help ? args.command : null;
  if (args.help || args.command === "help") {
    if (helpTarget && helpTarget !== "help") {
      const text = formatCommandHelp(helpTarget);
      if (!text) {
        printResult(stdout, ctxArgs, false, undefined, {
          code: "unknown-command",
          message: `Unknown command: ${helpTarget}`,
          hint: dailyHint(),
        });
        return 1;
      }
      stdout.write(text);
      return 0;
    }
    stdout.write(args.helpLong || args.command === "help" || !args.help ? usage() : formatUsageShort());
    return 0;
  }

  if (args.version) {
    stdout.write(`${VERSION}\n`);
    return 0;
  }

  if (args.parseError) {
    printResult(stdout, ctxArgs, false, undefined, {
      code: "usage",
      message: args.parseError,
      hint: args.command ? legalFlagHint(args.command) : dailyHint(),
    });
    return EXIT_USAGE;
  }

  if (args.unknownFlags.length) {
    const flag = args.unknownFlags[0];
    printResult(stdout, ctxArgs, false, undefined, {
      code: "unknown-flag",
      message: `Unknown flag: --${flag}`,
      hint: args.command ? legalFlagHint(args.command) : dailyHint(),
    });
    return EXIT_USAGE;
  }

  if (!args.command) {
    if (args.json || humanTty) return (await COMMANDS.heartbeat())(ctxArgs, io);
    stdout.write(usage());
    return EXIT_USAGE;
  }

  const load = COMMANDS[args.command];
  if (!load) {
    const suggestions = suggestCommands(args.command);
    printResult(stdout, ctxArgs, false, undefined, {
      code: "unknown-command",
      message: `Unknown command: ${args.command}`,
      hint: humanTty && suggestions.length ? `Did you mean: ${suggestions.join(", ")}? ${dailyHint()}` : dailyHint(),
    });
    return 1;
  }

  if (!getCommand(args.command)) {
    printResult(stdout, ctxArgs, false, undefined, {
      code: "unknown-command",
      message: `Unknown command: ${args.command}`,
      hint: dailyHint(),
    });
    return 1;
  }

  const handler = await load();
  const code = await Promise.resolve(handler(ctxArgs, io));
  if (code === 0 && BACKGROUND_SYNC_AFTER.has(args.command)) {
    const { maybeStartBackgroundSync } = await import("./lib/pro-run.mjs");
    maybeStartBackgroundSync({ cwd, home, env, dir: args.dir ?? null, wrote: !READ_COMMANDS.has(args.command) });
  }
  return code;
}

/**
 * Ends the process after everything that was printed has left it. `process.exit` alone drops what a slow
 * reader of a pipe has not taken yet, so an agent would get half a JSON answer. Output that could not be
 * written (a full disk) is a failure; a reader that stopped early (`| head`) is not.
 * @param {number} code
 */
async function exitAfterOutput(code) {
  const flushed = (stream) =>
    new Promise((done) => {
      stream.once("error", done);
      stream.write("", done);
    });
  const failed = (await Promise.all([flushed(process.stdout), flushed(process.stderr)])).some((err) => err && err.code !== "EPIPE");
  process.exit(failed ? code || 1 : code);
}

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgv(argv);
  if (!args.help && !args.version) {
    const setup = await maybeAutoSetup({ command: args.command, home: homeFromEnv(process.env), env: process.env });
    if (setup?.written && process.stderr.isTTY && !args.json) {
      process.stderr.write(`Mental ${setup.version} set up its skill and rules for your agents. Check with \`mental doctor\`.\n`);
    }
  }
  const code = await run(argv);
  await exitAfterOutput(code);
}

if (isCliEntry(import.meta.url)) {
  main().catch(async (err) => {
    const args = parseArgv(process.argv.slice(2));
    if (args.json) {
      printResult(process.stdout, { json: true, env: process.env }, false, undefined, thrownErrorPayload(err));
      return exitAfterOutput(exitCodeForThrown(err));
    }
    // A busy lock is no defect: the person only has to try again.
    console.error(err?.code === "lock" ? `${err.message}\nAnother Mental command is writing. Try again.` : err);
    return exitAfterOutput(1);
  });
}
