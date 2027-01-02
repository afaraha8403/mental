/**
 * `mental failures [clear] [--all]` — shell commands that keep failing the same way in this project.
 */
import { isFeatureOn } from "../lib/config.mjs";
import { clearFailures, listFailures } from "../lib/failures.mjs";
import { catalogRoot } from "../lib/heartbeat.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { CMD } from "../lib/pkg.mjs";
import { resolveBundle } from "../lib/resolve.mjs";

export function cmdFailures(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const env = args.env ?? process.env;
  const home = args.home ?? env.HOME ?? env.USERPROFILE ?? null;
  const fail = (error, code = 1) => {
    printResult(stdout, args, false, undefined, error);
    return code;
  };
  const action = args.rest[0] ? String(args.rest[0]) : "";
  if (action && action !== "clear") return fail({ code: "usage", message: `${CMD} failures [clear] [--all]` }, EXIT_USAGE);
  if (!home) return fail({ code: "no-home", message: "HOME is unset; the failures are kept in the cache folder of your home." });
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) return fail(resolved.error);
  const root = catalogRoot(resolved.data);
  if (!root) return fail({ code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" });
  const where = { ...resolved.data, root };
  if (action === "clear") {
    clearFailures(where, home, env);
    printResult(stdout, args, true, { ...resolved.data, cleared: true }, undefined, () => "forgot the failures of this project");
    return 0;
  }
  const enabled = isFeatureOn(home, "failures", null);
  const items = listFailures({ where, home, env, all: args.flags?.all === true }).map(({ key, sessions, ...f }) => ({ ...f, sessions: sessions.length }));
  printResult(stdout, args, true, { ...resolved.data, enabled, hooks: isFeatureOn(home, "hooks", null), items }, undefined, (d) => {
    const lines = d.items.map((f) => `${f.count}x in ${f.sessions} session(s), last ${f.last.slice(0, 10)}  ${f.program}: ${f.message}`);
    if (!d.items.length) lines.push(d.enabled ? "no command failed the same way in two sessions" : "failure memory is off");
    if (!d.enabled) lines.push(`Turn it on: ${CMD} option failures on`);
    else if (!d.hooks) lines.push(`Nothing is recorded until hooks are on: ${CMD} hooks on`);
    return lines.join("\n");
  });
  return 0;
}
