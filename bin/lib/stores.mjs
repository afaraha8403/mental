/**
 * Where the records of one project are on this computer: the home slice, and an opted-in `./.mental` in each clone.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectSliceDir } from "./bindings.mjs";
import { isOptedInLocal } from "./import-legacy.mjs";
import { hopIdentity, journalHops, mergeJournalFile, parseFrontmatter } from "./okf.mjs";
import { TIME_DB, backupTimeDb, hoursMissingFrom, isTimeSidecarName } from "./time.mjs";

/**
 * The `./.mental` stores that the clones of a project use.
 * @param {{ paths?: string[] } | null | undefined} binding
 * @returns {string[]}
 */
export function localStores(binding) {
  return (binding?.paths ?? []).filter(Boolean).map((p) => join(p, ".mental")).filter((dir) => existsSync(dir) && isOptedInLocal(dir));
}

/**
 * The stores that restored or imported records must reach. The home slice is one of them
 * unless every clone on this computer has its own local store.
 * @param {string} home
 * @param {string} id
 * @param {{ paths?: string[] } | null | undefined} binding
 * @returns {string[]}
 */
export function activeStores(home, id, binding) {
  const local = localStores(binding);
  const clones = (binding?.paths ?? []).filter((p) => p && existsSync(p));
  return local.length > 0 && local.length === clones.length ? local : [projectSliceDir(home, id), ...local];
}

/** Files that Mental makes again by itself, so a missing or different copy loses nothing. */
const DERIVED = new Set(["index.md", "status"]);

/** @param {string} root @param {string} [rel] @returns {string[]} posix paths of every file that a person could lose */
function recordFiles(root, rel = "") {
  const out = [];
  for (const ent of readdirSync(join(root, rel), { withFileTypes: true })) {
    if (!rel && (DERIVED.has(ent.name) || ent.name.startsWith(".") || isTimeSidecarName(ent.name))) continue;
    const next = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...recordFiles(root, next));
    else out.push(next);
  }
  return out;
}

const preamble = (body) => body.split(/^## /m)[0].trim();

/** True when every entry of one journal day, and the text above the entries, is in the other. */
function journalHolds(target, source) {
  const [have, want] = [target, source].map((f) => parseFrontmatter(readFileSync(f, "utf8")).body);
  const entries = new Set(journalHops(have).map(hopIdentity));
  const above = preamble(want);
  return (above === "" || above === preamble(have)) && journalHops(want).every((h) => entries.has(hopIdentity(h)) || entries.has(hopIdentity({ ...h, heading: `${h.heading} (from backup)` })));
}

/**
 * Copies the records of the home slice into a local store and never overwrites one that is already there.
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
  for (const rel of recordFiles(slice)) {
    const source = join(slice, ...rel.split("/"));
    const target = join(dest, ...rel.split("/"));
    if (!existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      cpSync(source, target);
      copied.push(rel);
      continue;
    }
    if (readFileSync(target).equals(readFileSync(source))) continue;
    const day = rel.startsWith("journal/") && rel.endsWith(".md");
    if (day && mergeJournalFile(target, source).changed) copied.push(rel);
    if (!day || !journalHolds(target, source)) differs.push(rel);
  }
  const [sourceDb, targetDb] = [join(slice, TIME_DB), join(dest, TIME_DB)];
  if (existsSync(sourceDb)) {
    if (!existsSync(targetDb) && backupTimeDb(sourceDb, targetDb).ok) copied.push(TIME_DB);
    if (hoursMissingFrom(sourceDb, targetDb)) differs.push(TIME_DB);
  }
  return { copied, differs };
}
