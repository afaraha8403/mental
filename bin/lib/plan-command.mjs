/** The part that every command which prints a plan has in common. */
import { catalogRoot } from "./heartbeat.mjs";
import { printResult } from "./output.mjs";
import { CMD } from "./pkg.mjs";
import { buildPlan } from "./plan.mjs";
import { resolveBundle } from "./resolve.mjs";

const ROW_CHARS = 160;

/**
 * Prints a plan for the agent to judge. Reads records, writes nothing.
 * @param {any} args
 * @param {{ stdout?: NodeJS.WritableStream }} io
 * @param {{
 *   command: string, how: string,
 *   propose: (root: string, where: { gitRoot?: string | null }) => { items: import("./plan.mjs").Proposal[], choices?: Record<string, string[]>, note?: string } | { error: { code: string, message: string } },
 * }} o
 * @returns {number} exit code
 */
export function printPlan(args, io, { command, how, propose }) {
  const stdout = io.stdout ?? process.stdout;
  const fail = (error) => {
    printResult(stdout, args, false, undefined, error);
    return 1;
  };
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) return fail(resolved.error);
  const root = catalogRoot(resolved.data);
  if (!root) return fail({ code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" });
  const p = propose(root, resolved.data);
  if ("error" in p) return fail(p.error);
  const plan = buildPlan({ command, how, where: { ...resolved.data, root }, home, env, items: p.items, choices: p.choices });
  printResult(stdout, args, true, { ...resolved.data, plan, ...(p.note ? { note: p.note } : {}) }, undefined, (d) => {
    const lines = d.plan.items.map((i) => {
      const what = i.op === "link" ? `${i.path} -> ${i.to}` : i.op === "tag" ? `${i.path}${i.tag ? ` (${i.tag}?)` : ""}` : (i.title || i.body).slice(0, ROW_CHARS);
      return `${i.op.padEnd(6)} ${what}${i.why ? `  [${i.why}]` : ""}`;
    });
    if (d.note) lines.push(d.note);
    lines.push(
      d.plan.items.length
        ? `${d.plan.items.length} to judge. Your agent can do that: \`${CMD} ${command} --plan --json > plan.json\`, mark the right ones as approved, then \`${CMD} apply plan.json\`.`
        : "nothing to judge",
    );
    return lines.join("\n");
  });
  return 0;
}
