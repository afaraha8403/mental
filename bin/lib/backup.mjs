/**
 * Whole-home OKF backup. Portable directory; identities without machine paths.
 * A project with local stores is packed from those and from its home slice together.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { retryTransient, withFileLock } from "./atomic.mjs";
import { canonicalPath, findGitRoot, isInsideDir } from "./git.mjs";
import { loadBindings, projectSliceDir, userMentalDir, isPortableSliceId } from "./bindings.mjs";
import { listConflictCopies, listPackedOkfFiles, mergeOkfTree, restoreConflictCopies } from "./okf.mjs";
import { claimHere, journalHolds, localStores, unreadStores } from "./stores.mjs";
import { assertExportOutPath } from "./time.mjs";

export const BACKUP_VERSION = 1;
export const BACKUP_MANIFEST = "backup.json";
/** Folder in a backup for the versions of a record that are not the newest one. Restore does not read it. */
export const OTHER_VERSIONS = "other-versions";

/** The new backup while it is made, and the last one while the new one takes its place. */
const STAGING = ".mental-new-backup";
export const PREVIOUS = ".mental-previous-backup";
const LOCK = ".mental-backup.lock";
/** How long a lock from another computer counts. Nobody here can see whether its backup still runs. */
const LOCK_STALE_MS = 10 * 60 * 1000;
/** How long a lock without an owner counts. A process writes its id into it at once. */
const LOCK_EMPTY_MS = 30_000;
/** What this process writes into the lock. */
const OWNER = `${process.pid} ${hostname()}`;

/** Reads `backup.json` of a folder. @param {string} dir @returns {any} null when it is missing or damaged */
export function readManifest(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, BACKUP_MANIFEST), "utf8"));
  } catch {
    return null;
  }
}

/**
 * The lock for a backup folder. The parts of one come and go with the next backup into it, so they share its lock.
 * @param {string} folder
 */
function lockOf(folder) {
  const dir = canonicalPath(folder);
  return join([PREVIOUS, STAGING].includes(basename(dir)) ? dirname(dir) : dir, LOCK);
}

/** @param {string} dir */
const busy = (dir) => ({ ok: /** @type {const} */ (false), error: { code: "busy", message: `Another backup or restore uses ${dir} now. Try again when it is done. If none runs, delete ${lockOf(dir)}.` } });

/**
 * Runs a backup into, or a restore from, a folder while no other one uses it.
 * @template T
 * @param {string} dir
 * @param {() => T} fn
 * @returns {T | { ok: false, error: { code: string, message: string } }}
 */
export function withBackupFolder(dir, fn) {
  const lock = lockOf(dir);
  let entered = false;
  const run = () =>
    withFileLock(
      lock,
      () => {
        entered = true;
        return fn();
      },
      { waitMs: 2000, staleMs: Infinity, owner: OWNER },
    );
  // One process at a time looks at the owner and removes its lock. Otherwise the second one removes the lock of the first.
  const free = () => withFileLock(`${lock}.check`, () => !ownerRuns(lock) && (rmSync(lock, { force: true }), true), { waitMs: 2000 });
  for (const attempt of [run, () => (free() ? run() : busy(dir))]) {
    try {
      return attempt();
    } catch (err) {
      if (entered) throw err;
      // A folder that nobody can write to, such as a read-only disk, cannot change during a restore either.
      if (/** @type {any} */ (err)?.code !== "lock") return fn();
    }
  }
  return busy(dir);
}

/** False when the process that made the lock was stopped. @param {string} lock */
function ownerRuns(lock) {
  try {
    const [pid, host] = readFileSync(lock, "utf8").split(" ");
    const age = Date.now() - statSync(lock).mtimeMs;
    if (!(Number(pid) > 0)) return age < LOCK_EMPTY_MS;
    if (host && host !== hostname()) return age < LOCK_STALE_MS;
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return !["ESRCH", "ENOENT"].includes(/** @type {any} */ (err)?.code);
  }
}

/** Whether this process still has the folder. Another computer can take it over. @param {string} dir */
function ownsFolder(dir) {
  try {
    return readFileSync(lockOf(dir), "utf8") === OWNER;
  } catch {
    return false;
  }
}

/**
 * @param {{ home: string, out: string, cwd: string, env?: NodeJS.ProcessEnv, now?: Date }} opts
 * @returns {{ ok: true, data: object } | { ok: false, error: object }}
 */
export function packHome({ home, out, cwd, env = process.env, now = new Date() }) {
  if (!home) {
    return { ok: false, error: { code: "no-home", message: "HOME is unset; Mental will not write." } };
  }
  const gitRoot = findGitRoot(cwd, { env });
  const gated = assertExportOutPath(out, {
    cwd,
    gitRoot,
    emptyMessage: "mental backup requires --out <dir> outside the git worktree",
    insideMessage: "--out must be outside the git worktree",
  });
  if (!gated.ok) return gated;
  const dest = gated.abs;
  const store = canonicalPath(userMentalDir(home));
  if (dest === store || isInsideDir(store, dest)) {
    return {
      ok: false,
      error: { code: "usage", message: "--out must not write into ~/.mental" },
    };
  }

  if (existsSync(dest) && !statSync(dest).isDirectory()) return { ok: false, error: { code: "usage", message: "--out is a file. Choose a folder." } };
  try {
    return withBackupFolder(dest, () => packInto({ home, dest, store, cwd, env, now }));
  } catch (err) {
    // A record that cannot be read must not be missing from a backup that says it worked.
    const at = /** @type {any} */ (err);
    if (at?.syscall && at.path) return { ok: false, error: { code: "read", message: `The backup stopped, and the last one is unchanged: ${at.message}` } };
    throw err;
  }
}

/** @param {{ home: string, dest: string, store: string, cwd: string, env: NodeJS.ProcessEnv, now: Date }} opts */
function packInto({ home, dest, store, cwd, env, now }) {
  const data = loadBindings(home);
  const personalFiles = listPackedOkfFiles(store, { strict: true });
  const personalConflicts = listConflictCopies(store, { strict: true });
  if (data.bindings.length === 0 && personalFiles.size === 0 && personalConflicts.size === 0) {
    return { ok: false, error: { code: "usage", message: "nothing to backup (empty Mental home)" } };
  }

  settle(dest);
  const last = existsSync(join(dest, BACKUP_MANIFEST)) ? dest : null;
  if (!last && (existsSync(dest) ? readdirSync(dest) : []).some((name) => name !== STAGING && !name.startsWith(LOCK))) {
    return {
      ok: false,
      error: { code: "usage", message: "--out is not empty and is not a Mental backup (missing backup.json)" },
    };
  }
  if (last && readManifest(last)?.kind === "share") {
    return { ok: false, error: { code: "usage", message: "--out holds a hand-over from `mental handoff --share`. Choose another folder for the backup." } };
  }
  const claimed = claimHere({ home, env, cwd });
  if (!claimed.ok) return claimed;
  const work = join(dest, STAGING);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });

  /** @type {Array<{ id: string, name: string, origins: string[], files: Record<string, number>, differs: string[], notRead: string[] }>} */
  const slices = [];
  for (const b of loadBindings(home).bindings) {
    if (!isPortableSliceId(b.id)) continue;
    const sliceDir = join(work, "slices", b.id);
    mkdirSync(sliceDir, { recursive: true });
    const differs = new Set();
    const at = (rel) => join(sliceDir, ...rel.split("/"));
    const archive = (rel, bytes) => {
      for (let n = 1; ; n++) {
        const other = join(work, OTHER_VERSIONS, b.id, String(n), ...rel.split("/"));
        if (existsSync(other)) {
          if (readFileSync(other).equals(bytes)) return;
          continue;
        }
        mkdirSync(dirname(other), { recursive: true });
        writeFileSync(other, bytes);
        return;
      }
    };
    /** Adds the records of one store. */
    const add = (store, name = (rel) => differs.add(rel)) => {
      const records = listPackedOkfFiles(store, { strict: true });
      const had = new Map([...records.keys()].filter((rel) => existsSync(at(rel))).map((rel) => [rel, readFileSync(at(rel))]));
      mergeOkfTree(sliceDir, records);
      for (const [rel, was] of had) {
        const [now, theirs] = [readFileSync(at(rel)), readFileSync(/** @type {string} */ (records.get(rel)))];
        const journal = rel.startsWith("journal/") && rel.endsWith(".md");
        if (theirs.equals(was) || (journal && journalHolds(at(rel), /** @type {string} */ (records.get(rel))))) continue;
        name(rel);
        archive(rel, journal || now.equals(was) ? theirs : was);
      }
      restoreConflictCopies(sliceDir, listConflictCopies(store, { strict: true }));
    };
    // The local stores go first, because the home slice of such a project is often an older copy.
    for (const store of [...localStores(b, { home, env, cwd }), projectSliceDir(home, b.id)]) add(store);
    const notRead = unreadStores(b, { home, env });
    if (last && notRead.length) {
      // An older version can be the only one of the clone that is away. It is kept without a word, because it is most often just the text before an edit.
      add(join(last, "slices", b.id), () => {});
      const others = join(last, OTHER_VERSIONS, b.id);
      for (const n of existsSync(others) ? readdirSync(others) : []) for (const [rel, abs] of listPackedOkfFiles(join(others, n), { strict: true })) archive(rel, readFileSync(abs));
    }
    slices.push({
      id: b.id,
      name: b.name || b.id,
      origins: Array.isArray(b.origins) ? [...b.origins] : [],
      files: sizesOf(sliceDir),
      differs: [...differs],
      notRead,
    });
  }

  let personal = false;
  let sizes = {};
  if (personalFiles.size > 0 || personalConflicts.size > 0) {
    const personalDir = join(work, "personal");
    mkdirSync(personalDir, { recursive: true });
    copyMap(personalFiles, personalDir);
    copyMap(personalConflicts, personalDir);
    personal = true;
    sizes = sizesOf(personalDir);
  }

  const manifest = {
    version: BACKUP_VERSION,
    packedAt: now.toISOString(),
    personal,
    ...(personal ? { personalFiles: sizes } : {}),
    // Every record with its size, so that a restore sees when a copy of the backup is not complete.
    slices: slices.map(({ id, name, origins, files }) => ({ id, name, origins, files })),
  };
  writeFileSync(join(work, BACKUP_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  if (!ownsFolder(dest) || !existsSync(join(work, BACKUP_MANIFEST))) return busy(dest);
  swapIn(dest, work);

  return {
    ok: true,
    data: {
      out: dest,
      personal,
      slices: slices.map(({ id, files, differs, notRead }) => ({ id, files: Object.keys(files).length, ...(differs.length ? { differs } : {}), ...(notRead.length ? { notRead } : {}) })),
    },
  };
}

/** The records in a part of the backup, each with its number of bytes. @param {string} root @returns {Record<string, number>} */
const sizesOf = (root) => Object.fromEntries([...listPackedOkfFiles(root, { strict: true })].map(([rel, abs]) => [rel, statSync(abs).size]));

const move = (from, to) => existsSync(from) && !existsSync(to) && retryTransient(() => renameSync(from, to));
const PARTS = ["slices", "personal", OTHER_VERSIONS];
const LEAVING = `${BACKUP_MANIFEST}.leaving`;

/** Puts the backup that is in `dest` aside. A folder has a `backup.json` only while it holds a whole backup. */
function setAside(dest) {
  const previous = join(dest, PREVIOUS);
  mkdirSync(previous, { recursive: true });
  move(join(dest, BACKUP_MANIFEST), join(previous, LEAVING));
  for (const part of PARTS) move(join(dest, part), join(previous, part));
  move(join(previous, LEAVING), join(previous, BACKUP_MANIFEST));
}

/** Finishes what an earlier backup into this folder left half done, or puts the last whole one back. @param {string} dest */
export function settle(dest) {
  const previous = join(dest, PREVIOUS);
  if (existsSync(join(previous, LEAVING))) setAside(dest);
  if (!existsSync(join(dest, BACKUP_MANIFEST)) && existsSync(join(dest, STAGING, BACKUP_MANIFEST))) swapIn(dest, join(dest, STAGING));
  else if (existsSync(join(dest, BACKUP_MANIFEST))) rmSync(previous, { recursive: true, force: true });
  else if (existsSync(join(previous, BACKUP_MANIFEST))) {
    for (const part of PARTS) if (existsSync(join(previous, part))) rmSync(join(dest, part), { recursive: true, force: true });
    swapIn(dest, previous);
  }
}

/** Replaces the backup in `dest` by the whole one in `work`. */
function swapIn(dest, work) {
  if (existsSync(join(dest, BACKUP_MANIFEST))) setAside(dest);
  for (const part of [...PARTS, BACKUP_MANIFEST]) move(join(work, part), join(dest, part));
  if (!existsSync(join(dest, BACKUP_MANIFEST))) throw new Error(`The new backup did not reach ${dest}. The last one is in ${join(dest, PREVIOUS)}.`);
  rmSync(work, { recursive: true, force: true });
  rmSync(join(dest, PREVIOUS), { recursive: true, force: true });
}

/**
 * @param {Map<string, string>} files
 * @param {string} destRoot
 */
function copyMap(files, destRoot) {
  for (const [rel, abs] of files) {
    const dest = join(destRoot, ...rel.split("/"));
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(abs, dest);
  }
}
