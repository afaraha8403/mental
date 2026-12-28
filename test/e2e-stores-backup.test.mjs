/** A backup folder is used by one command at a time, and a clone that is away is never forgotten. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI, git, gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";
import { ORIGIN, clone, err, note, noteText, ok, put, slice, titles } from "./stores-helpers.mjs";

const start = (home, cwd, args) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args, "--json"], { cwd, env: gitEnv(home) });
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
/** A folder outside every project. */
function plainIn(home) {
  const plain = join(home, "plain");
  mkdirSync(plain, { recursive: true });
  return (...args) => mental(home, plain, [...args, "--json"]);
}

test("backups and restores of one folder at the same time leave a whole backup and every note", async () => {
  const home = tempHome();
  const a = clone(home, "a");
  for (let i = 0; i < 5; i++) note(a.m, `Note ${i}`);
  const { id } = ok(a.m("where"));
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const all = titles(a.m);

  const restore = ["restore", "--from", out, "--replace", "--confirm", "REPLACE"];
  const runs = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => start(home, a.root, i % 2 ? restore : ["backup", "--out", out])));

  for (const r of runs) if (r.status !== 0) assert.equal(err(r).code, "busy");
  assert.ok(runs.some((r) => r.status === 0));
  assert.deepEqual(readdirSync(out).sort(), ["backup.json", "slices"]);
  assert.equal(readdirSync(join(out, "slices", id, "notes")).length, 5);
  assert.deepEqual(titles(a.m), all);
});

test("a backup waits for no process that was stopped, and names one that runs", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const lock = join(out, ".mental-backup.lock");

  writeFileSync(lock, String(process.pid));
  assert.equal(err(a.m("backup", "--out", out)).code, "busy");
  assert.equal(err(a.m("restore", "--from", out)).code, "busy");
  writeFileSync(lock, "999999999");
  ok(a.m("backup", "--out", out));
  assert.equal(existsSync(lock), false);
});

test("a backup into a folder with other files changes nothing there", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const archives = join(home, "archives");
  for (const name of ["new-backup", "previous-backup"]) put(archives, `${name}/mine.txt`, "Mine.");

  assert.match(err(a.m("backup", "--out", archives)).message, /not empty/);

  assert.deepEqual(readdirSync(archives, { recursive: true }).sort(), ["new-backup", join("new-backup", "mine.txt"), "previous-backup", join("previous-backup", "mine.txt")]);
});

test("a backup of records that cannot be read stops, and the last one stays", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const { id } = ok(a.m("where"));
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const notes = join(slice(home, id), "notes");
  chmodSync(notes, 0);
  try {
    assert.equal(err(a.m("backup", "--out", out)).code, "read");
  } finally {
    chmodSync(notes, 0o755);
  }
  assert.deepEqual(readdirSync(join(out, "slices", id, "notes")), ["seed.md"]);
  ok(a.m("backup", "--out", out));
});

test("a backup on a read-only disk can be restored", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  writeFileSync(join(out, ".mental-backup.lock"), "999999999");
  chmodSync(out, 0o555);
  try {
    ok(plainIn(tempHome())("restore", "--from", out));
  } finally {
    chmodSync(out, 0o755);
  }
});

test("a restored project without a git remote survives work in another folder", () => {
  const [home, other] = [tempHome(), tempHome()];
  const a = clone(home, "a", null);
  note(a.m, "Mine");
  const { id } = ok(a.m("where"));
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const at = plainIn(other);
  ok(at("restore", "--from", out));

  const b = clone(other, "b", null);
  note(b.m, "Of B");
  git(b.root, ["remote", "add", "origin", "git@github.com:acme/b.git"], other);
  ok(b.m("local"));
  note(b.m, "Also of B");

  assert.deepEqual(ok(at("list", "--project", id, "--type", "Note")).items.map((x) => x.title), ["Mine"]);
});

test("the backup keeps the only copy of a clone that is away when the home copy becomes newer", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const { id } = ok(a.m("where"));
  ok(a.m("local"));
  put(a.local, "notes/shared.md", noteText("Shared", "Only in the clone"));
  ok(a.m("status"));
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  renameSync(a.root, `${a.root}-away`);
  put(slice(home, id), "notes/shared.md", noteText("Shared", "Newer at home", "2026-10-09T00:00:00.000Z"));

  const [packed] = ok(plainIn(home)("backup", "--out", out)).slices;

  assert.deepEqual(packed.notRead, [a.root]);
  assert.match(readFileSync(join(out, "slices", id, "notes", "shared.md"), "utf8"), /Newer at home/);
  assert.match(readFileSync(join(out, "other-versions", id, "1", "notes", "shared.md"), "utf8"), /Only in the clone/);
});

test("the backup keeps the records of a clone that is away while a new repository is in its folder", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  ok(a.m("local"));
  note(a.m, "Only in A");
  const { id } = ok(b.m("where"));
  const out = join(home, "backup");
  ok(b.m("backup", "--out", out));
  renameSync(a.root, `${a.root}-away`);
  initRepo(home, { origin: ORIGIN, name: "a" });

  for (let i = 0; i < 2; i++) assert.deepEqual(ok(b.m("backup", "--out", out)).slices[0].notRead, [a.root]);

  assert.ok(existsSync(join(out, "slices", id, "notes", "only-in-a.md")));
});

test("a local store from Mental 0.17.2 stops its clock by the name of its folder", () => {
  const home = tempHome();
  const a = clone(home, "a");
  ok(a.m("local"));
  note(a.m, "Seed");
  ok(a.m("option", "track", "on"));
  ok(a.m("track", "start", "--title-internal", "Work"));
  writeFileSync(join(a.local, ".mental-local"), "local\n");
  rmSync(join(a.root, ".mental-id"), { force: true });

  ok(plainIn(home)("track", "stop", "--dir", a.local));

  assert.equal(ok(a.m("heartbeat")).track.runningCount, 0);
});
