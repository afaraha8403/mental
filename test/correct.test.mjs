import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mental, initRepo, tempHome, git } from "./helpers.mjs";

const run = (home, root, args) => {
  const r = mental(home, root, [...args, "--json"]);
  return { status: r.status, ...JSON.parse(r.stdout) };
};
const ok = (home, root, args) => {
  const r = run(home, root, args);
  assert.equal(r.status, 0, JSON.stringify(r.error));
  return r.data;
};
const spots = (rows) => rows.map((r) => `${r.path}:${r.line}`);

function project() {
  const home = tempHome();
  const { root } = initRepo(home);
  const files = {
    "docs/setup.md": "# Setup\n\n## Ledger\n\nIt is one **SQLite** file next to the app.\n\n## Cache\n\nThe browser cache is SQLite too.\n",
    "docs/old.md": "The ledger used to be a SQLite file.\n",
    "CHANGELOG.md": "- The ledger is now SQLite.\n",
    "src/db.js": "// the ledger is SQLite\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git(root, ["add", "."], home);
  git(root, ["commit", "-m", "docs"], home);
  writeFileSync(join(root, "scratch.md"), "The ledger is SQLite.\n");

  const decide = (title, body) => ok(home, root, ["decide", "--title", title, "--body", body, "--status", "decided", "--tag", "db"]);
  const old = decide("Use SQLite for the ledger", "One file.");
  const note = ok(home, root, ["note", "--title", "Back up the ledger", "--body", "Copy the SQLite file every night.", "--tag", "ops"]);
  ok(home, root, ["journal", "--title", "Ledger on SQLite", "--body", "The ledger runs on SQLite.", "--resume", "none"]);
  const next = decide("Use Postgres for the ledger", "Two writers. SQLite allows one, so the ledger left it.");
  return { home, root, old, next, note };
}

test("after a decision is replaced, correct lists what still repeats the old one", () => {
  const { home, root, old, next, note } = project();
  const retired = ok(home, root, ["supersede", old.path, "--by", next.path]);
  assert.equal(retired.next, `mental correct ${next.path}`);

  const before = readFileSync(join(note.root, note.path), "utf8");
  const d = ok(home, root, ["correct", next.path]);
  const noteLine = before.split("\n").indexOf("Copy the SQLite file every night.") + 1;
  assert.deepEqual(spots(d.items).sort(), ["docs/setup.md:5", `${note.path}:${noteLine}`].sort(), "the cache, the source file and the untracked file are not listed");
  assert.deepEqual(spots(d.past), ["docs/old.md:1"]);
  assert.ok(d.historyCount >= 3, "journal, retired decision and changelog are counted");
  assert.equal(readFileSync(join(note.root, note.path), "utf8"), before, "it only looks");

  writeFileSync(join(root, "docs/setup.md"), "# Setup\n\n## Ledger\n\nIt is a Postgres database.\n");
  writeFileSync(join(note.root, note.path), before.replace("Copy the SQLite file", "Dump the database"));
  assert.equal(ok(home, root, ["correct", next.path]).count, 0);
  assert.match(mental(home, root, ["correct", next.path]).stdout, /Looked for: sqlit\nNo current record or document matches/);
});

test("--was looks for exact words, across case and markup", () => {
  const { home, root, next } = project();
  const d = ok(home, root, ["correct", next.path, "--was", "one sqlite file"]);
  assert.deepEqual(spots(d.items), ["docs/setup.md:5"]);
});

test("correct asks for the old words when it cannot know them", () => {
  const { home, root, old, next } = project();
  const r = run(home, root, ["correct", next.path]);
  assert.equal(r.error.code, "usage");
  assert.match(r.error.hint, /--was/);
  assert.equal(run(home, root, ["correct", next.path, "--was", "a"]).error.code, "usage");
  ok(home, root, ["supersede", old.path, "--by", next.path]);
  const stale = run(home, root, ["correct", old.path]);
  assert.match(stale.error.message, new RegExp(next.path));
});

test("a replaced title that says many things needs --was", () => {
  const { home, root } = project();
  const decide = (title, body) => ok(home, root, ["decide", "--title", title, "--body", body, "--status", "decided", "--tag", "auth"]);
  const old = decide("Sign in stays passwordless with an emailed code and no provider", "Less to build.");
  const other = decide("Passwordless codes expire after ten minutes", "Short.");
  const next = decide("Sign in with GitHub", "The repository decides who may write.");
  ok(home, root, ["supersede", old.path, "--by", next.path]);
  const r = run(home, root, ["correct", next.path]);
  assert.equal(r.error.code, "usage");
  assert.match(r.error.message, /emailed code/);
  const d = ok(home, root, ["correct", next.path, "--was", "Passwordless"]);
  assert.deepEqual(d.items.map((i) => i.path), [other.path], "once per record, though a title is in the file three times");
});

test("words from two sentences of one paragraph are not a repeated claim", () => {
  const { home, root } = project();
  const decide = (title) => ok(home, root, ["decide", "--title", title, "--body", "Why.", "--status", "decided", "--tag", "ops"]);
  const old = decide("Deploy from a personal laptop");
  const next = decide("Deploy from CI");
  ok(home, root, ["supersede", old.path, "--by", next.path]);
  ok(home, root, ["note", "--title", "Travel kit", "--body", "Pack personal papers. A laptop helps, because we deploy on Mondays.", "--tag", "ops"]);
  ok(home, root, ["note", "--title", "Release day", "--body", "Deploy with one command on your personal laptop.", "--tag", "ops"]);
  assert.deepEqual(ok(home, root, ["correct", next.path]).items.map((i) => i.path), ["notes/release-day.md"]);
});

test("--was matches whole numbers and word starts, not the middle of a word", () => {
  const { home, root, next } = project();
  writeFileSync(join(root, "docs/setup.md"), "The port is 4100.\nThe limit is 41000.\nSet port 4100 first.\nWe export 4100 rows.\nWe ran PostgreSQL.\n");
  const found = (was) => {
    const r = ok(home, root, ["correct", next.path, "--was", was]);
    return spots([...r.items, ...r.past]).filter((s) => s.startsWith("docs/setup.md"));
  };
  assert.deepEqual(found("4100"), ["docs/setup.md:1", "docs/setup.md:3", "docs/setup.md:4"]);
  assert.deepEqual(found("port 4100"), ["docs/setup.md:3"]);
  assert.deepEqual(found("postgres"), ["docs/setup.md:5"], "the start of a word is enough");
});

test("correct does not follow a link out of the repository, and names files that it could not read", { skip: process.platform === "win32" && "links need rights on Windows" }, () => {
  const { home, root, next } = project();
  writeFileSync(join(home, "private.md"), "The ledger is SQLite. secret plan\n");
  symlinkSync(join(home, "private.md"), join(root, "docs/link.md"));
  writeFileSync(join(root, "docs/big.md"), "SQLite ledger\n".repeat(100_000));
  writeFileSync(join(root, "docs/bin.md"), "The ledger is SQLite\0\u0001\n");
  git(root, ["add", "."], home);
  const r = ok(home, root, ["correct", next.path, "--was", "sqlite"]);
  const paths = [...r.items, ...r.past].map((s) => s.path);
  assert.ok(paths.includes("docs/setup.md"));
  for (const p of ["docs/link.md", "docs/bin.md", "docs/big.md"]) assert.ok(!paths.includes(p), p);
  assert.deepEqual(r.notRead, ["docs/big.md"]);
  assert.match(mental(home, root, ["correct", next.path, "--was", "sqlite"]).stdout, /docs\/big\.md/);
});
