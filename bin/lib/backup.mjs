/**
 * Whole-home OKF backup. Portable directory; identities without machine paths.
 * A project with local stores is packed from those and from its home slice together.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalPath, findGitRoot, isInsideDir } from "./git.mjs";
import { loadBindings, projectSliceDir, userMentalDir, isPortableSliceId } from "./bindings.mjs";
import { listConflictCopies, listPackedOkfFiles, mergeOkfTree, restoreConflictCopies } from "./okf.mjs";
import { localStores } from "./stores.mjs";
import { assertExportOutPath } from "./time.mjs";

export const BACKUP_VERSION = 1;
export const BACKUP_MANIFEST = "backup.json";
/** Folder in a backup for the version of a record that is not the newest one. Restore does not read it. */
export const OTHER_VERSIONS = "other-versions";

/** Reads `backup.json` of a folder. @param {string} dir @returns {any} null when it is missing or damaged */
export function readManifest(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, BACKUP_MANIFEST), "utf8"));
  } catch {
    return null;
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

  const data = loadBindings(home);
  const personalFiles = listPackedOkfFiles(store);
  const personalConflicts = listConflictCopies(store);
  if (data.bindings.length === 0 && personalFiles.size === 0 && personalConflicts.size === 0) {
    return { ok: false, error: { code: "usage", message: "nothing to backup (empty Mental home)" } };
  }

  if (existsSync(dest)) {
    let names = [];
    try {
      names = readdirSync(dest);
    } catch {
      names = [];
    }
    const destHasManifest = existsSync(join(dest, BACKUP_MANIFEST));
    if (names.length > 0 && !destHasManifest) {
      return {
        ok: false,
        error: { code: "usage", message: "--out is not empty and is not a Mental backup (missing backup.json)" },
      };
    }
    if (destHasManifest && readManifest(dest)?.kind === "share") {
      return { ok: false, error: { code: "usage", message: "--out holds a hand-over from `mental handoff --share`. Choose another folder for the backup." } };
    }
    if (destHasManifest) {
      rmSync(join(dest, OTHER_VERSIONS), { recursive: true, force: true });
      rmSync(join(dest, "slices"), { recursive: true, force: true });
      rmSync(join(dest, "personal"), { recursive: true, force: true });
    }
  }
  mkdirSync(dest, { recursive: true });

  /** @type {Array<{ id: string, name: string, origins: string[], files: number, differs: string[] }>} */
  const slices = [];
  for (const b of data.bindings) {
    if (!isPortableSliceId(b.id)) continue;
    const root = projectSliceDir(home, b.id);
    const sliceDir = join(dest, "slices", b.id);
    mkdirSync(sliceDir, { recursive: true });
    // The local stores go first, because the home slice of such a project is often an older copy.
    const differs = new Set();
    for (const store of [...localStores(b, { home, env }), root]) {
      const records = listPackedOkfFiles(store);
      const { differs: changed } = mergeOkfTree(sliceDir, records, { dryRun: true });
      const before = new Map(changed.map((rel) => [rel, readFileSync(join(sliceDir, ...rel.split("/")))]));
      mergeOkfTree(sliceDir, records);
      for (const [rel, was] of before) {
        differs.add(rel);
        const now = readFileSync(join(sliceDir, ...rel.split("/")));
        const other = join(dest, OTHER_VERSIONS, b.id, String(differs.size), ...rel.split("/"));
        mkdirSync(dirname(other), { recursive: true });
        writeFileSync(other, now.equals(was) ? readFileSync(/** @type {string} */ (records.get(rel))) : was);
      }
      restoreConflictCopies(sliceDir, listConflictCopies(store));
    }
    const files = listPackedOkfFiles(sliceDir);
    slices.push({
      id: b.id,
      name: b.name || b.id,
      origins: Array.isArray(b.origins) ? [...b.origins] : [],
      files: files.size,
      differs: [...differs],
    });
  }

  let personal = false;
  if (personalFiles.size > 0 || personalConflicts.size > 0) {
    const personalDir = join(dest, "personal");
    mkdirSync(personalDir, { recursive: true });
    copyMap(personalFiles, personalDir);
    copyMap(personalConflicts, personalDir);
    personal = true;
  }

  const manifest = {
    version: BACKUP_VERSION,
    packedAt: now.toISOString(),
    personal,
    slices: slices.map(({ id, name, origins }) => ({ id, name, origins })),
  };
  writeFileSync(join(dest, BACKUP_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    ok: true,
    data: {
      out: dest,
      personal,
      slices: slices.map(({ id, files, differs }) => ({ id, files, ...(differs.length ? { differs } : {}) })),
    },
  };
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
