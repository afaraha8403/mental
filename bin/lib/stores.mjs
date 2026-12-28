/**
 * Where the records of one project are on this computer: the home slice, and an opted-in `./.mental` in each clone.
 */
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { isUtf8 } from "node:buffer";
import { basename, dirname, join } from "node:path";
import { isPortableSliceId, loadBindings, projectSliceDir, readMentalId, readStoreId } from "./bindings.mjs";
import { gitFacts } from "./git-facts.mjs";
import { canonicalPath, isInsideDir, normalizeOrigin } from "./git.mjs";
import { isOptedInLocal } from "./import-legacy.mjs";
import { hopIdentity, journalHops, mergeJournalFile, parseFrontmatter } from "./okf.mjs";
import { resolveBundle } from "./resolve.mjs";
import { TIME_DB, backupTimeDb, hoursMissingFrom, isTimeSidecarName } from "./time.mjs";

/** @typedef {{ id: string, store?: string, stores?: Array<{ path: string, ino: number }>, origins?: string[], paths?: string[] }} Binding */
/** @typedef {{ home: string, env?: NodeJS.ProcessEnv, cwd?: string }} Context `cwd` adds the clone where the command runs, which can have a new name */

/**
 * Whether the `./.mental` store in `path` belongs to this project. The store says so with its project id. A store
 * from Mental 0.17.2 or older has none until a command runs in its clone, and then the git remote is the next best sign.
 * @param {Binding} binding
 * @param {string} path
 * @param {Context} ctx
 * @returns {"yes" | "no" | "maybe"} `maybe`: only the folder name says so. Such a store is read, but never written from elsewhere.
 */
export function ownsStore(binding, path, { home, env = process.env }) {
  const id = readStoreId(path) ?? readMentalId(path);
  if (id) return id === binding.id ? "yes" : "no";
  const origin = normalizeOrigin(gitFacts(path, { home, env }).origin);
  const known = (binding.origins ?? []).map((o) => normalizeOrigin(o)).filter(Boolean);
  if (!origin || known.length === 0) return "maybe";
  return known.includes(origin) ? "yes" : "no";
}

/**
 * The clones that use this project now.
 * @param {Binding} binding
 * @param {Context} ctx
 * @returns {Array<{ path: string, root: string, local: boolean, sure: boolean }>}
 */
export function clonesOf(binding, { home, env = process.env, cwd }) {
  const out = [];
  const here = cwd ? gitFacts(cwd, { home, env }).gitRoot : null;
  // Another project can take the folder for a while. The store in it tells when the project is back.
  const known = [...(binding.paths ?? []), ...(binding.stores ?? []).map((s) => s.path).filter((p) => readStoreId(p) === binding.id)];
  for (const path of new Set([...known, here])) {
    if (!path || !existsSync(path)) continue;
    // A copy of a folder still carries the id of the original, so a folder that is not known yet is asked who it is.
    if (!known.includes(path)) {
      const at = resolveBundle({ cwd: path, home, env: { ...env, MENTAL_DIR: undefined }, write: false });
      if (!at.ok || at.data.id !== binding.id) continue;
    }
    const store = join(path, ".mental");
    if (isOptedInLocal(store)) {
      const owner = ownsStore(binding, path, { home, env });
      if (owner === "yes" || (owner === "maybe" && known.includes(path))) out.push({ path, root: store, local: true, sure: owner === "yes" });
      continue;
    }
    const at = resolveBundle({ cwd: path, home, env: { ...env, MENTAL_DIR: undefined }, write: false });
    if (at.ok && at.data.id === binding.id) out.push({ path, root: at.data.root, local: false, sure: true });
  }
  return out;
}

/** The `./.mental` stores that the clones of a project use, to read from. @param {Binding} binding @param {Context} ctx */
export const localStores = (binding, ctx) => [...new Set(clonesOf(binding, ctx).filter((c) => c.local).map((c) => c.root))];

/**
 * Gives the store of the clone in `cwd` its project id and its folder name now, before other stores are looked up.
 * Only a copy of a store becomes a new project: without one, its records would be in no backup.
 * @param {{ home: string, env?: NodeJS.ProcessEnv, cwd: string }} ctx
 * @returns {{ ok: true } | { ok: false, error: { code: string, message: string } }} not ok when the store cannot get an id
 */
export function claimHere({ home, env = process.env, cwd }) {
  const at = { cwd, home, env: { ...env, MENTAL_DIR: undefined } };
  const seen = resolveBundle({ ...at, write: false });
  if (seen.ok && seen.data.mode === "local" && (seen.data.id || readStoreId(dirname(seen.data.root)))) {
    const claimed = resolveBundle({ ...at, write: true });
    if (!claimed.ok) return claimed;
  }
  return { ok: true };
}

/**
 * The folders that had a local store of this project which cannot be read now: the clone is gone or has no store
 * any more, or the store in it belongs to another project.
 * @param {Binding} binding
 * @param {Context} ctx
 * @returns {string[]}
 */
export function unreadStores(binding, ctx) {
  const noted = (binding.stores ?? []).map((s) => s.path);
  const foreign = (p) => isOptedInLocal(join(p, ".mental")) && ownsStore(binding, p, ctx) === "no";
  // Before 0.17.3 a project only knew that it had a local store, not where.
  const gone = noted.length ? noted.filter((p) => !isOptedInLocal(join(p, ".mental"))) : (binding.paths ?? []).filter((p) => binding.store === "local" && !existsSync(join(p, ".git")));
  return [...new Set([...gone, ...[...noted, ...(binding.paths ?? [])].filter(foreign)])];
}

/** Every store that can hold hours of the project, also a home slice that no clone reads any more. @param {Binding} binding @param {Context} ctx */
export const hourStores = (binding, ctx) => [projectSliceDir(ctx.home, binding.id), ...localStores(binding, ctx)].filter((root) => existsSync(join(root, TIME_DB)));

/** The project id of a store that is named by its folder. @param {string} home @param {string} root */
export function idOfStore(home, root) {
  const abs = canonicalPath(root);
  const id = basename(abs);
  return isPortableSliceId(id) && canonicalPath(projectSliceDir(home, id)) === abs
    ? id
    : readStoreId(dirname(root)) ?? loadBindings(home).bindings.find((b) => (b.paths ?? []).some((p) => canonicalPath(join(p, ".mental")) === abs))?.id ?? null;
}

/**
 * The stores that restored or imported records must reach. The home slice is one of them
 * unless every clone on this computer has its own local store.
 * @param {Binding} binding
 * @param {Context} ctx
 * @returns {string[]}
 */
export function activeStores(binding, ctx) {
  const clones = clonesOf(binding, ctx);
  const local = [...new Set(clones.filter((c) => c.local && c.sure).map((c) => c.root))];
  return clones.length > 0 && clones.every((c) => c.local && c.sure) ? local : [projectSliceDir(ctx.home, binding.id), ...local];
}

/** Files that Mental makes again by itself, so a missing or different copy loses nothing. */
const DERIVED = new Set(["index.md", "status", ".DS_Store", ".mental-local"]);

/** @param {string} root @param {string} [rel] @returns {string[]} posix paths of every file that a person could lose */
function recordFiles(root, rel = "") {
  const out = [];
  for (const ent of readdirSync(join(root, rel), { withFileTypes: true })) {
    if (!rel && (DERIVED.has(ent.name) || isTimeSidecarName(ent.name))) continue;
    const next = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...recordFiles(root, next));
    else out.push(next);
  }
  return out;
}

const statOf = (path) => lstatSync(path, { throwIfNoEntry: false });
const textLines = (text) => text.split(/\r?\n/).map((l) => l.replace(/ \(from backup\)$/, "").trimEnd()).filter(Boolean);

/** Everything that the frontmatter says apart from the time of the last write. */
function facts(data) {
  const { timestamp, ...rest } = data;
  return Object.entries(rest).map(([k, v]) => `${k}=${JSON.stringify(v)}`);
}

/**
 * True when one journal day holds every entry, every line and every property of the other.
 * @param {string} target
 * @param {string} source
 */
export function journalHolds(target, source) {
  const [now, next] = [target, source].map((f) => readFileSync(f));
  if (now.equals(next)) return true;
  if (!isUtf8(now) || !isUtf8(next)) return false;
  const [have, want] = [now, next].map((bytes) => parseFrontmatter(bytes.toString("utf8")));
  // The parser drops a comment, so a line with one must be there as it is.
  const lines = new Set(now.toString("utf8").split(/\r?\n/));
  const text = next.toString("utf8");
  if (text.slice(0, text.length - want.body.length).split(/\r?\n/).some((l) => l.includes("#") && !lines.has(l))) return false;
  const entries = new Set(journalHops(have.body).map(hopIdentity));
  const known = new Set([...textLines(have.body), ...facts(have.data)]);
  return (
    [...textLines(want.body), ...facts(want.data)].every((l) => known.has(l)) &&
    journalHops(want.body).every((h) => entries.has(hopIdentity(h)) || entries.has(hopIdentity({ ...h, heading: `${h.heading} (from backup)` })))
  );
}

/** True when `source` says everything that `target` says, so it can take its place: an older layout and its normalized copy. */
function completes(source, target) {
  const files = [source, target].map((f) => readFileSync(f));
  const [next, now] = files.map((bytes) => bytes.toString("utf8"));
  // Bytes that are not UTF-8 all decode to the same sign, and the parser drops a comment.
  if (!files.every((bytes) => isUtf8(bytes))) return false;
  const [a, b] = [next, now].map((text) => parseFrontmatter(text));
  const head = now.startsWith("---") ? now.slice(0, now.length - b.body.length).split(/\r?\n/).filter((l) => l.trim() && l.trim() !== "---") : [];
  if (head.some((l) => l.includes("#")) || head.length !== Object.keys(b.data).length || a.body.trim() !== b.body.trim()) return false;
  const known = new Set(Object.entries(a.data).map(([k, v]) => `${k}=${JSON.stringify(v)}`));
  return Object.entries(b.data).every(([k, v]) => known.has(`${k}=${JSON.stringify(v)}`));
}

/**
 * Copies the records of the home slice into a local store and never drops text that is already there.
 * Journal days are merged entry by entry.
 * @param {string} slice
 * @param {string} dest
 * @returns {{ copied: string[], differs: string[] }} `differs` names what the local store does not hold as it is in the home slice.
 */
export function copyHomeRecords(slice, dest) {
  /** @type {string[]} */
  const copied = [];
  /** @type {string[]} */
  const differs = [];
  if (!existsSync(slice)) return { copied, differs };
  const real = realpathSync(slice);
  /** A link that leads back into the home slice is not a second copy. */
  const separate = (path) => {
    const at = realpathSync(path);
    return at !== real && !isInsideDir(real, at);
  };
  for (const rel of recordFiles(slice)) {
    const source = join(slice, ...rel.split("/"));
    const target = join(dest, ...rel.split("/"));
    const found = statOf(target);
    if (!found) mkdirSync(dirname(target), { recursive: true });
    if (!statOf(source)?.isFile() || (found && !found.isFile()) || !separate(dirname(target))) {
      differs.push(rel);
      continue;
    }
    const same = found !== undefined && readFileSync(target).equals(readFileSync(source));
    if (same) continue;
    if (!found) {
      try {
        // Another session can write this record at the same moment, and its text stays.
        copyFileSync(source, target, constants.COPYFILE_EXCL);
        copied.push(rel);
      } catch {
        differs.push(rel);
      }
      continue;
    }
    if (completes(source, target)) {
      cpSync(source, target);
      copied.push(rel);
      continue;
    }
    const day = rel.startsWith("journal/") && rel.endsWith(".md");
    if (day && mergeJournalFile(target, source).changed) copied.push(rel);
    if (!day || !journalHolds(target, source)) differs.push(rel);
  }
  const [sourceDb, targetDb] = [join(slice, TIME_DB), join(dest, TIME_DB)];
  if (existsSync(sourceDb)) {
    if (!statOf(targetDb) && backupTimeDb(sourceDb, targetDb).ok) copied.push(TIME_DB);
    if (statOf(targetDb)?.isFile() !== true || !separate(dest) || hoursMissingFrom(sourceDb, targetDb)) differs.push(TIME_DB);
  }
  return { copied, differs };
}

/**
 * Deletes a home slice whose records are all in `dest`. It is renamed first, so that another process cannot write
 * into it any more, and compared once more. What arrived meanwhile is copied; what differs stays where it was.
 * @param {string} slice
 * @param {string} dest
 * @returns {{ purged: boolean, copied: string[], differs: string[] }}
 */
export function deleteHomeSlice(slice, dest) {
  const aside = `${slice}.moved-${process.pid}`;
  try {
    renameSync(slice, aside);
  } catch {
    // Windows refuses while another process has a file open. Then the home copy is still in use.
    return { purged: false, copied: [], differs: [] };
  }
  const late = copyHomeRecords(aside, dest);
  if (late.differs.length === 0) {
    rmSync(aside, { recursive: true, force: true });
    return { purged: true, ...late };
  }
  if (!existsSync(slice)) renameSync(aside, slice);
  else if (copyHomeRecords(aside, slice).differs.length === 0) rmSync(aside, { recursive: true, force: true });
  return { purged: false, ...late };
}

/** The clones, other than the one with the store `dest`, that read the home slice. @param {Binding | undefined} binding @param {string} dest @param {Context} ctx */
export const clonesOnHome = (binding, dest, ctx) =>
  (binding ? clonesOf(binding, ctx) : []).filter((c) => !c.local && canonicalPath(join(c.path, ".mental")) !== canonicalPath(dest)).map((c) => c.path);
