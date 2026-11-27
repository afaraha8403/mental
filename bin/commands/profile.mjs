/**
 * `mental profile list|use <name>|rename <a> <b>` — manage Mental Pro identity profiles on this machine.
 * Local only: no network, and no token is ever printed.
 */
import { countBindingProProfiles, renameBindingProProfile } from "../lib/bindings.mjs";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { listProProfiles, renameProProfile, setDefaultProProfile, validProfileName } from "../lib/pro.mjs";

/** @param {any} d */
function formatList(d) {
  if (d.profiles.length === 0) return "No Mental Pro profiles. Run `mental login`.";
  return d.profiles
    .map((p) => `${p.default ? "*" : " "} ${p.name}  ${p.server}${p.email ? `  ${p.email}` : ""}${p.accountId ? `  ${p.accountId}` : ""}  (${p.pinned} project${p.pinned === 1 ? "" : "s"} pinned)`)
    .join("\n");
}

/**
 * @param {any} args
 * @param {{ stdout?: NodeJS.WritableStream }} [io]
 * @returns {number}
 */
export function cmdProfile(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const [sub = "list", a, b] = args.rest ?? [];
  const usage = (message) => {
    printResult(stdout, args, false, undefined, { code: "usage", message, hint: "mental profile list | profile use <name> | profile rename <old> <new>" });
    return EXIT_USAGE;
  };
  if (!home) {
    printResult(stdout, args, false, undefined, { code: "no-home", message: "HOME is unset." });
    return 1;
  }
  if (sub === "list") {
    if (a !== undefined) return usage("profile list takes no argument");
    const pins = countBindingProProfiles(home);
    const profiles = listProProfiles(home).map((p) => ({ ...p, pinned: pins.get(p.name) ?? 0 }));
    printResult(stdout, args, true, { profiles }, undefined, formatList);
    return 0;
  }
  if (sub === "use") {
    if (!validProfileName(a) || b !== undefined) return usage("profile use needs one profile name");
    if (!setDefaultProProfile(home, a)) {
      printResult(stdout, args, false, undefined, { code: "profile_missing", message: `No Mental Pro profile named ${a}.`, hint: "mental profile list" });
      return 1;
    }
    printResult(stdout, args, true, { default: a }, undefined, (d) => `default profile is now ${d.default}. Projects already pinned to another profile keep it.`);
    return 0;
  }
  if (sub === "rename") {
    if (!validProfileName(a) || !validProfileName(b)) return usage("profile rename needs two valid names: <old> <new>");
    const names = listProProfiles(home).map((p) => p.name);
    if (!names.includes(a)) {
      printResult(stdout, args, false, undefined, { code: "profile_missing", message: `No Mental Pro profile named ${a}.`, hint: "mental profile list" });
      return 1;
    }
    if (names.includes(b)) {
      printResult(stdout, args, false, undefined, { code: "profile_exists", message: `A profile named ${b} already exists.`, hint: "Pick another name, or `mental logout --profile " + b + "` first." });
      return 1;
    }
    renameProProfile(home, a, b);
    const pins = renameBindingProProfile(home, a, b);
    printResult(stdout, args, true, { renamed: { from: a, to: b }, pinsUpdated: pins }, undefined, (d) => `renamed ${d.renamed.from} to ${d.renamed.to}; ${d.pinsUpdated} pinned project(s) updated.`);
    return 0;
  }
  return usage(`Unknown profile subcommand: ${sub}`);
}
