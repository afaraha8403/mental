#!/usr/bin/env node
/**
 * Measures what Mental commands cost on a real project: bundle files read, stat calls, git
 * processes, time, and how many of 60 overlapping runs fail.
 *
 *   node scripts/bench-io.mjs --cwd <repo> [--cli <path to another cli.mjs>]...
 *
 * Without `--cli` it compares the global install with this checkout. It works on a copy of the
 * bundle in a temporary home folder: your project, settings and keys are not read or changed.
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const HERE = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
const COUNTER = new URL("../test/io-counter.mjs", import.meta.url).href;
const COMMANDS = [
  ["heartbeat", "--json", "--passive"],
  ["status", "--json"],
  ["brief", "--json", "--hops", "8"],
  ["hooks", "session-start", "claude-code"],
];
const TIMED_RUNS = 5;

const { values } = parseArgs({ options: { cwd: { type: "string" }, cli: { type: "string", multiple: true } } });
const cwd = resolve(values.cwd ?? process.cwd());

function globalCli() {
  const win = process.platform === "win32";
  const r = spawnSync(win ? "npm.cmd root -g" : "npm", win ? [] : ["root", "-g"], { encoding: "utf8", shell: win });
  const file = join((r.stdout || "").trim(), "@balacode", "mental", "bin", "cli.mjs");
  return r.status === 0 && existsSync(file) ? realpathSync(file) : null;
}

const clis = values.cli?.map((p) => resolve(p)) ?? [globalCli(), HERE].filter(Boolean);

const temp = realpathSync(mkdtempSync(join(tmpdir(), "mental-bench-")));
process.on("exit", () => {
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    console.error(`Could not delete ${temp}. Delete that folder yourself.`);
  }
});
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    stopping = true;
    // The running commands stop too. Deleting before they end would let them write the folder again.
    setTimeout(() => process.exit(130), 1000);
  });
}

/** No first-run setup, no npm check, no background sync, and git does not refresh its index file. */
const QUIET = { MENTAL_AUTO_SETUP: "off", MENTAL_SKIP_UPDATE_CHECK: "1", GIT_OPTIONAL_LOCKS: "0" };

// The only step that sees the real home folder. It reads the project's location; its cache goes to the temporary folder.
const where = spawnSync(process.execPath, [HERE, "where", "--json"], {
  cwd,
  encoding: "utf8",
  env: { ...process.env, ...QUIET, XDG_CACHE_HOME: join(temp, "where") },
});
const found = JSON.parse(where.stdout || "{}").data;
if (found?.mode !== "home" || !found.root) {
  console.error(`No Mental project in the home store for ${cwd}`);
  process.exit(1);
}

/** A separate home per CLI, so neither one warms the other's cache. */
function homeFor(index) {
  const home = join(temp, `home${index}`);
  const store = join(home, ".mental");
  mkdirSync(join(store, "projects"), { recursive: true });
  cpSync(found.root, join(store, "projects", basename(found.root)), {
    recursive: true,
    preserveTimestamps: true,
    // A copied link would still point into the real project.
    dereference: true,
    filter: (src) => !basename(src).startsWith("time.sqlite"),
  });
  cpSync(join(dirname(dirname(found.root)), "bindings.json"), join(store, "bindings.json"));
  const gitconfig = join(homedir(), ".gitconfig");
  // git must keep trusting the working folder, and an include does not copy what the file holds.
  if (existsSync(gitconfig)) writeFileSync(join(home, ".gitconfig"), `[include]\n\tpath = "${gitconfig.replace(/\\/g, "/")}"\n`);
  return home;
}

const envFor = (home, extra = {}) => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...QUIET, ...extra };
  for (const key of ["XDG_CACHE_HOME", "XDG_CONFIG_HOME", "CLAUDE_CONFIG_DIR", "MENTAL_DIR"]) delete env[key];
  return env;
};

function measure(cli, home, args) {
  const out = join(temp, "io.json");
  const r = spawnSync(process.execPath, ["--import", COUNTER, cli, ...args], { cwd, input: "", maxBuffer: 1 << 28, env: envFor(home, { MENTAL_TEST_IO_OUT: out }) });
  if (r.status !== 0) throw new Error(`${args.join(" ")} failed: ${r.stderr}`);
  return JSON.parse(readFileSync(out, "utf8"));
}

function medianMs(cli, home, args) {
  const times = [];
  for (let i = 0; i < TIMED_RUNS; i++) {
    const start = performance.now();
    spawnSync(process.execPath, [cli, ...args], { cwd, input: "", maxBuffer: 1 << 28, env: envFor(home) });
    times.push(performance.now() - start);
  }
  return Math.round(times.sort((a, b) => a - b)[TIMED_RUNS >> 1]);
}

/** 5 rounds of 12 `status` processes that start together. */
async function overlap(cli, home) {
  let failed = 0;
  const start = performance.now();
  for (let round = 0; round < 5 && !stopping; round++) {
    const runs = Array.from({ length: 12 }, () =>
      new Promise((done) => {
        const child = spawn(process.execPath, [cli, "status", "--json"], { cwd, env: envFor(home), stdio: ["ignore", "pipe", "pipe"] });
        let text = "";
        child.stdout.on("data", (d) => (text += d));
        child.stderr.on("data", (d) => (text += d));
        child.on("close", (code) => done(code !== 0 || /database is locked|SQLITE_BUSY|EPERM|EBUSY/.test(text)));
      }),
    );
    failed += (await Promise.all(runs)).filter(Boolean).length;
  }
  return { failed, ms: Math.round(performance.now() - start) };
}

const files = readdirSync(found.root, { recursive: true }).filter((f) => String(f).endsWith(".md")).length;
console.log(`Bundle: ${files} .md files · ${process.platform} · Node ${process.version}`);
for (const [index, cli] of clis.entries()) {
  const home = homeFor(index);
  const version = JSON.parse(readFileSync(join(dirname(cli), "..", "package.json"), "utf8")).version;
  console.log(`\nMental ${version}${cli === HERE ? " (this checkout)" : ""}`);
  // Mental does not trust the times of a file written in the last two seconds.
  await sleep(2500);
  const cold = measure(cli, home, COMMANDS[0]);
  for (const args of COMMANDS) measure(cli, home, args);
  const rows = Object.fromEntries(
    COMMANDS.map((args) => {
      const io = measure(cli, home, args);
      return [args.slice(0, args[0] === "hooks" ? 2 : 1).join(" "), { "md reads": io.md.length, stats: io.stats, git: io.git.length, "median ms": medianMs(cli, home, args) }];
    }),
  );
  console.log(`First heartbeat: ${cold.md.length} md reads. After that:`);
  console.table(rows);
  const { failed, ms } = await overlap(cli, home);
  if (stopping) break;
  console.log(`12 at once, 5 rounds: ${failed} of 60 failed, ${ms} ms`);
}
