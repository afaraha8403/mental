/**
 * `mental auth login|logout|status` — the sign-in commands of Mental Pro in one place.
 */
import { flagsForCommand } from "../lib/catalog.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { cmdLogin, cmdLogout } from "./login.mjs";
import { cmdPro } from "./pro.mjs";

const SUBS = {
  login: { run: cmdLogin, flagsOf: "login" },
  logout: { run: cmdLogout, flagsOf: "logout" },
  status: { run: (args, io) => cmdPro({ ...args, rest: ["status"] }, io), flagsOf: "pro" },
};

/**
 * Runs the subcommand with the same behavior as `mental login`, `mental logout` and `mental pro status`.
 * @param {object} args
 * @param {{ stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, isTTY?: boolean }} [io]
 * @returns {Promise<number>}
 */
export async function cmdAuth(args, io = {}) {
  const usage = (message) => {
    printResult(io.stdout ?? process.stdout, args, false, undefined, { code: "usage", message, hint: "mental auth login | mental auth logout | mental auth status" });
    return EXIT_USAGE;
  };
  const name = args.rest?.[0];
  const sub = Object.hasOwn(SUBS, name ?? "") ? SUBS[name] : null;
  if (!sub) return usage(name ? `Unknown auth command: ${name}` : "auth needs a command: login, logout or status.");
  const legal = new Set(flagsForCommand(sub.flagsOf).map((f) => f.name));
  const wrong = Object.keys(args.flags ?? {}).find((f) => !legal.has(f));
  if (wrong) return usage(`auth ${name} does not take --${wrong}.`);
  return sub.run({ ...args, rest: args.rest.slice(1) }, io);
}
