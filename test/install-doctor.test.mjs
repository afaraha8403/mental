import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { gitEnv, initRepo, linkDir, mental, tempHome } from "./helpers.mjs";
import { EXIT_IO } from "../bin/lib/output.mjs";
import { ensureMentalExcluded, MENTAL_IGNORE_LINE } from "../bin/lib/ignore.mjs";
import { defaultExcludesFile } from "../bin/lib/ignore.mjs";
import { skillSourceDir } from "../bin/lib/install-skills.mjs";

const BALAKIT_MENTAL_RULE = `---
description: Project continuity — derive current state before substantive work.
alwaysApply: true
---

# The \`.mental/\` Project Continuity Layer

Read the Mental data policy from \`.balakit/installed.json\` (\`mentalDataPolicy\`).
When ignore fails, tell the user to run \`npx balakit doctor\`.
`;

test("mental install --json copies skill + rule and creates ~/.mental skeleton", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(existsSync(join(home, ".claude", "skills", "mental", "SKILL.md")), true);
  assert.equal(existsSync(join(home, ".cursor", "skills", "mental", "SKILL.md")), true);
  assert.equal(existsSync(join(home, ".agents", "skills", "mental", "SKILL.md")), true);
  assert.equal(existsSync(join(home, ".config", "opencode", "skills", "mental", "SKILL.md")), true);
  assert.equal(existsSync(join(home, ".gemini", "config", "skills", "mental", "SKILL.md")), true);
  assert.equal(existsSync(join(home, ".cursor", "rules", "mental.mdc")), true);
  assert.equal(existsSync(join(home, ".claude", "rules", "mental.md")), true);
  assert.equal(existsSync(join(home, ".agents", "rules", "mental.md")), true);
  assert.equal(existsSync(join(home, ".mental", "index.md")), true);
  assert.match(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), /BEGIN mental/);
  assert.match(readFileSync(join(home, ".codex", "AGENTS.md"), "utf8"), /BEGIN mental/);
  assert.match(readFileSync(join(home, ".agents", "AGENTS.md"), "utf8"), /BEGIN mental/);
  const claudeRule = readFileSync(join(home, ".claude", "rules", "mental.md"), "utf8");
  assert.doesNotMatch(claudeRule, /^---/);
  assert.match(claudeRule, /Continuity is Mental CLI/);
  assert.equal(existsSync(join(home, ".config", "opencode", "AGENTS.md")), false);
  assert.doesNotMatch(readFileSync(join(home, ".claude", "skills", "mental", "SKILL.md"), "utf8"), /balakit/i);
  assert.equal(body.data.cli, undefined, "npm, not mental install, owns the CLI executable");
  assert.equal(existsSync(join(home, ".local", "bin", "mental")), false);
});

test("install never overwrites an unknown PATH command", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const prefixBin = join(home, ".local", "bin");
  mkdirSync(prefixBin, { recursive: true });
  writeFileSync(join(prefixBin, "mental"), "#!/bin/sh\necho leftover\n");
  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(readFileSync(join(prefixBin, "mental"), "utf8"), "#!/bin/sh\necho leftover\n");
});

test("mental install follows a symlink skill dir (claude → agents)", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const agents = join(home, ".agents", "skills", "mental");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "SKILL.md"), "# old leftover skill\n");
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  linkDir(agents, join(home, ".claude", "skills", "mental"));

  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  const skill = readFileSync(join(agents, "SKILL.md"), "utf8");
  assert.match(skill, /Mental CLI — project continuity/);
  assert.doesNotMatch(skill, /balakit/i);
  assert.equal(readFileSync(join(home, ".claude", "skills", "mental", "SKILL.md"), "utf8"), skill);
});

test("doctor --fix-ignore appends .mental/ to isolated global excludes", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  mkdirSync(join(root, ".mental"), { recursive: true });
  const env = gitEnv(home);
  const r = mental(home, root, ["doctor", "--fix-ignore", "--json"]);
  assert.ok(r.status === 0 || r.status === 3, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, r.status !== 3);
  const file = defaultExcludesFile(home, env);
  const cur = readFileSync(file, "utf8");
  assert.match(cur, /^\.mental\/$/m);
  assert.match(cur, /^\.mental-id$/m);

  const ci = spawnSync("git", ["-C", root, "check-ignore", "-q", "--", ".mental/probe"], {
    encoding: "utf8",
    env,
  });
  assert.equal(ci.status, 0, "git check-ignore should succeed after --fix-ignore");
});

test("ensureMentalExcluded is idempotent", () => {
  const home = tempHome();
  const env = gitEnv(home);
  const first = ensureMentalExcluded({ home, env });
  assert.equal(first.ok, true);
  const before = readFileSync(first.file, "utf8");
  const second = ensureMentalExcluded({ home, env });
  assert.equal(second.appended, false);
  assert.equal(readFileSync(second.file, "utf8"), before);
  const n = before.split(/\r?\n/).filter((l) => l.trim() === MENTAL_IGNORE_LINE).length;
  assert.equal(n, 1);
});

test("install removes leftover Balakit Mental skill/rule; doctor warns first", () => {
  const home = tempHome();
  const { root } = initRepo(home);

  const gemini = join(home, ".gemini", "skills", "mental");
  mkdirSync(gemini, { recursive: true });
  writeFileSync(join(gemini, "SKILL.md"), BALAKIT_MENTAL_RULE);

  mkdirSync(join(home, ".cursor", "rules"), { recursive: true });
  writeFileSync(join(home, ".cursor", "rules", "mental.mdc"), BALAKIT_MENTAL_RULE);

  mkdirSync(join(root, ".cursor", "skills", "mental"), { recursive: true });
  writeFileSync(join(root, ".cursor", "skills", "mental", "SKILL.md"), BALAKIT_MENTAL_RULE);

  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "CLAUDE.md"),
    `<!-- BEGIN balakit (managed — edits inside are overwritten on reinstall) -->
${BALAKIT_MENTAL_RULE}
<!-- END balakit -->
`,
  );

  const pre = mental(home, root, ["doctor", "--json"]);
  assert.ok(pre.status === 0 || pre.status === 3, pre.stderr || pre.stdout);
  const preBody = JSON.parse(pre.stdout);
  const warn = preBody.data.checks.find((c) => c.id === "legacy-balakit");
  assert.ok(warn, "doctor should flag leftover Balakit Mental wiring");
  assert.equal(warn.level, "warn");

  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.ok(body.data.legacyRemoved.length >= 3, JSON.stringify(body.data.legacyRemoved));
  assert.equal(existsSync(gemini), false);
  assert.equal(existsSync(join(root, ".cursor", "skills", "mental")), false);
  assert.doesNotMatch(readFileSync(join(home, ".cursor", "rules", "mental.mdc"), "utf8"), /npx balakit doctor/);
  assert.match(readFileSync(join(home, ".cursor", "rules", "mental.mdc"), "utf8"), /Mental skill/);
  assert.doesNotMatch(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), /BEGIN balakit/);
  assert.match(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), /BEGIN mental/);

  const post = mental(home, root, ["doctor", "--json"]);
  const postBody = JSON.parse(post.stdout);
  assert.equal(postBody.data.checks.some((c) => c.id === "legacy-balakit"), false);
});

test("install copies the full procedure skill, not the plugin bootstrap", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.equal(JSON.parse(r.stdout).ok, true);

  const cursor = readFileSync(join(home, ".cursor", "skills", "mental", "SKILL.md"), "utf8");
  const claude = readFileSync(join(home, ".claude", "skills", "mental", "SKILL.md"), "utf8");
  for (const skill of [cursor, claude]) {
    assert.match(skill, /^name:\s*mental\s*$/m);
    assert.doesNotMatch(skill, /^name:\s*mental-setup\s*$/m);
    assert.match(skill, /Mental CLI — project continuity/);
    assert.doesNotMatch(skill, /Mental setup — install the CLI/);
  }
  assert.equal(existsSync(join(home, ".cursor", "skills", "mental", "references", "cli.md")), true);
});

test("install does not write the plugin bootstrap into user skill dirs", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.equal(JSON.parse(r.stdout).ok, true);
  assert.equal(existsSync(join(home, ".cursor", "skills", "mental-setup")), false);
  assert.equal(existsSync(join(home, ".claude", "skills", "mental-setup")), false);
});

test("skillSourceDir is skill/mental, not the plugin skills/ tree", () => {
  const src = skillSourceDir();
  assert.ok(src.endsWith(join("skill", "mental")), src);
  assert.ok(!src.endsWith(join("skills", "mental")), src);
  assert.equal(existsSync(join(src, "SKILL.md")), true);
});

test("install --project vendors the procedure skill into the repo", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const r = mental(home, root, ["install", "--json", "--project"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  const vendored = join(root, ".github", "skills", "mental");
  assert.equal(existsSync(join(vendored, "SKILL.md")), true);
  const skill = readFileSync(join(vendored, "SKILL.md"), "utf8");
  assert.match(skill, /Mental CLI — project continuity/);
  assert.doesNotMatch(skill, /Mental setup — install the CLI/);
  assert.equal(existsSync(join(vendored, "references", "cli.md")), true);
  assert.equal(existsSync(join(root, ".github", "skills", "mental-setup")), false);
  const projectRule = join(root, ".cursor", "rules", "mental.mdc");
  assert.equal(existsSync(projectRule), true);
  assert.match(readFileSync(projectRule, "utf8"), /alwaysApply:\s*true/);
});

test("install merges OpenCode AGENTS.md when it already exists", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(join(home, ".config", "opencode", "AGENTS.md"), "# mine\n");
  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const text = readFileSync(join(home, ".config", "opencode", "AGENTS.md"), "utf8");
  assert.match(text, /# mine/);
  assert.match(text, /BEGIN mental/);
});

test("uninstall unlinks empty managed docs and project Cursor rule", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "# keep me\n");
  assert.equal(mental(home, root, ["install", "--json", "--project"]).status, 0);
  const gone = mental(home, root, ["uninstall", "--json", "--project"]);
  assert.equal(gone.status, 0, gone.stderr || gone.stdout);
  assert.equal(existsSync(join(home, ".claude", "rules", "mental.md")), false);
  assert.equal(existsSync(join(home, ".codex", "AGENTS.md")), false);
  assert.equal(existsSync(join(home, ".agents", "rules", "mental.md")), false);
  assert.equal(existsSync(join(root, ".cursor", "rules", "mental.mdc")), false);
  const claude = readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8");
  assert.match(claude, /# keep me/);
  assert.doesNotMatch(claude, /BEGIN mental/);
});

test("doctor fails when Claude rules file is missing after install", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  rmSync(join(home, ".claude", "rules", "mental.md"), { force: true });
  const post = mental(home, root, ["doctor", "--json"]);
  assert.equal(post.status, 3);
  const body = JSON.parse(post.stdout);
  const hit = body.data.checks.find((c) => c.id === "rule-claude-rules");
  assert.ok(hit);
  assert.equal(hit.ok, false);
  assert.equal(hit.level, "error");
  const cursor = body.data.checks.find((c) => c.id === "rule-cursor-global");
  assert.ok(cursor);
  assert.equal(cursor.ok, true);
  assert.equal(cursor.level, "error");
});

test("doctor fails when Cursor home rule is missing after install", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  rmSync(join(home, ".cursor", "rules", "mental.mdc"), { force: true });
  const post = mental(home, root, ["doctor"]);
  assert.equal(post.status, 3);
  assert.match(post.stdout, /^next: mental doctor --fix$/m);
  const json = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  const hit = json.data.checks.find((c) => c.id === "rule-cursor-global");
  assert.ok(hit);
  assert.equal(hit.ok, false);
  assert.equal(hit.level, "error");
  assert.equal(json.data.next.command, "mental doctor --fix");
  assert.equal(json.data.next.action, "fix");
});

test("doctor TTY uses warn glyph for project Cursor rule and stays clean", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install"]).status, 0);
  const tty = mental(home, root, ["doctor"]);
  assert.equal(tty.status, 0, tty.stderr || tty.stdout);
  assert.match(tty.stdout, /✓ rule-cursor-global: Cursor ~\/\.cursor\/rules\/mental\.mdc present/);
  assert.match(tty.stdout, /⚠ rule-cursor-project: no project \.cursor\/rules\/mental\.mdc/);
  assert.doesNotMatch(tty.stdout, /✖ rule-cursor-/);
  assert.match(tty.stdout, /doctor clean/);
  assert.match(tty.stdout, /^next: mental install --project \(optional Cloud\/CLI\)$/m);
  assert.doesNotMatch(tty.stdout.split("\n").find((l) => l.startsWith("next:")) || "", /&&/);

  const ascii = mental(home, root, ["doctor"], { MENTAL_ASCII: "1" });
  assert.equal(ascii.status, 0, ascii.stderr || ascii.stdout);
  assert.match(ascii.stdout, /OK rule-cursor-global:/);
  assert.match(ascii.stdout, /! rule-cursor-project:/);
  assert.doesNotMatch(ascii.stdout, /^X rule-cursor-/m);
  assert.match(ascii.stdout, /^next: mental install --project \(optional Cloud\/CLI\)$/m);
});

test("doctor --fix recopies home rules and does not vendor --project", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  rmSync(join(home, ".claude", "rules", "mental.md"), { force: true });
  assert.equal(mental(home, root, ["doctor", "--json"]).status, 3);
  const fixed = mental(home, root, ["doctor", "--fix", "--json"]);
  assert.equal(fixed.status, 0, fixed.stderr || fixed.stdout);
  const body = JSON.parse(fixed.stdout);
  assert.equal(body.ok, true);
  assert.ok(body.data.fix.applied.includes("install"));
  assert.ok(body.data.fix.applied.includes("ignore"));
  assert.equal(body.data.fix.project, false);
  assert.equal(body.data.next?.command, "mental install --project");
  assert.equal(existsSync(join(home, ".claude", "rules", "mental.md")), true);
  assert.equal(existsSync(join(root, ".cursor", "rules", "mental.mdc")), false);
  const hooks = body.data.optionals.find((o) => o.id === "hooks");
  assert.equal(hooks?.enabled, false);
});

test("doctor --fix on a bare home installs skills", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const r = mental(home, root, ["doctor", "--fix", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(existsSync(join(home, ".claude", "rules", "mental.md")), true);
  assert.equal(existsSync(join(home, ".cursor", "rules", "mental.mdc")), true);
  assert.equal(existsSync(join(root, ".cursor", "rules", "mental.mdc")), false);
});

test("install --json envelopes a thrown IO error as JSON", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  writeFileSync(join(home, ".claude"), "not-a-dir\n");
  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, EXIT_IO, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, false);
  assert.ok(body.error);
  assert.ok(body.data?.failed?.length >= 1);
  assert.ok(body.data.failed.some((f) => f.code === "enotdir" || f.code === "eexist"));
});

test("handoff --json envelopes a thrown journal write", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  parseOkInstall(home, root);
  const slice = JSON.parse(mental(home, root, ["where", "--json"]).stdout).data.root;
  rmSync(join(slice, "journal"), { recursive: true, force: true });
  writeFileSync(join(slice, "journal"), "blocked\n");
  const r = mental(home, root, ["handoff", "--json", "--title", "x", "--resume", "y"]);
  assert.notEqual(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, false);
  assert.ok(body.error?.code);
  assert.match(body.error.code, /enotdir|eexist|eisdir/);
});

test("install skips recopies when skill version matches unless --force", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  const dest = join(home, ".claude", "skills", "mental", "SKILL.md");
  const first = statSync(dest).mtimeMs;
  utimesSync(dest, first / 1000 - 20, first / 1000 - 20);
  const aged = statSync(dest).mtimeMs;
  const skip = JSON.parse(mental(home, root, ["install", "--json"]).stdout);
  assert.equal(skip.ok, true);
  assert.ok(skip.data.skipped?.length >= 1);
  assert.equal(statSync(dest).mtimeMs, aged);
  const forced = JSON.parse(mental(home, root, ["install", "--force", "--json"]).stdout);
  assert.equal(forced.ok, true);
  assert.ok(statSync(dest).mtimeMs > aged);
});

test("install --project is project-only and survives a blocked home", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  writeFileSync(join(home, ".claude"), "not-a-dir\n");
  const r = mental(home, root, ["install", "--project", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(existsSync(join(root, ".github", "skills", "mental", "SKILL.md")), true);
  assert.equal(existsSync(join(root, ".cursor", "rules", "mental.mdc")), true);
  assert.equal(existsSync(join(home, ".claude", "skills", "mental")), false);
});

test("uninstall --project does not strip home dests", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  assert.equal(mental(home, root, ["install", "--project", "--json"]).status, 0);
  assert.equal(existsSync(join(home, ".claude", "rules", "mental.md")), true);
  assert.equal(mental(home, root, ["uninstall", "--json", "--project"]).status, 0);
  assert.equal(existsSync(join(home, ".claude", "rules", "mental.md")), true);
  assert.equal(existsSync(join(root, ".cursor", "rules", "mental.mdc")), false);
});

function parseOkInstall(home, root) {
  const seed = mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]);
  assert.equal(seed.status, 0, seed.stderr || seed.stdout);
}


test("install writes each host's --via token; shared copies get a placeholder", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(join(home, ".config", "opencode", "AGENTS.md"), "# mine\n");
  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const read = (...p) => readFileSync(join(home, ...p), "utf8");
  const expect = [
    [[".claude", "CLAUDE.md"], "claude-code"],
    [[".claude", "rules", "mental.md"], "claude-code"],
    [[".claude", "skills", "mental", "SKILL.md"], "claude-code"],
    [[".codex", "AGENTS.md"], "codex"],
    [[".cursor", "rules", "mental.mdc"], "cursor"],
    [[".cursor", "skills", "mental", "SKILL.md"], "cursor"],
    [[".config", "opencode", "AGENTS.md"], "opencode"],
    [[".config", "opencode", "skills", "mental", "SKILL.md"], "opencode"],
    [[".gemini", "config", "skills", "mental", "SKILL.md"], "antigravity"],
    [[".agents", "AGENTS.md"], "<host>"],
    [[".agents", "rules", "mental.md"], "<host>"],
    [[".agents", "skills", "mental", "SKILL.md"], "<host>"],
  ];
  for (const [path, token] of expect) {
    const text = read(...path);
    assert.ok(text.includes(`--via ${token}`), `${path.join("/")} should say --via ${token}`);
    const others = text.match(/--via (?!<host>)[a-z][a-z-]*(?=[`\s])/g) ?? [];
    for (const hit of others) {
      if (token === "<host>") assert.fail(`${path.join("/")} has a host-specific ${hit}`);
      else assert.equal(hit, `--via ${token}`, `${path.join("/")} has ${hit}`);
    }
  }
  assert.match(read(".config", "opencode", "AGENTS.md"), /^# mine\n/);

  const again = JSON.parse(mental(home, root, ["install", "--json"]).stdout);
  assert.deepEqual(again.data.written, [], "second install rewrites nothing");
});

test("install rewrites a same-version skill copy that still says --via cursor", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  const file = join(home, ".claude", "skills", "mental", "SKILL.md");
  writeFileSync(file, readFileSync(join(skillSourceDir(), "SKILL.md"), "utf8"));
  const r = JSON.parse(mental(home, root, ["install", "--json"]).stdout);
  assert.ok(r.data.written.some((p) => p.includes(join(".claude", "skills", "mental"))));
  assert.doesNotMatch(readFileSync(file, "utf8"), /--via cursor/);
});

test("install skips the home Cursor rule when the Cursor plugin ships it", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  const homeRule = join(home, ".cursor", "rules", "mental.mdc");
  assert.equal(existsSync(homeRule), true);
  const plugin = join(home, ".cursor", "plugins", "cache", "cursor-public", "mental", "abc123", "rules");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(plugin, "mental.mdc"), readFileSync(homeRule, "utf8"));

  const warn = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  const dup = warn.data.checks.find((c) => c.id === "rule-cursor-global");
  assert.equal(dup.ok, false);
  assert.equal(dup.level, "warn");
  assert.match(dup.message, /twice/);

  const r = JSON.parse(mental(home, root, ["install", "--json"]).stdout);
  assert.equal(existsSync(homeRule), false);
  assert.deepEqual(r.data.removed, [homeRule]);
  const ok = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  const row = ok.data.checks.find((c) => c.id === "rule-cursor-global");
  assert.equal(row.ok, true, row.message);
  assert.match(row.message, /plugin/);
});

test("install leaves OpenCode AGENTS.md absent; doctor names the CLAUDE.md fallback", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  assert.equal(existsSync(join(home, ".config", "opencode", "AGENTS.md")), false);
  const doc = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  const row = doc.data.checks.find((c) => c.id === "rule-opencode");
  assert.equal(row.ok, true);
  assert.match(row.message, /CLAUDE\.md/);

  const off = JSON.parse(mental(home, root, ["doctor", "--json"], { OPENCODE_DISABLE_CLAUDE_CODE: "1" }).stdout);
  const fallback = off.data.checks.find((c) => c.id === "rule-opencode-fallback");
  assert.equal(fallback.ok, false);
  assert.equal(fallback.level, "warn");
  assert.notEqual(off.data.next?.command, "mental doctor --fix");
});

test("install, hooks, doctor and uninstall cover a CLAUDE_CONFIG_DIR profile", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const profile = join(home, "profiles", "work", "claude-code");
  const env = { CLAUDE_CONFIG_DIR: profile };
  const r = mental(home, root, ["install", "--json", "--hooks"], env);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  for (const dir of [join(home, ".claude"), profile]) {
    const skill = readFileSync(join(dir, "skills", "mental", "SKILL.md"), "utf8");
    assert.match(skill, /--via claude-code/);
    assert.match(readFileSync(join(dir, "rules", "mental.md"), "utf8"), /Continuity is Mental CLI/);
    assert.match(readFileSync(join(dir, "CLAUDE.md"), "utf8"), /BEGIN mental/);
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.match(JSON.stringify(settings.hooks.SessionStart), /hooks session-start claude-code/);
  }

  rmSync(join(profile, "rules", "mental.md"), { force: true });
  const post = mental(home, root, ["doctor", "--json"], env);
  const hit = JSON.parse(post.stdout).data.checks.find((c) => c.id === "rule-claude-profile");
  assert.ok(hit, post.stdout);
  assert.equal(hit.ok, false);
  assert.match(hit.message, /claude-code/);
  assert.equal(mental(home, root, ["doctor", "--fix", "--json"], env).status, 0);
  assert.equal(existsSync(join(profile, "rules", "mental.md")), true);

  const gone = mental(home, root, ["uninstall", "--json"], env);
  assert.equal(gone.status, 0, gone.stderr || gone.stdout);
  assert.equal(existsSync(join(profile, "skills", "mental")), false);
  assert.equal(existsSync(join(profile, "rules", "mental.md")), false);
  assert.doesNotMatch(readFileSync(join(profile, "settings.json"), "utf8"), /hooks session-start/);
});

test("a CLAUDE_CONFIG_DIR equal to ~/.claude is not installed twice", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const r = mental(home, root, ["install", "--json"], { CLAUDE_CONFIG_DIR: join(home, ".claude") + "/" });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const written = JSON.parse(r.stdout).data.written;
  const claudeSkills = written.filter((p) => /[\\/]\.claude[\\/]+skills[\\/]mental$/.test(p));
  assert.equal(claudeSkills.length, 1, JSON.stringify(written));
});

test("Antigravity gets the skill and track skill with its own --via token, doctor sees it, and uninstall removes them", async () => {
  const { detectSkillHosts } = await import("../bin/lib/hosts.mjs");
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  const skill = join(home, ".gemini", "config", "skills", "mental", "SKILL.md");
  assert.match(readFileSync(skill, "utf8"), /--via antigravity/);
  assert.equal(mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Next"]).status, 0);
  assert.equal(mental(home, root, ["option", "track", "on", "--json"]).status, 0);
  const track = join(home, ".gemini", "config", "skills", "mental-track", "SKILL.md");
  assert.match(readFileSync(track, "utf8"), /--via antigravity/);
  const host = detectSkillHosts(home, root).find((h) => h.id === "antigravity");
  assert.ok(host, "antigravity is detected once ~/.gemini/config exists");
  assert.equal(host.paths.find((p) => p.path === "~/.gemini/config/skills/mental")?.state, "ok", JSON.stringify(host));
  const gone = mental(home, root, ["uninstall", "--json"]);
  assert.equal(gone.status, 0, gone.stderr || gone.stdout);
  assert.equal(existsSync(skill), false);
  assert.equal(existsSync(track), false);
});
