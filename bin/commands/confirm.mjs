/**
 * `mental confirm <file> [--by <name>] [--until <day>] [--undo]` — a person checked this record.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { refreshIndex } from "../lib/index.mjs";
import { editFrontmatter, isStale, loadMarkable } from "../lib/supersede.mjs";
import { readBundleFile } from "../lib/okf.mjs";
import { confirmedFields, parseUntil, trustFields, trustOf } from "../lib/trust.mjs";
import { EXIT_USAGE, kindLine, printResult } from "../lib/output.mjs";
import { CMD } from "../lib/pkg.mjs";

export function cmdConfirm(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const fail = (error) => {
    printResult(stdout, args, false, undefined, error);
    return error.code === "usage" ? EXIT_USAGE : 1;
  };
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const undo = args.flags?.undo === true;
  const path = args.rest[0] ? String(args.rest[0]).trim() : "";
  if (!path) return fail({ code: "usage", message: "confirm needs the file a person checked", hint: `${CMD} confirm <file>` });
  const by = args.flags?.by == null ? "" : String(args.flags.by).trim();
  if (by && !/^[\p{L}\p{N}][\p{L}\p{N} .@_'’-]{0,59}$/u.test(by)) return fail({ code: "usage", message: "--by must be a plain name of at most 60 characters" });
  const until = parseUntil(args.flags?.until);
  if (!until.ok) return fail({ code: "usage", message: until.message });

  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: true });
  if (!resolved.ok) return fail(resolved.error);
  const root = catalogRoot(resolved.data);
  if (!root) return fail({ code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" });
  const record = loadMarkable(root, path);
  if (!record.ok) return fail(record.error);
  if (!undo && isStale(record.data.status)) {
    return fail({ code: "usage", message: `${record.rel} is ${record.data.status}, so it cannot be confirmed`, hint: `Make it current first: ${CMD} obsolete ${record.rel} --restore` });
  }
  const text = readBundleFile(root, record.rel);
  if (!text.ok) return fail(text.error);

  const written = editFrontmatter(record.abs, {
    ...(undo ? { verified: null, verified_hash: null } : confirmedFields(by, String(text.data.data.title ?? ""), text.data.body)),
    stale_after: typeof until.staleAfter === "string" ? `"${until.staleAfter}"` : until.staleAfter,
  });
  if (!written) return fail({ code: "usage", message: `${record.rel} has no frontmatter to write to` });
  const indexed = refreshIndex(resolved.data, home, env);
  const now = readBundleFile(root, record.rel);
  const { data, body } = now.data;
  const payload = {
    ...resolved.data,
    path: record.rel,
    title: record.title,
    undone: undo,
    ...trustFields({
      staleAfter: data.stale_after,
      trust: trustOf(data, body),
      timestamp: data.timestamp,
      verified: data.verified,
      type: data.type,
      path: record.rel,
    }),
    indexed,
  };
  printResult(stdout, args, true, payload, undefined, (d) =>
    kindLine("note", `${d.undone ? "took the confirmation off" : "confirmed"} ${d.path}${d.until ? ` (until ${d.until})` : ""}`, args.env, args),
  );
  return 0;
}
