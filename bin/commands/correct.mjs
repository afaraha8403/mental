/**
 * `mental correct <current record> [--was "<old words>"]` — places that still repeat a replaced claim.
 */
import { claimsOfReplaced, findRepeats } from "../lib/correct.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { listConcepts } from "../lib/index.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { CMD } from "../lib/pkg.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { isStale, loadMarkable } from "../lib/supersede.mjs";
import { flagList } from "../lib/write-meta.mjs";

const MAX_ROWS = 50;
const MIN_PHRASE = 3;

export function cmdCorrect(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const fail = (error) => {
    printResult(stdout, args, false, undefined, error);
    return error.code === "usage" ? EXIT_USAGE : 1;
  };
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const path = args.rest[0] ? String(args.rest[0]).trim() : "";
  if (!path) return fail({ code: "usage", message: "correct needs the note or decision that is right now", hint: `${CMD} correct <file> [--was "<old words>"]` });
  const was = flagList(args.flags, "was").map((s) => s.toLowerCase().replace(/[`*_]/g, "").replace(/\s+/g, " ").trim());
  if (was.some((s) => s.length < MIN_PHRASE)) return fail({ code: "usage", message: `--was needs at least ${MIN_PHRASE} characters` });

  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) return fail(resolved.error);
  const root = catalogRoot(resolved.data);
  if (!root) return fail({ code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" });
  const found = loadMarkable(root, path);
  if (!found.ok) return fail(found.error);
  if (isStale(found.data.status)) {
    const by = found.data.superseded_by;
    return fail({ code: "usage", message: `${found.rel} is ${found.data.status}; name the record that is right now${by ? `: ${by}` : ""}` });
  }
  const record = { path: found.rel, title: found.title };
  const { claims, unclear } = was.length ? { claims: was.map((phrase) => ({ phrase })), unclear: [] } : claimsOfReplaced(listConcepts(root), record);
  if (claims.length === 0 && unclear.length) {
    return fail({ code: "usage", message: `the replaced title says too much to search for: "${unclear[0]}"`, hint: `Give the words that are wrong now: ${CMD} correct ${found.rel} --was "<old words>"` });
  }
  if (claims.length === 0) {
    return fail({ code: "usage", message: `${found.rel} replaced no record with another title, so the old claim is unknown`, hint: `Give the old words: ${CMD} correct ${found.rel} --was "<old words>"` });
  }
  const r = findRepeats({ root, record, claims, gitRoot: resolved.data.gitRoot, env });
  const data = {
    ...resolved.data,
    record,
    was: claims.map((c) => ("phrase" in c ? c : { words: c.words, title: c.title })),
    ...(unclear.length ? { unclear } : {}),
    items: r.claims.slice(0, MAX_ROWS),
    count: r.claims.length,
    past: r.past.slice(0, MAX_ROWS),
    pastCount: r.past.length,
    historyCount: r.history,
    docsRead: r.docs,
    ...(r.notRead.length ? { notRead: r.notRead } : {}),
  };
  printResult(stdout, args, true, data, undefined, (d) => {
    const row = (s) => `[${s.where}] ${s.path}:${s.line}  ${s.text}`;
    const more = (shown, count) => (count > shown ? [`(+${count - shown} more)`] : []);
    const lines = [...d.items.map(row), ...more(d.items.length, d.count)];
    if (d.pastCount) lines.push("Seem to say that it is over:", ...d.past.map((s) => `  ${row(s)}`), ...more(d.past.length, d.pastCount));
    lines.push(`Looked for: ${d.was.map((c) => ("phrase" in c ? `"${c.phrase}"` : c.words.join(", "))).join("; ")}`);
    if (d.notRead) lines.push(`Too large to read: ${d.notRead.join(", ")}`);
    if (d.unclear) lines.push(`Not looked for, needs --was: ${d.unclear.join("; ")}`);
    lines.push(`${d.count ? `${d.count} place(s) still say the old thing. Correct them and run this again.` : "No current record or document matches. If the old claim has other words, pass them with --was."} History left as it is: ${d.historyCount} line(s).`);
    return lines.join("\n");
  });
  return 0;
}
