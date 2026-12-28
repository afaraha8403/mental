/**
 * `mental hooks on|off` — optional host hooks (session start and Track activity). Default off.
 * `mental hooks session-start [claude-code|cursor]` — what the session-start hooks run.
 * `mental hooks activity <claude-code|cursor> <source>` — what the activity hooks run.
 * `mental hooks failure claude-code` — what the failure hook runs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  activityOutput,
  disableHooks,
  enableHooks,
  failedCommand,
  detectHookHost,
  ACTIVITY_HOSTS,
  HOOK_HOSTS,
  hookPayloadContext,
  systemPromptAt,
  isCursorHookProcess,
  sessionStartOutput,
} from "../lib/hooks.mjs";
import { HOST_VIA } from "../lib/via.mjs";
import { claudeDirFlags } from "../lib/install-skills.mjs";
import { isFeatureOn, isFeatureOnAnywhere, setFeature } from "../lib/config.mjs";
import { printResult, EXIT_USAGE } from "../lib/output.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { assertLocalIgnorable } from "../lib/ignore.mjs";
import { HOOK_SOURCES } from "../lib/track-durations.mjs";
import { canWriteTime, recordHookActivity, TOOL_PING_DEBOUNCE_MS } from "../lib/time.mjs";
import { writeAtomic } from "../lib/atomic.mjs";
import { pathKey } from "../lib/file-stamp.mjs";
import { cacheMentalDir } from "../lib/watermark.mjs";

/** How long a host-less run waits for the hook payload on stdin. */
const STDIN_WAIT_MS = 500;
/** How long an activity ping waits for the payload. It only fills in details, so it gives up sooner. */
const ACTIVITY_STDIN_WAIT_MS = 200;

export async function cmdHooks(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const action = (args.rest[0] || "").toLowerCase();
  if (action === "session-start") return runSessionStart(args, io);
  if (action === "activity") return runActivity(args, io);
  if (action === "failure") return runFailure(args, io);

  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  if (!home) {
    printResult(stdout, args, false, undefined, {
      code: "no-home",
      message: "HOME is unset; Mental will not write hooks.",
    });
    return 1;
  }

  if (action !== "on" && action !== "off") {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "mental hooks on|off  (default off; install does not enable hooks)",
    });
    return EXIT_USAGE;
  }

  const env = args.env ?? process.env;
  const extraDirs = claudeDirFlags(args);
  const result = action === "on" ? enableHooks(home, { env, extraDirs }) : disableHooks(home, env, { extraDirs });
  if (!result.ok) {
    printResult(stdout, args, false, undefined, result.error);
    return 1;
  }
  setFeature(home, "hooks", action, { all: true });
  printResult(
    stdout,
    args,
    true,
    { action, ...result },
    undefined,
    () => `hooks ${action}: ${result.written.join(", ") || "nothing to change"}`,
  );
  return 0;
}

/**
 * Print status as the host's hook output. It writes nothing to the bundle. Always exits 0: a failing hook must
 * never block the host's session from starting.
 */
async function runSessionStart(args, io) {
  const stdout = io.stdout ?? process.stdout;
  const named = (args.rest[1] || "").toLowerCase();
  let host = HOOK_HOSTS.includes(named) ? named : null;
  let event = null;
  const env = args.env ?? process.env;
  // Read the payload only when it can change the answer: no host named, or a Claude hook under Cursor's env.
  const needsPayload = !named || (host === HOST_VIA.claudeCode && (env.CURSOR_VERSION || env.CURSOR_PROJECT_DIR));
  const stdinText = needsPayload ? await readStdin(io.stdin, STDIN_WAIT_MS) : "";
  if (!named) ({ host, event } = detectHookHost(stdinText));
  // Cursor's own sessionStart entry already injects the brief; the imported Claude copy stays silent.
  if (host === HOST_VIA.claudeCode && isCursorHookProcess(env, stdinText)) return 0;

  let statusText = "";
  try {
    const sink = { write: (chunk) => ((statusText += String(chunk)), true) };
    // Loaded here, not at the top: `hooks activity` runs on every tool call and needs none of it.
    const { printSessionStatus } = await import("./status.mjs");
    printSessionStatus(args, sink);
  } catch {
    statusText = "";
  }
  const out = sessionStartOutput({ host, event, statusText });
  if (out) stdout.write(`${out}\n`);
  return 0;
}

/**
 * Record one host hook event on the running Track clock: `mental hooks activity <host> <source>`.
 *
 * Fail open, always: it exits 0 whatever goes wrong. Exit code 2 would block a Claude Code prompt
 * or a Cursor action, and a slow or noisy ping would tax every tool call. Claude Code gets no
 * output at all (its `UserPromptSubmit` stdout is read as context for the model).
 * It skips quietly when tracking is off, no clock runs, the project is unknown, the database is
 * locked, or a Claude Code hook fires inside Cursor (Cursor's own entry records that event).
 * It never starts or stops a clock.
 */
async function runActivity(args, io) {
  const stdout = io.stdout ?? process.stdout;
  const host = (args.rest[1] || "").toLowerCase();
  const source = (args.rest[2] || "").toLowerCase();
  if (!ACTIVITY_HOSTS.includes(host) || !HOOK_SOURCES.has(source)) return 0;
  try {
    await recordFromHook(args, io, host, source);
  } catch {
    // A hook must never fail the host's action.
  }
  // Printed even when nothing was recorded: the host waits on this answer, not on the ping.
  const out = activityOutput(host, source);
  if (out) stdout.write(`${out}\n`);
  return 0;
}

async function recordFromHook(args, io, host, source) {
  const env = args.env ?? process.env;
  const home = args.home ?? env.HOME ?? env.USERPROFILE ?? null;
  // Hooks fire on every tool call. With Track on nowhere there is nothing to record, so skip before
  // resolving the project (which runs git).
  if (!home || !isFeatureOnAnywhere(home, "track")) return;

  const stdinText = await readStdin(io.stdin, ACTIVITY_STDIN_WAIT_MS);
  if (host === HOST_VIA.claudeCode && isCursorHookProcess(env, stdinText)) return;

  const { dir, agentId, durationMs, injected, transcriptPath } = hookPayloadContext(stdinText, env);
  const cwd = dir || args.cwd || process.cwd();
  // Nearly every tool ping lands inside the debounce. Answer those from one small file, before git
  // and the database. The database still has the last word on a ping that gets past it.
  const stamp = join(cacheMentalDir(home, env), `ping-${pathKey(cwd)}`);
  if (source === "tool" && isFreshPing(stamp)) return;
  const resolved = resolveBundle({ cwd, home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok || !canWriteTime(resolved.data) || !isFeatureOn(home, "track", resolved.data.id || null)) return;
  // Same gate as `mental track`: hours never land in a git-tracked project folder.
  if (resolved.data.mode === "local" && !assertLocalIgnorable(resolved.data.gitRoot || cwd, { env }).ok) return;
  const stored = source === "prompt" && injected ? "notify" : source;
  const notifyPromptAt =
    host === HOST_VIA.claudeCode && source === "stop" && !agentId ? systemPromptAt(transcriptPath) : null;
  const result = recordHookActivity(resolved.data.root, { source: stored, agentId, spanMs: durationMs, notifyPromptAt });
  if (result.ok && result.recorded) writeAtomic(stamp, String(Date.now()), { waitMs: 0 });
}

/**
 * Keep the error line of a shell command that failed. Fail open like the activity ping: it always
 * exits 0 and prints nothing, because exit code 2 or any output would reach the model.
 */
async function runFailure(args, io) {
  try {
    const env = args.env ?? process.env;
    const home = args.home ?? env.HOME ?? env.USERPROFILE ?? null;
    if (!home || !isFeatureOn(home, "failures", null)) return 0;
    const stdinText = await readStdin(io.stdin, STDIN_WAIT_MS);
    const failed = isCursorHookProcess(env, stdinText) ? null : failedCommand(stdinText);
    if (!failed) return 0;
    const cwd = hookPayloadContext(stdinText, env).dir || args.cwd || process.cwd();
    const resolved = resolveBundle({ cwd, home, env, dir: args.dir ?? null, write: false });
    if (!resolved.ok) return 0;
    const [{ catalogRoot }, { recordFailure }] = await Promise.all([import("../lib/heartbeat.mjs"), import("../lib/failures.mjs")]);
    const root = catalogRoot(resolved.data);
    if (root) recordFailure({ where: { ...resolved.data, root }, home, env, ...failed });
  } catch {
    // A hook must never fail the host's action.
  }
  return 0;
}

/** True when a ping from this folder was stored less than one debounce ago. */
function isFreshPing(stamp) {
  try {
    const age = Date.now() - Number(readFileSync(stamp, "utf8") || NaN);
    return age >= 0 && age < TOOL_PING_DEBOUNCE_MS;
  } catch {
    return false;
  }
}

/**
 * @param {NodeJS.ReadableStream | undefined} stdin
 * @param {number} ms
 * @returns {Promise<string>}
 */
function readStdin(stdin, ms) {
  if (!stdin || /** @type {any} */ (stdin).isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    let text = "";
    const done = () => {
      clearTimeout(timer);
      stdin.removeListener("data", onData);
      stdin.removeListener("end", done);
      stdin.removeListener("error", done);
      /** @type {any} */ (stdin).pause?.();
      /** @type {any} */ (stdin).unref?.();
      resolve(text);
    };
    const onData = (chunk) => {
      text += String(chunk);
    };
    const timer = setTimeout(done, ms);
    stdin.on("data", onData);
    stdin.once("end", done);
    stdin.once("error", done);
  });
}
