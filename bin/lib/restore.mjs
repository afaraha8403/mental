/**
 * Restore a Mental backup into this HOME. Default is per-slice merge. A local store in a clone only gains
 * records: `--replace` never wipes one, because an older backup can lack the records of local stores.
 */
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { BACKUP_MANIFEST, BACKUP_VERSION, PREVIOUS, settle, withBackupFolder } from "./backup.mjs";
import {
  adoptPortableIdentity,
  isPortableSliceId,
  loadBindings,
  markBindingRestored,
  projectSliceDir,
  userMentalDir,
} from "./bindings.mjs";
import { listConflictCopies, listPackedOkfFiles, mergeOkfTree, replaceOkfTree, restoreConflictCopies } from "./okf.mjs";
import { reindexBundle } from "./index.mjs";
import { activeStores, claimHere, unreadStores } from "./stores.mjs";

/**
 * @param {{ home: string, from: string, cwd: string, replace?: boolean, confirm?: string, dryRun?: boolean, env?: NodeJS.ProcessEnv }} opts
 * @returns {{ ok: true, data: object } | { ok: false, error: object }}
 */
export function restoreHome({ home, from, cwd, replace = false, confirm = "", dryRun = false, env = process.env }) {
  if (!home) {
    return { ok: false, error: { code: "no-home", message: "HOME is unset; Mental will not write." } };
  }
  if (!from || typeof from !== "string" || !from.trim()) {
    return { ok: false, error: { code: "usage", message: "mental restore requires --from <dir>" } };
  }
  if (replace && !dryRun && confirm !== "REPLACE") {
    return {
      ok: false,
      error: {
        code: "usage",
        message: "Refusing to replace OKF. Pass --replace --confirm REPLACE to wipe packed slices on this machine.",
      },
    };
  }
  const abs = resolve(cwd, from);
  if (!existsSync(abs)) return { ok: false, error: { code: "usage", message: `not a Mental backup (missing ${BACKUP_MANIFEST}): ${abs}` } };
  return withBackupFolder(abs, () => restoreFrom({ home, abs, cwd, replace, dryRun, env }));
}

/** @param {{ home: string, abs: string, cwd: string, replace: boolean, dryRun: boolean, env: NodeJS.ProcessEnv }} opts */
function restoreFrom({ home, abs, cwd, replace, dryRun, env }) {
  if (!dryRun && existsSync(join(abs, PREVIOUS))) {
    try {
      settle(abs);
    } catch {
      // On a read-only disk the folder stays as it is, and the check below names the whole backup.
    }
  }
  const manifestPath = join(abs, BACKUP_MANIFEST);
  if (!existsSync(manifestPath) && existsSync(join(abs, PREVIOUS))) {
    return { ok: false, error: { code: "usage", message: `The last backup into ${abs} stopped halfway. The one before it is in ${join(abs, PREVIOUS)}. Run \`mental backup\` again, or restore from that folder.` } };
  }
  if (!existsSync(manifestPath)) {
    return { ok: false, error: { code: "usage", message: `not a Mental backup (missing ${BACKUP_MANIFEST}): ${abs}` } };
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return { ok: false, error: { code: "usage", message: `corrupt ${BACKUP_MANIFEST}` } };
  }
  if (!manifest || manifest.version !== BACKUP_VERSION || !Array.isArray(manifest.slices)) {
    return { ok: false, error: { code: "usage", message: `unsupported backup version in ${BACKUP_MANIFEST}` } };
  }
  for (const identity of manifest.slices) {
    if (!identity?.id) continue;
    if (!isPortableSliceId(identity.id)) {
      return { ok: false, error: { code: "usage", message: `invalid slice id in ${BACKUP_MANIFEST}` } };
    }
  }

  // Everything is listed and checked once, before the first file changes here, and never listed again.
  const parts = [
    ...manifest.slices.filter((s) => s?.id).map((s) => ({ dir: join("slices", s.id), files: s.files, here: projectSliceDir(home, s.id) })),
    ...(manifest.personal ? [{ dir: "personal", files: manifest.personalFiles, here: userMentalDir(home) }] : []),
  ];
  const missing = [];
  /** @type {Map<string, { records: Map<string, string>, conflicts: Map<string, string> }>} */
  const packed = new Map();
  try {
    for (const { dir, files, here } of parts) {
      const records = listPackedOkfFiles(join(abs, dir), { strict: true });
      const conflicts = listConflictCopies(join(abs, dir), { strict: true });
      for (const file of [...records.values(), ...conflicts.values()]) accessSync(file, constants.R_OK);
      packed.set(dir, { records, conflicts });
      const damaged = Object.entries(files ?? {}).filter(([rel, size]) => !records.has(rel) || statSync(/** @type {string} */ (records.get(rel))).size !== size);
      missing.push(...damaged.map(([rel]) => join(dir, ...rel.split("/"))));
      // A file that was cut off can look newer than the good one here.
      for (const [rel] of damaged) records.delete(rel);
      // A backup from Mental 0.17.3 or older does not say which records it had.
      const empty = !files && replace && records.size === 0 && listPackedOkfFiles(here).size > 0;
      if (!damaged.length && (empty || !existsSync(join(abs, dir)))) missing.push(dir);
    }
  } catch (err) {
    return { ok: false, error: { code: "read", message: `Nothing was restored, because the backup cannot be read: ${err instanceof Error ? err.message : err}` } };
  }
  if (replace && missing.length) {
    return { ok: false, error: { code: "usage", message: `This backup is not complete, so --replace would only delete. Missing or changed: ${nameSome(missing)}. Without --replace, the good records are added.` } };
  }
  const claimed = dryRun ? { ok: /** @type {const} */ (true) } : claimHere({ home, env, cwd });
  if (!claimed.ok) return claimed;

  /** @type {Array<{ id: string, action: string, destId?: string, files?: number, wrote?: number, kept?: number, journalMerged?: number, removed?: number, localStores?: Array<{ root: string, wrote: number, kept: number, journalMerged: number, differs: string[] }>, notWritten?: string[] }>} */
  const rows = [];
  /** @type {string[]} */
  const touched = [];

  /** Merge or replace one tree; with dryRun nothing is written and the counts say what would happen. */
  const apply = (destRoot, { records: packFiles, conflicts: packConflicts }, wipe) => {
    // Conflict copies are added, never replaced or deleted, even on --replace: one may be the only
    // surviving version of an edit.
    const conflicts = restoreConflictCopies(destRoot, packConflicts, { dryRun });
    if (wipe) {
      const r = replaceOkfTree(destRoot, packFiles, { dryRun });
      return { wrote: r.wrote.length, removed: r.removed.length, conflicts };
    }
    const r = mergeOkfTree(destRoot, packFiles, { dryRun });
    return { wrote: r.wrote.length, kept: r.kept.length, journalMerged: r.journalMerged.length, conflicts };
  };

  // The restored files may hold records another device deleted since the backup, and `--replace`
  // removes files that only this computer has. The stamp makes the next Pro sync of each project
  // read the whole project again (Appendix F4). It is written before the first file changes, so a
  // restore that breaks off half way never reads as a person deleting records.
  const restoredAt = new Date().toISOString();
  const stamp = (id) => {
    if (!dryRun) markBindingRestored(home, id, restoredAt);
  };

  for (const identity of manifest.slices) {
    if (!identity?.id) continue;
    const destBindings = loadBindings(home);
    const pack = packed.get(join("slices", identity.id));
    const packFiles = pack.records;
    const destHit = destBindings.bindings.find((b) => b.id === identity.id);
    const originClash = originClashIds(destBindings.bindings, identity.origins || [], identity.id);
    const destRoot = projectSliceDir(home, identity.id);

    if (!destHit && originClash.length > 0) {
      if (!dryRun) adoptPortableIdentity(home, identity);
      stamp(identity.id);
      const counts = apply(destRoot, pack, replace);
      rows.push({
        id: identity.id,
        action: "skipped-ambiguous",
        destId: originClash[0],
        files: packFiles.size,
        ...counts,
      });
      touched.push(identity.id);
      continue;
    }

    if (!destHit) {
      if (!dryRun) adoptPortableIdentity(home, identity);
      stamp(identity.id);
      const counts = apply(destRoot, pack, false);
      rows.push({ id: identity.id, action: "adopted", files: packFiles.size, ...counts });
      touched.push(identity.id);
      continue;
    }

    stamp(identity.id);
    const roots = activeStores(destHit, { home, env, cwd });
    const localStores = roots.filter((root) => root !== destRoot).map((root) => {
      const r = mergeOkfTree(root, packFiles, { dryRun, keepExisting: true });
      return { root, wrote: r.wrote.length, kept: r.kept.length, journalMerged: r.journalMerged.length, conflicts: restoreConflictCopies(root, pack.conflicts, { dryRun }), differs: r.differs };
    });
    // The counts are of the home copy. Without one in use, they are of the first local store.
    const { root, differs, ...first } = localStores[0] ?? {};
    const counts = roots.includes(destRoot) ? apply(destRoot, pack, replace) : first;
    const wiped = replace && roots.includes(destRoot);
    const notWritten = unreadStores(destHit, { home, env }).filter((path) => existsSync(path));
    rows.push({ id: identity.id, action: wiped ? "replaced" : "merged", files: packFiles.size, ...counts, ...(localStores.length ? { localStores } : {}), ...(notWritten.length ? { notWritten } : {}) });
    touched.push(identity.id);
  }

  let personal = null;
  if (manifest.personal) {
    const pack = packed.get("personal");
    stamp(null);
    const counts = apply(userMentalDir(home), pack, replace);
    personal = { action: replace ? "replaced" : "merged", files: pack.records.size, ...counts };
  }

  if (!dryRun) {
    for (const id of touched) {
      try {
        const root = activeStores(/** @type {any} */ (loadBindings(home).bindings.find((b) => b.id === id)), { home, env, cwd })[0];
        reindexBundle({ root, id, home, env });
      } catch {
        // FTS is derived; restore still succeeded
      }
    }
  }

  return {
    ok: true,
    data: {
      from: abs,
      replace: Boolean(replace),
      dryRun: Boolean(dryRun),
      slices: rows,
      personal,
      ...(missing.length ? { missing } : {}),
    },
  };
}

/** The first few names, and how many more there are. @param {string[]} names */
export const nameSome = (names) => `${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;

/**
 * @param {Array<{ id: string, origins?: string[] }>} bindings
 * @param {string[]} origins
 * @param {string} packedId
 */
function originClashIds(bindings, origins, packedId) {
  const want = new Set(origins.filter(Boolean));
  if (want.size === 0) return [];
  return bindings
    .filter((b) => b.id !== packedId && (b.origins || []).some((o) => want.has(o)))
    .map((b) => b.id);
}
