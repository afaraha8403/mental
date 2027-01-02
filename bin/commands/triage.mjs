/**
 * `mental triage` — low-effort backlog review: surfaces evidence-backed closure proposals,
 * keeps merged-PR follow-ups open, groups aged items, and prints a `mental apply` plan.
 * Read-only: never closes or mutates records automatically.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { withBundleMeta } from "../lib/meta-cache.mjs";
import { parseDays } from "../lib/stale.mjs";
import { triageAttention, triageWithJev, writeTriageCache } from "../lib/triage.mjs";
import { buildPlan } from "../lib/plan.mjs";
import { getJev } from "../lib/jev.mjs";
import { gitHead } from "../lib/git.mjs";
import { CMD } from "../lib/pkg.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";

const DEFAULT_TRIAGE_DAYS = 30;
const DEFAULT_JEV_LIMIT = 15;
const MAX_JEV_LIMIT = 50;

export async function cmdTriage(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const days = args.flags?.days != null ? parseDays(args.flags.days) : DEFAULT_TRIAGE_DAYS;
  const rawLimit = args.flags?.limit;
  const limit = rawLimit == null ? DEFAULT_JEV_LIMIT : Number.parseInt(String(rawLimit), 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_JEV_LIMIT) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: `--limit must be an integer from 1 to ${MAX_JEV_LIMIT}`,
    });
    return EXIT_USAGE;
  }

  const resolved = resolveBundle({
    cwd: args.cwd ?? process.cwd(),
    home,
    env,
    dir: args.dir ?? null,
    write: false,
  });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  const root = catalogRoot(resolved.data);
  if (!root) {
    printResult(stdout, args, false, undefined, {
      code: "not-found",
      message: "no Mental bundle yet (home mode without a UUID)",
    });
    return 1;
  }

  const result = withBundleMeta({ home, env }, () =>
    triageAttention({
      root,
      gitRoot: resolved.data.gitRoot,
      env,
      days,
    }),
  );

  // Optional Jev batch judgment for aged borderline items (propose-only, skipped with --offline or --plan)
  let jevProposals = [];
  if (!args.flags?.offline && !args.flags?.plan && result.stale.length > 0) {
    const jev = getJev(home, env, { cwd: args.cwd, root });
    if (jev && jev.mayRead(root)) {
      jevProposals = await triageWithJev({
        jev,
        staleItems: result.stale,
        root,
        gitRoot: resolved.data.gitRoot,
        env,
        limit,
      });
    }
  }

  const allProposals = [
    ...result.proposals,
    ...jevProposals.filter((jp) => jp.suggestedOp === "resolve"),
  ];
  const deferProposals = [
    ...jevProposals.filter((jp) => jp.suggestedOp === "defer"),
    ...result.stale.slice(0, 20).map((s) => ({
      path: s.path,
      why: `open for ${s.ageDays}d with no recent activity; consider parking as later`,
      suggestedOp: /** @type {const} */ ("defer"),
    })),
  ];

  // Build a `mental apply`-compatible plan (never auto-applied; rejected items are remembered)
  const seenPlanPaths = new Set();
  /** @type {import("../lib/plan.mjs").Proposal[]} */
  const planItems = [];
  for (const p of allProposals) {
    if (seenPlanPaths.has(p.path)) continue;
    seenPlanPaths.add(p.path);
    planItems.push({ op: "resolve", path: p.path, why: `${p.reason}: ${p.detail}` });
  }
  for (const d of deferProposals) {
    if (seenPlanPaths.has(d.path)) continue;
    seenPlanPaths.add(d.path);
    planItems.push({ op: "defer", path: d.path, why: d.why || d.detail });
  }

  const plan = buildPlan({
    command: "triage",
    how: 'Review each proposed closure ("resolve") or park ("defer"). Confirm the work is actually finished (never close a follow-up just because a PR merged).',
    where: { id: resolved.data.id, root },
    home,
    env,
    items: planItems,
  });

  // Refresh the derived triage cache so `heartbeat` can show counts with zero extra git work.
  const head = resolved.data.gitRoot ? gitHead(resolved.data.gitRoot, { env }) : null;
  writeTriageCache({
    root,
    home,
    env,
    gitHead: head,
    openFingerprint: result.openFingerprint,
    summary: { likelyDone: allProposals.length, aged30: result.aged30Count },
  });

  const payload = {
    ...resolved.data,
    days,
    totalOpen: result.totalOpen,
    aged30Count: result.aged30Count,
    proposals: allProposals,
    followupsKeptOpen: result.followups.length,
    followups: result.followups.slice(0, 15),
    staleCount: result.stale.length,
    stale: result.stale.slice(0, 20),
    plan,
  };

  printResult(stdout, args, true, payload, undefined, (d) => {
    const lines = [
      `triage: ${d.totalOpen} open/later attention (${d.aged30Count} over 30d) — ${d.proposals.length} likely done, ${d.followupsKeptOpen} follow-ups kept open, ${d.staleCount} aged (>=${d.days}d)`,
    ];
    if (d.proposals.length) {
      lines.push("", "Likely finished (propose resolve — nothing closed automatically):");
      for (const p of d.proposals.slice(0, 15)) {
        lines.push(`  - ${p.title} (${p.path}) [${p.reason}: ${p.detail}]`);
      }
      if (d.proposals.length > 15) lines.push(`  … +${d.proposals.length - 15} more in --json`);
    }
    if (d.staleCount) {
      lines.push("", `Aged >=${d.days}d (${d.staleCount} total, oldest first):`);
      for (const s of d.stale.slice(0, 8)) {
        lines.push(`  - [${s.status}] ${s.title} (${s.ageDays}d) (${s.path})`);
      }
      if (d.staleCount > 8) lines.push(`  … +${d.staleCount - 8} more`);
    }
    if (d.plan.items.length) {
      lines.push("", `Next: \`${CMD} triage --json > plan.json\`, set approved: true on items you confirm, then \`${CMD} apply plan.json\`.`);
    }
    return lines.join("\n");
  });
  return 0;
}
