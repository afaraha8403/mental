/**
 * `mental backup --out <dir>` — pack this HOME's OKF + identities.
 */
import { OTHER_VERSIONS, packHome } from "../lib/backup.mjs";
import { printResult, EXIT_USAGE } from "../lib/output.mjs";

export function cmdBackup(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const cwd = args.cwd ?? process.cwd();
  const env = args.env ?? process.env;
  const out = typeof args.flags?.out === "string" ? args.flags.out : "";
  const result = packHome({ home, out, cwd, env });
  if (!result.ok) {
    printResult(stdout, args, false, undefined, result.error);
    return result.error?.code === "usage" ? EXIT_USAGE : 1;
  }
  printResult(stdout, args, true, result.data, undefined, formatBackup);
  return 0;
}

/** @param {{ out: string, slices: Array<{ id: string, files: number, differs?: string[], notRead?: string[] }>, personal: boolean }} data */
function formatBackup(data) {
  const n = data.slices.reduce((s, x) => s + x.files, 0);
  const extra = data.personal ? " + personal" : "";
  const two = data.slices.flatMap((s) => (s.differs ?? []).map((rel) => `${s.id.slice(0, 8)}  ${rel}`));
  const away = data.slices.flatMap((s) => (s.notRead ?? []).map((p) => `${s.id.slice(0, 8)}  ${p}`));
  const line = `backup ${data.slices.length} slice(s)${extra} (${n} files) → ${data.out}`;
  const list = (rows) => rows.map((r) => `\n  ${r}`).join("");
  return [
    line,
    ...(two.length ? [`different versions on this computer; the older ones are in ${OTHER_VERSIONS}/:${list(two)}`] : []),
    ...(away.length ? [`not read, because the clone is gone or its records belong to another project; records of the last backup in this folder were kept. If the clone is still in use, run \`mental status\` in it and back up again:${list(away)}`] : []),
  ].join("\n");
}
