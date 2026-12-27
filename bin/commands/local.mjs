/**
 * `mental local` — opt in to a project-local bundle.
 * Refuse unless git will ignore `./.mental/` (v1 always private).
 *
 * Leftover Balakit `./.mental` is snapshotted into the home UUID store first,
 * then this folder becomes the write root.
 *
 * `--import` and `--move` copy the records of the home UUID slice into `./.mental`, also when
 * the store is already local. A record that is there already is never overwritten.
 * `--move --delete-home` then deletes the home copy, but only when every record has arrived.
 */
import { existsSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { findGitRoot } from "../lib/git.mjs";
import { assertLocalIgnorable } from "../lib/ignore.mjs";
import { bundleName, copyOkfTree, ensureSkeleton } from "../lib/okf.mjs";
import { printResult } from "../lib/output.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { projectSliceDir, setBindingStore } from "../lib/bindings.mjs";
import { isOptedInLocal, markOptedInLocal } from "../lib/import-legacy.mjs";
import { copyHomeRecords } from "../lib/stores.mjs";

export function cmdLocal(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const cwd = args.cwd ?? process.cwd();
  const env = args.env ?? process.env;
  const home = args.home ?? env.HOME ?? env.USERPROFILE ?? null;
  const doImport = Boolean(args.flags?.import);
  const doMove = Boolean(args.flags?.move);
  const deleteHome = Boolean(args.flags?.["delete-home"]);

  const gitRoot = findGitRoot(cwd, { env });
  const destRoot = gitRoot || cwd;
  const dest = join(destRoot, ".mental");

  const gate = assertLocalIgnorable(destRoot, { env });
  if (!gate.ok) {
    printResult(stdout, args, false, undefined, gate.error);
    return 1;
  }

  const leftoverExists = existsSync(dest);
  const alreadyOpted = leftoverExists && isOptedInLocal(dest);

  if (leftoverExists && !alreadyOpted) {
    resolveBundle({
      cwd,
      home,
      env,
      dir: args.dir ?? null,
      write: true,
    });
  }

  const homeWhere = resolveBundle({
    cwd,
    home,
    env,
    dir: args.dir ?? null,
    write: true,
  });
  if (!homeWhere.ok) {
    printResult(stdout, args, false, undefined, homeWhere.error);
    return 1;
  }

  const created = !leftoverExists;
  ensureSkeleton(dest, { name: bundleName(dest, basename(destRoot)) });

  const { id, mode, root } = homeWhere.data;
  const slice = id && home ? projectSliceDir(home, id) : null;
  let copied = [];
  /** @type {string[]} */
  let differs = [];
  if (doImport || doMove) {
    // A leftover folder was normalized into the home slice a moment ago, so that copy wins over it.
    if (mode === "home") copied = copyOkfTree(slice ?? root, dest);
    const left = slice ? copyHomeRecords(slice, dest) : { copied: [], differs: [] };
    copied = [...copied, ...left.copied];
    differs = left.differs;
  }

  markOptedInLocal(dest);

  const where = resolveBundle({
    cwd,
    home,
    env,
    dir: args.dir ?? null,
    write: true,
  });
  if (where.ok && where.data.id && home) {
    setBindingStore(home, where.data.id, "local");
  }

  let purged = null;
  if (doMove && deleteHome && slice && existsSync(slice) && slice !== dest && differs.length === 0) {
    rmSync(slice, { recursive: true, force: true });
    purged = slice;
  }

  const data = {
    root: dest,
    created,
    imported: doImport || doMove,
    copied,
    differs,
    purged,
    gitRoot: gitRoot || null,
    where: where.ok ? where.data : null,
  };
  printResult(
    stdout,
    args,
    true,
    data,
    undefined,
    () => {
      const lines = [`${created ? "created" : "already present"} ${dest}`];
      if (copied.length) lines.push(`copied ${copied.join(", ")}`);
      if (purged) lines.push(`deleted ${purged}`);
      if (differs.length) lines.push(`kept ${slice}: these are different there, and nothing was overwritten: ${differs.join(", ")}`);
      return lines.join("\n");
    },
  );
  return 0;
}
