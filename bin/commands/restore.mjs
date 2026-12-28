/**
 * `mental restore --from <dir> [--dry-run]` — merge a backup into this HOME, or preview what it would do.
 */
import { loadBindings } from "../lib/bindings.mjs";
import { proEnabled } from "../lib/pro.mjs";
import { PERSONAL_LOCAL_ID, acquireSyncLock, syncBusy } from "../lib/pro-run.mjs";
import { nameSome, restoreHome } from "../lib/restore.mjs";
import { printResult, EXIT_USAGE } from "../lib/output.mjs";

/**
 * Holds off every Pro sync of this home while files are swapped, so none of them sees half a restore.
 * @param {string} home @param {NodeJS.ProcessEnv} env
 * @returns {Promise<(() => void) | null>} The release function, or null when a sync does not end.
 */
async function holdSyncs(home, env) {
  const { bindings, personal } = loadBindings(home);
  const ids = [...bindings.filter((b) => b.serverProjectId).map((b) => b.id), ...(personal?.serverProjectId ? [PERSONAL_LOCAL_ID] : [])];
  const locks = [];
  const release = () => locks.forEach((l) => l.release());
  for (const id of ids) {
    const lock = await acquireSyncLock(home, id, env);
    if (!lock) {
      release();
      return null;
    }
    locks.push(lock);
  }
  return release;
}

/**
 * @param {object} args
 * @param {{ stdout?: NodeJS.WritableStream }} [io]
 * @returns {Promise<number>}
 */
export async function cmdRestore(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const cwd = args.cwd ?? process.cwd();
  const env = args.env ?? process.env;
  const from = typeof args.flags?.from === "string" ? args.flags.from : "";
  const replace = Boolean(args.flags?.replace);
  const confirm = typeof args.flags?.confirm === "string" ? args.flags.confirm : "";
  const dryRun = Boolean(args.flags?.["dry-run"]);
  const release = home && !dryRun && proEnabled(home) ? await holdSyncs(home, env) : () => {};
  if (!release) {
    const busy = syncBusy();
    printResult(stdout, args, false, undefined, { code: busy.code, message: busy.message, hint: busy.hint });
    return 1;
  }
  let result;
  try {
    result = restoreHome({ home, from, cwd, replace, confirm, dryRun, env });
  } finally {
    release();
  }
  if (!result.ok) {
    printResult(stdout, args, false, undefined, result.error);
    return result.error?.code === "usage" ? EXIT_USAGE : 1;
  }
  printResult(stdout, args, true, result.data, undefined, formatRestore);
  return 0;
}

/** @param {{ from: string, dryRun?: boolean, slices: Array<object>, personal: object | null, missing?: string[] }} data */
function formatRestore(data) {
  const line = (label, r) => {
    const bits = [`${r.wrote ?? 0} new/newer`];
    if (r.journalMerged) bits.push(`${r.journalMerged} journals merged`);
    if (r.kept) bits.push(`${r.kept} kept (yours is newer)`);
    if (r.removed) bits.push(`${r.removed} removed`);
    return `  ${label}  ${r.action}  ${bits.join(", ")}`;
  };
  const rows = data.slices.flatMap((s) => [
    line(s.id.slice(0, 8), s),
    ...(s.localStores ?? []).filter((l) => l.differs.length || l.wrote || data.replace).map((l) => `    ${l.root}: ${l.wrote} new, only missing records are added${l.differs.length ? `; kept as they are there: ${l.differs.join(", ")}` : ""}`),
    ...(s.notWritten ?? []).map((path) => `    ${path}: not written, because its records belong to another project. If they do not, run \`mental status\` in it and restore again.`),
  ]);
  if (data.personal) rows.push(line("personal", data.personal));
  const head = data.dryRun ? `restore preview (nothing written) <- ${data.from}` : `restore <- ${data.from}`;
  if (data.missing) rows.push(`  This backup is not complete. Missing or changed: ${nameSome(data.missing)}`);
  return [head, ...(rows.length ? rows : ["  (nothing)"])].join("\n");
}
