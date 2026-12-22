/**
 * `mental uninstall` — remove skill/rule/hooks Mental copied into user agent dirs.
 * Does not delete ~/.mental unless `--delete-data DELETE`.
 */
import { existsSync, rmSync } from "node:fs";
import { userMentalDir } from "../lib/bindings.mjs";
import { claudeDirFlags } from "../lib/install-skills.mjs";
import { uninstallSkills } from "../lib/uninstall.mjs";
import { disableHooks } from "../lib/hooks.mjs";
import { findGitRoot } from "../lib/git.mjs";
import { removeTrailerHook } from "../lib/trailer.mjs";
import { disableMcp } from "../lib/mcp-hosts.mjs";
import { printResult, EXIT_USAGE } from "../lib/output.mjs";
import { writeSetupStamp } from "../lib/auto-setup.mjs";

export function cmdUninstall(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  if (!home) {
    printResult(stdout, args, false, undefined, {
      code: "no-home",
      message: "HOME is unset; nothing to uninstall.",
    });
    return 1;
  }

  const deleteData = Boolean(args.flags?.["delete-data"]);
  const confirm = typeof args.flags?.confirm === "string" ? args.flags.confirm : args.rest[0] || "";
  if (deleteData && confirm !== "DELETE") {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "Refusing to delete OKF. Pass --delete-data --confirm DELETE to wipe ~/.mental.",
    });
    return EXIT_USAGE;
  }

  const env = args.env ?? process.env;
  const extraDirs = claudeDirFlags(args);
  const profileOpts = { extraDirs };
  const projectOnly = Boolean(args.flags?.project);
  const skills = uninstallSkills({
    home,
    env,
    projectDir: projectOnly ? args.cwd ?? process.cwd() : null,
    homeUninstall: !projectOnly,
    extraDirs,
  });
  const hooks = projectOnly ? { written: [] } : disableHooks(home, env, profileOpts);
  const gitRoot = findGitRoot(args.cwd ?? process.cwd(), { env });
  const trailer = gitRoot ? removeTrailerHook(gitRoot, env) : { ok: true, removed: false };
  const mcp = projectOnly ? { written: [] } : disableMcp(home, env, profileOpts);
  // Without this stamp, the next `mental` command would set the skill up again.
  if (!projectOnly) writeSetupStamp(home, env, { off: true });
  let wiped = null;
  if (!projectOnly && deleteData && confirm === "DELETE") {
    const root = userMentalDir(home);
    if (existsSync(root)) {
      rmSync(root, { recursive: true, force: true });
      wiped = root;
    }
  }

  printResult(
    stdout,
    args,
    true,
    { removed: skills.removed, hooks: hooks.written, mcp: mcp.written, trailer, wiped },
    undefined,
    () =>
      `removed ${skills.removed.length} skill/rule path(s)${wiped ? `\nwiped ${wiped}` : "\nOKF left in place (~/.mental)"}`,
  );
  return 0;
}
