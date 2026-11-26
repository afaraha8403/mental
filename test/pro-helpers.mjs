import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { resolveOrCreateBinding, projectSliceDir } from "../bin/lib/bindings.mjs";
import { saveProCredentials } from "../bin/lib/pro.mjs";
import { CLI, gitEnv, initRepo, tempHome } from "./helpers.mjs";

/**
 * Async twin of `mental()`. The fake Pro server lives in the test process, so the CLI must
 * run without blocking the event loop.
 * @param {string} home
 * @param {string} cwd
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [extraEnv]
 * @returns {{ child: import("node:child_process").ChildProcess, stderr: () => string, done: Promise<{ status: number | null, stdout: string, stderr: string }> }}
 */
export function startMental(home, cwd, args, extraEnv = {}) {
  const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...gitEnv(home), ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const done = new Promise((resolve) => child.on("close", (status) => resolve({ status, stdout, stderr })));
  return { child, stderr: () => stderr, done };
}

/** Runs the CLI to completion without blocking the event loop. */
export const mentalAsync = (home, cwd, args, extraEnv = {}) => startMental(home, cwd, args, extraEnv).done;

/** Parses a `--json` envelope. */
export const envelope = (r) => JSON.parse(r.stdout);

/** Polls until `fn` returns a truthy value. */
export async function waitFor(fn, { timeout = 15000, step = 50, what = "condition" } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, step));
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Env that keeps writes from spawning background syncs, so a test controls every request. */
export const NO_BG = { MENTAL_PRO_BACKGROUND: "0" };

/**
 * A temp home with one git repo (same origin by default, so two homes share a project).
 * @param {{ origin?: string | null, name?: string }} [opts]
 */
export function makeHome(opts = {}) {
  const home = tempHome("mental-pro-sync-");
  const repo = initRepo(home, opts);
  const origin = opts.origin === undefined ? "git@github.com:afaraha8403/mental.git" : opts.origin;
  const bound = resolveOrCreateBinding({ gitRoot: repo.root, origin, home });
  return { home, root: repo.root, id: bound.id, bundle: projectSliceDir(home, bound.id) };
}

/** Logs a home in by writing `pro.json` for a fresh fake device. */
export function loginHome(home, fake, accountId = "acc_default00000000000") {
  const d = fake.issueDevice(accountId, "test device");
  saveProCredentials(home, { server: fake.url, deviceId: d.device_id, token: d.token });
  return d;
}


/**
 * Writes `journal/<date>.md` directly so a test can choose the date and times.
 * @param {string} root Bundle root.
 * @param {string} date
 * @param {Array<{ time: string, title: string, body?: string }>} hops
 * @param {{ crlf?: boolean }} [opts]
 */
export function writeHopFile(root, date, hops, { crlf = false } = {}) {
  mkdirSync(join(root, "journal"), { recursive: true });
  const sections = hops.map((h) => `## ${h.time} — ${h.title}\n${h.body ? `${h.body}\n` : ""}Resume: next`).join("\n\n");
  let text = stringifyFrontmatter(
    { type: "Journal", title: `Journal — ${date}`, description: `Work log for ${date}.`, tags: ["journal"], timestamp: "2026-01-01T00:00:00.000Z", status: "active" },
    `# ${date}\n\n${sections}\n`,
  );
  if (crlf) text = text.replace(/\n/g, "\r\n");
  writeFileSync(join(root, "journal", `${date}.md`), text);
}

/** All journal files as `{ name: bytes }`. */
export function readJournalBytes(root) {
  const dir = join(root, "journal");
  const out = {};
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".md")).sort();
  } catch {
    // no journal yet
  }
  for (const name of names) out[name] = readFileSync(join(dir, name)).toString("latin1");
  return out;
}
