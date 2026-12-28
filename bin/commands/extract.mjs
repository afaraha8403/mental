/**
 * `mental extract <file|-> [--apply --tag <slug> | --plan]` — residue from a meeting dump.
 * Without a decision-model key, or with `--plan`, it prints the sentences for the agent to judge. With
 * a key it is a dry run by default. The raw text is read, classified and discarded; only the proposed lines are written, redacted.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { refreshIndex } from "../lib/index.mjs";
import { getJev } from "../lib/jev.mjs";
import { extractResidue, recordItems, TARGET, MAX_LINES } from "../lib/extract.mjs";
import { writeAttention, writeDecision, parseTagList } from "../lib/okf.mjs";
import { readInput } from "../lib/input.mjs";
import { printPlan } from "../lib/plan-command.mjs";
import { printResult } from "../lib/output.mjs";
import { CMD } from "../lib/pkg.mjs";

const MAX_BYTES = 256 * 1024;

export async function cmdExtract(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const apply = args.flags?.apply === true;

  let tags;
  if (apply) {
    const raw = typeof args.flags?.tag === "string" ? args.flags.tag : "";
    const parsed = raw ? parseTagList(raw) : { ok: false, message: "--apply needs --tag (1–3 topic slugs)" };
    if (!parsed.ok) {
      printResult(stdout, args, false, undefined, { code: "usage", message: parsed.message });
      return 1;
    }
    tags = parsed.tags;
  }

  const input = await readInput(args, io, { maxBytes: MAX_BYTES, missing: "mental extract needs a text file path, or - to read stdin" });
  if (input.error) {
    printResult(stdout, args, false, undefined, { code: "usage", message: input.error });
    return 1;
  }

  const jev = args.flags?.plan === true ? null : getJev(home, env, { cwd: args.cwd, root: args.dir });
  if (!jev && !apply) {
    return printPlan(args, io, {
      command: "extract",
      how: "Each item is one sentence. Keep only what someone has to act on or remember. Set `type` to attention (with `kind`), decision (it is stored as open) or note, write a short `title`, set `tag`, and correct `body` where the sentence needs its context. Leave greetings, status talk and repeats alone.",
      propose: () => recordItems(input.text),
    });
  }
  if (!jev) {
    printResult(stdout, args, false, undefined, {
      code: "jev-off",
      message: "extract needs a decision model, which is optional and not configured.",
      hint: `Set a key with: ${CMD} option decide key <KEY> --provider typesafe|openai|cloudflare, then retry. Without a key: \`${CMD} extract <file> --json\` lists the sentences for your agent to judge, and \`${CMD} apply\` writes the approved ones.`,
    });
    return 1;
  }
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: apply });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  if (!jev.mayRead(resolved.data.root)) {
    printResult(stdout, args, false, undefined, {
      code: "personal-slice",
      message: "extract does not send personal-slice content to a model (personal is off).",
      hint: `Run it from a project bundle, or allow it with: ${CMD} option decide personal on`,
    });
    return 1;
  }
  const root = catalogRoot(resolved.data);
  if (!root) {
    printResult(stdout, args, false, undefined, { code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" });
    return 1;
  }

  const r = await extractResidue({ jev, text: input.text });
  const written = [];
  if (apply && r.ok) {
    for (const p of r.proposals) {
      const t = TARGET[p.kind];
      try {
        const w = t.type === "decision"
          ? writeDecision(root, { title: p.title, status: "open", body: p.text, tags, via: "cli" })
          : writeAttention(root, { title: p.title, status: "open", kind: t.kind, from: "meeting notes", body: p.text, tags, via: "cli" });
        written.push({ ...p, path: w.path });
      } catch (err) {
        if (/** @type {{ code?: string }} */ (err).code !== "exists") throw err;
      }
    }
  }
  const indexed = written.length > 0 ? refreshIndex(resolved.data, home, env) : undefined;

  printResult(stdout, args, true, { ...resolved.data, apply, ...r, written, indexed, jevReason: r.reason }, undefined, (d) => {
    if (!d.ok) return `no suggestions (decision model unavailable: ${d.jevReason})`;
    if (d.proposals.length === 0) return `nothing worth keeping in ${d.considered} line(s).`;
    const lines = d.proposals.map((p) => {
      const done = d.written.find((w) => w.text === p.text);
      return `${done ? "wrote " : p.kind.padEnd(8)} ${p.title}${done ? ` (${done.path})` : ""} ${Math.round(p.confidence * 100)}%`;
    });
    const cut = d.lines > d.considered ? ` Only the first ${MAX_LINES} of ${d.lines} lines were read.` : "";
    lines.push(`${d.proposals.length} kept of ${d.considered} line(s); the rest were facts or noise.${cut}`);
    if (!d.apply) lines.push("dry run. Add --apply --tag <slug> to write them. The raw text is never stored.");
    return lines.join("\n");
  });
  return 0;
}
