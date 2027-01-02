/**
 * `mental show <path>` — one OKF file relative to the bundle root.
 */
import { statSync } from "node:fs";
import { resolveBundle } from "../lib/resolve.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { readBundleFile } from "../lib/okf.mjs";
import { listBacklinks } from "../lib/index.mjs";
import { printResult, kindLine, EXIT_USAGE } from "../lib/output.mjs";
import { getJev } from "../lib/jev.mjs";
import { suggestLinks } from "../lib/jev-assist.mjs";
import { injectionCheck } from "../lib/guards.mjs";
import { CMD } from "../lib/pkg.mjs";
import { extractClaimValues, trustFields, trustLabel, trustOf } from "../lib/trust.mjs";
import { checkRecordEvidenceLocal, detectUnlinkedSupersessions } from "../lib/evidence.mjs";
import { withBundleMeta } from "../lib/meta-cache.mjs";
import { isStale } from "../lib/supersede.mjs";

export function cmdShow(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const rel = (args.rest[0] || (typeof args.flags?.path === "string" ? args.flags.path : "")).trim();
  if (!rel) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "mental show requires a path relative to the bundle root",
    });
    return EXIT_USAGE;
  }
  const resolved = resolveBundle({
    cwd: args.cwd ?? process.cwd(),
    home: args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null,
    env: args.env ?? process.env,
    dir: args.dir ?? null,
    write: false,
  });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  const root = catalogRoot(resolved.data);
  if (!root) {
    printResult(stdout, args, false, undefined, {
      code: "not-found",
      message: "no Mental bundle yet (home mode without a UUID)",
    });
    return 1;
  }
  const file = readBundleFile(root, rel);
  if (!file.ok) {
    printResult(stdout, args, false, undefined, file.error);
    return 1;
  }
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = args.env ?? process.env;
  const rel0 = file.data.path.split("#")[0];
  const backlinks = listBacklinks({
    root,
    path: rel0,
    id: resolved.data.id,
    home,
    env,
  });
  let mtime;
  try {
    mtime = statSync(file.data.abs).mtimeMs;
  } catch {
    mtime = undefined;
  }
  const isMarkable = /^(notes|decisions)\//.test(rel0);
  const recordStatus = String(file.data.data.status || "");
  const possibleSupersession =
    isMarkable && !isStale(recordStatus)
      ? withBundleMeta({ home, env }, () => detectUnlinkedSupersessions(root).byOld.get(rel0) ?? null)
      : null;
  const dependsOn = Array.isArray(file.data.data.depends_on)
    ? file.data.data.depends_on.map(String)
    : file.data.data.depends_on
      ? [String(file.data.data.depends_on)]
      : [];
  const refs = Array.isArray(file.data.data.refs) ? file.data.data.refs.map(String) : [];
  const claimValues = extractClaimValues(String(file.data.data.title || ""), file.data.body);
  const bodyFiles = claimValues
    ? [...new Set([...file.data.body.matchAll(/\b([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]{1,8})\b/g)].map((m) => m[1]).filter((p) => !/^(?:decisions|notes|attention|journal)\//.test(p)))].slice(0, 6)
    : [];
  const evidenceWarnings =
    resolved.data.gitRoot && !isStale(recordStatus) && recordStatus !== "resolved"
      ? checkRecordEvidenceLocal(
          {
            dependsOn,
            refs,
            head: file.data.data.head ? String(file.data.data.head) : "",
            verified: file.data.data.verified,
            claimValues,
            bodyFiles,
          },
          { gitRoot: resolved.data.gitRoot, env },
        )
      : [];
  const payload = {
    ...resolved.data,
    path: file.data.path,
    frontmatter: file.data.data,
    body: file.data.body,
    backlinks,
    ...trustFields({
      staleAfter: file.data.data.stale_after,
      trust: trustOf(file.data.data, file.data.body),
      timestamp: file.data.data.timestamp,
      mtime,
      verified: file.data.data.verified,
      type: file.data.data.type,
      path: rel0,
    }),
    ...(possibleSupersession ? { possibleSupersession } : {}),
    ...(evidenceWarnings.length ? { evidenceWarnings } : {}),
  };
  const finish = (suggested, flag = null) => {
    if (suggested && (suggested.proposed.length || suggested.maybe.length)) {
      payload.suggestedLinks = { proposed: suggested.proposed, maybe: suggested.maybe, via: "jev" };
    }
    if (flag) payload.flags = [flag];
    printResult(stdout, args, true, payload, undefined, (d) => {
      const title = typeof d.frontmatter.title === "string" ? d.frontmatter.title : d.path;
      const type = typeof d.frontmatter.type === "string" ? d.frontmatter.type : "";
      const head = `${type ? `${title}  [${type}]` : title}${trustLabel(d)}`;
      const linked =
        d.backlinks.length === 0
          ? ""
          : `\n\nLinked from:\n${d.backlinks.map((b) => `  [${b.type}] ${b.title} (${b.path})`).join("\n")}`;
      const ev = d.evidenceWarnings?.length
        ? `\n\nEvidence warnings:\n${d.evidenceWarnings.map((w) => `  - [${w.kind}] ${w.message}`).join("\n")}`
        : "";
      const supNote = d.possibleSupersession
        ? `\n\nPossibly superseded by ${d.possibleSupersession.by} (${d.possibleSupersession.title}). Confirm with \`${CMD} supersede ${d.path} --by ${d.possibleSupersession.by}\`.`
        : "";
      const sug = d.suggestedLinks
        ? `\n\nSuggested links (jev; \`${CMD} relink ${d.path} --apply\` writes them):\n${[...d.suggestedLinks.proposed, ...d.suggestedLinks.maybe]
            .map((s) => `  [${s.type}] ${s.relation && s.relation !== "related" ? `${s.relation}: ` : ""}${s.title} (${s.path}) ${Math.round(s.score * 100)}%`)
            .join("\n")}`
        : "";
      const warn = d.flags ? `\n\nwarning: ${d.flags.map((f) => f.message).join(" ")}` : "";
      return `${kindLine("read", head, args.env, args)}\n${d.path}\n\n${d.body.trim() || "(empty)"}${ev}${supNote}${linked}${sug}${warn}`;
    });
    return 0;
  };
  const jev = getJev(home, env, { cwd: args.cwd, root });
  if (!jev || !jev.mayRead(root)) return finish(null);
  return Promise.all([
    suggestLinks({ jev, root, path: rel0 }).catch(() => null),
    injectionCheck({ jev, text: `${file.data.data?.title ?? ""}\n${file.data.body}` }).catch(() => null),
  ]).then(([suggested, flag]) => finish(suggested, flag), () => finish(null));
}
