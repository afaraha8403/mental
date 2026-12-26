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

const THREADS = `${T3_APP_ORIGIN}/threads/`;
const REF_LINE = /^Ref:[ \t]*https:\/\/app\.t3\.codes\/threads\/\S+[ \t]*(?:\r?\n|$)/gm;
/** A link up to its end. Mental encodes its links, so they hold no space, comma, double quote or bracket, but they can hold a `'`. */
const URL_TEXT = String.raw`https://app\.t3\.codes/threads/(?:[^\s,"'\]]|'(?=[^\s,"'\]]))*`;
const LINK = new RegExp(URL_TEXT, "g");
const ITEM = `["']?${URL_TEXT}["']?`;
const LINE_END = String.raw`[ \t]*(?:#[^\n]*)?\r?\n`;
/** A link that is an item of a block list, also on the line after its `-`. */
const BLOCK_ITEM = new RegExp(String.raw`^[ \t]*-[ \t]*(?:\r?\n[ \t]+)?${ITEM}${LINE_END}`, "gm");
/** A link that is an item of a list in brackets, but not the first one. */
const NEXT_ITEM = new RegExp(String.raw`,\s*${ITEM}(?=\s*[,\]])`, "g");
const FIRST_ITEM = new RegExp(String.raw`(\[\s*)${ITEM}\s*(?:,\s*|(?=\]))`, "g");
const ONLY_VALUE = new RegExp(String.raw`^(refs:[ \t]*)${ITEM}(?=${LINE_END})`, "gm");
/** `refs` with nothing in it: the next line that says something is another field, or there is none. */
const EMPTY_REFS = new RegExp(String.raw`^refs:(?:\s*\[\s*\][^\n]*\n|${LINE_END}(?=(?:${LINE_END})*(?:[^\s#\[-]|(?![\s\S]))))`, "m");

/**
 * The text of a Mental file without the T3 thread links that Mental adds: the `Ref:` lines of a
 * journal and those in the front matter of a note. A link names this machine and a thread, which only
 * this user can open. A link that a person wrote into the text stays.
 *
 * Mental Pro does the same on its server (`service/src/t3-refs.ts`). Change both together.
 * @param {"journal" | "note"} kind
 * @param {string} raw
 * @returns {string}
 */
export function withoutT3Refs(kind, raw) {
  if (!raw.includes(THREADS)) return raw;
  const text = kind === "journal" ? raw.split(/^(?=## )/m).map(withoutEntryLinks).join("") : raw.replace(REF_LINE, "");
  return withoutFrontLinks(text);
}

/** @param {string} entry */
function withoutEntryLinks(entry) {
  const text = entry.replace(REF_LINE, "");
  if (text === entry || !text.startsWith("## ")) return text;
  const at = text.indexOf("\n") + 1;
  const body = text.slice(at);
  // Mental trims an entry when it syncs or imports it. At the start of a line this would turn into a heading or an import mark.
  return /^(?:## |Via: import )/.test(body.replace(/^Via: import .+\n?/gm, "").trimStart()) ? `${text.slice(0, at)}Ref: T3 Code thread\n${body}` : text;
}

/**
 * A front matter without its T3 thread links. Every one goes, in any field and any form: an item of a
 * list as a whole, and a link inside other text by name. So no form that nobody thought of keeps its link.
 * @param {string} text
 */
function withoutFrontLinks(text) {
  const front = /^\uFEFF?\s*---[ \t]*\r?\n[\s\S]*?\n(?=---[ \t]*(?:\r?\n|$))/.exec(text)?.[0];
  if (!front?.includes(THREADS)) return text;
  const left = front.replace(BLOCK_ITEM, "").replace(NEXT_ITEM, "").replace(FIRST_ITEM, "$1").replace(ONLY_VALUE, "$1").replace(LINK, "T3 Code thread");
  const rest = left.replace(EMPTY_REFS, "");
  // Two fences with nothing between them are no front matter.
  return (/^\uFEFF?\s*---\s*$/.test(rest) ? left : rest) + text.slice(front.length);
}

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
