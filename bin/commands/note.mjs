/**
 * `mental note` — scaffold a durable note (only if it will save future time).
 */
import { resolveWriteBundle } from "../lib/scope.mjs";
import { bundleName, ensureSkeleton, missingCreateTag, tagsFromFlag, writeNote } from "../lib/okf.mjs";
import { refreshIndex } from "../lib/index.mjs";
import { printResult, kindLine, EXIT_USAGE } from "../lib/output.mjs";
import { VIA_USAGE, VIA_HINT, viaFromFlags } from "../lib/via.mjs";
import { writeExtras } from "../lib/write-meta.mjs";
import { parseUntil } from "../lib/trust.mjs";

const STATUSES = new Set(["draft", "active", "superseded", "obsolete"]);

export function cmdNote(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const title = typeof args.flags?.title === "string" ? args.flags.title : null;
  if (!title) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "mental note requires --title",
    });
    return EXIT_USAGE;
  }
  const status = typeof args.flags?.status === "string" ? args.flags.status : "active";
  if (!STATUSES.has(status)) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: `status must be ${[...STATUSES].join("|")}`,
    });
    return EXIT_USAGE;
  }
  const tagged = tagsFromFlag(typeof args.flags?.tag === "string" ? args.flags.tag : null);
  if (!tagged.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: tagged.message });
    return EXIT_USAGE;
  }
  if (tagged.tags === undefined) {
    printResult(stdout, args, false, undefined, missingCreateTag("note"));
    return EXIT_USAGE;
  }
  const until = parseUntil(args.flags?.until);
  if (!until.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: until.message });
    return EXIT_USAGE;
  }
  const viaParsed = viaFromFlags(args.flags);
  if (!viaParsed.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: VIA_USAGE, hint: VIA_HINT });
    return EXIT_USAGE;
  }
  const resolved = resolveWriteBundle(args);
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  ensureSkeleton(resolved.data.root, {
    name: bundleName(resolved.data.root, resolved.data.id || "project"),
  });
  const extra = writeExtras(args, resolved.data);
  if (!extra.ok) {
    printResult(stdout, args, false, undefined, extra.error);
    return EXIT_USAGE;
  }
  try {
    const written = writeNote(resolved.data.root, {
      title,
      status,
      description: typeof args.flags?.description === "string" ? args.flags.description : "",
      body: typeof args.flags?.body === "string" ? args.flags.body : "",
      slug: typeof args.flags?.slug === "string" ? args.flags.slug : undefined,
      tags: tagged.tags,
      via: viaParsed.via,
      staleAfter: until.staleAfter,
      noRedact: extra.noRedact,
      visibility: extra.visibility,
      gitRoot: resolved.data.gitRoot,
      anchor: extra.anchor,
      refs: extra.refs,
      dependsOn: extra.dependsOn,
      refHint: extra.refHint,
    });
    const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
    const indexed = refreshIndex(resolved.data, home, args.env ?? process.env);
    printResult(stdout, args, true, { ...resolved.data, ...written, indexed }, undefined, () => kindLine("note", `wrote ${written.path}`, args.env, args));
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = /** @type {{ code?: string }} */ (err).code || "write";
    printResult(stdout, args, false, undefined, { code, message });
    return code === "usage" ? EXIT_USAGE : 1;
  }
}
