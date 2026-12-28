/**
 * Failure memory (option `failures`, off by default). A Claude Code hook hands over each shell command
 * that failed. Mental keeps only a redacted error line per kind of failure, counts the sessions that hit
 * it, and offers the ones that came back as a possible note. The store is a cache file on this
 * computer: it is never synced, backed up or sent.
 */
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { withFileLock, writeAtomic } from "./atomic.mjs";
import { isFeatureOn } from "./config.mjs";
import { bundleKey, isJudged, sha } from "./judged.mjs";
import { INJECTIONISH, loadEnvSecretValues, redactForModel } from "./redact.mjs";
import { cacheMentalDir } from "./watermark.mjs";

const STORE_VERSION = 1;
const MAX_KINDS = 200;
const MAX_SESSIONS = 20;
const KEEP_MS = 60 * 86400000;
const LINE_CHARS = 240;
/** Only the start and the end of long output are read. The error is nearly always in one of them. */
const OUTPUT_CHARS = 20_000;
const LOCK_WAIT_MS = 150;
/** A failure in one session is normal work. The same one in another session is something to remember. */
const REPEATED_IN = 2;

const TELLING = /\b(?:\w*error|errno|fatal|fail(?:ed|ure)?|cannot|can't|could not|unable|denied|refused|forbidden|unauthori[sz]ed|not (?:found|recognized|supported|permitted|allowed)|no such|no rule to|does(?: not|n't) exist|undefined|in use|abort(?:ed)?|killed|out of memory|segmentation fault|missing|invalid|unknown|unexpected|timed? ?out|panic|exception|must|requires?)\b/i;
/** Lines that say that something failed but not what. */
const EMPTY_TALK = /^(?:exit (?:code|status)[: ]*\d*|npm (?:err!|error) (?:code|errno|a complete log|path|command)\b.*|error: ?|command failed.*|.*\b(?:\d+ )?(?:tests?|failures?|failing|failed):? ?\d*)$/i;

/**
 * @typedef {{ key: string, program: string, message: string, count: number, sessions: string[], first: string, last: string }} Failure
 *   `sessions` are hashes, so the file does not name a session.
 */

/** @param {{ id?: string | null, root: string }} where @param {string} home @param {NodeJS.ProcessEnv} env */
const storeFile = (where, home, env) => join(cacheMentalDir(home, env), `${bundleKey(where)}.failures.json`);

/** @param {string} file @returns {Failure[]} */
function load(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const isFailure = (f) => f && typeof f.key === "string" && typeof f.message === "string" && typeof f.program === "string" && Array.isArray(f.sessions) && typeof f.last === "string";
    return parsed.version === STORE_VERSION && Array.isArray(parsed.failures) ? parsed.failures.filter(isFailure) : [];
  } catch {
    return [];
  }
}

/** Parts of a shell line that run no program of their own. */
const SHELL_ONLY = /^(?:(?:cd|export|set|source|\.|for|case|function)\s|(?:true|false|:|fi|done|esac|then|else|do|\)|\})(?:\s|$|\)))/;

/**
 * The program a shell line runs, with its subcommand: `npm test`, `git push`, `node`. Arguments are left out.
 * @param {string} command
 */
export function programOf(command) {
  const first = command
    .split(/&&|\|\||;|\n/)
    .map((s) => s.trim().replace(/^(?:(?:if|then|else|elif|while|until|do)\s+|[!({]\s*)+/, "").replace(/[\s)}]+$/, ""))
    .find((s) => s && !SHELL_ONLY.test(s));
  const words = (first ?? "").split(/\s+/).filter((w) => !/^\w+=/.test(w));
  const at = words.findIndex((w) => !["sudo", "env", "time", "npx", "exec"].includes(w));
  if (at < 0) return "";
  const program = basename(words[at]).replace(/[^\w.+-]/g, "");
  const sub = /^[a-z][a-z:-]{1,20}$/.test(words[at + 1] ?? "") ? ` ${words[at + 1]}` : "";
  return /^(?:npm|pnpm|yarn|bun|git|gh|docker|cargo|go|uv|pip|kubectl|terraform|wrangler|mental)$/.test(program) ? `${program}${sub}` : program;
}

/**
 * The line of the output that says what went wrong, or "" when none does.
 * @param {string} output
 */
export function tellingLine(output) {
  const text = output.length > OUTPUT_CHARS ? `${output.slice(0, OUTPUT_CHARS / 2)}\n${output.slice(-OUTPUT_CHARS / 2)}` : output;
  const lines = text
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 8 && !EMPTY_TALK.test(l) && !/^at .+[:(]/.test(l));
  // The line is shown to later agents, so one that speaks to them is not kept.
  return lines.find((l) => TELLING.test(l) && !INJECTIONISH.test(l)) ?? "";
}

/** The same failure on another day has other numbers, ids and folders. @param {string} line */
function signature(line) {
  return line
    .toLowerCase()
    .replace(/(?:[a-z]:)?(?:[\\/][\w.@+-]+){2,}[\\/]?/g, (p) => basename(p.replace(/\\/g, "/")))
    .replace(/\b[0-9a-f]{7,}\b|\d+/g, "#")
    .replace(/\s+/g, " ");
}

/**
 * Keeps one failed command. Fails quietly by returning false.
 * @param {{
 *   where: { id?: string | null, root: string, gitRoot?: string | null }, home: string, env: NodeJS.ProcessEnv,
 *   sessionId: string, command: string, output: string, now?: Date,
 * }} o
 * @returns {boolean} whether something was stored
 */
export function recordFailure({ where, home, env, sessionId, command, output, now = new Date() }) {
  const program = programOf(command);
  const envValues = loadEnvSecretValues(where.gitRoot || null);
  // Redacted before the cut, because half a key no longer looks like one.
  const line = redactForModel(tellingLine(output), { envValues }).replaceAll(home, "~").slice(0, LINE_CHARS);
  if (!program || !line) return false;
  const key = sha(`${program}\n${signature(line)}`).slice(0, 16);
  const session = sha(sessionId).slice(0, 12);
  const file = storeFile(where, home, env);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLock(
    `${file}.lock`,
    () => {
      const at = now.toISOString();
      const all = load(file).filter((f) => now.getTime() - Date.parse(f.last) < KEEP_MS);
      const old = all.find((f) => f.key === key);
      const next = {
        key,
        program,
        message: old?.message ?? line,
        count: (old?.count ?? 0) + 1,
        sessions: [...new Set([...(old?.sessions ?? []), session])].slice(-MAX_SESSIONS),
        first: old?.first ?? at,
        last: at,
      };
      const failures = [next, ...all.filter((f) => f !== old)].slice(0, MAX_KINDS);
      writeAtomic(file, JSON.stringify({ version: STORE_VERSION, failures }), { mode: 0o600, waitMs: LOCK_WAIT_MS });
      return true;
    },
    { waitMs: LOCK_WAIT_MS, deniedMs: LOCK_WAIT_MS },
  );
}

/**
 * Failures of this project, the most repeated first.
 * @param {{ where: { id?: string | null, root: string }, home: string, env: NodeJS.ProcessEnv, all?: boolean }} o
 *   `all` adds the ones that only one session hit.
 * @returns {Failure[]}
 */
export function listFailures({ where, home, env, all = false }) {
  return load(storeFile(where, home, env))
    .filter((f) => all || f.sessions.length >= REPEATED_IN)
    .sort((a, b) => b.sessions.length - a.sessions.length || b.last.localeCompare(a.last));
}

/**
 * Repeated failures as proposals for a note, without the ones already judged.
 * @param {{ where: { id?: string | null, root: string }, home: string | null, env: NodeJS.ProcessEnv }} o
 * @returns {import("./plan.mjs").Proposal[]} empty while the option is off
 */
export function failureItems({ where, home, env }) {
  if (!home || !isFeatureOn(home, "failures", null)) return [];
  const judged = isJudged(where, home, env);
  return listFailures({ where, home, env })
    .map((f) => ({
      op: /** @type {const} */ ("record"),
      type: /** @type {const} */ ("note"),
      title: "",
      body: `\`${f.program}\` fails with: ${f.message}`,
      tag: "",
      why: `failed ${f.count} times in ${f.sessions.length} sessions, last ${f.last.slice(0, 10)}`,
    }))
    .filter((item) => !judged(item));
}

/** @param {{ id?: string | null, root: string }} where @param {string} home @param {NodeJS.ProcessEnv} env */
export function clearFailures(where, home, env) {
  rmSync(storeFile(where, home, env), { force: true });
}
