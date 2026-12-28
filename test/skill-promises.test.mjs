import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG, knownFlagNames } from "../bin/lib/catalog.mjs";
import { git, initRepo, mental, tempDir, tempHome } from "./helpers.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const SKILL = read("skill/mental/SKILL.md");
const TEXTS = [SKILL, read("rules/mental.mdc"), read("skill/mental/references/cli.md")].join("\n");

const home = tempHome("mental-promise-");
const repo = initRepo(home, { origin: "git@github.com:acme/lanternbox.git", name: "lanternbox" }).root;
writeFileSync(join(repo, "PLAN.md"), "# Plan\n");
writeFileSync(join(repo, "README.md"), "The dev server listens on port 4100.\n");
git(repo, ["add", "."], home);
git(repo, ["commit", "-m", "Start"], home);

/** @param {string[]} args @returns {any} */
function data(args) {
  const r = mental(home, repo, [...args, "--json"]);
  const body = JSON.parse(r.stdout);
  assert.ok(body.ok, `mental ${args.join(" ")}: ${r.stdout}`);
  return body.data;
}

const oldNote = data(["note", "--title", "The dev server uses port 4100", "--tag", "dev", "--body", "Set in the start script."]).path;
const newNote = data(["note", "--title", "The dev server uses port 5200", "--tag", "dev", "--body", `Moved. See [the plan](/${oldNote}).`]).path;
data(["supersede", oldNote, "--by", newNote]);
const freeze = data(["decide", "--title", "Freeze the public API", "--body", "Partners test it.", "--tag", "api", "--status", "decided", "--until", "2099-01-31"]).path;
const freezeFile = join(data(["where"]).root, freeze);
writeFileSync(freezeFile, readFileSync(freezeFile, "utf8").replace(/^stale_after: .*$/m, 'stale_after: "2026-02-01"'));
data(["attention", "--title", "Check the overlay on small screens", "--kind", "verify", "--tag", "overlay"]);
data(["attention", "--title", "Come back to dark mode", "--status", "later", "--kind", "thread", "--tag", "design"]);
data(["park", "--resume", "Open checkout.js and add the retry"]);

/** Values for the placeholders the skill uses in its command lines. */
const PLACEHOLDERS = [
  [/<files you expect to touch>/g, "README.md"],
  [/<file\|branch>/g, "README.md"],
  [/<path>/g, () => newNote],
  [/<task>/g, "Add a retry to checkout"],
  [/--(out|from) <dir>/g, (_, flag) => `--${flag} ${backupDir}`],
  [/<[^>]+>/g, "Something real"],
  [/…/g, "Something real"],
];
const backupDir = join(tempDir("mental-promise-backup-"), "pack");

/** @param {string} line @returns {string[]} */
const argv = (line) => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(1);

test("every command line in the skill runs and answers ok", () => {
  const lines = [...new Set([...SKILL.matchAll(/^mental .*--json$/gm)].map((m) => m[0]))];
  assert.ok(lines.length > 20, "the skill still has its command blocks");
  for (const line of lines) {
    if (/^mental team /.test(line)) continue; // Needs a team server: pro-team-commands.test.mjs.
    const ready = PLACEHOLDERS.reduce((text, [from, to]) => text.replace(from, /** @type {any} */ (to)), line);
    const r = mental(home, repo, argv(ready));
    assert.equal(JSON.parse(r.stdout).ok, true, `${line}\n${r.stdout}${r.stderr}`);
  }
});

test("every flag the skill and the rule name next to a command exists", () => {
  const spans = [...TEXTS.replace(/\s+/g, " ").matchAll(/`mental ([a-z-]+)([^`]*)`/g)];
  assert.ok(spans.length > 60);
  for (const [span, name, rest] of spans) {
    if (!CATALOG[name]) continue; // Unknown names fail in skill-catalog.test.mjs.
    const known = knownFlagNames(name);
    for (const [, flag] of rest.replace(/"[^"]*"/g, "").matchAll(/--([a-z][a-z-]*)/g)) {
      assert.ok(known.has(flag), `${span}: mental ${name} has no --${flag}`);
    }
  }
});

/** The fields the skill tells an agent to read, each with the call that must return it. */
const FIELDS = {
  where: [["where"], ["root", "id", "mode", "reason", "gitRoot"]],
  heartbeat: [
    ["heartbeat"],
    ["handoff.resume", "attentionCount", "openDecisionCount", "needsEyesCount", "laterCount", "guardrailCount", "hopsToday", "needYouCount", "agingCount", "directionCount", "stale", "expired.items.0.path"],
  ],
  "search with a partial match": [["search", "dev server kubernetes"], ["partial", "hits.0.path"]],
  // The hint is rate-limited in the cache, so this call gets a cache of its own.
  "search without a hit": [["search", "zzzunknownword"], ["jev"], { XDG_CACHE_HOME: tempDir("mental-promise-cache-") }],
  "list paging": [["list", "--limit", "1"], ["total", "truncated", "nextOffset"]],
  "list of all projects": [["list", "--all-projects"], ["items.0.project"]],
  "search in all projects": [["search", "server", "--all-projects"], ["hits.0.project"]],
  "a write with a near-duplicate": [["note", "--title", "The dev server uses the port 5200", "--tag", "dev", "--body", "Again."], ["similar.0.path"]],
  "show of a linked record": [["show", oldNote], ["backlinks.0"]],
  "relink plan": [["relink"], ["plan.items.0.approved", "plan.files"]],
  "correct": [["correct", newNote, "--was", "port 4100"], ["items.0.path"]],
  "confirm": [["confirm", freeze, "--by", "Sam"], ["trust"]],
  "show of a confirmed record": [["show", freeze], ["trust", "expired"]],
  "doctor": [["doctor"], ["checks.0.id", "next"]],
};

/** Fields that need a model or a team, with the test that proves each. */
const PROVEN_IN = {
  guard: ["guards.test.mjs", /data\.guard\.secret/],
  flags: ["guards.test.mjs", /data\.flags\[0\]/],
  suggestedLinks: ["jev.test.mjs", /data\.suggestedLinks/],
  "team.related": ["pro-m4-related.test.mjs", /team\.related\[0\]/],
  "team.overlap": ["pro-m4-audit.test.mjs", /team\.overlap/],
  "team.conflict": ["pro-m4-audit.test.mjs", /team\.conflict/],
  track: ["track.test.mjs", /data\.track\b/],
  "track.enabled": ["track.test.mjs", /track\.enabled/],
};

/** @param {any} value @param {string} path */
const at = (value, path) => path.split(".").reduce((v, key) => v?.[key], value);

for (const [name, [args, fields, env]] of Object.entries(FIELDS)) {
  test(`fields the skill promises: ${name}`, () => {
    const r = mental(home, repo, [...args, "--json"], env);
    const body = JSON.parse(r.stdout);
    for (const field of fields) assert.notEqual(at(body.data, field), undefined, `mental ${args.join(" ")} has no data.${field}: ${r.stdout.slice(0, 900)}`);
  });
}

test("every data field the skill and the rule name has a proof", () => {
  const proven = new Set(Object.values(FIELDS).flatMap(([, fields]) => fields));
  const named = [...new Set([...TEXTS.matchAll(/\bdata\.([a-zA-Z]+(?:\.[a-zA-Z]+)*)/g)].map((m) => m[1]))];
  assert.ok(named.length >= 10);
  for (const field of named) {
    if (PROVEN_IN[field]) {
      const [file, assertion] = PROVEN_IN[field];
      assert.match(readFileSync(join(ROOT, "test", file), "utf8"), assertion, `${file} no longer proves data.${field}`);
      continue;
    }
    assert.ok([...proven].some((p) => p === field || p.startsWith(`${field}.`)), `no test proves data.${field}; add it to FIELDS`);
  }
});
