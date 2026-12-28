/**
 * `mental distill [--since <day>] [--limit N]` — lasting facts in finished work, for the agent to turn into notes.
 */
import { distillItems } from "../lib/distill.mjs";
import { failureItems } from "../lib/failures.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { parseDateWindow } from "../lib/paging.mjs";
import { printPlan } from "../lib/plan-command.mjs";
import { isJudged } from "../lib/judged.mjs";

const DEFAULT_DAYS = 60;
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 50;

export function cmdDistill(args, io = {}) {
  const usage = (message) => {
    printResult(io.stdout ?? process.stdout, args, false, undefined, { code: "usage", message });
    return EXIT_USAGE;
  };
  const win = parseDateWindow(args.flags);
  if (!win.ok) return usage(win.message);
  const limit = args.flags?.limit == null ? DEFAULT_LIMIT : Number(args.flags.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return usage(`--limit must be an integer from 1 to ${MAX_LIMIT}`);
  return printPlan(args, io, {
    command: "distill",
    how: "Each item is one sentence from a journal entry or a closed item. Approve it only when it is a lasting fact that the code does not show and that a later session would need. Check it against the code first when you can. Write a `title` that states the fact, rewrite `body` so it makes sense without the journal, and set `tag`. An item that starts with a failing command needs the cause and the fix in `body`; leave it alone when you do not know them. Reject the others. Most items are not worth a note.",
    propose: (root, where) => {
      const at = { ...where, root };
      const [home, env] = [args.home ?? null, args.env ?? process.env];
      const facts = distillItems({ root, sinceMs: win.sinceMs ?? Date.now() - DEFAULT_DAYS * 86400000, limit, judged: isJudged(at, home, env) });
      return { ...facts, items: [...failureItems({ where: at, home, env }).slice(0, limit), ...facts.items].slice(0, limit) };
    },
  });
}
