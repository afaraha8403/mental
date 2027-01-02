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
import { gitEnv, initRepo, linkDir, mental, tempDir, tempHome } from "./helpers.mjs";
import { EXIT_IO } from "../bin/lib/output.mjs";
import { ensureMentalExcluded, MENTAL_IGNORE_LINE } from "../bin/lib/ignore.mjs";
import { defaultExcludesFile } from "../bin/lib/ignore.mjs";
import { claudeConfigDirs, claudeProfilesPath, skillSourceDir } from "../bin/lib/install-skills.mjs";
import { claudeMcpPaths, enableMcp, disableMcp, mcpEntry } from "../bin/lib/mcp-hosts.mjs";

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
  assert.equal(existsSync(join(home, ".claude", "CLAUDE.md")), false, "Claude Code loads Mental once from rules/mental.md");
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
  assert.doesNotMatch(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), /BEGIN mental/);
  assert.match(readFileSync(join(home, ".claude", "rules", "mental.md"), "utf8"), /Continuity is Mental CLI/);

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

test("install leaves OpenCode AGENTS.md absent; doctor names shared fallback", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  assert.equal(existsSync(join(home, ".config", "opencode", "AGENTS.md")), false);
  const doc = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  const row = doc.data.checks.find((c) => c.id === "rule-opencode");
  assert.equal(row.ok, true);
  assert.match(row.message, /AGENTS\.md/);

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
    assert.equal(existsSync(join(dir, "CLAUDE.md")), false);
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

test("claudeConfigDirs auto-discovers profile layouts, expands ~/, deduplicates, and isolates synthetic homes", () => {
  const home = tempHome();
  const nested = join(home, ".claude-profiles", "Work", "claude-code");
  const direct = join(home, ".claude-profiles", "Client");
  const emptyProfile = join(home, ".claude-profiles", "Empty");
  const siblingWork = join(home, ".claude-work");
  const siblingEmpty = join(home, ".claude-empty");
  const siblingPlugin = join(home, ".claude-plugin");
  const envProfile = join(home, "custom-claude");

  mkdirSync(nested, { recursive: true });
  mkdirSync(direct, { recursive: true });
  writeFileSync(join(direct, "settings.json"), "{}\n");
  mkdirSync(emptyProfile, { recursive: true });
  mkdirSync(siblingWork, { recursive: true });
  mkdirSync(join(siblingWork, "projects"), { recursive: true });
  mkdirSync(siblingEmpty, { recursive: true });
  mkdirSync(siblingPlugin, { recursive: true });
  writeFileSync(join(siblingPlugin, "settings.json"), "{}\n");
  mkdirSync(envProfile, { recursive: true });

  const discovered = claudeConfigDirs(home, { CLAUDE_CONFIG_DIR: "~/custom-claude" });
  assert.equal(discovered[0], join(home, ".claude"));
  assert.ok(discovered.includes(envProfile), "expands ~/ in CLAUDE_CONFIG_DIR");
  assert.ok(discovered.includes(nested), "discovers ~/.claude-profiles/<Name>/claude-code");
  assert.ok(discovered.includes(direct), "discovers ~/.claude-profiles/<Name> with Claude markers");
  assert.ok(discovered.includes(siblingWork), "discovers sibling ~/.claude-* with Claude markers");
  assert.equal(discovered.includes(join(home, ".claude-profiles", "Work")), false, "does not also treat container of claude-code as a profile");
  assert.equal(discovered.includes(emptyProfile), false, "ignores ~/.claude-profiles/<Name> without markers");
  assert.equal(discovered.includes(siblingEmpty), false, "ignores sibling ~/.claude-* without markers");
  assert.equal(discovered.includes(siblingPlugin), false, "excludes ~/.claude-plugin even with markers");

  // Case-insensitive deduplication on win32.
  const winDirs = claudeConfigDirs(
    home,
    { CLAUDE_CONFIG_DIR: join(home, ".CLAUDE-WORK") },
    { extraDirs: [join(home, ".CLAUDE"), join(home, ".claude-work")], persist: false, platform: "win32" },
  );
  const workHits = winDirs.filter((d) => d.toLowerCase() === siblingWork.toLowerCase());
  assert.equal(workHits.length, 1, JSON.stringify(winDirs));
  const defaultHits = winDirs.filter((d) => d.toLowerCase() === join(home, ".claude").toLowerCase());
  assert.equal(defaultHits.length, 1, JSON.stringify(winDirs));

  // Synthetic test home without explicit env ignores host process.env.CLAUDE_CONFIG_DIR.
  const prev = process.env.CLAUDE_CONFIG_DIR;
  const hostExtra = tempDir("mental-host-leak-");
  try {
    process.env.CLAUDE_CONFIG_DIR = hostExtra;
    const isolated = claudeConfigDirs(tempHome());
    assert.equal(isolated.includes(hostExtra), false, "synthetic home must ignore host process.env.CLAUDE_CONFIG_DIR");
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
  }
});

test("multi-profile Claude Code: persistence, fan-out (skills, rules, hooks, MCP), doctor drift detection, and plain-shell uninstall", () => {
  const home = tempHome();
  const { root } = initRepo(home);

  // Auto-discovered profiles under $HOME.
  const nestedProfile = join(home, ".claude-profiles", "Work", "claude-code");
  const directProfile = join(home, ".claude-profiles", "Client");
  const siblingProfile = join(home, ".claude-side");
  mkdirSync(nestedProfile, { recursive: true });
  mkdirSync(directProfile, { recursive: true });
  writeFileSync(join(directProfile, "CLAUDE.md"), "# Client notes\n");
  mkdirSync(siblingProfile, { recursive: true });
  writeFileSync(join(siblingProfile, "settings.json"), `${JSON.stringify({ customKey: true })}\n`);

  // Custom profiles outside ~/.claude-profiles/: one under $HOME, one outside $HOME.
  const customUnderHome = join(home, "my-isolated-claude");
  const customOutsideHome = tempDir("mental-ext-claude-");
  writeFileSync(
    join(customOutsideHome, ".claude.json"),
    `${JSON.stringify({ mcpServers: { keepMe: { command: "other", args: [] } } }, null, 2)}\n`,
  );

  // Initial install registers custom profiles via CLAUDE_CONFIG_DIR + repeatable --claude-dir.
  const inst = mental(
    home,
    root,
    ["install", "--json", "--claude-dir", customOutsideHome],
    { CLAUDE_CONFIG_DIR: "~/my-isolated-claude" },
  );
  assert.equal(inst.status, 0, inst.stderr || inst.stdout);

  // Persistence file stores portable ~/... keys for paths under $HOME and absolute paths outside.
  const persisted = JSON.parse(readFileSync(claudeProfilesPath(home), "utf8"));
  assert.ok(persisted.profiles.includes("~/my-isolated-claude"), JSON.stringify(persisted));
  assert.ok(persisted.profiles.includes(customOutsideHome), JSON.stringify(persisted));

  // Turn on Track + hooks + MCP from a PLAIN SHELL (no CLAUDE_CONFIG_DIR, no --claude-dir).
  assert.equal(mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Next"]).status, 0);
  assert.equal(mental(home, root, ["option", "track", "on", "--json"]).status, 0);
  assert.equal(mental(home, root, ["option", "hooks", "on", "--json"]).status, 0);
  assert.equal(mental(home, root, ["option", "mcp", "on", "--json"]).status, 0);

  const defaultDir = join(home, ".claude");
  const secondaryDirs = [nestedProfile, directProfile, siblingProfile, customUnderHome, customOutsideHome];
  const allDirs = [defaultDir, ...secondaryDirs];

  // Verify skills, rules (loaded once in rules/mental.md), track skill, hooks (SessionStart + SubagentStart), and MCP fan-out.
  for (const dir of allDirs) {
    assert.match(readFileSync(join(dir, "skills", "mental", "SKILL.md"), "utf8"), /--via claude-code/, dir);
    assert.match(readFileSync(join(dir, "skills", "mental-track", "SKILL.md"), "utf8"), /--via claude-code/, dir);
    assert.match(readFileSync(join(dir, "rules", "mental.md"), "utf8"), /Continuity is Mental CLI/, dir);
    const mdPath = join(dir, "CLAUDE.md");
    if (existsSync(mdPath)) assert.doesNotMatch(readFileSync(mdPath, "utf8"), /BEGIN mental/, dir);
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.match(JSON.stringify(settings.hooks.SessionStart), /hooks session-start claude-code/, dir);
    assert.match(JSON.stringify(settings.hooks.SubagentStart), /hooks activity claude-code subagent_start/, dir);
  }
  // Default profile uses ~/.claude.json (not ~/.claude/.claude.json); secondary profiles use <dir>/.claude.json.
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers.mental, mcpEntry());
  assert.equal(existsSync(join(defaultDir, ".claude.json")), false);
  for (const dir of secondaryDirs) {
    const mcpCfg = JSON.parse(readFileSync(join(dir, ".claude.json"), "utf8"));
    assert.deepEqual(mcpCfg.mcpServers.mental, mcpEntry(), dir);
  }
  assert.equal(
    JSON.parse(readFileSync(join(customOutsideHome, ".claude.json"), "utf8")).mcpServers.keepMe.command,
    "other",
    "existing MCP server preserved",
  );

  // Doctor catches an unsynced second profile from a plain shell (rule, hooks, and MCP drift).
  rmSync(join(customUnderHome, "rules", "mental.md"), { force: true });
  writeFileSync(join(customUnderHome, "settings.json"), "{}\n");
  rmSync(join(customUnderHome, ".claude.json"), { force: true });

  const drift = mental(home, root, ["doctor", "--json"]);
  assert.equal(drift.status, 3, drift.stdout);
  const driftData = JSON.parse(drift.stdout).data;
  const profileErr = driftData.checks.find((c) => c.id === "rule-claude-profile" && !c.ok);
  assert.ok(profileErr, JSON.stringify(driftData.checks));
  assert.match(profileErr.message, /my-isolated-claude/);
  assert.equal(driftData.next?.command, "mental doctor --fix");
  const hooksWarn = driftData.checks.find((c) => c.id === "hooks");
  assert.equal(hooksWarn?.ok, false, JSON.stringify(hooksWarn));
  const mcpWarn = driftData.checks.find((c) => c.id === "mcp");
  assert.equal(mcpWarn?.ok, false, JSON.stringify(mcpWarn));
  assert.match(mcpWarn.message, /my-isolated-claude/);

  // Plain-shell `mental install` resyncs skill/rule, consented hooks, and consented MCP across all profiles.
  const resync = mental(home, root, ["install", "--json"]);
  assert.equal(resync.status, 0, resync.stderr || resync.stdout);
  assert.equal(existsSync(join(customUnderHome, "rules", "mental.md")), true);
  assert.match(
    JSON.stringify(JSON.parse(readFileSync(join(customUnderHome, "settings.json"), "utf8")).hooks.SubagentStart),
    /hooks activity claude-code subagent_start/,
  );
  assert.deepEqual(JSON.parse(readFileSync(join(customUnderHome, ".claude.json"), "utf8")).mcpServers.mental, mcpEntry());

  const clean = mental(home, root, ["doctor", "--json"]);
  assert.equal(clean.status, 0, clean.stdout);

  // Plain-shell `mental uninstall` cleans every default, auto-discovered, and persisted profile.
  const gone = mental(home, root, ["uninstall", "--json"]);
  assert.equal(gone.status, 0, gone.stderr || gone.stdout);
  for (const dir of allDirs) {
    assert.equal(existsSync(join(dir, "skills", "mental")), false, dir);
    assert.equal(existsSync(join(dir, "skills", "mental-track")), false, dir);
    assert.equal(existsSync(join(dir, "rules", "mental.md")), false, dir);
    const md = join(dir, "CLAUDE.md");
    if (existsSync(md)) assert.doesNotMatch(readFileSync(md, "utf8"), /BEGIN mental/, dir);
    const settingsText = readFileSync(join(dir, "settings.json"), "utf8");
    assert.doesNotMatch(settingsText, /hooks session-start/, dir);
    assert.doesNotMatch(settingsText, /hooks activity/, dir);
  }
  assert.equal(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers?.mental, undefined);
  for (const dir of secondaryDirs) {
    const mcpCfg = JSON.parse(readFileSync(join(dir, ".claude.json"), "utf8"));
    assert.equal(mcpCfg.mcpServers?.mental, undefined, dir);
  }
  assert.equal(
    JSON.parse(readFileSync(join(customOutsideHome, ".claude.json"), "utf8")).mcpServers.keepMe.command,
    "other",
    "uninstall preserves other MCP servers in secondary profiles",
  );
  assert.match(readFileSync(join(directProfile, "CLAUDE.md"), "utf8"), /Client notes/, "uninstall preserves user CLAUDE.md text");
  assert.equal(JSON.parse(readFileSync(join(siblingProfile, "settings.json"), "utf8")).customKey, true, "uninstall preserves user settings");
});

test("deleted persisted Claude profile is not resurrected and CLI help documents --claude-dir", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const custom = join(home, "temp-profile");
  assert.equal(mental(home, root, ["install", "--json", "--claude-dir", custom]).status, 0);
  assert.equal(existsSync(join(custom, "rules", "mental.md")), true);

  rmSync(custom, { recursive: true, force: true });
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  assert.equal(existsSync(custom), false, "deleted persisted profile must not be recreated");
  assert.equal(mental(home, root, ["doctor", "--json"]).status, 0, "doctor stays clean after profile removal");

  for (const cmd of ["install", "doctor", "option", "hooks", "uninstall"]) {
    const help = mental(home, root, [cmd, "--help"]);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /--claude-dir/, `${cmd} --help lists --claude-dir`);
  }

  // Direct helper test: enableMcp / disableMcp fan out to <profile>/.claude.json.
  const extra = join(home, ".claude-profiles", "DirectTest", "claude-code");
  mkdirSync(extra, { recursive: true });
  assert.deepEqual(claudeMcpPaths(home, {}), [join(home, ".claude.json"), join(extra, ".claude.json")]);
  const on = enableMcp(home, {});
  assert.equal(on.ok, true);
  assert.ok(on.written.includes(join(extra, ".claude.json")));
  const off = disableMcp(home, {});
  assert.equal(off.ok, true);
  assert.ok(off.written.includes(join(extra, ".claude.json")));
});
