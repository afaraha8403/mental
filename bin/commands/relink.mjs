/**
 * `mental relink [path] [--apply | --plan]` — suggested links between OKF files (#65).
 * Without a decision-model key, or with `--plan`, it prints candidates for the agent to judge. With a
 * key it is a dry run, and `--apply` appends only high-confidence links as plain markdown.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { listConcepts, refreshIndex } from "../lib/index.mjs";
import { getJev } from "../lib/jev.mjs";
import { suggestLinks, applyLinks, linkItems, RELATIONS } from "../lib/jev-assist.mjs";
import { printPlan } from "../lib/plan-command.mjs";
import { printResult } from "../lib/output.mjs";
import { CMD } from "../lib/pkg.mjs";

const RECENT = 5;

/** The named record, or the ones written last. @param {string} root @param {string} given */
function targetsOf(root, given) {
  const concepts = listConcepts(root).filter((c) => c.type !== "Journal");
  return given
    ? concepts.filter((c) => c.path === given || c.path === `${given}.md`)
    : concepts.sort((a, b) => b.mtime - a.mtime).slice(0, RECENT);
}

const missing = (given) => ({ code: "not-found", message: given ? `not found: ${given}` : "nothing to relink" });

export async function cmdRelink(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const apply = args.flags?.apply === true;

  const given = args.rest[0] ? String(args.rest[0]).trim() : "";
  const jev = args.flags?.plan === true ? null : getJev(home, env, { cwd: args.cwd, root: args.dir });
  if (!jev && !apply) {
    return printPlan(args, io, {
      command: "relink",
      how: "Read both files of each link. Approve it only when one was decided because of the other, blocks it, replaces it, or is evidence for it. Sharing a topic is not enough. Set `relation` to how `to` relates to `path`.",
      propose: (root) => {
        const targets = targetsOf(root, given);
        if (targets.length === 0) return { error: missing(given) };
        return { items: linkItems({ root, paths: targets.map((t) => t.path) }), choices: { relation: Object.keys(RELATIONS) } };
      },
    });
  }
  if (!jev) {
    printResult(stdout, args, false, undefined, {
      code: "jev-off",
      message: "relink needs a decision model, which is optional and not configured.",
      hint: `Set a key with: ${CMD} option decide key <KEY> --provider typesafe|openai|cloudflare, then retry. Without a key: \`${CMD} relink --json\` lists candidates for your agent to judge, and \`${CMD} apply\` writes the approved ones.`,
    });
    return 1;
  }
  const resolved = resolveBundle({
    cwd: args.cwd ?? process.cwd(),
    home,
    env,
    dir: args.dir ?? null,
    write: apply,
  });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  if (!jev.mayRead(resolved.data.root)) {
    printResult(stdout, args, false, undefined, {
      code: "personal-slice",
      message: "relink does not send personal-slice content to a model (personal is off).",
      hint: `Run it from a project bundle, or allow it with: ${CMD} option decide personal on`,
    });
    return 1;
  }
  const root = catalogRoot(resolved.data);
  if (!root) {
    printResult(stdout, args, false, undefined, { code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" });
    return 1;
  }

  const targets = targetsOf(root, given);
  if (targets.length === 0) {
    printResult(stdout, args, false, undefined, missing(given));
    return 1;
  }

  const results = [];
  let reason;
  for (const t of targets) {
    const s = await suggestLinks({ jev, root, path: t.path });
    if (!s.ok && s.reason) reason = s.reason;
    let applied = 0;
    if (apply && s.proposed.length) applied = applyLinks(t.abs, t.path, s.proposed);
    results.push({ path: t.path, title: t.title, proposed: s.proposed, maybe: s.maybe, applied });
  }
  const applied = results.reduce((n, r) => n + r.applied, 0);
  const indexed = applied > 0 ? refreshIndex(resolved.data, home, env) : undefined;

  printResult(stdout, args, true, { ...resolved.data, apply, results, applied, indexed, jevReason: reason }, undefined, (d) => {
    const lines = [];
    for (const r of d.results) {
      if (!r.proposed.length && !r.maybe.length) continue;
      lines.push(`${r.title} (${r.path})`);
      const rel = (p) => (p.relation && p.relation !== "related" ? `${p.relation}: ` : "");
      for (const p of r.proposed) lines.push(`  ${d.apply ? "linked" : "link   "} [${p.type}] ${rel(p)}${p.title} (${p.path}) ${Math.round(p.score * 100)}%`);
      for (const p of r.maybe) lines.push(`  maybe   [${p.type}] ${rel(p)}${p.title} (${p.path}) ${Math.round(p.score * 100)}%`);
    }
    if (lines.length === 0) lines.push(d.jevReason ? `no suggestions (jev unavailable: ${d.jevReason})` : "no link suggestions");
    else if (!d.apply) lines.push(`dry run. Add --apply to write the "link" rows into the files.`);
    return lines.join("\n");
  });
  return 0;
}
