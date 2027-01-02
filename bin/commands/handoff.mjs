/**
 * `mental handoff` — planned close: journal then heartbeat.
 * Requires --title and --resume. Writes the pulse watermark after the delta.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { appendJournal, bundleName, ensureSkeleton, repoRelativePath } from "../lib/okf.mjs";
import { refreshIndex } from "../lib/index.mjs";
import { collectHeartbeat, formatHeartbeat } from "../lib/heartbeat.mjs";
import { writeWatermark } from "../lib/watermark.mjs";
import { printResult, kindLine, EXIT_USAGE } from "../lib/output.mjs";
import { VIA_USAGE, VIA_HINT, viaFromFlags } from "../lib/via.mjs";
import { isFeatureOn, trackBillableBasis } from "../lib/config.mjs";
import { isBundleRoot } from "../lib/heartbeat.mjs";
import { stopFocusedForPark } from "../lib/time.mjs";
import { writeExtras } from "../lib/write-meta.mjs";
import { packProject } from "../lib/share.mjs";
import { redactText } from "../lib/redact.mjs";

function flagString(flags, key) {
  return typeof flags?.[key] === "string" ? flags[key] : null;
}

/**
 * @param {{ json: boolean, dir?: string, flags?: Record<string, string | boolean>, cwd?: string, home?: string, env?: NodeJS.ProcessEnv }} args
 * @returns {number}
 */
export function cmdHandoff(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const title = flagString(args.flags, "title");
  const resume = flagString(args.flags, "resume");
  if (!title) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "mental handoff requires --title",
    });
    return EXIT_USAGE;
  }
  if (!resume) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "mental handoff requires --resume",
    });
    return EXIT_USAGE;
  }

  const viaParsed = viaFromFlags(args.flags);
  if (!viaParsed.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: VIA_USAGE, hint: VIA_HINT });
    return EXIT_USAGE;
  }

  const againstRaw = flagString(args.flags, "against");
  const against = againstRaw != null ? repoRelativePath(againstRaw) : undefined;
  if (againstRaw != null && against === null) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "--against must be a repo-relative path (no ..)",
    });
    return EXIT_USAGE;
  }

  const resolved = resolveBundle({
    cwd: args.cwd ?? process.cwd(),
    home: args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null,
    env: args.env ?? process.env,
    dir: args.dir ?? null,
    write: true,
  });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }

  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const shareDir = flagString(args.flags, "share");
  const extra = writeExtras(args, resolved.data, { t3Ref: true });
  if (!extra.ok) {
    printResult(stdout, args, false, undefined, extra.error);
    return EXIT_USAGE;
  }
  const typed = [title, flagString(args.flags, "body") || "", resume, against ?? ""].join("\n");
  // A reference is written as it is, without redaction.
  const entry = [args.flags?.["no-redact"] === true ? typed : redactText(typed).text, ...extra.refs].join("\n");
  const pack = (dryRun) =>
    packProject({
      home,
      id: resolved.data.id,
      root: resolved.data.root,
      out: shareDir,
      cwd: args.cwd ?? process.cwd(),
      env,
      since: flagString(args.flags, "since"),
      noJournal: args.flags?.["no-journal"] === true,
      allowSecrets: args.flags?.["allow-secrets"] === true,
      dryRun,
      entry,
    });
  // Checked before the entry is written, so a refused share does not leave an entry that the next try repeats.
  const refused = shareDir ? pack(true) : null;
  if (refused && !refused.ok) {
    printResult(stdout, args, false, undefined, refused.error);
    return refused.error.code === "usage" ? EXIT_USAGE : 1;
  }
  let timer_stop_failed = false;
  let time = null;
  let review = null;
  if (home && isBundleRoot(resolved.data) && isFeatureOn(home, "track", resolved.data.id || null)) {
    const stopped = stopFocusedForPark(resolved.data.root, {
      billableBasis: trackBillableBasis(home, resolved.data.id || null),
      titleInternal: flagString(args.flags, "title-internal") || title,
      bodyInternal: flagString(args.flags, "body-internal") || flagString(args.flags, "body") || undefined,
      titleExternal: flagString(args.flags, "title-external") || undefined,
      bodyExternal: flagString(args.flags, "body-external") || undefined,
      projectName: flagString(args.flags, "project-name") || undefined,
      billableHmm: flagString(args.flags, "billable") || undefined,
    });
    if (!stopped.ok) timer_stop_failed = true;
    else {
      time = stopped.data || null;
      review = stopped.review || null;
    }
  }

  const body = flagString(args.flags, "body") || "";
  ensureSkeleton(resolved.data.root, {
    name: bundleName(resolved.data.root, resolved.data.id || "project"),
  });
  let written;
  try {
    written = appendJournal(resolved.data.root, {
      title,
      body,
      resume,
      against,
      via: viaParsed.via,
      noRedact: extra.noRedact,
      gitRoot: resolved.data.gitRoot,
      env,
      anchor: extra.anchor,
      refs: extra.refs,
      refHint: extra.refHint,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = /** @type {{ code?: string }} */ (err).code || "write";
    printResult(stdout, args, false, undefined, { code, message });
    return code === "usage" ? EXIT_USAGE : 1;
  }
  let share = null;
  if (shareDir) {
    const packed = pack(false);
    if (!packed.ok) {
      printResult(stdout, args, false, undefined, packed.error);
      return packed.error.code === "usage" ? EXIT_USAGE : 1;
    }
    share = packed.data;
  }
  refreshIndex(resolved.data, home, env);

  const collected = collectHeartbeat(args);
  const heartbeat = collected.ok ? collected.data : null;
  if (resolved.data.id) writeWatermark(home, resolved.data.id, env);

  const data = {
    path: written.path,
    ...(time ? { time } : {}),
    ...(review ? { review } : {}),
    heartbeat,
    ...(share ? { share } : {}),
    ...(written.redacted ? { redacted: written.redacted } : {}),
    ...(written.refHint ? { refHint: written.refHint } : {}),
    ...(timer_stop_failed ? { timer_stop_failed: true } : {}),
  };
  printResult(stdout, args, true, data, undefined, () => {
    const mark = kindLine("journal", `handoff ${written.path}`, args.env, args);
    return heartbeat ? `${mark}\n${formatHeartbeat(heartbeat, new Date(), args.env, args)}` : mark;
  });
  return 0;
}
