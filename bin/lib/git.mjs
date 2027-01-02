/**
 * Git helpers: origin identity, worktree root, lightweight snapshots.
 *
 * Origin is a *hint* for Mental bindings, never the id. Canonical form is
 * `host/owner/repo` (no scheme, no `.git`, no userinfo).
 */
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";

/** Whether git runs on this machine. Undefined until the first git call answers it. */
let gitOk;

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, maxBuffer?: number }} [opts]
 */
export function runGit(cwd, args, { env = process.env, maxBuffer } = {}) {
  const r = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    ...(maxBuffer ? { maxBuffer } : {}),
    // Mental only looks. Without this, `git status` takes `index.lock` to refresh the index and an
    // agent's own git command can fail. A git too old to know the variable ignores it.
    env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
    // A detached process (the dashboard) has no console; without this each git call opens a window.
    windowsHide: true,
  });
  if (!r.error) gitOk = true;
  return r;
}

/** True when git runs. Any earlier git call in this process has already answered it. */
export function gitAvailable() {
  if (gitOk !== undefined) return gitOk;
  const r = spawnSync("git", ["--version"], { encoding: "utf8", windowsHide: true });
  gitOk = !r.error && r.status === 0;
  return gitOk;
}

/**
 * Strip a trailing `.git` (case-insensitive) and slashes from a path segment.
 * @param {string} path
 */
function stripGitSuffix(path) {
  return path.replace(/\/+$/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
}

/**
 * Normalize a git remote URL to `host/owner/repo` (or `host/path`).
 * `git@github.com:org/repo.git` ≡ `https://github.com/org/repo`.
 *
 * @param {string | null | undefined} input
 * @returns {string | null}
 */
export function normalizeOrigin(input) {
  if (input == null) return null;
  let s = String(input).trim();
  if (!s) return null;

  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s);

  // SCP-like: [user@]host:path  (not a URL, not a Windows drive)
  if (!hasScheme && !/^[A-Za-z]:[\\/]/.test(s)) {
    const scp = /^(?:[^@]+@)?([^:]+):(.+)$/;
    const m = s.match(scp);
    if (m && m[2] != null && !m[2].startsWith("//")) {
      const host = m[1].toLowerCase();
      const path = stripGitSuffix(m[2].replace(/^\/+/, ""));
      return path ? `${host}/${path}` : host;
    }
  }

  let urlStr = s;
  if (!hasScheme) urlStr = `https://${s}`;

  let u;
  try {
    u = new URL(urlStr);
  } catch {
    return null;
  }

  const host = (u.hostname || "").toLowerCase();
  if (!host) return null;
  let path = stripGitSuffix((u.pathname || "").replace(/^\/+/, ""));
  return path ? `${host}/${path}` : host;
}

/**
 * Drop the Windows `\\?\` device prefix `GetFinalPathNameByHandle` adds.
 * @param {string} p
 */
function stripWin32DevicePrefix(p) {
  if (p.startsWith("\\\\?\\UNC\\")) return `\\\\${p.slice(8)}`;
  if (p.startsWith("\\\\?\\")) return p.slice(4);
  return p;
}

/** Reject cmd-FOR junk (`D:\"C:\Users\..."`) and other non-paths. */
function isSaneAbs(p) {
  if (!p || /["<>|*?]/.test(p)) return false;
  if (process.platform === "win32") return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
  return p.startsWith("/");
}

/**
 * Native realpath: POSIX realpath(3), Windows GetFinalPathNameByHandle
 * (expands 8.3). Never use `cmd for %~fI` — Node's quoting of `/c` pollutes
 * the result (`D:\"C:\Users\RUNNER~1\..."`).
 *
 * @param {string} p
 * @returns {string | null}
 */
function nativeRealpath(p) {
  const impl = typeof realpathSync.native === "function" ? realpathSync.native : realpathSync;
  try {
    const out = stripWin32DevicePrefix(impl(p));
    return isSaneAbs(out) ? out : null;
  } catch {
    return null;
  }
}

/**
 * Stable absolute path. macOS `/var` → `/private/var`. Windows 8.3
 * (`RUNNER~1`) → long name so string equality and `path.relative` agree
 * with `git rev-parse --show-toplevel`.
 *
 * @param {string} input
 * @returns {string}
 */
export function canonicalPath(input) {
  const abs = resolve(String(input));
  const hit = nativeRealpath(abs);
  if (hit) return hit;
  try {
    const js = realpathSync(abs);
    if (isSaneAbs(js)) return js;
  } catch {
    // dest may not exist yet (export --out); canonicalize the parent
  }
  const parent = nativeRealpath(dirname(abs));
  if (parent) return join(parent, basename(abs));
  try {
    const jsParent = realpathSync(dirname(abs));
    if (isSaneAbs(jsParent)) return join(jsParent, basename(abs));
  } catch {
    // keep resolve()
  }
  return abs;
}

/**
 * True when both paths are the same directory/file (8.3 vs long on NTFS).
 * `ino === 0` is treated as unknown (some Windows volumes).
 *
 * @param {string} a
 * @param {string} b
 */
export function sameIdentity(a, b) {
  try {
    const sa = statSync(a);
    const sb = statSync(b);
    return Number(sa.ino) !== 0 && sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

/**
 * True when `child` is `parent` or a descendant. Uses `path.relative` first,
 * then NTFS identity walk so `RUNNER~1` vs `runneradmin` still refuses
 * export `--out` inside the worktree.
 *
 * @param {string} parent
 * @param {string} child
 */
export function isInsideDir(parent, child) {
  const rel = relative(parent, child);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return true;
  let dir = child;
  try {
    statSync(dir);
  } catch {
    dir = dirname(dir);
  }
  dir = resolve(dir);
  const parentAbs = resolve(parent);
  const { root } = parse(dir);
  while (true) {
    if (sameIdentity(parentAbs, dir)) return true;
    if (dir === root || dirname(dir) === dir) return false;
    dir = dirname(dir);
  }
}

/**
 * Walk cwd → filesystem root for `.git` (dir or file).
 * @param {string} start
 * @returns {string | null}
 */
export function walkUpGit(start) {
  let dir = start;
  const { root } = parse(dir);
  while (true) {
    const gitPath = join(dir, ".git");
    if (existsSync(gitPath)) {
      try {
        const st = statSync(gitPath);
        if (st.isDirectory() || st.isFile()) return dir;
      } catch {
        // ignore
      }
    }
    if (dir === root) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Walk from `cwd` to the filesystem root looking for `.git` (dir or file).
 * Prefer `git rev-parse --show-toplevel` when git works (correct for worktrees).
 * When walk-up and git name the same directory, keep walk-up's spelling so
 * 8.3 cwd stays 8.3 if native realpath did not expand it.
 *
 * @param {string} cwd
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {string | null}
 */
export function findGitRoot(cwd, { env = process.env } = {}) {
  const start = resolve(cwd);
  const walked = walkUpGit(start);
  const r = runGit(start, ["rev-parse", "--show-toplevel"], { env });
  const top = r.status === 0 ? (r.stdout || "").trim() : "";
  if (top) {
    const gitTop = canonicalPath(top);
    if (walked && sameIdentity(walked, gitTop)) return canonicalPath(walked);
    return gitTop;
  }
  return walked ? canonicalPath(walked) : null;
}

/**
 * @param {string} cwd
 * @param {string} [name]
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {string | null}
 */
export function getRemoteUrl(cwd, name = "origin", { env = process.env } = {}) {
  const r = runGit(cwd, ["remote", "get-url", name], { env });
  if (r.status !== 0) return null;
  const url = (r.stdout || "").trim();
  return url || null;
}

/** Tool, agent, cache, and build folders that pollute automatic path anchors. */
const NOISY_TOP_DIRS = new Set([
  ".claude",
  ".cursor",
  ".codex",
  ".opencode",
  ".gemini",
  ".agents",
  ".mental",
  ".balakit",
  ".t3",
  ".vscode",
  ".idea",
  ".playwright-mcp",
  ".cache",
  ".tmp",
  ".next",
  ".nuxt",
  ".turbo",
  ".svelte-kit",
  ".venv",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "vendor",
  "target",
  "__pycache__",
  "venv",
  "graphify-out",
  "tmp",
]);
const ALLOWED_DOT_DIRS = new Set([".github", ".gitlab", ".well-known"]);

/**
 * True when a repo-relative path lives inside a local tool, cache, or build folder
 * that should not be automatically attached to continuity records.
 * @param {string} relPath
 */
export function isNoisyAnchorPath(relPath) {
  const norm = String(relPath || "").replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!norm) return false;
  const slash = norm.indexOf("/");
  const top = slash >= 0 ? norm.slice(0, slash) : norm;
  const lower = top.toLowerCase();
  if (NOISY_TOP_DIRS.has(lower)) return true;
  // Hidden dot-directories (e.g. .tool-cache/) are local tool state except CI folders.
  if (slash >= 0 && lower.startsWith(".") && !ALLOWED_DOT_DIRS.has(lower)) return true;
  return false;
}

/** An untracked entry nobody touched for this long was there before the work a record describes. */
const UNTRACKED_FRESH_MS = 24 * 60 * 60 * 1000;
/** An install can add many files at once. They must not push the edited files out. */
const UNTRACKED_CAP = 10;
/** File system entries looked at per anchor, shared out over the untracked entries. */
const UNTRACKED_SCAN = 500;
const UNTRACKED_SCAN_EACH = 20;

/**
 * Newest modified time of a file, or of the files in a folder, from the first `max` entries.
 * @param {string} abs
 * @param {number} max
 * @returns {number}
 */
function newestChange(abs, max) {
  let newest = 0;
  const queue = [abs];
  for (let seen = 0; queue.length && seen < max; seen++) {
    const at = /** @type {string} */ (queue.shift());
    try {
      const st = lstatSync(at);
      if (st.isDirectory()) for (const name of readdirSync(at)) queue.push(join(at, name));
      else newest = Math.max(newest, st.mtimeMs);
    } catch {
      // gone since git listed it
    }
  }
  return newest;
}

/**
 * HEAD sha plus the paths this work changed: tracked changes first, then untracked entries touched
 * in the last day, newest first. An untracked folder that was already lying around explains nothing.
 * Missing git returns null. Callers skip the anchor instead of failing the write.
 * @param {string | null | undefined} gitRoot
 * @param {{ env?: NodeJS.ProcessEnv, cap?: number, now?: number }} [opts]
 * @returns {{ head: string, paths: string[] } | null}
 */
export function gitAnchor(gitRoot, { env = process.env, cap = 50, now = Date.now() } = {}) {
  if (!gitRoot) return null;
  const headR = runGit(gitRoot, ["rev-parse", "HEAD"], { env });
  if (headR.status !== 0) return null;
  const head = (headR.stdout || "").trim();
  if (!/^[0-9a-f]{7,40}$/i.test(head)) return null;
  // `-z` gives real names. The default output quotes and escapes names with spaces or accents.
  const st = runGit(gitRoot, ["status", "--porcelain", "-z"], { env });
  /** @type {string[]} */
  const tracked = [];
  /** @type {string[]} */
  const untracked = [];
  if (st.status === 0) {
    const entries = (st.stdout || "").split("\0");
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.length < 4) continue;
      const path = entry.slice(3).replace(/\\/g, "/");
      if (entry.startsWith("??")) {
        if (!isNoisyAnchorPath(path)) untracked.push(path);
      } else {
        tracked.push(path);
      }
      if (/[RC]/.test(entry.slice(0, 2))) i++; // the old name follows as its own entry
    }
  }
  const share = Math.max(UNTRACKED_SCAN_EACH, Math.floor(UNTRACKED_SCAN / (untracked.length || 1)));
  const fresh = untracked
    .map((path) => ({ path, at: newestChange(join(gitRoot, path), share) }))
    .filter((u) => now - u.at < UNTRACKED_FRESH_MS)
    .sort((a, b) => b.at - a.at || a.path.localeCompare(b.path))
    .slice(0, UNTRACKED_CAP);
  return { head, paths: [...tracked, ...fresh.map((u) => u.path)].slice(0, cap) };
}

/**
 * `git blame -L line,line --porcelain` sha, or null.
 * @param {string | null | undefined} gitRoot
 * @param {string} file
 * @param {number} line
 * @param {NodeJS.ProcessEnv} [env]
 */
export function blameLine(gitRoot, file, line, env = process.env) {
  if (!gitRoot || !Number.isInteger(line) || line < 1) return null;
  const r = runGit(gitRoot, ["blame", "-L", `${line},${line}`, "--porcelain", "--", file], { env });
  if (r.status !== 0) return null;
  const sha = (r.stdout || "").split(/\s/)[0] || "";
  return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null;
}

/**
 * True when `ancestor` is an ancestor of `descendant` (or the same commit).
 * @param {string} gitRoot
 * @param {string} ancestor
 * @param {string} descendant
 * @param {NodeJS.ProcessEnv} [env]
 */
export function isAncestor(gitRoot, ancestor, descendant, env = process.env) {
  if (!gitRoot || !ancestor || !descendant) return false;
  const r = runGit(gitRoot, ["merge-base", "--is-ancestor", ancestor, descendant], { env });
  return r.status === 0;
}

/**
 * Name of the linked git worktree (e.g. `wt-billing`) when `.git` is a worktree pointer file,
 * or null for the main checkout or non-git folders. Zero git spawns; never returns an absolute path.
 * @param {string | null | undefined} gitRoot
 * @returns {string | null}
 */
export function worktreeNameOf(gitRoot) {
  if (!gitRoot) return null;
  const dotGit = join(gitRoot, ".git");
  try {
    if (!statSync(dotGit).isFile()) return null;
    const raw = readFileSync(dotGit, "utf8");
    const m = raw.match(/^gitdir:\s*(.+)$/m);
    if (!m) return null;
    const dir = m[1].trim().replace(/\\/g, "/").replace(/\/+$/, "");
    const wt = dir.match(/\/worktrees\/([^/]+)$/);
    const name = wt ? wt[1] : basename(gitRoot);
    return name ? name.replace(/[^\w.-]/g, "-").slice(0, 64) : null;
  } catch {
    return null;
  }
}

/**
 * Current branch name and linked worktree name (never absolute paths) for parallel session tracking.
 * @param {string | null | undefined} gitRoot
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ branch: string | null, worktree: string | null }}
 */
export function gitSessionContext(gitRoot, { env = process.env } = {}) {
  if (!gitRoot) return { branch: null, worktree: null };
  const worktree = worktreeNameOf(gitRoot);
  const r = runGit(gitRoot, ["rev-parse", "--abbrev-ref", "HEAD"], { env });
  const raw = r.status === 0 ? r.stdout.trim() : "";
  const branch = raw && raw !== "HEAD" ? raw : null;
  return { branch, worktree };
}

/**
 * Short HEAD SHA for cache validation, or null when not in a git repo with commits.
 * @param {string | null | undefined} gitRoot
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {string | null}
 */
export function gitHead(gitRoot, { env = process.env } = {}) {
  if (!gitRoot) return null;
  const r = runGit(gitRoot, ["rev-parse", "--short=7", "HEAD"], { env });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/**
 * Lightweight git snapshot for `mental status`. Missing git → null fields.
 * Branch and dirty state come from one `status -sb` call.
 *
 * @param {string | null} gitRoot
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 */
export function gitSnapshot(gitRoot, { env = process.env } = {}) {
  const none = { branch: null, dirty: false, porcelain: "", recent: [] };
  if (!gitRoot) return none;
  // One status call carries the branch line and the porcelain. `rev-parse` is not a third spawn.
  const st = runGit(gitRoot, ["status", "-sb", "--porcelain"], { env });
  if (/** @type {any} */ (st.error)?.code === "ENOENT") return none;
  let branch = null;
  let porcelain = "";
  if (st.status === 0) {
    const lines = (st.stdout || "").split(/\r?\n/);
    const head = lines[0] || "";
    if (head.startsWith("## ")) {
      const rest = head.slice(3).trim();
      branch = rest.startsWith("HEAD (no branch)") ? "HEAD" : rest.split("...")[0].trim() || null;
    }
    porcelain = lines.slice(1).filter((l) => l.length > 0).join("\n");
    if (porcelain) porcelain += "\n";
  }
  const log = runGit(gitRoot, ["log", "-5", "--oneline"], { env });
  const recent =
    log.status === 0
      ? (log.stdout || "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
  return { branch, dirty: porcelain.trim().length > 0, porcelain, recent };
}

/**
 * Unique commit calendar dates (git log --date=short). Empty if git fails.
 * Does not convert commits into hours.
 * @param {string | null} gitRoot
 * @param {{ since?: string, until?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function commitShortDates(gitRoot, { since, until, env = process.env } = {}) {
  if (!gitRoot) return [];
  const args = ["log", "--format=%ad", "--date=short"];
  if (since) args.push(`--since=${since} 00:00:00`);
  if (until) args.push(`--until=${until} 23:59:59`);
  const log = runGit(gitRoot, args, { env });
  if (log.status !== 0) return [];
  const days = new Set();
  for (const line of (log.stdout || "").split(/\r?\n/)) {
    const d = line.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) days.add(d);
  }
  return [...days].sort();
}
