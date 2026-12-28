/**
 * `mental split` — this clone gets a new UUID (empty or `--copy` of current OKF).
 */
import { findGitRoot, getRemoteUrl } from "../lib/git.mjs";
import { loadBindings, projectSliceDir, splitBinding } from "../lib/bindings.mjs";
import { bundleName, copyOkfTree, ensureSkeleton, listPackedOkfFiles } from "../lib/okf.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { localStores } from "../lib/stores.mjs";
import { runningCount } from "../lib/time.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";

export function cmdSplit(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const cwd = args.cwd ?? process.cwd();
  const env = args.env ?? process.env;
  if (!home) {
    printResult(stdout, args, false, undefined, {
      code: "no-home",
      message: "HOME is unset; Mental will not write.",
    });
    return 1;
  }

  const gitRoot = findGitRoot(cwd, { env });
  if (!gitRoot) {
    printResult(stdout, args, false, undefined, {
      code: "not-git",
      message: "mental split needs a git repository.",
    });
    return 1;
  }

  const copy = Boolean(args.flags?.copy);
  const prior = resolveBundle({ cwd, home, env, dir: args.dir ?? null, write: true });
  if (prior.ok && prior.data.mode === "local" && runningCount(prior.data.root) > 0) {
    printResult(stdout, args, false, undefined, { code: "usage", message: "A clock runs in this clone, and it belongs to the first project. Run `mental track stop`, then split." });
    return EXIT_USAGE;
  }
  // A fork has no project of its own yet, and split is one of the two ways to give it one.
  const forkOf = prior.ok ? null : prior.error.fromId ?? null;
  if (!prior.ok && !forkOf) {
    printResult(stdout, args, false, undefined, prior.error);
    return 1;
  }
  const fromId = prior.ok ? prior.data.id : forkOf;
  const original = prior.ok ? null : loadBindings(home).bindings.find((b) => b.id === forkOf);
  const fromRoot = prior.ok
    ? prior.data.root
    : [...localStores(original, { home, env, cwd }), projectSliceDir(home, forkOf)].find((root) => listPackedOkfFiles(root).size > 0);
  if (copy && !fromRoot) {
    printResult(stdout, args, false, undefined, {
      code: "not-found",
      message: `This computer has no records of ${original?.name || forkOf} to copy.`,
      hint: "Run `mental split` without --copy for an empty project.",
    });
    return 1;
  }

  const origin = getRemoteUrl(gitRoot, "origin", { env });
  const split = splitBinding({ home, gitRoot, origin });
  if (!split.ok) {
    printResult(stdout, args, false, undefined, { code: split.code, message: split.message });
    return 1;
  }
  const dest = split.dest;
  if (copy && fromRoot) copyOkfTree(fromRoot, dest);
  ensureSkeleton(dest, { name: bundleName(dest, split.id) });

  printResult(
    stdout,
    args,
    true,
    { id: split.id, fromId, gitRoot, copied: copy, root: dest, dest: projectSliceDir(home, split.id) },
    undefined,
    () => `split ${fromId || "—"} → ${split.id}${copy ? " (copied the records, not the hours)" : ""}`,
  );
  return 0;
}
