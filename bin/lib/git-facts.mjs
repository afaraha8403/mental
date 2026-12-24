/**
 * Git root and remotes of a working folder, cached between processes.
 *
 * Every Mental command needs these to find its bundle, and asking git takes three process starts.
 * On Windows that costs more than the rest of the command. They only change with the git config, so
 * they are stored next to the stamps of the files that hold it.
 *
 * Only git's answers are stored. Which project they belong to is decided on every call, so
 * `.mental-id`, `mental remap` and a new binding take effect at once.
 */
import { readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { pathKey } from "./file-stamp.mjs";
import { cacheMentalDir } from "./watermark.mjs";
import { findGitRoot, getRemoteUrl, runGit, sameIdentity, walkUpGit } from "./git.mjs";

const FACTS_VERSION = 1;
/** Covers what the stamps cannot see: the system git config and files a config includes. */
const MAX_AGE_MS = 60 * 60 * 1000;
/** These point git at another repository, so its answer is never stored. */
const GIT_REDIRECT = /^GIT_(DIR|WORK_TREE|COMMON_DIR)$/i;
/** These change git's answer for the same folder. Agent apps often set `GIT_CONFIG_*` in their shells. */
const GIT_SETTING = /^GIT_(CONFIG(_.*)?|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)$/i;
/** Settings that name a config file, which can change on its own. */
const GIT_CONFIG_FILE = /^GIT_CONFIG_(GLOBAL|SYSTEM)$/i;

/**
 * @typedef {{ gitRoot: string | null, origin: string | null, upstream: string | null }} GitFacts
 */

/**
 * The git root and the `origin` and `upstream` URLs for `cwd`.
 * @param {string} cwd
 * @param {{ home?: string | null, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {GitFacts}
 */
export function gitFacts(cwd, { home = null, env = process.env } = {}) {
  const walked = walkUpGit(resolve(cwd));
  const redirected = Object.keys(env).some((k) => GIT_REDIRECT.test(k));
  // Without a `.git` above and without a redirect, git has no work tree to report.
  if (!walked && !redirected) return { gitRoot: null, origin: null, upstream: null };
  if (!walked || redirected || !home) return askGit(cwd, env).facts;

  // Each set of git settings has its own file, so an agent's shell and a plain one do not replace
  // each other's answer. A setting can hold a token, so only its hash is used.
  const settings = Object.entries(env).filter(([k]) => GIT_SETTING.test(k)).sort(([a], [b]) => (a < b ? -1 : 1));
  const key = pathKey(settings.length ? JSON.stringify([walked, settings]) : walked);
  const file = join(cacheMentalDir(home, env), `git-${key}.v${FACTS_VERSION}.json`);
  const stamps = JSON.stringify(configFiles(walked, home, env).map(stampOf));
  const stored = load(file);
  if (stored?.for === walked && stored.stamps === stamps && Math.abs(Date.now() - stored.at) < MAX_AGE_MS) {
    return { gitRoot: stored.gitRoot, origin: stored.origin, upstream: stored.upstream };
  }
  const { facts, trusted } = askGit(cwd, env);
  // A broken `.git` can make git answer for a repository further up, whose files are not stamped here.
  if (trusted && facts.gitRoot && sameIdentity(walked, facts.gitRoot)) {
    try {
      writeAtomic(file, JSON.stringify({ for: walked, stamps, at: Date.now(), ...facts }), { mode: 0o600, waitMs: 150 });
      removeExpired(dirname(file));
    } catch {
      // read-only cache folder: ask git again next time
    }
  }
  return facts;
}

/** Settings that differ in every session would otherwise leave a file behind each time. */
function removeExpired(dir) {
  for (const name of readdirSync(dir)) {
    if (!/^git-[0-9a-f]+\.v\d+\.json$/.test(name)) continue;
    const file = join(dir, name);
    if (Date.now() - statSync(file).mtimeMs > 24 * MAX_AGE_MS) unlinkSync(file);
  }
}

/** `trusted` is false when git is missing or refused the folder: that can change without a config edit. */
function askGit(cwd, env) {
  const gitRoot = findGitRoot(cwd, { env });
  if (!gitRoot) return { facts: { gitRoot, origin: null, upstream: null }, trusted: false };
  const facts = { gitRoot, origin: getRemoteUrl(gitRoot, "origin", { env }), upstream: getRemoteUrl(gitRoot, "upstream", { env }) };
  // A refused folder or a missing git also reports no remotes. One found remote proves git answered.
  const trusted = Boolean(facts.origin || facts.upstream) || runGit(gitRoot, ["rev-parse", "--git-dir"], { env }).status === 0;
  return { facts, trusted };
}

/** Every file whose edit can change the root or a remote URL. */
function configFiles(walked, home, env) {
  const dotGit = join(walked, ".git");
  let gitDir = dotGit;
  // A worktree or submodule has a `.git` file that points at its folder.
  const pointer = readText(dotGit)?.match(/^gitdir:\s*(.+?)\s*$/m)?.[1];
  if (pointer) gitDir = isAbsolute(pointer) ? pointer : resolve(walked, pointer);
  const common = readText(join(gitDir, "commondir"))?.trim();
  const commonDir = common ? resolve(gitDir, common) : gitDir;
  const xdg = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() ? env.XDG_CONFIG_HOME : join(home, ".config");
  return [
    dotGit,
    join(commonDir, "config"),
    join(gitDir, "config.worktree"),
    join(home, ".gitconfig"),
    join(xdg, "git", "config"),
    ...Object.entries(env).flatMap(([k, file]) => (file && GIT_CONFIG_FILE.test(k) ? [file] : [])),
  ];
}

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function stampOf(file) {
  try {
    const st = statSync(file);
    // git's own folder changes on every commit. Only its identity matters.
    return st.isDirectory() ? [st.ino] : [st.mtimeMs, st.ctimeMs, st.size, st.ino];
  } catch {
    return null;
  }
}

function load(file) {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    const isUrl = (x) => x === null || typeof x === "string";
    return v && typeof v.gitRoot === "string" && isUrl(v.origin) && isUrl(v.upstream) ? v : null;
  } catch {
    return null;
  }
}
