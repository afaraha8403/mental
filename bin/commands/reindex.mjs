/**
 * `mental reindex [--idle]` — rebuild the derived sqlite index from OKF files.
 * With `--idle`: runs a fast, lock-safe, network-free incremental maintenance pass
 * (SQLite index, metadata cache, and derived triage summary cache) suitable for idle or cron timers.
 */
import { join } from "node:path";
import { withFileLock } from "../lib/atomic.mjs";
import { detectUnlinkedSupersessions } from "../lib/evidence.mjs";
import { gitHead } from "../lib/git.mjs";
import { reindexBundle } from "../lib/index.mjs";
import { primeGlance, withBundleMeta } from "../lib/meta-cache.mjs";
import { brandLine, printResult } from "../lib/output.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { triageAttention, writeTriageCache } from "../lib/triage.mjs";
import { cacheMentalDir } from "../lib/watermark.mjs";

/**
 * Shared lock-safe, network-free idle maintenance pass used by `reindex --idle` and `doctor --idle`.
 * Exits cleanly with `{ skipped: true, reason: "busy" }` if another idle run already holds the lock.
 * @param {{ root: string, id: string, gitRoot?: string | null, home: string | null, env: NodeJS.ProcessEnv }} ctx
 */
export function runIdleMaintenance({ root, id, gitRoot = null, home, env }) {
  const lockFile = home ? join(cacheMentalDir(home, env), `${id}.idle.lock`) : join(root, ".idle.lock");
  try {
    return withFileLock(
      lockFile,
      () => {
        const indexed = reindexBundle({ root, id, home, env, full: false });
        let triageSummary = { likelyDone: 0, aged30: 0, unlinkedSupersessions: 0 };
        let openFingerprint = null;
        withBundleMeta({ home, env }, () => {
          primeGlance(root);
          const tri = triageAttention({ root, gitRoot, env, days: 30 });
          const sup = detectUnlinkedSupersessions(root);
          openFingerprint = tri.openFingerprint;
          triageSummary = {
            likelyDone: tri.proposals.length,
            aged30: tri.aged30Count,
            unlinkedSupersessions: sup.pairs.length,
          };
        });
        const head = gitHead(gitRoot, { env });
        writeTriageCache({ root, home, env, gitHead: head, openFingerprint, summary: triageSummary });
        return { skipped: false, indexed, triage: triageSummary };
      },
      { waitMs: 50, deniedMs: 50 },
    );
  } catch (err) {
    const code = /** @type {{ code?: string }} */ (err)?.code;
    if (code === "lock" || code === "EEXIST" || code === "EBUSY") {
      return { skipped: true, reason: "busy", indexed: { ok: true, skipped: true } };
    }
    throw err;
  }
}

export function cmdReindex(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const idle = args.flags?.idle === true;
  const resolved = resolveBundle({
    cwd: args.cwd ?? process.cwd(),
    home,
    env,
    dir: args.dir ?? null,
    write: !idle,
  });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  if (!resolved.data.id) {
    printResult(stdout, args, false, undefined, {
      code: "no-id",
      message: "No project UUID yet; reindex needs a git binding. Run `mental where` in a repo.",
    });
    return 1;
  }

  if (idle) {
    const maint = runIdleMaintenance({
      root: resolved.data.root,
      id: resolved.data.id,
      gitRoot: resolved.data.gitRoot,
      home,
      env,
    });
    const ok = Boolean(maint.skipped || maint.indexed?.ok);
    printResult(
      stdout,
      args,
      ok,
      { ...resolved.data, idle: true, ...maint },
      ok ? undefined : { code: "index", message: maint.indexed?.error || "idle maintenance failed" },
      (d) =>
        d.skipped
          ? brandLine("idle maintenance skipped (another run holds the lock)", args.env, args)
          : brandLine(
              `idle maintenance: indexed ${d.indexed.concepts} concept(s), triage ${d.triage.likelyDone} likely done / ${d.triage.aged30} aged >=30d`,
              args.env,
              args,
            ),
    );
    return ok ? 0 : 1;
  }

  const indexed =
    resolved.data.indexed ??
    reindexBundle({
      root: resolved.data.root,
      id: resolved.data.id,
      home,
      env,
      full: true,
    });
  printResult(
    stdout,
    args,
    indexed.ok,
    { ...resolved.data, indexed },
    indexed.ok ? undefined : { code: "index", message: indexed.error || "reindex failed" },
    (d) =>
      d.indexed.ok
        ? brandLine(`indexed ${d.indexed.concepts} concept(s) → ${d.indexed.path}`, args.env, args)
        : d.indexed.error || "reindex failed",
  );
  return indexed.ok ? 0 : 1;
}
