/**
 * T3 Code awareness. T3 Code is a desktop host that runs Claude, Codex, and other agents.
 * Mental only reads what T3 publishes: the thread id in the agent shell, the environment id
 * file, and the documented link formats. Every reader fails soft and returns null.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeOrigin } from "./git.mjs";

/** The public web origin T3 Code links open through. */
export const T3_APP_ORIGIN = "https://app.t3.codes";

/** T3 Code caps a prompt link draft at this many characters. */
export const T3_PROMPT_MAX = 8000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD_ID_MAX = 512;

/**
 * A journal `Ref:` line that links a T3 thread. Shares drop it: the link names this machine
 * and a thread, which only this user can open.
 */
export const T3_THREAD_REF_LINE = /^Ref: https:\/\/app\.t3\.codes\/threads\/\S+[ \t]*(?:\r?\n|$)/gm;

/**
 * The T3 Code home folder: `T3CODE_HOME`, else `~/.t3`.
 * @param {NodeJS.ProcessEnv} env
 * @param {string | null | undefined} home
 * @returns {string | null}
 */
export function t3Home(env, home) {
  const fromEnv = typeof env?.T3CODE_HOME === "string" ? env.T3CODE_HOME.trim() : "";
  if (fromEnv) return fromEnv;
  return home ? join(home, ".t3") : null;
}

/**
 * The folder where T3 Code keeps `settings.json` and `environment-id`.
 * @param {NodeJS.ProcessEnv} env
 * @param {string | null | undefined} home
 * @returns {string | null}
 */
export function t3UserData(env, home) {
  const base = t3Home(env, home);
  return base ? join(base, "userdata") : null;
}

/**
 * True when T3 Code has run on this machine (its user data folder exists).
 * @param {NodeJS.ProcessEnv} env
 * @param {string | null | undefined} home
 */
export function t3Installed(env, home) {
  const dir = t3UserData(env, home);
  return Boolean(dir && existsSync(dir));
}

/**
 * The T3 thread id of the agent shell that runs this command, or null outside T3 Code.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | null}
 */
export function t3ThreadId(env) {
  const raw = typeof env?.T3CODE_THREAD_ID === "string" ? env.T3CODE_THREAD_ID.trim() : "";
  if (!raw || raw.length > THREAD_ID_MAX) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return null;
  return raw;
}

/**
 * This machine's T3 environment id, read from `<t3 home>/userdata/environment-id`.
 * @param {NodeJS.ProcessEnv} env
 * @param {string | null | undefined} home
 * @returns {string | null}
 */
export function t3EnvironmentId(env, home) {
  const dir = t3UserData(env, home);
  if (!dir) return null;
  try {
    const id = readFileSync(join(dir, "environment-id"), "utf8").trim();
    return UUID.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * The shareable link for a T3 thread. It opens only for someone connected to that machine.
 * @param {string} environmentId
 * @param {string} threadId
 */
export function t3ThreadUrl(environmentId, threadId) {
  return `${T3_APP_ORIGIN}/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

/**
 * The link to the T3 thread this command runs in, or null outside T3 Code.
 * @param {NodeJS.ProcessEnv} env
 * @param {string | null | undefined} home
 * @returns {string | null}
 */
export function currentT3ThreadUrl(env, home) {
  const thread = t3ThreadId(env);
  if (!thread) return null;
  const environment = t3EnvironmentId(env, home);
  return environment ? t3ThreadUrl(environment, thread) : null;
}

/**
 * The `repo` value a T3 prompt link takes: `owner/name` on GitHub, else an https repository URL.
 * @param {string | null | undefined} origin a git remote URL in any form
 * @returns {string | null}
 */
export function t3RepoParam(origin) {
  const norm = normalizeOrigin(origin);
  if (!norm || !norm.includes("/")) return null;
  const [host, ...rest] = norm.split("/");
  const path = rest.join("/");
  if (host === "github.com" && rest.length === 2) return path;
  return `https://${host}/${path}`;
}

/**
 * A T3 prompt link. It opens a draft and never sends it.
 * CAUTION: keep private notes out of `prompt`. The browser sends the link to app.t3.codes.
 * @param {{ prompt: string, repo?: string | null }} o
 * @example t3PromptUrl({ prompt: "Run mental brief --json", repo: "owner/name" })
 */
export function t3PromptUrl({ prompt, repo = null }) {
  const params = new URLSearchParams();
  params.set("prompt", String(prompt).slice(0, T3_PROMPT_MAX));
  if (repo) params.set("repo", repo);
  return `${T3_APP_ORIGIN}/new?${params.toString()}`;
}

/** The fixed resume draft. It names no project detail, so the link leaks nothing from Mental. */
export const T3_RESUME_PROMPT =
  "Continue where Mental left off. Run `mental brief --json` first, then do its Resume step.";
