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
import { cmdWhere } from "./commands/where.mjs";
import { cmdStatus } from "./commands/status.mjs";
import { cmdJournalS, cmdDecideS, cmdNoteS, cmdAttentionS, cmdParkS, cmdHandoffS } from "./lib/similar.mjs";
import { cmdRelink } from "./commands/relink.mjs";
import { cmdRetag } from "./commands/retag.mjs";
import { cmdSupersede, cmdObsolete } from "./commands/supersede.mjs";
import { cmdBrief } from "./commands/brief.mjs";
import { cmdExtract } from "./commands/extract.mjs";
import { cmdInstall } from "./commands/install.mjs";
import { cmdDoctor } from "./commands/doctor.mjs";
import { cmdLocal } from "./commands/local.mjs";
import { cmdSearch } from "./commands/search.mjs";
import { cmdReindex } from "./commands/reindex.mjs";
import { cmdList } from "./commands/list.mjs";
import { cmdShow } from "./commands/show.mjs";
import { cmdHeartbeat } from "./commands/heartbeat.mjs";
import { cmdRemap } from "./commands/remap.mjs";
import { cmdSplit } from "./commands/split.mjs";
import { cmdMove } from "./commands/move.mjs";
import { cmdLink } from "./commands/link.mjs";
import { cmdBackup } from "./commands/backup.mjs";
import { cmdRestore } from "./commands/restore.mjs";
import { cmdImport } from "./commands/import.mjs";
import { cmdWhy } from "./commands/why.mjs";
import { cmdTrailer } from "./commands/trailer.mjs";
import { cmdUninstall } from "./commands/uninstall.mjs";
import { cmdHooks } from "./commands/hooks.mjs";
import { cmdServe } from "./commands/serve.mjs";
import { cmdDashboard } from "./commands/dashboard.mjs";
import { cmdPulse } from "./commands/pulse.mjs";
import { cmdOption } from "./commands/option.mjs";
import { cmdTrack } from "./commands/track.mjs";
import { cmdSchema } from "./commands/schema.mjs";
import { cmdCompletion } from "./commands/completion.mjs";
import { cmdLogin, cmdLogout } from "./commands/login.mjs";
import { cmdSync } from "./commands/sync.mjs";
import { cmdJoin } from "./commands/join.mjs";
import { cmdProject } from "./commands/project.mjs";
import { cmdPro } from "./commands/pro.mjs";
import { cmdProfile } from "./commands/profile.mjs";
import { cmdFocus } from "./commands/focus.mjs";
import { cmdTeam } from "./commands/team.mjs";
import { withTeam } from "./lib/team-surface.mjs";
import { maybeStartBackgroundSync } from "./lib/pro-sync.mjs";
import { homeFromEnv } from "./lib/install-cli.mjs";
import { maybeAutoSetup } from "./lib/auto-setup.mjs";

export { parseArgv } from "./lib/args.mjs";
export { normalizeOrigin, findGitRoot } from "./lib/git.mjs";
export { resolveBundle, findLocalMental } from "./lib/resolve.mjs";
export { resolveOrCreateBinding, loadBindings } from "./lib/bindings.mjs";
export { cmdWhere } from "./commands/where.mjs";
export { cmdStatus } from "./commands/status.mjs";

export const COMMANDS = {
  where: cmdWhere,
  status: cmdStatus,
  journal: cmdJournalS,
  decide: cmdDecideS,
  note: cmdNoteS,
  install: cmdInstall,
  doctor: cmdDoctor,
  local: cmdLocal,
  search: withTeam("search", "search", cmdSearch),
  reindex: cmdReindex,
  list: cmdList,
  show: cmdShow,
  relink: cmdRelink,
  retag: cmdRetag,
  supersede: cmdSupersede,
  obsolete: cmdObsolete,
  brief: cmdBrief,
  extract: cmdExtract,
  heartbeat: cmdHeartbeat,
  attention: cmdAttentionS,
  remap: cmdRemap,
  split: cmdSplit,
  move: cmdMove,
  new: cmdSplit,
  link: cmdLink,
  backup: cmdBackup,
  restore: cmdRestore,
  import: cmdImport,
  why: cmdWhy,
  trailer: cmdTrailer,
  uninstall: cmdUninstall,
  hooks: cmdHooks,
  serve: cmdServe,
  dashboard: cmdDashboard,
  park: cmdParkS,
  handoff: cmdHandoffS,
  pulse: cmdPulse,
  option: cmdOption,
  track: cmdTrack,
  schema: cmdSchema,
  completion: cmdCompletion,
  login: cmdLogin,
  logout: cmdLogout,
  sync: cmdSync,
  join: cmdJoin,
  project: cmdProject,
  pro: cmdPro,
  profile: cmdProfile,
  focus: cmdFocus,
  team: cmdTeam,
};

/** Commands after which a linked, logged-in project syncs in the background. */
const BACKGROUND_SYNC_AFTER = new Set([
  "journal", "decide", "note", "attention", "park", "handoff", "supersede", "obsolete", "heartbeat", "brief", "status",
]);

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
    if (args.json) return cmdHeartbeat(ctxArgs, io);
    if (humanTty) return cmdHeartbeat(ctxArgs, io);
    stdout.write(usage());
    return EXIT_USAGE;
  }

  const handler = COMMANDS[args.command];
  if (!handler) {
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

  const code = await Promise.resolve(handler(ctxArgs, io));
  if (code === 0 && BACKGROUND_SYNC_AFTER.has(args.command)) {
    maybeStartBackgroundSync({ cwd, home, env, dir: args.dir ?? null });
  }
  return code;
}

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgv(argv);
  if (!args.help && !args.version) {
    const setup = maybeAutoSetup({ command: args.command, home: homeFromEnv(process.env), env: process.env });
    if (setup?.written && process.stderr.isTTY && !args.json) {
      process.stderr.write(`Mental ${setup.version} set up its skill and rules for your agents. Check with \`mental doctor\`.\n`);
    }
  }
  const code = await run(argv);
  process.exit(code);
}

if (isCliEntry(import.meta.url)) {
  main().catch((err) => {
    const args = parseArgv(process.argv.slice(2));
    if (args.json) {
      printResult(process.stdout, { json: true, env: process.env }, false, undefined, thrownErrorPayload(err));
      process.exit(exitCodeForThrown(err));
    }
    console.error(err);
    process.exit(1);
  });
}
