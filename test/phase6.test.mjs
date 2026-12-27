import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { encode, handle, runTool, serveMcp } from "../bin/lib/mcp.mjs";
import { mcpEntry } from "../bin/lib/mcp-hosts.mjs";
import { spawnSync } from "node:child_process";
import { CLI, gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";
import { activityCommand, fitJson, hookCommand, HOOK_CONTEXT_MAX, sessionStartContext, sessionStartOutput } from "../bin/lib/hooks.mjs";
import { CMD } from "../bin/lib/pkg.mjs";

test("uninstall removes skill copies and leaves OKF unless DELETE", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  assert.equal(existsSync(join(home, ".agents", "skills", "mental", "SKILL.md")), true);
  mental(home, root, ["journal", "--json", "--title", "Keep me", "--resume", "Continue"]);
  const slice = JSON.parse(mental(home, root, ["status", "--json"]).stdout).data.root;

  const refused = mental(home, root, ["uninstall", "--json", "--delete-data"]);
  assert.equal(refused.status, 2);
  assert.match(refused.stdout, /DELETE/);

  const gone = mental(home, root, ["uninstall", "--json"]);
  assert.equal(gone.status, 0, gone.stderr || gone.stdout);
  assert.equal(existsSync(join(home, ".agents", "skills", "mental", "SKILL.md")), false);
  assert.equal(existsSync(join(home, ".config", "opencode", "skills", "mental", "SKILL.md")), false);
  assert.equal(existsSync(slice), true);

  const wipe = mental(home, root, ["uninstall", "--json", "--delete-data", "--confirm", "DELETE"]);
  assert.equal(wipe.status, 0, wipe.stderr || wipe.stdout);
  assert.equal(existsSync(join(home, ".mental")), false);
});

test("hooks on writes cursor + claude entries; hooks off removes only Mental", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const on = mental(home, root, ["hooks", "on", "--json"]);
  assert.equal(on.status, 0, on.stderr || on.stdout);
  const cursor = JSON.parse(readFileSync(join(home, ".cursor", "hooks.json"), "utf8"));
  assert.deepEqual(
    cursor.hooks.sessionStart.map((e) => e.command),
    [hookCommand("cursor")],
  );
  assert.doesNotMatch(JSON.stringify(cursor), /session-start\.sh|[/\\]hooks[/\\]/);
  const claude = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
  assert.deepEqual(claude.hooks.SessionStart.flatMap((b) => b.hooks.map((h) => h.command)), [hookCommand("claude-code")]);
  assert.equal(claude.hooks.PreCompact, undefined);

  const off = mental(home, root, ["hooks", "off", "--json"]);
  assert.equal(off.status, 0, off.stderr || off.stdout);
  const cursor2 = JSON.parse(readFileSync(join(home, ".cursor", "hooks.json"), "utf8"));
  assert.equal(cursor2.hooks.sessionStart.length, 0);
});

test("install migrates legacy .sh hook entries and keeps other hooks", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const legacy = "/usr/lib/node_modules/@balacode/mental/hooks/session-start.sh";
  mkdirSync(join(home, ".cursor"), { recursive: true });
  writeFileSync(
    join(home, ".cursor", "hooks.json"),
    JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: "other-tool" }, { command: legacy }] } }),
  );
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      hooks: {
        SessionStart: [{ matcher: "", hooks: [{ type: "command", command: legacy }] }],
        PreCompact: [{ matcher: "", hooks: [{ type: "command", command: legacy }, { type: "command", command: "keep-me" }] }],
      },
    }),
  );
  assert.equal(mental(home, root, ["option", "hooks", "on", "--json"]).status, 0);
  // Simulate the pre-0.12.2 files again, then let install migrate them.
  writeFileSync(
    join(home, ".cursor", "hooks.json"),
    JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: "other-tool" }, { command: legacy }] } }),
  );
  const r = mental(home, root, ["install", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const cursor = JSON.parse(readFileSync(join(home, ".cursor", "hooks.json"), "utf8"));
  assert.deepEqual(cursor.hooks.sessionStart.map((e) => e.command), ["other-tool", hookCommand("cursor")]);
  const claude = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
  assert.deepEqual(claude.hooks.PreCompact.flatMap((b) => b.hooks.map((h) => h.command)), ["keep-me"]);
  assert.doesNotMatch(JSON.stringify(claude), /session-start\.sh/);
});

const CLAUDE_ACTIVITY = [
  ["UserPromptSubmit", "prompt"],
  ["PostToolUse", "tool"],
  ["SubagentStart", "subagent_start"],
  ["SubagentStop", "subagent_end"],
  ["Stop", "stop"],
];
const CURSOR_ACTIVITY = [
  ["beforeSubmitPrompt", "prompt"],
  ["postToolUse", "tool"],
  ["subagentStop", "subagent_end"],
  ["stop", "stop"],
];
const claudeCommands = (blocks) => (blocks || []).flatMap((b) => b.hooks.map((h) => h.command));
const claudeHook = (command) => ({ matcher: "", hooks: [{ type: "command", command }] });
const readSettings = (home) => JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
const readCursor = (home) => JSON.parse(readFileSync(join(home, ".cursor", "hooks.json"), "utf8"));
const hooksCheck = (home, root) => JSON.parse(mental(home, root, ["doctor", "--json"]).stdout).data.checks.find((c) => c.id === "hooks");
const activityIn = (home) => {
  const claude = readSettings(home);
  const cursor = readCursor(home);
  return [
    ...CLAUDE_ACTIVITY.flatMap(([event]) => claudeCommands(claude.hooks?.[event])),
    ...CURSOR_ACTIVITY.flatMap(([event]) => (cursor.hooks?.[event] || []).map((e) => e.command)),
  ].filter((c) => c.includes("hooks activity"));
};

/** Turn Track on for the project; activity hooks are only written while Track is on somewhere. */
function trackOn(home, root) {
  assert.equal(mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]).status, 0);
  assert.equal(mental(home, root, ["option", "track", "on", "--json"]).status, 0);
}

/**
 * Write the user's own hooks on the very events Mental also hooks, so any clobbering shows up.
 * With `sessionStart` the file also holds Mental's session-start entry, as 0.16.0 wrote it.
 * `hosts` limits which host's file is written, to leave the other host fully installed.
 */
function seedUserHooks(home, { sessionStart = false, hosts = ["claude", "cursor"] } = {}) {
  mkdirSync(join(home, ".cursor"), { recursive: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  if (hosts.includes("cursor")) {
    writeFileSync(
      join(home, ".cursor", "hooks.json"),
      JSON.stringify({
        version: 1,
        hooks: {
          ...(sessionStart ? { sessionStart: [{ command: "user-cursor-start" }, { command: hookCommand("cursor") }] } : {}),
          stop: [{ command: "user-cursor-stop" }],
          afterFileEdit: [{ command: "user-format" }],
        },
      }),
    );
  }
  if (hosts.includes("claude")) {
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        model: "keep-me",
        hooks: {
          ...(sessionStart ? { SessionStart: [claudeHook("user-claude-start"), claudeHook(hookCommand("claude-code"))] } : {}),
          Stop: [claudeHook("user-stop")],
          PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "user-lint" }] }],
        },
      }),
    );
  }
}

test("with Track on, hooks on adds one activity hook per host event next to the user's own; running it again adds no duplicates", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  trackOn(home, root);
  seedUserHooks(home);
  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);

  const claude = readSettings(home);
  assert.equal(claude.model, "keep-me");
  for (const [event, source] of CLAUDE_ACTIVITY) {
    const mine = claudeCommands(claude.hooks[event]).filter((c) => c.includes("hooks activity"));
    assert.deepEqual(mine, [activityCommand("claude-code", source)], event);
  }
  assert.ok(claudeCommands(claude.hooks.Stop).includes("user-stop"));
  assert.ok(claudeCommands(claude.hooks.PostToolUse).includes("user-lint"));
  const hookOf = (event) => claude.hooks[event].flatMap((b) => b.hooks).find((h) => h.command.includes("hooks activity"));
  // Frequent pings run in the background; the once-per-turn ones stay synchronous so a turn's end is never lost.
  for (const event of ["UserPromptSubmit", "PostToolUse", "SubagentStart"]) assert.equal(hookOf(event).async, true, event);
  for (const event of ["SubagentStop", "Stop"]) assert.equal(hookOf(event).async, undefined, event);
  for (const [event] of CLAUDE_ACTIVITY) assert.equal(hookOf(event).timeout, 5, event);

  const cursor = readCursor(home);
  for (const [event, source] of CURSOR_ACTIVITY) {
    const mine = cursor.hooks[event].map((e) => e.command).filter((c) => c.includes("hooks activity"));
    assert.deepEqual(mine, [activityCommand("cursor", source)], event);
  }
  assert.ok(cursor.hooks.stop.some((e) => e.command === "user-cursor-stop"));
  assert.equal(cursor.hooks.subagentStart, undefined, "Cursor's subagentStart is a permission hook, so Mental stays off it");
  assert.equal(cursor.hooks.afterAgentResponse, undefined, "it fires per message and would end a busy turn early");

  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
  assert.deepEqual(readSettings(home), claude);
  assert.deepEqual(readCursor(home), cursor);

  assert.equal(mental(home, root, ["hooks", "off", "--json"]).status, 0);
  const off = readSettings(home);
  assert.equal(off.model, "keep-me");
  assert.doesNotMatch(JSON.stringify(off), /mental|hooks (activity|session-start)/);
  assert.deepEqual(claudeCommands(off.hooks.Stop), ["user-stop"]);
  assert.deepEqual(claudeCommands(off.hooks.PostToolUse), ["user-lint"]);
  assert.equal(off.hooks.UserPromptSubmit, undefined, "an event only Mental used is not left behind as an empty list");
  const cursorOff = readCursor(home);
  assert.doesNotMatch(JSON.stringify(cursorOff), /hooks (activity|session-start)/);
  assert.deepEqual(cursorOff.hooks.stop, [{ command: "user-cursor-stop" }]);
  assert.deepEqual(cursorOff.hooks.afterFileEdit, [{ command: "user-format" }]);
  assert.equal(cursorOff.hooks.beforeSubmitPrompt, undefined);
});

// Each host is checked on its own: a fully installed Cursor must not hide an outdated Claude Code, or the reverse.
for (const how of [["hooks", "on"], ["install"]]) {
  for (const outdated of [["claude", "cursor"], ["claude"], ["cursor"]]) {
    test(`an outdated ${outdated.join(" + ")} session-start-only install is flagged by doctor and migrated in place by \`mental ${how.join(" ")}\``, () => {
      const home = tempHome();
      const { root } = initRepo(home);
      trackOn(home, root);
      assert.equal(mental(home, root, ["option", "hooks", "on", "--json"]).status, 0, "consent first: a full install");
      // What 0.16.0 wrote for the outdated host(s): session-start entries only, mixed in with the user's own.
      seedUserHooks(home, { sessionStart: true, hosts: outdated });
      const doctor = () => JSON.parse(mental(home, root, ["doctor", "--json"]).stdout).data.checks.find((c) => c.id === "hooks");

      const flagged = doctor();
      assert.equal(flagged.ok, false);
      assert.equal(flagged.level, "warn");
      assert.match(flagged.message, /mental hooks on/);

      const r = mental(home, root, [...how, "--json"]);
      assert.equal(r.status, 0, r.stderr || r.stdout);
      const claude = readSettings(home);
      for (const [event, source] of CLAUDE_ACTIVITY) {
        assert.equal(claudeCommands(claude.hooks[event]).filter((c) => c === activityCommand("claude-code", source)).length, 1, event);
      }
      assert.equal(claudeCommands(claude.hooks.SessionStart).filter((c) => c === hookCommand("claude-code")).length, 1, "session-start is kept once");
      const cursor = readCursor(home);
      for (const [event, source] of CURSOR_ACTIVITY) {
        assert.equal(cursor.hooks[event].filter((e) => e.command === activityCommand("cursor", source)).length, 1, event);
      }
      assert.equal(cursor.hooks.sessionStart.filter((e) => e.command === hookCommand("cursor")).length, 1, "session-start is kept once");
      if (outdated.includes("claude")) {
        assert.deepEqual(claudeCommands(claude.hooks.SessionStart), ["user-claude-start", hookCommand("claude-code")]);
        assert.ok(claudeCommands(claude.hooks.Stop).includes("user-stop"));
        assert.ok(claudeCommands(claude.hooks.PostToolUse).includes("user-lint"));
        assert.equal(claude.model, "keep-me");
      }
      if (outdated.includes("cursor")) {
        assert.deepEqual(cursor.hooks.sessionStart.map((e) => e.command), ["user-cursor-start", hookCommand("cursor")]);
        assert.ok(cursor.hooks.stop.some((e) => e.command === "user-cursor-stop"));
        assert.deepEqual(cursor.hooks.afterFileEdit, [{ command: "user-format" }]);
      }

      assert.equal(doctor().ok, true, "doctor is quiet once the activity hooks exist");
    });
  }
}

test("activity hooks follow Track: none while Track is off everywhere, added by track on, removed by track off", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  seedUserHooks(home);
  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
  assert.deepEqual(activityIn(home), [], "Track is off, so no process runs on every tool call");
  assert.equal(claudeCommands(readSettings(home).hooks.SessionStart).filter((c) => c === hookCommand("claude-code")).length, 1);
  assert.ok(readCursor(home).hooks.sessionStart.some((e) => e.command === hookCommand("cursor")));
  assert.equal(hooksCheck(home, root).ok, true, "session-start alone is the right state while Track is off");

  trackOn(home, root);
  assert.equal(activityIn(home).length, CLAUDE_ACTIVITY.length + CURSOR_ACTIVITY.length, "option track on adds them");
  assert.equal(hooksCheck(home, root).ok, true);

  assert.equal(mental(home, root, ["option", "track", "off", "--json"]).status, 0);
  assert.deepEqual(activityIn(home), [], "Track off everywhere removes them again");
  const claude = readSettings(home);
  assert.ok(claudeCommands(claude.hooks.Stop).includes("user-stop"));
  assert.ok(claudeCommands(claude.hooks.PostToolUse).includes("user-lint"));
  assert.equal(claudeCommands(claude.hooks.SessionStart).filter((c) => c === hookCommand("claude-code")).length, 1);
  assert.deepEqual(readCursor(home).hooks.stop, [{ command: "user-cursor-stop" }]);
  assert.equal(hooksCheck(home, root).ok, true);
});

test("Track never writes hook files the user did not consent to", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  trackOn(home, root);
  assert.equal(existsSync(join(home, ".claude", "settings.json")), false);
  assert.equal(existsSync(join(home, ".cursor", "hooks.json")), false);
});

// Each host on its own, so a check that only looks at one file cannot pass for both.
for (const host of ["cursor", "claude"]) {
  test(`doctor flags ${host} activity hooks left behind with Track off, and hooks on removes them`, () => {
    const home = tempHome();
    const { root } = initRepo(home);
    assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
    if (host === "cursor") {
      const cursor = readCursor(home);
      cursor.hooks.postToolUse = [{ command: "user-cursor-tool" }, { command: activityCommand("cursor", "tool"), timeout: 5 }];
      writeFileSync(join(home, ".cursor", "hooks.json"), JSON.stringify(cursor));
    } else {
      const claude = readSettings(home);
      claude.hooks.PostToolUse = [claudeHook("user-lint"), claudeHook(activityCommand("claude-code", "tool"))];
      writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(claude));
    }

    const flagged = hooksCheck(home, root);
    assert.equal(flagged.ok, false);
    assert.match(flagged.message, /mental hooks on/);
    assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
    assert.deepEqual(activityIn(home), []);
    if (host === "cursor") assert.deepEqual(readCursor(home).hooks.postToolUse, [{ command: "user-cursor-tool" }]);
    else assert.deepEqual(claudeCommands(readSettings(home).hooks.PostToolUse), ["user-lint"]);
    assert.equal(hooksCheck(home, root).ok, true);
  });
}

const COPILOT_EVENTS = [
  ["userPromptSubmitted", "prompt"],
  ["postToolUse", "tool"],
  ["subagentStart", "subagent_start"],
  ["subagentStop", "subagent_end"],
  ["agentStop", "stop"],
];
const copilotFile = (home) => join(home, ".copilot", "hooks", "mental-track.json");
const antigravityFile = (home) => join(home, ".gemini", "config", "hooks.json");
const opencodeFile = (home) => join(home, ".config", "opencode", "plugins", "mental-track.js");
const readJsonFile = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Make the three hosts look installed, with the user's own Antigravity hook and Copilot hook file. */
function installedHosts(home) {
  mkdirSync(join(home, ".copilot", "hooks"), { recursive: true });
  writeFileSync(join(home, ".copilot", "hooks", "user.json"), JSON.stringify({ version: 1, hooks: { agentStop: [{ type: "command", bash: "user-copilot" }] } }));
  // What each host creates on its own first run (Mental's skill setup makes the config folders too).
  mkdirSync(join(home, ".local", "share", "opencode"), { recursive: true });
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(antigravityFile(home), JSON.stringify({ "user-lint": { PostToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command: "lint" }] }] } }));
}

test("with Track on, hooks on writes Copilot, Antigravity and OpenCode activity hooks for installed hosts only", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  trackOn(home, root);
  mkdirSync(join(home, ".copilot"), { recursive: true });
  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
  assert.equal(existsSync(copilotFile(home)), true, "Copilot is installed");
  assert.equal(existsSync(antigravityFile(home)), false, "Antigravity is not installed, so nothing is written for it");
  assert.equal(existsSync(opencodeFile(home)), false, "OpenCode is not installed either");

  installedHosts(home);
  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
  const copilot = readJsonFile(copilotFile(home));
  assert.equal(copilot.version, 1);
  assert.deepEqual(Object.keys(copilot.hooks), COPILOT_EVENTS.map(([event]) => event));
  for (const [event, source] of COPILOT_EVENTS) {
    assert.deepEqual(copilot.hooks[event], [
      { type: "command", bash: activityCommand("copilot", source, "linux"), powershell: activityCommand("copilot", source, "win32"), timeoutSec: 5 },
    ]);
  }
  const antigravity = readJsonFile(antigravityFile(home));
  assert.ok(antigravity["user-lint"], "the user's own Antigravity hook stays");
  assert.deepEqual(antigravity["mental-track"], {
    PostToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: activityCommand("antigravity", "tool"), timeout: 5 }] }],
    Stop: [{ type: "command", command: activityCommand("antigravity", "stop"), timeout: 5 }],
  });
  const plugin = readFileSync(opencodeFile(home), "utf8");
  assert.match(plugin, new RegExp(`const COMMAND = "${process.platform === "win32" ? `${CMD}.cmd` : CMD}";`));
  assert.doesNotMatch(plugin, /__MENTAL_COMMAND__/);
  assert.equal(hooksCheck(home, root).ok, true);

  const before = [copilotFile, antigravityFile, opencodeFile].map((f) => readFileSync(f(home), "utf8"));
  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
  assert.deepEqual([copilotFile, antigravityFile, opencodeFile].map((f) => readFileSync(f(home), "utf8")), before, "running it again changes nothing");

  assert.equal(mental(home, root, ["hooks", "off", "--json"]).status, 0);
  assert.equal(existsSync(copilotFile(home)), false);
  assert.equal(existsSync(opencodeFile(home)), false);
  assert.deepEqual(Object.keys(readJsonFile(antigravityFile(home))), ["user-lint"]);
  assert.equal(existsSync(join(home, ".copilot", "hooks", "user.json")), true, "the user's own Copilot hook file stays");
});

test("Track off removes the Copilot, Antigravity and OpenCode activity hooks, and track on brings them back", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  installedHosts(home);
  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
  assert.equal(existsSync(copilotFile(home)), false, "Track is off, so no activity hooks");
  assert.equal(readJsonFile(antigravityFile(home))["mental-track"], undefined);
  assert.equal(existsSync(opencodeFile(home)), false);

  trackOn(home, root);
  assert.equal(existsSync(copilotFile(home)), true);
  assert.ok(readJsonFile(antigravityFile(home))["mental-track"]);
  assert.equal(existsSync(opencodeFile(home)), true);

  assert.equal(mental(home, root, ["option", "track", "off", "--json"]).status, 0);
  assert.equal(existsSync(copilotFile(home)), false);
  assert.deepEqual(Object.keys(readJsonFile(antigravityFile(home))), ["user-lint"]);
  assert.equal(existsSync(opencodeFile(home)), false);
  assert.equal(hooksCheck(home, root).ok, true);
});

for (const host of ["copilot", "antigravity", "opencode"]) {
  test(`doctor flags a missing ${host} activity hook while Track is on, and hooks on restores it`, () => {
    const home = tempHome();
    const { root } = initRepo(home);
    installedHosts(home);
    trackOn(home, root);
    assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
    if (host === "copilot") writeFileSync(copilotFile(home), JSON.stringify({ version: 1, hooks: {} }));
    if (host === "opencode") writeFileSync(opencodeFile(home), "// an older plugin\n");
    if (host === "antigravity") writeFileSync(antigravityFile(home), JSON.stringify({ "user-lint": {} }));
    const flagged = hooksCheck(home, root);
    assert.equal(flagged.ok, false, host);
    assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
    assert.equal(hooksCheck(home, root).ok, true);
  });
}

test("doctor flags a Cursor session-start entry that went missing, and hooks on restores it", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
  assert.equal(hooksCheck(home, root).ok, true);
  writeFileSync(join(home, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { stop: [{ command: "mine" }] } }));
  assert.equal(hooksCheck(home, root).ok, false);
  assert.equal(mental(home, root, ["hooks", "on", "--json"]).status, 0);
  assert.equal(hooksCheck(home, root).ok, true);
  writeFileSync(join(home, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: "mental hooks activity cursor prompt" }] } }));
  assert.equal(hooksCheck(home, root).ok, false, "an activity entry does not start a session");
  rmSync(join(home, ".cursor"), { recursive: true });
  assert.equal(hooksCheck(home, root).ok, true, "no Cursor on this computer is not a fault");
});

test("doctor says nothing about hooks that are off", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const check = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout).data.checks.find((c) => c.id === "hooks");
  assert.equal(check, undefined);
});

test("hooks session-start prints each host's documented JSON shape", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const run = (args, input) =>
    spawnSync(process.execPath, [CLI, "hooks", "session-start", ...args], {
      encoding: "utf8",
      cwd: root,
      env: gitEnv(home),
      input,
    });

  const cursor = run(["cursor"], "{}");
  assert.equal(cursor.status, 0, cursor.stderr);
  const c = JSON.parse(cursor.stdout);
  assert.deepEqual(Object.keys(c), ["additional_context"]);
  assert.match(c.additional_context, /^# Mental — where this repo stands\nPick up here: /, "a readable brief, not a JSON dump");
  assert.match(c.additional_context, /--via cursor/, "the next step names Cursor's token");

  const claude = JSON.parse(run(["claude-code"], "{}").stdout);
  assert.equal(claude.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(typeof claude.hookSpecificOutput.additionalContext, "string");

  // Legacy .sh entries name no host: it comes from the stdin payload.
  const auto = JSON.parse(run([], JSON.stringify({ hook_event_name: "sessionStart" })).stdout);
  assert.equal(typeof auto.additional_context, "string");
  const autoClaude = JSON.parse(run([], JSON.stringify({ hook_event_name: "SessionStart" })).stdout);
  assert.equal(autoClaude.hookSpecificOutput.hookEventName, "SessionStart");
  const compact = run([], JSON.stringify({ hook_event_name: "PreCompact" }));
  assert.equal(compact.status, 0);
  assert.equal(compact.stdout, "");
});

test("a Claude Code session-start hook that Cursor imports prints nothing; Cursor's own hook injects once", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const run = (args, extraEnv, payload) =>
    spawnSync(process.execPath, [CLI, "hooks", "session-start", ...args], {
      encoding: "utf8",
      cwd: root,
      env: { ...gitEnv(home), ...extraEnv },
      input: JSON.stringify(payload),
    });
  const inCursor = { CURSOR_VERSION: "3.1.0", CURSOR_PROJECT_DIR: root };
  const cursorPayload = { hook_event_name: "sessionStart", cursor_version: "3.1.0", conversation_id: "c1" };
  const claudePayload = { hook_event_name: "SessionStart", session_id: "s1", transcript_path: "/tmp/t.jsonl" };
  const imported = run(["claude-code"], inCursor, cursorPayload);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, "");
  const native = run(["cursor"], inCursor, cursorPayload);
  assert.equal(typeof JSON.parse(native.stdout).additional_context, "string");
  // Claude Code launched from Cursor's terminal inherits CURSOR_* but sends its own payload.
  const claudeInCursorTerminal = run(["claude-code"], inCursor, claudePayload);
  assert.equal(typeof JSON.parse(claudeInCursorTerminal.stdout).hookSpecificOutput.additionalContext, "string");
  const claude = run(["claude-code"], {}, claudePayload);
  assert.equal(typeof JSON.parse(claude.stdout).hookSpecificOutput.additionalContext, "string");
});

test("session-start context stays valid JSON within the budget", () => {
  const big = {
    ok: true,
    data: {
      resume: "r".repeat(5000),
      attention: Array.from({ length: 200 }, (_, i) => ({ title: `item ${i} ${"x".repeat(300)}` })),
    },
  };
  for (const max of [4000, 1500, 300]) {
    const text = fitJson(big, max);
    assert.ok(text.length <= max, `${text.length} > ${max}`);
    assert.equal(JSON.parse(text).truncated, true);
  }
  const ctx = sessionStartContext(JSON.stringify(big));
  assert.ok(ctx.length <= HOOK_CONTEXT_MAX);
  assert.match(sessionStartContext("not json"), /unavailable/);
  const out = sessionStartOutput({ host: "cursor", statusText: JSON.stringify(big) });
  assert.ok(JSON.parse(out).additional_context.length <= HOOK_CONTEXT_MAX);
});

test("hook command uses mental.cmd on Windows and the bare bin elsewhere", () => {
  assert.equal(hookCommand("cursor", "win32"), `${CMD}.cmd hooks session-start cursor`);
  assert.equal(hookCommand("claude-code", "linux"), `${CMD} hooks session-start claude-code`);
});

test("install --mcp writes user MCP configs without enabling hooks", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const r = mental(home, root, ["install", "--json", "--mcp"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.data.mcp.ok, true);
  assert.deepEqual(body.data.mcp.server, mcpEntry());
  assert.equal(body.data.mcp.server.args.at(-1), "serve");
  assert.doesNotMatch(JSON.stringify(body.data.mcp.server), /cli\.mjs/);
  for (const file of [join(home, ".cursor", "mcp.json"), join(home, ".claude.json")]) {
    const cfg = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(cfg.mcpServers[CMD], mcpEntry());
    assert.doesNotMatch(cfg.mcpServers[CMD].command, /[/\\]|cli\.mjs/);
  }
  assert.equal(existsSync(join(home, ".cursor", "hooks.json")), false);

  const again = mental(home, root, ["install", "--json", "--mcp"]);
  assert.equal(again.status, 0, again.stderr || again.stdout);
});

test("install --mcp preserves other MCP servers; uninstall removes only mental", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  mkdirSync(join(home, ".cursor"), { recursive: true });
  writeFileSync(
    join(home, ".cursor", "mcp.json"),
    JSON.stringify({ mcpServers: { other: { command: "other", args: [] } } }),
  );
  const r = mental(home, root, ["install", "--json", "--mcp"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  let cfg = JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8"));
  assert.equal(cfg.mcpServers.other.command, "other");
  assert.deepEqual(cfg.mcpServers.mental, mcpEntry());

  const gone = mental(home, root, ["uninstall", "--json"]);
  assert.equal(gone.status, 0, gone.stderr || gone.stdout);
  cfg = JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8"));
  assert.equal(cfg.mcpServers.mental, undefined);
  assert.equal(cfg.mcpServers.other.command, "other");
  const claude = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
  assert.equal(claude.mcpServers?.mental, undefined);
});

test("MCP tools forward every argument their schema advertises", async () => {
  const src = readFileSync(new URL("../bin/lib/mcp.mjs", import.meta.url), "utf8");
  const run = src.slice(src.indexOf("function runTool("));
  const listed = handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {});
  for (const tool of listed.result.tools) {
    const start = run.indexOf(`name === "${tool.name}"`);
    assert.ok(start >= 0, `runTool has no branch for ${tool.name}`);
    const next = run.indexOf("if (name ===", start + 1);
    const block = run.slice(start, next < 0 ? undefined : next);
    const dropped = Object.keys(tool.inputSchema.properties || {}).filter((p) => !new RegExp(`args\\.${p}\\b`).test(block));
    assert.deepEqual(dropped, [], `${tool.name} advertises arguments runTool never reads`);
  }

  const home = tempHome();
  const { root } = initRepo(home);
  const made = await runTool("attention", { title: "Slug check", kind: "thread", slug: "custom-slug", tag: "mcp" }, { home, cwd: root, env: gitEnv(home) });
  assert.match(made.body.data.path, /custom-slug\.md$/);
});

test("MCP initialize + tools/list + where", async () => {
  const home = tempHome();
  const { root } = initRepo(home);
  mental(home, root, ["journal", "--json", "--title", "MCP handoff", "--resume", "Continue"]);

  const init = handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, {});
  assert.equal(init.result.serverInfo.name, "mental");
  const listed = handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, {});
  for (const name of ["heartbeat", "where", "status", "search", "list", "show", "journal", "attention", "decide", "note", "park", "handoff", "pulse", "brief"]) {
    assert.ok(listed.result.tools.some((t) => t.name === name), `missing MCP tool: ${name}`);
  }

  const stdin = new PassThrough();
  const chunks = [];
  const stdout = { write(c) { chunks.push(c); return true; } };
  const done = serveMcp({
    cwd: root,
    home,
    env: gitEnv(home),
    stdin,
    stdout,
  });
  stdin.write(
    encode({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "where", arguments: {} },
    }),
  );
  stdin.end();
  const code = await done;
  assert.equal(code, 0);
  const raw = chunks.join("");
  assert.match(raw, /isError":false/);
});

test("MCP heartbeat + attention round-trip (mid-chat parity)", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const ctx = { cwd: root, home, env: gitEnv(home), dir: null, flags: {}, rest: [] };

  const pulse = runTool("heartbeat", {}, ctx);
  assert.equal(pulse.code, 0, JSON.stringify(pulse.body));
  assert.equal(pulse.body.ok, true);

  const created = runTool("attention", { title: "Tom said ship the pointer", kind: "direction", from: "Tom", tag: "topic" }, ctx);
  assert.equal(created.code, 0, JSON.stringify(created.body));
  assert.equal(created.body.ok, true);
  assert.match(created.body.data.path, /^attention\//);

  const resolved = runTool("attention", { title: "Tom said ship the pointer", status: "resolved" }, ctx);
  assert.equal(resolved.code, 0, JSON.stringify(resolved.body));

  const decided = runTool("decide", { title: "MCP parity ships", status: "decided", body: "CLI JSON is the write path.", tag: "topic" }, ctx);
  assert.equal(decided.code, 0, JSON.stringify(decided.body));

  const closed = runTool("decide", { title: "MCP parity ships", status: "superseded" }, ctx);
  assert.equal(closed.code, 0, JSON.stringify(closed.body));
  assert.equal(closed.body.data.updated, true);

  const noted = runTool("note", { title: "Identity is a UUID", tag: "topic" }, ctx);
  assert.equal(noted.code, 0, JSON.stringify(noted.body));

  const after = runTool("heartbeat", {}, ctx);
  assert.equal(after.body.data.openDecisions.length, 0);
});

test("MCP decide forwards tag", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const ctx = { cwd: root, home, env: gitEnv(home) };
  const decided = runTool(
    "decide",
    { title: "Tagged via MCP", body: "The flag must survive the tool map.", tag: "mind-map,receipt" },
    ctx,
  );
  assert.equal(decided.code, 0, JSON.stringify(decided.body));
  const shown = runTool("show", { path: decided.body.data.path }, ctx);
  assert.equal(shown.code, 0, JSON.stringify(shown.body));
  assert.deepEqual(shown.body.data.frontmatter.tags, ["mind-map", "receipt"]);

  const missing = runTool("decide", { title: "Untagged", body: "create must name a tag" }, ctx);
  assert.equal(missing.code, 2, JSON.stringify(missing.body));
});

test("local --import copies home slice into ./.mental", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  mental(home, root, ["journal", "--json", "--title", "Home first", "--resume", "Continue"]);
  const fix = mental(home, root, ["doctor", "--fix-ignore", "--json"]);
  assert.ok(fix.status === 0 || fix.status === 3, fix.stderr || fix.stdout);
  const r = mental(home, root, ["local", "--import", "--json"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.data.where.mode, "local");
  assert.equal(body.data.where.root, join(root, ".mental"));
  assert.equal(existsSync(join(root, ".mental", "journal")), true);
});

test("session-start brief is readable: pick-up line, open needs, decisions, branch, next step — no paths or ids", () => {
  const status = {
    ok: true,
    data: {
      id: "7927a458-75f3-473c-829f-e52c2da124ab",
      root: "C:/Users/dev/.mental/projects/7927a458",
      git: { branch: "main", dirty: true, recent: ["673f332 Redesign the panel", "fbb00fe Fix shims"] },
      resume: "Rewrite the Cursor hook brief",
      latestOutcome: "Panel redesigned",
      attention: [
        { path: "attention/a.md", title: "Verify the Cursor hook", kind: "verify", status: "open" },
        { path: "attention/b.md", title: "Multi-root glance", kind: "concern", status: "open" },
        { path: "attention/c.md", title: "Cross-PC sync", kind: "thread", status: "later" },
      ],
      openDecisions: [{ path: "decisions/d.md", title: "Keep MCP optional", status: "open" }],
    },
  };
  const brief = sessionStartContext(JSON.stringify(status), HOOK_CONTEXT_MAX, "cursor");
  const lines = brief.split("\n");
  assert.match(lines[0], /^# Mental/);
  assert.match(brief, /Pick up here: Rewrite the Cursor hook brief/);
  assert.match(brief, /Last hop: Panel redesigned/);
  assert.match(brief, /Needs you \(2\):\n- check: Verify the Cursor hook\n- concern: Multi-root glance/);
  assert.doesNotMatch(brief, /Cross-PC sync/, "parked-for-later items are not pressed on the agent");
  assert.match(brief, /Open decisions \(1\):\n- Keep MCP optional/);
  assert.match(brief, /Branch: main \(uncommitted changes\) · last commit 673f332 Redesign the panel/);
  assert.match(brief, /--via cursor/);
  assert.doesNotMatch(brief, /7927a458|\.mental\/projects|attention\/a\.md/, "no ids or paths for the agent to wade through");

  const huge = { ok: true, data: { resume: "r".repeat(9000), attention: Array.from({ length: 300 }, (_, i) => ({ title: `item ${i} ${"x".repeat(200)}`, kind: "concern", status: "open" })) } };
  const capped = sessionStartContext(JSON.stringify(huge), 1200, "claude-code");
  assert.ok(capped.length <= 1200, `${capped.length} > 1200`);
  assert.match(capped, /Needs you \(300\):/, "the true count survives trimming");
  assert.match(capped, /more — run `mental heartbeat --json`/);
  assert.match(sessionStartContext("not json"), /unavailable/);
});
