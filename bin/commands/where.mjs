/**
 * `mental where` — print the active OKF bundle. Agents call this first.
 */
import { existsSync, readdirSync } from "node:fs";
import { join, parse, resolve } from "node:path";
import { resolveBundle } from "../lib/resolve.mjs";
import { formatWhere, printResult } from "../lib/output.mjs";

const CHILD_REPO_CAP = 16;
const SKIP_DIRS = new Set(["node_modules"]);

function subdirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Git repositories inside a folder that is not one: one level down, plus one level deeper
 * inside folders that are not repositories. This is the layout of a multi-repo T3 Code project.
 * @param {string} cwd
 * @returns {string[]} cwd-relative paths with `/` separators
 */
function childRepos(cwd) {
  /** @type {string[]} */
  const found = [];
  const abs = resolve(cwd);
  if (abs === parse(abs).root) return found;
  for (const name of subdirs(abs)) {
    if (found.length >= CHILD_REPO_CAP) break;
    const dir = join(abs, name);
    if (existsSync(join(dir, ".git"))) {
      found.push(name);
      continue;
    }
    for (const inner of subdirs(dir)) {
      if (found.length >= CHILD_REPO_CAP) break;
      if (existsSync(join(dir, inner, ".git"))) found.push(`${name}/${inner}`);
    }
  }
  return found;
}

/**
 * @param {{ json: boolean, dir?: string, cwd?: string, home?: string, env?: NodeJS.ProcessEnv }} args
 * @param {{ stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream }} [io]
 * @returns {number} exit code
 */
export function cmdWhere(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const resolved = resolveBundle({
    cwd: args.cwd ?? process.cwd(),
    home: args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null,
    env: args.env ?? process.env,
    dir: args.dir ?? null,
    write: false,
  });

  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }

  let data = resolved.data;
  if (data.mode === "personal") {
    const repos = childRepos(args.cwd ?? process.cwd());
    if (repos.length) {
      data = {
        ...data,
        childRepos: repos,
        hint: "This folder holds git repositories but is not one. Run Mental from inside one of them so writes reach that project.",
      };
    }
  }
  printResult(stdout, args, true, data, undefined, formatWhere);
  return 0;
}
