import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gitFacts } from "../bin/lib/git-facts.mjs";
import { CLI, git, gitEnv, initRepo, mental, tempDir, tempHome } from "./helpers.mjs";

const COUNTER = new URL("./io-counter.mjs", import.meta.url).href;
const GLANCES = [
  ["heartbeat", "--json", "--passive"],
  ["brief", "--json", "--hops", "8"],
  ["list", "--json", "--type", "Attention"],
  ["list", "--json", "--type", "Decision"],
  ["pulse", "--json"],
];

const md = (type, title, fields, body) =>
  `---\ntype: ${type}\ntitle: "${title}"\ntags: [perf]\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n${body}\n`;

const put = (root, rel, text) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A bound repo whose bundle holds every kind of file the glance commands read. */
function project({ files = 30 } = {}) {
  const home = tempHome();
  const { root: repo } = initRepo(home);
  const first = mental(home, repo, ["journal", "--title", "Start", "--body", "Began.", "--resume", "carry on", "--via", "codex", "--json"]);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const projects = join(home, ".mental", "projects");
  const bundle = join(projects, readdirSync(projects)[0]);
  const day = (i) => new Date(Date.now() - i * 86_400_000).toISOString();
  for (let i = 0; i < files; i++) {
    put(bundle, `attention/item-${i}.md`, md("Attention", `Item ${i}`, { timestamp: `"${day(i)}"`, status: i % 3 ? "open" : "resolved", kind: i % 2 ? "concern" : "thread", from: "Tom" }, `# Item ${i}\n\nBody.`));
    put(bundle, `decisions/dec-${i}.md`, md("Decision", `Dec ${i}`, { timestamp: `"${day(i)}"`, status: i % 4 ? "decided" : "open" }, `# Dec ${i}\n\nWhy.`));
  }
  for (let i = 0; i < 5; i++) put(bundle, `notes/note-${i}.md`, md("Note", `Note ${i}`, { timestamp: `"${day(i)}"` }, `# Note ${i}\n\nFact ${i}.`));
  for (let i = 1; i < 14; i++) {
    // Journal files are named after the local day, so a UTC day would replace today's file in the evening west of UTC.
    const at = new Date(Date.now() - i * 86_400_000);
    const d = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    // Old days use the heading-only and `Plan:` forms that early releases wrote.
    const hops = i % 2
      ? `## 09:00 — Hop\nVia: codex\nDid it.\nResume: next ${i}\n\n## 23:50 — Parked\nHop: park\nResume: late ${i}\n`
      : `## 10:00 — Parked\nStopped here.\n\n**Resume:** old ${i}\nPlan: docs/plan.md\nResume: old ${i}\n`;
    put(bundle, `journal/${d}.md`, md("Journal", d, { timestamp: `"${d}T18:00:00.000Z"` }, `# ${d}\n\n${hops}`));
  }
  return { home, repo, bundle };
}

/** Runs one command in a new process and reports its output and its I/O. */
function run({ home, repo }, args, { now = Date.now() + 10_000, env = {} } = {}) {
  const out = join(tempDir("mental-io-"), "io.json");
  const r = spawnSync(process.execPath, ["--import", COUNTER, CLI, ...args], {
    encoding: "utf8",
    cwd: repo,
    env: { ...gitEnv(home), MENTAL_TEST_IO_OUT: out, MENTAL_TEST_NOW: String(now), ...env },
    input: "",
  });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr || r.stdout}`);
  return { stdout: r.stdout, io: JSON.parse(readFileSync(out, "utf8")) };
}

const warm = (p) => {
  for (const args of [...GLANCES, ["status", "--json"]]) run(p, args);
};

test("a new process reads no bundle file when nothing changed", () => {
  const p = project();
  warm(p);
  for (const args of GLANCES) {
    const { io } = run(p, args);
    assert.deepEqual(io.md, [], args[0]);
    // Pulse remembers when it was last looked at; that is its answer, not a cache.
    assert.deepEqual(io.writes.filter((f) => !f.endsWith(".pulse.json")), [], args[0]);
    assert.equal(io.locks, 0, args[0]);
    assert.ok(io.git.length <= 2, `${args[0]}: ${io.git.join(" | ")}`);
  }
});

test("git settings from an agent's shell do not turn the git cache off, and are not written to it", () => {
  const p = project();
  const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: "Authorization: secret-value" };
  const dir = join(p.home, ".cache", "mental");
  const old = join(dir, "git-0123456789abcdef01234567.v1.json");
  put(dir, "git-0123456789abcdef01234567.v1.json", "{}");
  utimesSync(old, new Date(0), new Date(0));
  run(p, GLANCES[0], { env });
  assert.equal(existsSync(old), false, "answers nobody used for a day are removed");
  assert.ok(run(p, GLANCES[0], { env }).io.git.length <= 2);
  for (const f of readdirSync(dir).filter((n) => n.startsWith("git-"))) assert.doesNotMatch(readFileSync(join(dir, f), "utf8"), /secret-value/);
});

test("session start reads nothing, writes nothing and never rebuilds the index", () => {
  const p = project();
  warm(p);
  const { io, stdout } = run(p, ["hooks", "session-start", "claude-code"]);
  assert.match(stdout, /carry on/);
  assert.deepEqual([io.md, io.writes, io.locks, io.rebuilds], [[], [], 0, 0]);
  assert.ok(io.git.length <= 2);
});

test("session start in a new repository does not create a project", () => {
  const home = tempHome();
  const { root: repo } = initRepo(home);
  run({ home, repo }, ["hooks", "session-start", "claude-code"]);
  assert.equal(existsSync(join(home, ".mental", "bindings.json")), false);
});

test("status on an unchanged bundle leaves the index and its snapshot alone", () => {
  const p = project();
  warm(p);
  const { io } = run(p, ["status", "--json"]);
  assert.equal(io.rebuilds, 0);
  assert.deepEqual(io.writes, []);
  assert.deepEqual(io.md.filter((f) => f !== "status/current.md"), []);
});

test("only the file that changed is read again", () => {
  const p = project();
  const file = join(p.bundle, "attention", "item-1.md");
  warm(p);

  // Same size, and the modified time put back, as some editors and sync clients do.
  const before = statSync(file);
  writeFileSync(file, readFileSync(file, "utf8").replace("Item 1\"", "Itam 1\""));
  utimesSync(file, before.atime, before.mtime);
  assert.equal(statSync(file).size, before.size);
  const edited = run(p, GLANCES[0]);
  assert.deepEqual(edited.io.md, ["attention/item-1.md"]);
  assert.match(run(p, GLANCES[2]).stdout, /Itam 1/);

  rmSync(file);
  const gone = run(p, GLANCES[2]);
  assert.deepEqual(gone.io.md, []);
  assert.doesNotMatch(gone.stdout, /Itam 1/);

  renameSync(join(p.bundle, "attention", "item-2.md"), join(p.bundle, "attention", "renamed.md"));
  assert.deepEqual(run(p, GLANCES[2]).io.md, ["attention/renamed.md"]);
});

test("a file edited moments ago is used but not trusted later", () => {
  const p = project();
  warm(p);
  const file = join(p.bundle, "attention", "item-1.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("Item 1", "Item A"));
  const at = Date.now();
  assert.deepEqual(run(p, GLANCES[0], { now: at }).io.md, ["attention/item-1.md"]);
  assert.deepEqual(run(p, GLANCES[0], { now: at }).io.md, ["attention/item-1.md"]);
});

test("updating an item by title reads that item, not the folder", () => {
  const p = project();
  warm(p);
  const { io } = run(p, ["attention", "--title", "Item 4", "--status", "resolved", "--json"]);
  assert.deepEqual([...new Set(io.md.filter((f) => f.startsWith("attention/")))], ["attention/item-4.md"]);
  assert.match(readFileSync(join(p.bundle, "attention", "item-4.md"), "utf8"), /status: resolved/);
});

test("cached output equals uncached output across midnight, clock changes and stale limits", () => {
  const p = project();
  warm(p);
  // New York enters daylight time on 2027-03-14 at 07:00 UTC.
  const clocks = [
    [Date.now() + 10_000, "UTC"],
    [new Date(new Date().setHours(23, 59, 50)).getTime(), "Asia/Tokyo"],
    [new Date(new Date().setHours(24, 0, 10)).getTime(), "Asia/Tokyo"],
    [Date.now() + 40 * 86_400_000, "UTC"],
    [Date.UTC(2027, 2, 14, 6, 59), "America/New_York"],
    [Date.UTC(2027, 2, 14, 7, 1), "America/New_York"],
  ];
  const commands = [...GLANCES, ["heartbeat", "--json"]];
  for (const [now, TZ] of clocks) {
    for (const args of commands) {
      const mark = join(p.home, ".cache", "mental");
      // `heartbeat --json` moves the watermark, so both runs start from the same cache folder.
      const uncachedHome = tempDir("mental-cold-");
      for (const f of readdirSync(mark)) {
        if (!/\.meta\.v|^git-|\.sqlite/.test(f) && statSync(join(mark, f)).isFile()) put(uncachedHome, `mental/${f}`, readFileSync(join(mark, f), "utf8"));
      }
      const cold = run(p, args, { now, env: { TZ, XDG_CACHE_HOME: uncachedHome } });
      const hot = run(p, args, { now, env: { TZ } });
      assert.ok(cold.io.md.length > 0, "the uncached run reads the files");
      assert.deepEqual(hot.io.md, []);
      assert.deepEqual(JSON.parse(hot.stdout), JSON.parse(cold.stdout), `${args.join(" ")} at ${new Date(now).toISOString()} ${TZ}`);
    }
  }
});

test("a damaged or unwritable cache costs time, never an answer", { skip: process.getuid?.() === 0 ? "root ignores file modes" : false }, () => {
  const p = project();
  warm(p);
  const dir = join(p.home, ".cache", "mental");
  const want = JSON.parse(run(p, GLANCES[2]).stdout);
  const file = join(dir, readdirSync(dir).find((f) => f.includes(".meta.v")));
  for (const text of ["", "{", "[]", '{"version":1,"files":{"attention/item-1.md":{"s":[1],"r":null}}}', readFileSync(file, "utf8").replaceAll('"data":{', '"data":5,"x":{')]) {
    writeFileSync(file, text);
    assert.deepEqual(JSON.parse(run(p, GLANCES[2]).stdout), want);
  }
  rmSync(file);
  if (process.platform === "win32") return; // chmod does not stop a write into a Windows folder
  chmodSync(dir, 0o500);
  try {
    assert.deepEqual(JSON.parse(run(p, GLANCES[2]).stdout), want);
    run(p, GLANCES[0]);
    run(p, ["hooks", "session-start", "claude-code"]);
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("a new remote, a worktree and GIT_DIR are seen at once", () => {
  const home = tempHome();
  const { root: repo } = initRepo(home);
  const side = join(home, "work", "side");
  const originOf = (cwd, extra = {}) => gitFacts(cwd, { home, env: { ...gitEnv(home), ...extra } }).origin;
  assert.match(originOf(repo), /afaraha8403\/mental/);
  git(repo, ["worktree", "add", "-q", "-b", "side", side], home);
  assert.match(originOf(side), /afaraha8403\/mental/);
  git(repo, ["remote", "set-url", "origin", "git@github.com:someone/else.git"], home);
  assert.match(originOf(repo), /someone\/else/);
  assert.match(originOf(side), /someone\/else/, "a worktree shares the config of its repository");
  const setting = (url) => ({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${url}.insteadOf`, GIT_CONFIG_VALUE_0: "git@github.com:" });
  assert.match(originOf(repo, setting("https://one.test/")), /one\.test\/someone\/else/);
  assert.match(originOf(repo, setting("https://two.test/")), /two\.test\/someone\/else/, "each set of git settings has its own answer");
  assert.match(originOf(repo), /github\.com:someone\/else/);
  writeFileSync(join(home, ".gitconfig"), '[url "https://three.test/"]\n\tinsteadOf = git@github.com:\n');
  assert.match(originOf(repo), /three\.test/, "an edit of the file GIT_CONFIG_GLOBAL names is seen");
  rmSync(join(home, ".gitconfig"));
  const { root: other } = initRepo(home, { origin: "git@github.com:someone/third.git", name: "third" });
  assert.match(originOf(repo, { GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other }), /someone\/third/);
  assert.match(originOf(repo), /someone\/else/);
});

test("a rebuild of the search index keeps the sync ledger", () => {
  const p = project();
  warm(p);
  const dir = join(p.home, ".cache", "mental");
  const id = p.bundle.split(/[\\/]/).pop();
  const ledger = new DatabaseSync(join(dir, `${id}.sqlite`));
  ledger.exec("CREATE TABLE keep (x); INSERT INTO keep VALUES (7)");
  ledger.close();
  run(p, ["reindex", "--json"]);
  const again = new DatabaseSync(join(dir, `${id}.sqlite`));
  assert.equal(again.prepare("SELECT x FROM keep").get().x, 7);
  again.close();
});

test("search follows edits, new files and deletions", () => {
  const p = project();
  warm(p);
  const hits = (q) => JSON.stringify(JSON.parse(run(p, ["search", q, "--json"]).stdout).data);
  put(p.bundle, "notes/fresh.md", md("Note", "Fresh", { timestamp: '"2026-01-01T00:00:00.000Z"' }, "zebracorn"));
  assert.match(hits("zebracorn"), /notes\/fresh\.md/);
  put(p.bundle, "notes/fresh.md", md("Note", "Fresh", { timestamp: '"2026-01-01T00:00:00.000Z"' }, "quaggafish"));
  assert.doesNotMatch(hits("zebracorn"), /fresh\.md/);
  assert.match(hits("quaggafish"), /fresh\.md/);
  rmSync(join(p.bundle, "notes/fresh.md"));
  assert.doesNotMatch(hits("quaggafish"), /fresh\.md/);
});

test("tool pings inside the debounce start no process and open no database", () => {
  const p = project();
  assert.equal(mental(p.home, p.repo, ["option", "track", "on", "--json"]).status, 0);
  const started = mental(p.home, p.repo, ["track", "start", "--title-internal", "Work", "--title-external", "Work", "--via", "codex", "--json"]);
  assert.equal(started.status, 0, started.stderr || started.stdout);
  const ping = (now) => run(p, ["hooks", "activity", "claude-code", "tool"], { now }).io;
  const at = Date.now() + 60_000;
  assert.ok(ping(at).writes.some((f) => f.includes("/ping-")), "the first ping is recorded");
  const second = ping(at + 5_000);
  assert.deepEqual([second.spawns, second.writes], [0, []]);
  assert.ok(ping(at + 30_000).writes.some((f) => f.includes("/ping-")), "the next one after the debounce is recorded");
});

/** Starts every command at once, each in its own process, and waits for all of them. */
function together(p, commands) {
  return Promise.all(
    commands.map(
      (args) =>
        new Promise((resolve) => {
          const out = join(tempDir("mental-io-"), "io.json");
          const child = spawn(process.execPath, ["--import", COUNTER, CLI, ...args], {
            cwd: p.repo,
            env: { ...gitEnv(p.home), MENTAL_TEST_IO_OUT: out, MENTAL_TEST_NOW: String(Date.now() + 10_000) },
            stdio: ["ignore", "pipe", "pipe"],
          });
          let text = "";
          child.stdout.on("data", (d) => (text += d));
          child.stderr.on("data", (d) => (text += d));
          child.on("close", (status) => resolve({ args, status, text, io: JSON.parse(readFileSync(out, "utf8")) }));
        }),
    ),
  );
}

const CLEAN = (r) => {
  assert.equal(r.status, 0, `${r.args.join(" ")}: ${r.text}`);
  assert.doesNotMatch(r.text, /EPERM|EACCES|EBUSY|SQLITE_BUSY|database is locked|lock busy/, r.args.join(" "));
};

test("12 processes that start together on a cold cache read the bundle about once", async () => {
  const p = project({ files: 100 });
  rmSync(join(p.home, ".cache"), { recursive: true, force: true });
  const runs = await together(p, Array.from({ length: 12 }, () => ["heartbeat", "--json", "--passive"]));
  runs.forEach(CLEAN);
  const bundleSize = new Set(runs.flatMap((r) => r.io.md)).size;
  const reads = runs.reduce((n, r) => n + r.io.md.length, 0);
  assert.ok(bundleSize > 200);
  assert.ok(reads < bundleSize * 2, `${reads} reads of ${bundleSize} files`);
});

test("12 processes reading, indexing and writing together all succeed and lose no write", async () => {
  const p = project();
  for (let round = 0; round < 3; round++) {
    const commands = Array.from({ length: 12 }, (_, i) =>
      i % 3 === 0
        ? ["attention", "--title", `Racer ${round}-${i}`, "--kind", "thread", "--tag", "race", "--json"]
        : i % 3 === 1
          ? ["status", "--json"]
          : ["search", "Racer", "--json"],
    );
    (await together(p, commands)).forEach((r) => {
      CLEAN(r);
      if (r.args[0] === "status") assert.equal(JSON.parse(r.text).data.indexed?.ok ?? true, true, r.text);
    });
  }
  const titles = JSON.parse(run(p, ["list", "--json", "--type", "Attention", "--limit", "500"]).stdout).data.items.map((i) => i.title);
  for (let round = 0; round < 3; round++) for (const i of [0, 3, 6, 9]) assert.ok(titles.includes(`Racer ${round}-${i}`), `Racer ${round}-${i}`);
  const found = JSON.stringify(JSON.parse(run(p, ["search", "Racer", "--json"]).stdout).data);
  assert.match(found, /racer/i);
});
