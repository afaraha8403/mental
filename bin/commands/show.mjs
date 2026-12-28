/**
 * `mental show <path>` — one OKF file relative to the bundle root.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { readBundleFile } from "../lib/okf.mjs";
import { listBacklinks } from "../lib/index.mjs";
import { printResult, kindLine, EXIT_USAGE } from "../lib/output.mjs";
import { getJev } from "../lib/jev.mjs";
import { suggestLinks } from "../lib/jev-assist.mjs";
import { injectionCheck } from "../lib/guards.mjs";
import { CMD } from "../lib/pkg.mjs";
import { trustFields, trustLabel, trustOf } from "../lib/trust.mjs";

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
  const backlinks = listBacklinks({
    root,
    path: file.data.path.split("#")[0],
    id: resolved.data.id,
    home,
    env: args.env ?? process.env,
  });
  const payload = {
    ...resolved.data,
    path: file.data.path,
    frontmatter: file.data.data,
    body: file.data.body,
    backlinks,
    ...trustFields({
      until: typeof file.data.data.until === "string" ? file.data.data.until : undefined,
      trust: trustOf(file.data.data, file.data.body),
    }),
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
      const sug = d.suggestedLinks
        ? `\n\nSuggested links (jev; \`${CMD} relink ${d.path} --apply\` writes them):\n${[...d.suggestedLinks.proposed, ...d.suggestedLinks.maybe]
            .map((s) => `  [${s.type}] ${s.relation && s.relation !== "related" ? `${s.relation}: ` : ""}${s.title} (${s.path}) ${Math.round(s.score * 100)}%`)
            .join("\n")}`
        : "";
      const warn = d.flags ? `\n\nwarning: ${d.flags.map((f) => f.message).join(" ")}` : "";
      return `${kindLine("read", head, args.env, args)}\n${d.path}\n\n${d.body.trim() || "(empty)"}${linked}${sug}${warn}`;
    });
    return 0;
  };
  const jev = getJev(home, args.env ?? process.env, { cwd: args.cwd, root });
  if (!jev || !jev.mayRead(root)) return finish(null);
  const rel0 = file.data.path.split("#")[0];
  return Promise.all([
    suggestLinks({ jev, root, path: rel0 }).catch(() => null),
    injectionCheck({ jev, text: `${file.data.data?.title ?? ""}\n${file.data.body}` }).catch(() => null),
  ]).then(([suggested, flag]) => finish(suggested, flag), () => finish(null));
}
