import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { canonicalPath } from "../bin/lib/git.mjs";
import { listPackedOkfFiles } from "../bin/lib/okf.mjs";

export const CLI = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));

/** Directory link that works unprivileged on Windows (junction) and as a symlink elsewhere. */
export function linkDir(target, path) {
  symlinkSync(target, path, "junction");
}

/** Skip reason when this host cannot create file symlinks (Windows without Developer Mode), else false. */
export const FILE_SYMLINK_SKIP = (() => {
  const dir = mkdtempSync(join(tmpdir(), "mental-symprobe-"));
  try {
    writeFileSync(join(dir, "t"), "x");
    symlinkSync(join(dir, "t"), join(dir, "l"));
    return false;
  } catch (err) {
    return err && err.code === "EPERM" ? "file symlinks need Developer Mode or elevation on this Windows host" : false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

const tempDirs = new Set();
let exitHookInstalled = false;

/**
 * Removes every directory created by `tempDir`/`tempHome` in this test process.
 * Set MENTAL_TEST_KEEP_TMP=1 to keep them for debugging.
 */
function removeTempDirs() {
  if (process.env.MENTAL_TEST_KEEP_TMP === "1") return;
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Best effort: a detached child may still hold files; never fail the run on cleanup.
    }
  }
  tempDirs.clear();
}

/**
 * Creates a temp directory that is removed when the test process exits.
 * Every test temp dir must come from here, or it leaks into the OS temp dir.
 * @param {string} prefix
 * @returns {string}
 */
export function tempDir(prefix = "mental-") {
  const dir = canonicalPath(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.add(dir);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.on("exit", removeTempDirs);
  }
  return dir;
}

export function tempHome(prefix = "mental-") {
  return tempDir(prefix);
}

/**
 * `node:test` skip option: a reason string when this account cannot create symlinks
 * (Windows without Developer Mode or elevation raises EPERM), otherwise false.
 * @type {string | false}
 */
export const symlinkSkip = (() => {
  const dir = mkdtempSync(join(tmpdir(), "mental-symprobe-"));
  try {
    writeFileSync(join(dir, "target"), "x");
    symlinkSync(join(dir, "target"), join(dir, "link"));
    return false;
  } catch (err) {
    return err && (err.code === "EPERM" || err.code === "EACCES")
      ? `symlinks not permitted on this account (${err.code}); enable Developer Mode or run elevated`
      : false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

/**
 * Isolated git env so tests never read or write the machine gitconfig.
 * @param {string} home
 */
export function gitEnv(home) {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Mental Test",
    GIT_AUTHOR_EMAIL: "mental@test.local",
    GIT_COMMITTER_NAME: "Mental Test",
    GIT_COMMITTER_EMAIL: "mental@test.local",
    npm_config_prefix: join(home, ".local"),
    npm_config_update_notifier: "false",
    MENTAL_SKIP_UPDATE_CHECK: "1",
    MENTAL_SKIP_HOST_PLUGIN_CHECK: "1",
    // First-run setup would copy the skill into every fresh test home; tests that need it unset this.
    MENTAL_AUTO_SETUP: "off",
    // A busy Windows runner can miss the 4s decision-model timeout against a local mock,
    // which silently drops to the unranked path and fails ranking assertions.
    MENTAL_JEV_TIMEOUT_MS: "30000",
  };
  // A real Claude profile from the shell running the tests must never receive test installs.
  delete env.CLAUDE_CONFIG_DIR;
  // Tests that run inside a T3 Code thread must not stamp that thread or read its home.
  for (const key of Object.keys(env)) if (key.startsWith("T3CODE_")) delete env[key];
  delete env.NO_COLOR;
  if (env.TERM === "dumb") delete env.TERM;
  return env;
}

export function git(cwd, args, home) {
  const r = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: gitEnv(home),
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${r.stderr || r.stdout}`);
  }
  return r;
}

/**
 * @param {string} home
 * @param {string} cwd
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [extraEnv]
 */
export function mental(home, cwd, args, extraEnv = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd,
    env: { ...gitEnv(home), ...extraEnv },
  });
}

/**
 * @param {string} home
 * @param {{ origin?: string | null, name?: string, nested?: string }} [opts]
 */
export function initRepo(home, { origin = "git@github.com:afaraha8403/mental.git", name = "repo", nested } = {}) {
  const root = join(home, "work", name);
  mkdirSync(root, { recursive: true });
  git(root, ["init", "-b", "main"], home);
  git(root, ["config", "user.email", "mental@test.local"], home);
  git(root, ["config", "user.name", "Mental Test"], home);
  writeFileSync(join(root, "README.md"), "# test\n");
  git(root, ["add", "README.md"], home);
  git(root, ["commit", "-m", "init"], home);
  if (origin) git(root, ["remote", "add", "origin", origin], home);
  let cwd = root;
  if (nested) {
    cwd = join(root, nested);
    mkdirSync(cwd, { recursive: true });
  }
  return { root, cwd };
}

/**
 * Live ~/.mental of the test *process* (not spawn HOME). Read-only source.
 */
export function liveMentalDir() {
  return canonicalPath(join(homedir(), ".mental"));
}

/**
 * Fingerprint used to prove the live store was not mutated.
 * @param {string} root
 * @returns {{ bindingsHash: string, projectIds: string[], okfHash: string }}
 */
export function fingerprintMental(root) {
  const bindings = join(root, "bindings.json");
  const bindingsHash = existsSync(bindings)
    ? createHash("sha256").update(readFileSync(bindings)).digest("hex")
    : "";
  const projects = join(root, "projects");
  let projectIds = [];
  if (existsSync(projects)) {
    try {
      projectIds = readdirSync(projects).sort();
    } catch {
      projectIds = [];
    }
  }
  const okf = createHash("sha256");
  hashPackedTree(okf, root, "");
  for (const id of projectIds) {
    if (!id || id.startsWith(".")) continue;
    hashPackedTree(okf, join(projects, id), `projects/${id}/`);
  }
  return { bindingsHash, projectIds, okfHash: okf.digest("hex") };
}

/**
 * @param {import("node:crypto").Hash} hash
 * @param {string} root
 * @param {string} prefix
 */
function hashPackedTree(hash, root, prefix) {
  const files = [...listPackedOkfFiles(root).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [rel, abs] of files) {
    hash.update(prefix);
    hash.update(rel);
    hash.update("\0");
    hash.update(readFileSync(abs));
  }
}

/**
 * Copy live Mental home into destHome/.mental. Never writes the source.
 * Dest must be under os.tmpdir().
 * @param {string} destHome
 * @param {{ live?: string }} [opts]
 */
export function snapshotLiveMental(destHome, { live = liveMentalDir() } = {}) {
  const src = canonicalPath(live);
  const dest = canonicalPath(join(destHome, ".mental"));
  const tmp = canonicalPath(tmpdir());
  if (dest !== tmp && !dest.startsWith(`${tmp}${sep}`)) {
    throw new Error("snapshot dest must be under os.tmpdir()");
  }
  if (src === dest || dest.startsWith(`${src}${sep}`) || src.startsWith(`${dest}${sep}`)) {
    throw new Error("refusing to snapshot onto the live store");
  }
  if (!existsSync(join(src, "bindings.json"))) {
    return { skipped: true, src, dest };
  }
  if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true, dereference: false });
  return { skipped: false, src, dest, fingerprint: fingerprintMental(src) };
}
