/**
 * `mental decide` — create or update a decision. Paths are identities:
 * closing an open decision updates the existing file (same as attention).
 */
import { resolveWriteBundle } from "../lib/scope.mjs";
import {
  DECISION_STATUSES,
  bundleName,
  ensureSkeleton,
  findDecision,
  missingCreateTag,
  tagsFromFlag,
  updateDecision,
  writeDecision,
} from "../lib/okf.mjs";
import { withBundleMeta } from "../lib/meta-cache.mjs";
import { refreshIndex } from "../lib/index.mjs";
import { printResult, kindLine, EXIT_USAGE } from "../lib/output.mjs";
import { VIA_USAGE, VIA_HINT, viaFromFlags } from "../lib/via.mjs";
import { writeExtras } from "../lib/write-meta.mjs";
import { parseUntil } from "../lib/trust.mjs";

function flagString(flags, key) {
  return typeof flags?.[key] === "string" ? flags[key] : null;
}

export function cmdDecide(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const title = flagString(args.flags, "title");
  const path = flagString(args.flags, "path");
  if (!title && !path) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "mental decide requires --title (or --path to update)",
    });
    return EXIT_USAGE;
  }

  const statusFlag = flagString(args.flags, "status");
  if (statusFlag && !DECISION_STATUSES.has(statusFlag)) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: `status must be ${[...DECISION_STATUSES].join("|")}`,
    });
    return EXIT_USAGE;
  }
  const status = statusFlag || "open";

  const viaParsed = viaFromFlags(args.flags);
  if (!viaParsed.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: VIA_USAGE, hint: VIA_HINT });
    return EXIT_USAGE;
  }

  const until = parseUntil(args.flags?.until);
  if (!until.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: until.message });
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

  const existing = withBundleMeta({ home: args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null, env: args.env ?? process.env }, () =>
    findDecision(resolved.data.root, { path: path || undefined, title: title || undefined }),
  );

  if (path && !existing) {
    printResult(stdout, args, false, undefined, {
      code: "not-found",
      message: `no decision file at ${path}`,
    });
    return 1;
  }

  const body = flagString(args.flags, "body");
  if (!existing && !(body && body.trim())) {
    printResult(
      stdout,
      args,
      false,
      undefined,
      {
        code: "usage",
        message: "mental decide create requires --body",
        hint: "Pass --body with the why. Same --title without --body updates an existing decision.",
      },
    );
    return EXIT_USAGE;
  }

  const tagged = tagsFromFlag(flagString(args.flags, "tag"));
  if (!tagged.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: tagged.message });
    return EXIT_USAGE;
  }
  if (!existing && tagged.tags === undefined) {
    printResult(stdout, args, false, undefined, missingCreateTag("decide"));
    return EXIT_USAGE;
  }

  const extra = writeExtras(args, resolved.data);
  if (!extra.ok) {
    printResult(stdout, args, false, undefined, extra.error);
    return EXIT_USAGE;
  }
  const meta = {
    staleAfter: until.staleAfter,
    noRedact: extra.noRedact,
    visibility: extra.visibility,
    gitRoot: resolved.data.gitRoot,
    anchor: extra.anchor,
    refs: extra.refs,
    dependsOn: extra.dependsOn,
    refHint: extra.refHint,
  };
  try {
    const written = existing
      ? updateDecision(resolved.data.root, existing.path, {
          title: title || undefined,
          status: statusFlag || undefined,
          description: flagString(args.flags, "description") || undefined,
          body: body || undefined,
          via: viaParsed.via,
          tags: tagged.tags,
          ...meta,
        })
      : writeDecision(resolved.data.root, {
          title,
          status,
          description: flagString(args.flags, "description") || "",
          body,
          via: viaParsed.via,
          slug: flagString(args.flags, "slug") || undefined,
          tags: tagged.tags,
          ...meta,
        });
    const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
    const indexed = refreshIndex(resolved.data, home, args.env ?? process.env);
    const verb = written.updated ? "updated" : "wrote";
    printResult(
      stdout,
      args,
      true,
      { ...resolved.data, ...written, indexed },
      undefined,
      () => kindLine("decision", `${verb} ${written.path}`, args.env, args),
    );
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = /** @type {{ code?: string }} */ (err).code || "write";
    printResult(stdout, args, false, undefined, { code, message });
    return code === "usage" ? EXIT_USAGE : 1;
  }
}
