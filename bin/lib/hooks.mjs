/**
 * Optional host hooks. Default off. Merge Mental's commands into user hook
 * files without deleting other entries. Never enable from `mental install`.
 *
 * Two kinds of command, both resolved through PATH so they survive Node reinstalls
 * and nvm switches (the old absolute `hooks/session-start.sh` path did not):
 * - `mental hooks session-start <host>` prints the JSON shape each host documents
 *   for injecting context.
 * - `mental hooks activity <host> <source>` records a prompt, tool, subagent or stop
 *   event on the running Track clock, so Track can tell a person's time from the agent's.
 * A third one exists only while the option `failures` is on: `mental hooks failure claude-code`
 * keeps the error line of a shell command that failed.
 */
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CMD, PKG_ROOT } from "./pkg.mjs";
import { HOST_VIA } from "./via.mjs";
import { claudeConfigDirs, effectiveClaudeEnv } from "./install-skills.mjs";
import { isFeatureOn, isFeatureOnAnywhere } from "./config.mjs";

/** The only shape the session hook accepts for the team line: counts, an age, the user's own paths. */
const HOOK_LINE_RE = /^Team: \d{1,3} teammates? active \(newest \d{1,5}[mh]\)(?: · overlap: [A-Za-z0-9._/@+-]{1,80}(?:, [A-Za-z0-9._/@+-]{1,80}){0,2})? · run mental team show$/;

export const HOOK_MARKER = "mental status --json";
/** Pre-0.12.2 hook script; still shipped so existing hook entries keep working. */
export const HOOK_SCRIPT = join(PKG_ROOT, "hooks", "session-start.sh");

/**
 * True when Cursor runs this hook process. Cursor imports hooks from Claude Code's
 * `settings.json` by default (Settings → Agents → Third-Party Imports), so a
 * Claude-format Mental hook would otherwise run a second time inside Cursor.
 * Both signals must agree: Cursor sets `CURSOR_VERSION` / `CURSOR_PROJECT_DIR`, and its
 * payload carries `cursor_version` or `conversation_id`. The env alone is not enough:
 * Claude Code started from Cursor's terminal may inherit those variables, and its own
 * payload (`session_id`, no `cursor_version`) must still get the brief.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} stdinText hook payload; empty when none arrived
 */
export function isCursorHookProcess(env, stdinText) {
  if (!env?.CURSOR_VERSION && !env?.CURSOR_PROJECT_DIR) return false;
  let payload = null;
  try {
    payload = JSON.parse(stdinText || "null");
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== "object") return true;
  return Boolean(payload.cursor_version || payload.conversation_id);
}

/** Hosts `mental hooks session-start` can run for. */
export const HOOK_HOSTS = [HOST_VIA.claudeCode, HOST_VIA.cursor];

/** Hosts `mental hooks activity` can run for. */
export const ACTIVITY_HOSTS = [HOST_VIA.claudeCode, HOST_VIA.cursor, HOST_VIA.copilot, HOST_VIA.opencode, HOST_VIA.antigravity];

/**
 * Host events that carry an activity ping.
 *
 * Claude Code: the frequent or latency-sensitive pings run in the background (`async`), so a tool
 * call never waits on Mental. `SubagentStop` and `Stop` stay synchronous: they fire once per turn
 * and a background hook can be killed when a `claude -p` run ends, which would lose the turn's end.
 *
 * Cursor gets no `subagentStart`: it is a permission hook, where output that is not valid JSON
 * blocks the spawn. `afterAgentResponse` fires once per assistant message, so mapping it to `stop`
 * would end a busy turn at its first message.
 *
 * Antigravity has no prompt event (`PreInvocation` fires before every model call) and no subagent
 * events, so it gets tool and stop only. OpenCode has no hook files: a plugin watches its event
 * stream instead (`hooks/opencode-mental-track.js`).
 * @type {Record<string, Array<{ event: string, source: string, background?: boolean }>>}
 */
export const ACTIVITY_HOOKS = {
  [HOST_VIA.claudeCode]: [
    { event: "UserPromptSubmit", source: "prompt", background: true },
    { event: "PostToolUse", source: "tool", background: true },
    { event: "SubagentStart", source: "subagent_start", background: true },
    { event: "SubagentStop", source: "subagent_end" },
    { event: "Stop", source: "stop" },
  ],
  [HOST_VIA.cursor]: [
    { event: "beforeSubmitPrompt", source: "prompt" },
    { event: "postToolUse", source: "tool" },
    // `subagentStart` is a permission hook (bad output blocks the subagent), so the end event alone
    // records the run: its `duration_ms` gives the start.
    { event: "subagentStop", source: "subagent_end" },
    { event: "stop", source: "stop" },
  ],
  [HOST_VIA.copilot]: [
    { event: "userPromptSubmitted", source: "prompt" },
    { event: "postToolUse", source: "tool" },
    { event: "subagentStart", source: "subagent_start" },
    { event: "subagentStop", source: "subagent_end" },
    { event: "agentStop", source: "stop" },
  ],
  [HOST_VIA.antigravity]: [
    { event: "PostToolUse", source: "tool" },
    { event: "Stop", source: "stop" },
  ],
};

/** Claude Code event for a tool call that failed. No other host has one that carries the error. */
const FAILURE_EVENT = "PostToolUseFailure";

/** Longest `duration_ms` a hook payload may report; anything longer is treated as bad input. */
const MAX_HOOK_DURATION_MS = 86_400_000;

/** Seconds a host waits on one activity ping before it cancels the command. */
const ACTIVITY_TIMEOUT_SECONDS = 5;

/**
 * Context budget in characters. Claude Code caps injected context at 10,000;
 * the old `.sh` hook capped at 4096 bytes, and the status packet is meant to stay small.
 */
export const HOOK_CONTEXT_MAX = 4000;

/**
 * Hook command line for one host.
 * win32 uses `mental.cmd`: Cursor runs hooks through PowerShell, which may refuse
 * npm's `mental.ps1` shim, and `.cmd` also runs from cmd and Git Bash (Claude Code).
 * @param {string} host
 * @param {string} [platform]
 */
export function hookCommand(host, platform = process.platform) {
  const bin = platform === "win32" ? `${CMD}.cmd` : CMD;
  return `${bin} hooks session-start ${host}`;
}

/**
 * Activity hook command line for one host and source.
 * @param {string} host
 * @param {string} source one of HOOK_SOURCES
 * @param {string} [platform]
 * @example
 * activityCommand("claude-code", "tool", "linux") // "mental hooks activity claude-code tool"
 */
export function activityCommand(host, source, platform = process.platform) {
  const bin = platform === "win32" ? `${CMD}.cmd` : CMD;
  return `${bin} hooks activity ${host} ${source}`;
}

/** What the failure hook runs. @param {string} [platform] */
export function failureCommand(platform = process.platform) {
  return `${platform === "win32" ? `${CMD}.cmd` : CMD} hooks failure ${HOST_VIA.claudeCode}`;
}

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

/** Strict on purpose: removing a user's own hook that merely says "hooks activity" would lose their data. */
const ACTIVITY_COMMAND_RE = new RegExp(`\\bhooks activity (?:${ACTIVITY_HOSTS.join("|")}) [a-z_]+(?:\\s|$)`);

const FAILURE_COMMAND_RE = new RegExp(`\\bhooks failure ${HOST_VIA.claudeCode}(?:\\s|$)`);

function isFailureCommand(cmd) {
  return typeof cmd === "string" && FAILURE_COMMAND_RE.test(cmd);
}

function isActivityCommand(cmd) {
  return typeof cmd === "string" && ACTIVITY_COMMAND_RE.test(cmd);
}

function isSessionStartCommand(cmd) {
  return typeof cmd === "string" && cmd.includes("hooks session-start");
}

function isMentalCommand(cmd) {
  return (
    typeof cmd === "string" &&
    (cmd.includes("mental status") || cmd.includes("session-start.sh") || isSessionStartCommand(cmd) || isActivityCommand(cmd) || isFailureCommand(cmd))
  );
}

function isLegacyCommand(cmd) {
  return isMentalCommand(cmd) && !isSessionStartCommand(cmd) && !isActivityCommand(cmd) && !isFailureCommand(cmd);
}

function entryCommand(entry) {
  return typeof entry === "string" ? entry : entry?.command || entry?.hooks?.[0]?.command;
}

function isMentalEntry(entry) {
  return isMentalCommand(entryCommand(entry));
}

/**
 * Every command in a hook list: Cursor `{ command }` entries and Claude `{ matcher, hooks: [...] }` blocks.
 * @param {unknown} list
 * @returns {string[]}
 */
function commandsIn(list) {
  if (!Array.isArray(list)) return [];
  return list
    .flatMap((e) => (typeof e === "string" ? [e] : [e?.command, ...(Array.isArray(e?.hooks) ? e.hooks.map((h) => h?.command) : [])]))
    .filter((c) => typeof c === "string");
}

/**
 * True when `list` holds a Mental activity command for this host and source.
 * @param {unknown} list
 * @param {string} host
 * @param {string} source
 */
function hasActivityCommand(list, host, source) {
  return commandsIn(list).some((c) => {
    const words = c.trim().split(/\s+/);
    const at = words.indexOf("hooks");
    return at >= 0 && words[at + 1] === "activity" && words[at + 2] === host && words[at + 3] === source;
  });
}

/**
 * Drop Mental commands from Claude-style `[{ matcher, hooks: [...] }]` blocks.
 * @param {unknown} blocks
 */
function withoutMentalBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  return blocks
    .map((block) => {
      if (!Array.isArray(block?.hooks)) return block;
      return { ...block, hooks: block.hooks.filter((h) => !isMentalCommand(h.command)) };
    })
    .filter((block) => !Array.isArray(block?.hooks) || block.hooks.length > 0);
}

/**
 * @param {string} home
 */
export function cursorHooksPath(home) {
  return join(home, ".cursor", "hooks.json");
}

/**
 * Claude Code settings files: `~/.claude/settings.json` plus every managed profile's.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function claudeSettingsPaths(home, env, opts) {
  return claudeConfigDirs(home, env, opts).map((dir) => join(dir, "settings.json"));
}

/** Copilot's home folder: `$COPILOT_HOME` when set, else `~/.copilot`. */
function copilotHome(home, env) {
  return env?.COPILOT_HOME || join(home, ".copilot");
}

/** Shipped OpenCode plugin, with `__MENTAL_COMMAND__` where the `mental` command goes. */
const OPENCODE_PLUGIN_TEMPLATE = join(PKG_ROOT, "hooks", "opencode-mental-track.js");

/**
 * Hosts whose activity hooks live in a file, or a key of a shared file, that Mental owns outright.
 * Mental writes them only while the host is installed and Track is on somewhere,
 * and removes them otherwise. `key` names Mental's entry in a shared JSON file; without it, Mental
 * owns the whole file. `wanted` is the exact content Mental writes.
 * @type {Array<{ host: string, installed: (home: string, env: NodeJS.ProcessEnv) => boolean, file: (home: string, env: NodeJS.ProcessEnv) => string, key?: string, wanted: (platform: string) => string | object }>}
 */
const OWNED_ACTIVITY_HOOKS = [
  {
    host: HOST_VIA.copilot,
    installed: (home, env) => existsSync(copilotHome(home, env)),
    file: (home, env) => join(copilotHome(home, env), "hooks", "mental-track.json"),
    // One file serves every platform: Copilot runs `bash` on Linux and macOS, `powershell` on Windows.
    wanted: () => ({
      version: 1,
      hooks: Object.fromEntries(
        ACTIVITY_HOOKS[HOST_VIA.copilot].map(({ event, source }) => [
          event,
          [
            {
              type: "command",
              bash: activityCommand(HOST_VIA.copilot, source, "linux"),
              powershell: activityCommand(HOST_VIA.copilot, source, "win32"),
              timeoutSec: ACTIVITY_TIMEOUT_SECONDS,
            },
          ],
        ]),
      ),
    }),
  },
  {
    host: HOST_VIA.antigravity,
    // Not `~/.gemini/config`: Mental's own skill setup creates that folder. These only Antigravity makes.
    installed: (home) =>
      ["antigravity", "antigravity-cli", join("config", "hooks.json")].some((p) => existsSync(join(home, ".gemini", p))),
    file: (home) => join(home, ".gemini", "config", "hooks.json"),
    key: "mental-track",
    // Tool events nest handlers under a matcher group; the other events list handlers directly.
    wanted: (platform) => {
      const handler = (source) => ({ type: "command", command: activityCommand(HOST_VIA.antigravity, source, platform), timeout: ACTIVITY_TIMEOUT_SECONDS });
      return { PostToolUse: [{ matcher: ".*", hooks: [handler("tool")] }], Stop: [handler("stop")] };
    },
  },
  {
    host: HOST_VIA.opencode,
    // Not `~/.config/opencode`: Mental's own skill setup creates that folder. These only OpenCode makes.
    installed: (home) =>
      [join(".local", "share", "opencode"), join(".config", "opencode", "opencode.json"), join(".config", "opencode", "opencode.jsonc")].some(
        (p) => existsSync(join(home, p)),
      ),
    file: (home) => join(home, ".config", "opencode", "plugins", "mental-track.js"),
    wanted: (platform) =>
      readFileSync(OPENCODE_PLUGIN_TEMPLATE, "utf8").replace("__MENTAL_COMMAND__", platform === "win32" ? `${CMD}.cmd` : CMD),
  },
];

/**
 * What an owned hook holds now: the text or JSON Mental owns, `undefined` when it is absent, or
 * `null` when its shared file cannot be parsed.
 * @param {(typeof OWNED_ACTIVITY_HOOKS)[number]} def
 * @param {string} home
 * @param {NodeJS.ProcessEnv} env
 */
function ownedCurrent(def, home, env) {
  const file = def.file(home, env);
  if (!existsSync(file)) return undefined;
  if (typeof def.wanted("linux") === "string") return readFileSync(file, "utf8");
  const json = readJson(file, undefined);
  if (json === null) return null;
  return def.key ? json?.[def.key] : json;
}

function sameContent(a, b) {
  return typeof a === "string" || typeof b === "string" ? a === b : JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Write or remove one owned hook. Returns the file it changed, or null when nothing changed.
 * @param {(typeof OWNED_ACTIVITY_HOOKS)[number]} def
 * @param {string} home
 * @param {NodeJS.ProcessEnv} env
 * @param {string | object | undefined} content `undefined` removes Mental's hook
 */
function setOwned(def, home, env, content) {
  const file = def.file(home, env);
  if (def.key) {
    const json = readJson(file, {});
    if (content === undefined) {
      if (!existsSync(file) || json?.[def.key] === undefined) return null;
      delete json[def.key];
    } else {
      json[def.key] = content;
    }
    writeJson(file, json);
    return file;
  }
  if (content === undefined) {
    if (!existsSync(file)) return null;
    rmSync(file, { force: true });
    return file;
  }
  if (typeof content === "string") {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  } else {
    writeJson(file, content);
  }
  return file;
}

/**
 * Whether Mental's activity entries belong in the hook files: only while Track is on for some
 * project. Each entry starts a process on every prompt or tool call, which buys nothing with Track off.
 * @param {string} home
 */
export function activityHooksWanted(home) {
  return isFeatureOnAnywhere(home, "track");
}

/**
 * Write (or rewrite) Mental's session-start entries, and its activity entries while Track is on
 * somewhere (`activityHooksWanted`); with Track off everywhere it removes Mental's activity entries.
 * Replaces older Mental entries, so running it again migrates a pre-0.12.2 `.sh` install, or a
 * session-start-only install from before activity hooks, in place. User hooks on the same events
 * stay untouched. Claude Code gets SessionStart (not PreCompact): matcher "" also fires after
 * compaction, and PreCompact stdout never reaches the model.
 * @param {string} home
 * @param {{ platform?: string, env?: NodeJS.ProcessEnv, extraDirs?: string[] }} [opts]
 */
export function enableHooks(home, { platform = process.platform, env, extraDirs } = {}) {
  const hookEnv = effectiveClaudeEnv(home, env, platform);
  const activity = activityHooksWanted(home);
  /** @type {string[]} */
  const written = [];

  const cursorFile = cursorHooksPath(home);
  const cursor = readJson(cursorFile, { version: 1, hooks: {} });
  if (!cursor) {
    return { ok: false, error: { code: "hooks-parse", message: `Could not parse ${cursorFile}` } };
  }
  /** @type {Array<[string, any]>} */
  const claudes = [];
  for (const claudeFile of claudeSettingsPaths(home, env, { extraDirs, platform })) {
    const claude = readJson(claudeFile, {});
    if (!claude) {
      return { ok: false, error: { code: "hooks-parse", message: `Could not parse ${claudeFile}` } };
    }
    claudes.push([claudeFile, claude]);
  }
  for (const def of OWNED_ACTIVITY_HOOKS) {
    if (def.key && def.installed(home, hookEnv) && ownedCurrent(def, home, hookEnv) === null) {
      return { ok: false, error: { code: "hooks-parse", message: `Could not parse ${def.file(home, hookEnv)}` } };
    }
  }

  cursor.version = cursor.version || 1;
  cursor.hooks = cursor.hooks || {};
  const sessionStart = Array.isArray(cursor.hooks.sessionStart) ? cursor.hooks.sessionStart : [];
  cursor.hooks.sessionStart = [
    ...sessionStart.filter((e) => !isMentalEntry(e)),
    { command: hookCommand(HOST_VIA.cursor, platform) },
  ];
  stripCursorActivity(cursor);
  if (activity) {
    for (const { event, source } of ACTIVITY_HOOKS[HOST_VIA.cursor]) {
      cursor.hooks[event] = [
        ...(cursor.hooks[event] || []),
        { command: activityCommand(HOST_VIA.cursor, source, platform), timeout: ACTIVITY_TIMEOUT_SECONDS },
      ];
    }
  }
  writeJson(cursorFile, cursor);
  written.push(cursorFile);

  for (const [claudeFile, claude] of claudes) {
    claude.hooks = claude.hooks || {};
    claude.hooks.SessionStart = [
      ...withoutMentalBlocks(claude.hooks.SessionStart),
      { matcher: "", hooks: [{ type: "command", command: hookCommand(HOST_VIA.claudeCode, platform) }] },
    ];
    if (Array.isArray(claude.hooks.PreCompact)) {
      claude.hooks.PreCompact = withoutMentalBlocks(claude.hooks.PreCompact);
      if (claude.hooks.PreCompact.length === 0) delete claude.hooks.PreCompact;
    }
    stripClaudeActivity(claude);
    for (const { event, source, background } of activity ? ACTIVITY_HOOKS[HOST_VIA.claudeCode] : []) {
      claude.hooks[event] = [
        ...(claude.hooks[event] || []),
        {
          matcher: "",
          hooks: [
            {
              type: "command",
              command: activityCommand(HOST_VIA.claudeCode, source, platform),
              timeout: ACTIVITY_TIMEOUT_SECONDS,
              ...(background ? { async: true } : {}),
            },
          ],
        },
      ];
    }
    if (isFeatureOn(home, "failures", null)) {
      claude.hooks[FAILURE_EVENT] = [
        ...(claude.hooks[FAILURE_EVENT] || []),
        { matcher: "Bash", hooks: [{ type: "command", command: failureCommand(platform), timeout: ACTIVITY_TIMEOUT_SECONDS, async: true }] },
      ];
    }
    writeJson(claudeFile, claude);
    written.push(claudeFile);
  }

  /** @type {string[]} */
  const owned = [];
  for (const def of OWNED_ACTIVITY_HOOKS) {
    const want = activity && def.installed(home, hookEnv);
    const file = setOwned(def, home, hookEnv, want ? def.wanted(platform) : undefined);
    if (file) written.push(file);
    if (want) owned.push(def.host);
  }

  return {
    ok: true,
    written,
    commands: {
      [HOST_VIA.cursor]: hookCommand(HOST_VIA.cursor, platform),
      [HOST_VIA.claudeCode]: hookCommand(HOST_VIA.claudeCode, platform),
    },
    activity: {
      ...Object.fromEntries(
        HOOK_HOSTS.map((host) => [
          host,
          activity ? ACTIVITY_HOOKS[host].map(({ event, source }) => ({ event, command: activityCommand(host, source, platform) })) : [],
        ]),
      ),
      ...Object.fromEntries(
        owned.map((host) => [
          host,
          host === HOST_VIA.opencode
            ? [{ event: "plugin", command: OWNED_ACTIVITY_HOOKS.find((d) => d.host === host).file(home, hookEnv) }]
            : ACTIVITY_HOOKS[host].map(({ event, source }) => ({ event, command: activityCommand(host, source, platform) })),
        ]),
      ),
    },
  };
}

/**
 * True when consented hooks need rewriting: a file still runs the pre-0.12.2 `.sh`
 * script or raw `mental status`, a Claude Code profile or an existing `~/.cursor` has no session-start entry,
 * or the activity entries do not match Track. With Track on somewhere, an install that has
 * Mental entries must hold every activity entry; with Track off everywhere, it must hold none.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function hooksNeedRewrite(home, env, opts) {
  const hookEnv = effectiveClaudeEnv(home, env, opts?.platform);
  const activity = activityHooksWanted(home);
  const cursor = readJson(cursorHooksPath(home), null);
  if (existsSync(dirname(cursorHooksPath(home))) && !commandsIn(cursor?.hooks?.sessionStart).some(isSessionStartCommand)) return true;
  if (cursor?.hooks && typeof cursor.hooks === "object") {
    const cursorEvents = ACTIVITY_HOOKS[HOST_VIA.cursor];
    const mental = ["sessionStart", ...cursorEvents.map((h) => h.event)]
      .flatMap((key) => commandsIn(cursor.hooks[key]))
      .filter(isMentalCommand);
    if (mental.some(isLegacyCommand)) return true;
    if (!activity && mental.some(isActivityCommand)) return true;
    if (activity && mental.length && cursorEvents.some(({ event, source }) => !hasActivityCommand(cursor.hooks[event], HOST_VIA.cursor, source))) {
      return true;
    }
  }
  const claudeEvents = ACTIVITY_HOOKS[HOST_VIA.claudeCode];
  for (const file of claudeSettingsPaths(home, env, opts)) {
    const claude = readJson(file, null);
    const commands = ["SessionStart", "PreCompact"].flatMap((key) => commandsIn(claude?.hooks?.[key]));
    if (commands.some(isLegacyCommand)) return true;
    if (!commands.some(isSessionStartCommand)) return true;
    const hooks = claude?.hooks && typeof claude.hooks === "object" ? claude.hooks : {};
    if (commandsIn(hooks[FAILURE_EVENT]).some(isFailureCommand) !== isFeatureOn(home, "failures", null)) return true;
    if (!activity && claudeEvents.flatMap(({ event }) => commandsIn(hooks[event])).some(isActivityCommand)) return true;
    if (activity && claudeEvents.some(({ event, source }) => !hasActivityCommand(hooks[event], HOST_VIA.claudeCode, source))) {
      return true;
    }
  }
  for (const def of OWNED_ACTIVITY_HOOKS) {
    if (!def.installed(home, hookEnv)) continue;
    const current = ownedCurrent(def, home, hookEnv);
    // An unparseable shared file is the user's to fix; `hooks on` reports it instead of overwriting.
    if (current === null) continue;
    if (activity ? !sameContent(current, def.wanted(process.platform)) : current !== undefined) return true;
  }
  return false;
}

/**
 * Remove only Mental hook entries. Leave the rest of the files intact.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], platform?: string }} [opts]
 */
export function disableHooks(home, env, opts) {
  const hookEnv = effectiveClaudeEnv(home, env, opts?.platform);
  /** @type {string[]} */
  const written = [];

  const cursorFile = cursorHooksPath(home);
  const cursor = readJson(cursorFile, null);
  if (cursor?.hooks) {
    if (Array.isArray(cursor.hooks.sessionStart)) {
      cursor.hooks.sessionStart = cursor.hooks.sessionStart.filter((e) => !isMentalEntry(e));
    }
    stripCursorActivity(cursor);
    writeJson(cursorFile, cursor);
    written.push(cursorFile);
  }

  for (const claudeFile of claudeSettingsPaths(home, env, { ...opts, persist: false })) {
    const claude = readJson(claudeFile, null);
    if (!claude?.hooks) continue;
    for (const key of ["SessionStart", "PreCompact"]) {
      if (!Array.isArray(claude.hooks[key])) continue;
      claude.hooks[key] = withoutMentalBlocks(claude.hooks[key]);
    }
    stripClaudeActivity(claude);
    writeJson(claudeFile, claude);
    written.push(claudeFile);
  }

  for (const def of OWNED_ACTIVITY_HOOKS) {
    // A shared file that cannot be parsed is left alone rather than overwritten.
    if (def.key && ownedCurrent(def, home, hookEnv) === null) continue;
    const file = setOwned(def, home, hookEnv, undefined);
    if (file) written.push(file);
  }

  return { ok: true, written };
}

/**
 * Remove Mental's activity entries from a Cursor hooks object, and any event list that only they filled.
 * @param {{ hooks: Record<string, unknown> }} cursor
 */
function stripCursorActivity(cursor) {
  for (const { event } of ACTIVITY_HOOKS[HOST_VIA.cursor]) {
    if (!Array.isArray(cursor.hooks[event])) continue;
    cursor.hooks[event] = cursor.hooks[event].filter((e) => !isMentalEntry(e));
    // An empty list we added would only be clutter in the user's file.
    if (cursor.hooks[event].length === 0) delete cursor.hooks[event];
  }
}

/**
 * Remove Mental's activity and failure blocks from a Claude Code settings object, and any event list that only they filled.
 * @param {{ hooks: Record<string, unknown> }} claude
 */
function stripClaudeActivity(claude) {
  for (const event of [...ACTIVITY_HOOKS[HOST_VIA.claudeCode].map((h) => h.event), FAILURE_EVENT]) {
    if (!Array.isArray(claude.hooks[event])) continue;
    claude.hooks[event] = withoutMentalBlocks(claude.hooks[event]);
    if (claude.hooks[event].length === 0) delete claude.hooks[event];
  }
}

/**
 * Host for a hook run that named none (the legacy `.sh` entry), from the stdin
 * payload's `hook_event_name`: Claude Code uses PascalCase, Cursor camelCase.
 * @param {string} stdinText
 * @returns {{ host: string | null, event: string | null }}
 */
export function detectHookHost(stdinText) {
  let event = null;
  try {
    const parsed = JSON.parse(stdinText);
    event = typeof parsed?.hook_event_name === "string" ? parsed.hook_event_name : null;
  } catch {
    event = null;
  }
  if (event === "SessionStart" || event === "PreCompact") return { host: HOST_VIA.claudeCode, event };
  if (event === "sessionStart") return { host: HOST_VIA.cursor, event };
  return { host: null, event };
}

/**
 * Directory of the project a hook fired in, from the stdin payload and the environment.
 * Cursor runs user-level hooks from `~/.cursor/`, so its own working directory is wrong;
 * the payload names the workspace. Claude Code's payload `cwd` follows the session into a worktree.
 * Returns null when nothing names a directory, so the caller falls back to its own.
 * `durationMs` is the payload's `duration_ms` when it is a positive number of at most one day,
 * otherwise null: the payload is host input, and a bad value must not invent busy time.
 * @param {string} stdinText hook payload; empty when none arrived
 * @param {NodeJS.ProcessEnv} env
 * `injected` is true for a prompt the host wrote itself: a Claude Code `<task-notification>`, or a
 * message that another T3 Code agent sent into this thread.
 * `transcriptPath` is Claude Code's `transcript_path`, or null.
 * @returns {{ dir: string | null, agentId: string | null, durationMs: number | null, injected: boolean, transcriptPath: string | null }}
 */
export function hookPayloadContext(stdinText, env) {
  let payload = null;
  try {
    payload = JSON.parse(stdinText || "null");
  } catch {
    payload = null;
  }
  const obj = payload && typeof payload === "object" ? payload : {};
  const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  // Cursor names the workspace in `workspace_roots`, Antigravity in `workspacePaths`.
  const root = Array.isArray(obj.workspace_roots)
    ? str(obj.workspace_roots[0])
    : Array.isArray(obj.workspacePaths)
      ? str(obj.workspacePaths[0])
      : null;
  // Cursor's tool events name it `duration`; its subagent events are documented as `duration_ms`.
  const ms = obj.duration_ms ?? obj.duration;
  // Antigravity runs a subagent in its own conversation; only the root conversation is the main thread.
  const conversation = str(obj.conversationId);
  const agyChild = conversation && str(obj.rootConversationId) && conversation !== str(obj.rootConversationId);
  return {
    dir: str(obj.cwd) || root || str(env?.CLAUDE_PROJECT_DIR) || str(env?.CURSOR_PROJECT_DIR),
    // Claude Code and OpenCode's plugin send `agent_id`, Cursor `subagent_id`, Copilot `agentId`.
    agentId: str(obj.agent_id) || str(obj.subagent_id) || str(obj.agentId) || (agyChild ? conversation : null),
    durationMs: typeof ms === "number" && Number.isFinite(ms) && ms > 0 && ms <= MAX_HOOK_DURATION_MS ? ms : null,
    // Claude Code delivers the end of background work as a prompt; T3 Code labels a message that
    // another agent sent. No person typed either.
    injected: typeof obj.prompt === "string" && INJECTED_PROMPT_RE.test(obj.prompt.trimStart()),
    transcriptPath: str(obj.transcript_path),
  };
}

/**
 * The failed shell command in a Claude Code payload, or null when it is another tool, when the user
 * stopped it, or when a part is missing.
 * @param {string} stdinText
 * @returns {{ sessionId: string, command: string, output: string } | null}
 */
export function failedCommand(stdinText) {
  let p;
  try {
    p = JSON.parse(stdinText || "null");
  } catch {
    return null;
  }
  if (!p || p.hook_event_name !== FAILURE_EVENT || p.tool_name !== "Bash" || p.is_interrupt === true) return null;
  const command = p.tool_input?.command;
  if (typeof command !== "string" || typeof p.error !== "string" || typeof p.session_id !== "string") return null;
  return { sessionId: p.session_id, command, output: p.error };
}

const INJECTED_PROMPT_RE = /^(?:<task-notification>|\[T3 Code: the agent in T3 thread "[^"\n]{1,100}" sent this message, not the user\.\])/;

/** How much of the end of a Claude Code transcript `systemPromptAt` reads. */
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

/**
 * When the turn that a Claude Code `stop` ends was opened by Claude Code itself (a cron prompt, a
 * loop wakeup, a task notification), the time that opening prompt arrived, in epoch ms. Otherwise null.
 *
 * `UserPromptSubmit` carries no sign of who sent a prompt, and the prompt reaches the transcript only
 * after that hook ran, so the check runs at `stop`. Only the entry that opens a turn has `promptSource`
 * (`typed`, `sdk` or `system`); skill bodies and summaries after it do not. A missing, unreadable or
 * foreign transcript gives null, so a failed read never changes a row.
 * @param {string | null} transcriptPath
 * @returns {number | null}
 */
export function systemPromptAt(transcriptPath) {
  if (!transcriptPath) return null;
  let text;
  try {
    const fd = openSync(transcriptPath, "r");
    try {
      const size = fstatSync(fd).size;
      const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
      const buf = Buffer.alloc(length);
      readSync(fd, buf, 0, length, size - length);
      text = buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"promptSource"')) continue;
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (entry?.type !== "user" || entry.isSidechain || typeof entry.promptSource !== "string") continue;
    if (entry.promptSource !== "system") return null;
    const ms = Date.parse(entry.timestamp);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * What an activity hook prints for its host. Claude Code reads plain stdout from `UserPromptSubmit`
 * as context for the model, so it gets nothing. Cursor's `beforeSubmitPrompt` documents a
 * `continue` answer; the other events need no output.
 * @param {string | null} host
 * @param {string} source
 */
export function activityOutput(host, source) {
  if (host === HOST_VIA.cursor && source === "prompt") return JSON.stringify({ continue: true });
  // Antigravity logs any output that is not a JSON decision; an empty object is "no decision".
  if (host === HOST_VIA.antigravity) return "{}";
  return "";
}

const TRIM_STEPS = [
  { items: 10, chars: 400 },
  { items: 5, chars: 200 },
  { items: 3, chars: 120 },
  { items: 1, chars: 80 },
];

function trimValue(value, step) {
  if (typeof value === "string") {
    return value.length > step.chars ? `${value.slice(0, step.chars - 1)}…` : value;
  }
  if (Array.isArray(value)) {
    const kept = value.slice(0, step.items).map((v) => trimValue(v, step));
    if (value.length > step.items) kept.push(`… ${value.length - step.items} more`);
    return kept;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimValue(v, step)]));
  }
  return value;
}

/**
 * Serialize JSON within `max` characters without cutting it mid-token: long arrays
 * and strings are shortened step by step, and the result is marked `truncated`.
 * @param {unknown} value
 * @param {number} max
 */
export function fitJson(value, max) {
  const full = JSON.stringify(value);
  if (full.length <= max) return full;
  for (const step of TRIM_STEPS) {
    const trimmed = trimValue(value, step);
    const text = JSON.stringify(
      trimmed && typeof trimmed === "object" && !Array.isArray(trimmed) ? { truncated: true, ...trimmed } : trimmed,
    );
    if (text.length <= max) return text;
  }
  return JSON.stringify({ truncated: true, hint: `run \`${CMD} status --json\`` });
}

const NEED_WORD = { verify: "check", concern: "concern", direction: "direction", thread: "thread" };

/**
 * Context text injected at session start: a short brief an agent can act on,
 * built from `mental status --json` output. It leads with where to pick up,
 * lists what needs the person (not items parked for later) and open decisions,
 * and names the next command with the host's `--via` token. Paths and ids stay
 * out; the agent asks the CLI for detail. Lists are cut to fit `max`, keeping
 * their true counts.
 * @param {string} statusText
 * @param {number} [max]
 * @param {string | null} [host] `--via` token for the next-step line
 * @example
 * sessionStartContext(statusJson, 4000, "cursor")
 * // "# Mental — where this repo stands\nPick up here: …\nNeeds you (2):\n- check: …"
 */
export function sessionStartContext(statusText, max = HOOK_CONTEXT_MAX, host = null) {
  const head = "# Mental — where this repo stands";
  const unavailable = `${head}\nMental is unavailable here; run \`${CMD} heartbeat --json\`.`;
  let d;
  try {
    d = JSON.parse(statusText)?.data;
  } catch {
    return unavailable;
  }
  if (!d || typeof d !== "object") return unavailable;
  const line = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const needs = (Array.isArray(d.attention) ? d.attention : []).filter((x) => x && x.status !== "later" && x.status !== "resolved");
  const needsTotal = typeof d.needYouCount === "number" ? Math.max(needs.length, d.needYouCount) : needs.length;
  const decisions = Array.isArray(d.openDecisions) ? d.openDecisions : [];
  const decisionsTotal = typeof d.openDecisionCount === "number" ? Math.max(decisions.length, d.openDecisionCount) : decisions.length;
  const git = d.git && typeof d.git === "object" ? d.git : null;
  const via = host ? `--via ${host}` : "--via <your host>";
  const next = `Next: run \`${CMD} heartbeat --json\` for the full picture; record with \`${CMD} park|attention|decide … ${via}\`.`;

  /** Build the brief with lists cut to `room` items each and text clipped to `clip` characters. */
  const build = (room, clip) => {
    const cut = (s) => (s.length > clip ? `${s.slice(0, clip - 1)}…` : s);
    const list = (label, items, fmt, total = items.length) => {
      if (!total) return [];
      const shown = items.slice(0, room).map((x) => `- ${cut(fmt(x))}`);
      const more = Math.max(0, total - shown.length);
      return [`${label} (${total}):`, ...shown, ...(more > 0 ? [`- … ${more} more — run \`${CMD} heartbeat --json\``] : [])];
    };
    const out = [head];
    out.push(d.resume ? `Pick up here: ${cut(line(d.resume))}` : "Pick up here: no resume point yet; park when you pause.");
    if (d.latestOutcome) out.push(`Last hop: ${cut(line(d.latestOutcome))}`);
    out.push(...list("Needs you", needs, (x) => `${NEED_WORD[x.kind] || x.kind || "item"}: ${line(x.title)}`, needsTotal));
    out.push(...(decisionsTotal ? list("Open decisions", decisions, (x) => line(x.title), decisionsTotal) : ["Open decisions: none"]));
    if (git?.branch) {
      const recent = Array.isArray(git.recent) && git.recent[0] ? ` · last commit ${cut(line(git.recent[0]))}` : "";
      out.push(`Branch: ${git.branch}${git.dirty ? " (uncommitted changes)" : ""}${recent}`);
    }
    // Built by `mental status` from a strict character set; it never holds a teammate's sentence.
    if (typeof d.teamLine === "string" && HOOK_LINE_RE.test(d.teamLine)) out.push(d.teamLine);
    out.push(next);
    return out.join("\n");
  };
  for (const [room, clip] of [[8, 400], [5, 200], [3, 120], [1, 60], [0, 40]]) {
    const text = build(room, clip);
    if (text.length <= max) return text;
  }
  return `${head}\n${next}`.slice(0, max);
}

/**
 * Hook stdout in the shape each host documents.
 * Claude Code: `hookSpecificOutput.additionalContext`. Cursor: `additional_context`.
 * Unknown host: the bare context JSON, as the `.sh` hook printed.
 * Claude PreCompact: empty, since that event does not inject context.
 * @param {{ host: string | null, event?: string | null, statusText: string, max?: number }} opts
 */
export function sessionStartOutput({ host, event = null, statusText, max = HOOK_CONTEXT_MAX }) {
  if (event === "PreCompact") return "";
  const context = sessionStartContext(statusText, max, host);
  if (host === HOST_VIA.claudeCode) {
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } });
  }
  if (host === HOST_VIA.cursor) return JSON.stringify({ additional_context: context });
  try {
    return fitJson(JSON.parse(statusText), max);
  } catch {
    return "";
  }
}
