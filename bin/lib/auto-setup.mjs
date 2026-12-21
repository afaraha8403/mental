/**
 * First-run setup. After `npm i -g`, the first `mental` command copies the home
 * skill and rules, creates `~/.mental`, and adds the git exclude. A new CLI
 * version does the same once, so an upgrade refreshes the skill without
 * `mental install`.
 *
 * The stamp lives in the cache folder, not in `~/.mental`, because a backup
 * restored on another machine must not mark that machine as set up.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { VERSION } from "./pkg.mjs";
import { cacheMentalDir } from "./watermark.mjs";

/** Commands that never trigger first-run setup: they manage the install themselves or must stay side-effect free. */
export const AUTO_SETUP_SKIP = new Set(["install", "uninstall", "serve", "completion", "schema", "help"]);

/**
 * Path of the machine-local setup stamp.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 */
export function setupStampFile(home, env = process.env) {
  return join(cacheMentalDir(home, env), "setup.json");
}

/**
 * Read the setup stamp. A missing or unreadable stamp reads as empty.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ version?: string, off?: boolean }}
 */
export function readSetupStamp(home, env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(setupStampFile(home, env), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Write the setup stamp. `off: true` (after `mental uninstall`) stops first-run setup until `mental install`.
 * Fails soft: a read-only cache only means setup runs again next time.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} env
 * @param {{ version?: string, off?: boolean }} stamp
 */
export function writeSetupStamp(home, env, stamp) {
  const file = setupStampFile(home, env);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(file, `${JSON.stringify({ ...stamp, at: new Date().toISOString() }, null, 2)}\n`);
  } catch {
    // the next command retries
  }
}

/**
 * Run home setup once per CLI version. Never throws and never writes to stdout.
 *
 * Skipped when `MENTAL_AUTO_SETUP=off`, after `mental uninstall`, for the commands in
 * `AUTO_SETUP_SKIP`, and when this version already ran it.
 *
 * The install modules load only when setup is due, because this check runs before every command.
 *
 * @param {{ command: string | null, home: string | null, env?: NodeJS.ProcessEnv, version?: string }} o
 * @returns {Promise<{ version: string, written: number, failed: number, ignore: boolean } | null>} null when nothing ran
 */
export async function maybeAutoSetup({ command, home, env = process.env, version = VERSION }) {
  if (!home || (command && AUTO_SETUP_SKIP.has(command))) return null;
  if (String(env.MENTAL_AUTO_SETUP || "").toLowerCase() === "off") return null;
  const stamp = readSetupStamp(home, env);
  if (stamp.off === true || stamp.version === version) return null;
  try {
    const [{ userMentalDir }, { ensureMentalExcluded }, { installSkills }, { ensureSkeleton }] = await Promise.all([
      import("./bindings.mjs"),
      import("./ignore.mjs"),
      import("./install-skills.mjs"),
      import("./okf.mjs"),
    ]);
    const installed = installSkills({ home, projectDir: null, homeInstall: true, env });
    ensureSkeleton(userMentalDir(home), { name: "personal" });
    const ignore = ensureMentalExcluded({ home, env });
    writeSetupStamp(home, env, { version });
    return { version, written: installed.written.length, failed: installed.failed.length, ignore: ignore.ok };
  } catch {
    return null;
  }
}
