import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mental, tempHome } from "./helpers.mjs";
import { setupStampFile } from "../bin/lib/auto-setup.mjs";
import { defaultExcludesFile, MENTAL_IGNORE_LINE } from "../bin/lib/ignore.mjs";
import { VERSION } from "../bin/lib/pkg.mjs";

const ON = { MENTAL_AUTO_SETUP: "" };
const stamp = (home) => JSON.parse(readFileSync(setupStampFile(home, { XDG_CACHE_HOME: join(home, ".cache") }), "utf8"));
const skill = (home) => join(home, ".claude", "skills", "mental", "SKILL.md");

test("first command after npm install sets up the skill, ~/.mental and the git exclude once", () => {
  const home = tempHome();
  const r = mental(home, home, ["where", "--json"], ON);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, true, "stdout stays a clean JSON envelope");
  assert.ok(existsSync(skill(home)), "skill copied");
  assert.ok(existsSync(join(home, ".mental")), "personal skeleton created");
  const excludes = readFileSync(defaultExcludesFile(home, { XDG_CONFIG_HOME: join(home, ".config") }), "utf8");
  assert.ok(excludes.split("\n").includes(MENTAL_IGNORE_LINE));
  assert.equal(stamp(home).version, VERSION);

  const before = statSync(setupStampFile(home, { XDG_CACHE_HOME: join(home, ".cache") })).mtimeMs;
  mental(home, home, ["where", "--json"], ON);
  assert.equal(statSync(setupStampFile(home, { XDG_CACHE_HOME: join(home, ".cache") })).mtimeMs, before, "second run is a no-op");
});

test("an older stamp refreshes the skill on the next command", () => {
  const home = tempHome();
  mental(home, home, ["where", "--json"], ON);
  const file = setupStampFile(home, { XDG_CACHE_HOME: join(home, ".cache") });
  writeFileSync(file, JSON.stringify({ version: "0.0.1" }));
  rmSync(join(home, ".claude", "skills", "mental"), { recursive: true, force: true });
  mental(home, home, ["status", "--json"], ON);
  assert.ok(existsSync(skill(home)));
  assert.equal(stamp(home).version, VERSION);
});

test("uninstall stops first-run setup until install runs again", () => {
  const home = tempHome();
  mental(home, home, ["where", "--json"], ON);
  assert.equal(mental(home, home, ["uninstall", "--json"], ON).status, 0);
  assert.equal(stamp(home).off, true);
  mental(home, home, ["where", "--json"], ON);
  assert.ok(!existsSync(skill(home)), "uninstalled skill stays removed");

  assert.equal(mental(home, home, ["install", "--json"], ON).status, 0);
  assert.equal(stamp(home).version, VERSION);
  assert.equal(stamp(home).off, undefined);
  assert.ok(existsSync(skill(home)));
});

test("MENTAL_AUTO_SETUP=off, --version and skipped commands write nothing", () => {
  const home = tempHome();
  mental(home, home, ["where", "--json"], { MENTAL_AUTO_SETUP: "off" });
  mental(home, home, ["--version"], ON);
  mental(home, home, ["completion", "bash"], ON);
  assert.ok(!existsSync(skill(home)));
  assert.ok(!existsSync(join(home, ".cache", "mental", "setup.json")));
});

test("install adds the git exclude that doctor --fix used to add", () => {
  const home = tempHome();
  const r = mental(home, home, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).data.ignore.ok, true);
  const excludes = readFileSync(defaultExcludesFile(home, { XDG_CONFIG_HOME: join(home, ".config") }), "utf8");
  assert.ok(excludes.split("\n").includes(MENTAL_IGNORE_LINE));
});

test("install and doctor show the decision-model box to people, never in JSON", () => {
  const home = tempHome();
  const human = mental(home, home, ["install"]);
  assert.match(human.stdout, /Turn on the decision model/);
  assert.match(human.stdout, /--provider cloudflare/);
  assert.match(mental(home, home, ["doctor", "--offline"]).stdout, /Turn on the decision model/);
  for (const args of [["install", "--json"], ["doctor", "--json", "--offline"], ["heartbeat", "--json"]]) {
    assert.doesNotMatch(mental(home, home, args).stdout, /Turn on the decision model/, args.join(" "));
  }
});

test("the decision-model box hides when a key is set or the model is turned off", () => {
  const off = tempHome();
  mental(off, off, ["option", "decide", "off"]);
  assert.doesNotMatch(mental(off, off, ["install"]).stdout, /Turn on the decision model/);

  const keyed = tempHome();
  mental(keyed, keyed, ["option", "decide", "key", "test-key-not-real", "--provider", "cloudflare"]);
  assert.doesNotMatch(mental(keyed, keyed, ["doctor", "--offline"]).stdout, /Turn on the decision model/);
});

test("doctor does not warn about a host that reads the skill from one of its paths", () => {
  const home = tempHome();
  mkdirSync(join(home, ".codex"), { recursive: true });
  assert.equal(mental(home, home, ["install", "--json"]).status, 0);
  const report = JSON.parse(mental(home, home, ["doctor", "--json", "--offline"]).stdout);
  const hosts = report.data.checks.find((c) => c.id === "hosts");
  assert.equal(hosts.ok, true, hosts.message);
  const codex = report.data.hosts.find((h) => h.id === "codex");
  assert.ok(codex.paths.some((p) => p.state === "missing"), "codex still has an unused path");
});
