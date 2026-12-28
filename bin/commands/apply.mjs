/**
 * `mental apply <plan.json|->` — writes the approved items of a plan from relink, retag, extract or distill.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { refreshIndex } from "../lib/index.mjs";
import { readInput } from "../lib/input.mjs";
import { applyPlan, parsePlan } from "../lib/plan.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { CMD } from "../lib/pkg.mjs";
import { VIA_HINT, VIA_USAGE, viaFromFlags } from "../lib/via.mjs";

const MAX_BYTES = 4 * 1024 * 1024;

export async function cmdApply(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const fail = (error) => {
    printResult(stdout, args, false, undefined, error);
    return error.code === "usage" ? EXIT_USAGE : 1;
  };
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const via = viaFromFlags(args.flags);
  if (!via.ok) return fail({ code: "usage", message: VIA_USAGE, hint: VIA_HINT });
  const input = await readInput(args, io, { maxBytes: MAX_BYTES, missing: `${CMD} apply needs the plan file, or - to read stdin` });
  if (input.error) return fail({ code: "usage", message: input.error });
  const parsed = parsePlan(input.text);
  if (!parsed.ok) return fail({ code: "usage", message: parsed.message, hint: `Make a plan with, for example: ${CMD} retag --plan --json` });

  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: true });
  if (!resolved.ok) return fail(resolved.error);
  const root = catalogRoot(resolved.data);
  if (!root) return fail({ code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" });
  const r = applyPlan({ plan: parsed.plan, where: { ...resolved.data, root }, home, env, via: via.via ?? undefined });
  if (!r.ok) return fail({ code: "usage", message: r.message });
  const indexed = r.applied.length ? refreshIndex(resolved.data, home, env) : undefined;
  const { ok, ...counts } = r;
  printResult(stdout, args, true, { ...resolved.data, for: parsed.plan.for, ...counts, indexed }, undefined, (d) =>
    [
      ...d.applied.map((a) => `applied  ${a.op.padEnd(6)} ${a.path}`),
      ...d.skipped.map((s) => `skipped  ${s.op.padEnd(6)} ${s.id}: ${s.reason}`),
      `${d.applied.length} applied, ${d.skipped.length} skipped, ${d.rejected} rejected, ${d.undecided} left without a decision`,
    ].join("\n"),
  );
  return 0;
}
