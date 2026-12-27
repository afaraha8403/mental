/**
 * Backup, restore, import, split and the clock, for a project with several clones and stores.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { git, mental, tempHome } from "./helpers.mjs";
import { RESUME, clone, err, note, noteText, ok, put, slice, titles } from "./stores-helpers.mjs";

test("import into a local store keeps a comment in the frontmatter and a file that is not text", () => {
  const home = tempHome();
  const { m, local } = clone(home, "a");
  note(m, "Reviewed");
  const { id } = ok(m("where"));
  const source = join(slice(home, id), "notes", "reviewed.md");
  ok(m("local"));
  const mine = put(local, "notes/reviewed.md", readFileSync(source, "utf8").replace("type: Note", "type: Note # keep this remark"));
  put(slice(home, id), "notes/scan.bin", Buffer.from([0x61, 0xfe]));
  put(local, "notes/scan.bin", Buffer.from([0x61, 0xff]));

  const done = ok(m("local", "--import"));

  assert.match(readFileSync(mine, "utf8"), /# keep this remark/);
  assert.deepEqual([...readFileSync(join(local, "notes", "scan.bin"))], [0x61, 0xff]);
  assert.deepEqual(done.differs.sort(), ["notes/reviewed.md", "notes/scan.bin"]);
});

test("a backup and a restore keep the text that stands above the entries of a journal day", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  ok(a.m("local"));
  ok(b.m("status"));
  const { id } = ok(b.m("where"));
  put(slice(home, id), "journal/2026-10-01.md", "# Day\n\nHandwritten text.\n");
  put(a.local, "journal/2026-10-01.md", "# Day\n\n## 10:00 — Test\nIt works.\n");
  const out = join(home, "backup");

  ok(a.m("backup", "--out", out));
  ok(a.m("restore", "--from", out, "--replace", "--confirm", "REPLACE"));

  const day = readFileSync(join(slice(home, id), "journal", "2026-10-01.md"), "utf8");
  assert.match(day, /Handwritten text\./);
  assert.match(day, /It works\./);
  ok(a.m("restore", "--from", out));
  assert.equal(readFileSync(join(slice(home, id), "journal", "2026-10-01.md"), "utf8"), day, "a second restore adds nothing");
});

test("a backup holds all three versions of one record", () => {
  const home = tempHome();
  const clones = ["a", "b"].map((name) => clone(home, name));
  const third = clone(home, "c");
  for (const c of clones) ok(c.m("local"));
  const { id } = ok(third.m("where"));
  ok(third.m("status"));
  put(slice(home, id), "notes/shared.md", noteText("Shared", "Version-home"));
  put(clones[0].local, "notes/shared.md", noteText("Shared", "Version-a", "2026-10-02T00:00:00.000Z"));
  put(clones[1].local, "notes/shared.md", noteText("Shared", "Version-b", "2026-10-03T00:00:00.000Z"));
  const out = join(home, "backup");

  ok(third.m("backup", "--out", out));

  const text = readdirSync(out, { recursive: true, withFileTypes: true }).filter((f) => f.name === "shared.md").map((f) => readFileSync(join(f.parentPath, f.name), "utf8")).join();
  for (const v of ["Version-home", "Version-a", "Version-b"]) assert.match(text, new RegExp(v));
});

/** Project A with a local store, and at its old folder a clone of another project that this HOME has never seen. */
function strangerAtOldPath() {
  const home = tempHome();
  const a = clone(home, "a", "git@github.com:acme/a.git");
  ok(a.m("local"));
  note(a.m, "Of A");
  ok(a.m("option", "track", "on", "--all"));
  ok(a.m("track", "start", "--title-internal", "Work on A"));
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const { id } = ok(a.m("where"));
  renameSync(a.root, `${a.root}-old`);
  const otherHome = tempHome();
  const b = clone(otherHome, "b", "git@github.com:acme/b.git");
  ok(b.m("local"));
  note(b.m, "Of B");
  ok(b.m("option", "track", "on"));
  ok(b.m("track", "start", "--title-internal", "Work on B"));
  renameSync(b.root, a.root);
  const outside = join(home, "elsewhere");
  mkdirSync(outside);
  return { home, id, out, store: a.local, moved: `${a.root}-old`, at: (...args) => mental(home, outside, [...args, "--json"]) };
}

test("an unknown project at the folder of an old one is not written, read or packed as the old one", () => {
  const { home, id, out, store, at } = strangerAtOldPath();
  const before = readdirSync(join(store, "notes"));

  assert.deepEqual(ok(at("restore", "--from", out)).slices[0].notWritten, [dirname(store)]);
  assert.deepEqual(readdirSync(join(store, "notes")), before);
  ok(at("note", "--project", id, "--title", "For A", "--tag", "demo"));
  assert.deepEqual(readdirSync(join(store, "notes")), before);
  assert.ok(existsSync(join(slice(home, id), "notes", "for-a.md")));

  const report = JSON.stringify(ok(at("track", "report", "--all")));
  assert.doesNotMatch(report, /Work on B/);

  const again = ok(at("backup", "--out", out));
  assert.deepEqual(readdirSync(join(out, "slices", id, "notes")).sort(), ["for-a.md", "of-a.md"], "the last backup of A is not thrown away");
  assert.deepEqual(again.slices[0].notRead, [dirname(store)]);
});

test("a local clone that was renamed is still in the backup and still gets an import", () => {
  const home = tempHome();
  const a = clone(home, "a");
  ok(a.m("local"));
  note(a.m, "Mine");
  const [out, share] = [join(home, "backup"), join(home, "share")];
  ok(a.m("backup", "--out", out));
  const mate = clone(tempHome(), "mate");
  note(mate.m, "From the mate");
  ok(mate.m("handoff", "--title", "Over", "--resume", RESUME, "--share", share));
  const { id } = ok(a.m("where"));
  renameSync(a.root, `${a.root}-new`);
  const m = (...args) => mental(home, `${a.root}-new`, [...args, "--json"]);

  assert.equal(ok(m("backup", "--out", out)).slices[0].notRead, undefined);
  assert.deepEqual(readdirSync(join(out, "slices", id, "notes")), ["mine.md"]);
  ok(m("import", share));
  assert.deepEqual(titles(m), ["From the mate", "Mine"]);
});

test("a backup keeps the records of a local store that is not on this computer at the moment", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b", "git@github.com:acme/b.git")];
  ok(a.m("local"));
  note(a.m, "On the other disk");
  note(b.m, "Of B");
  const out = join(home, "backup");
  ok(b.m("backup", "--out", out));
  const { id } = ok(a.m("where"));
  renameSync(a.root, `${a.root}-away`);

  const packed = ok(b.m("backup", "--out", out));

  assert.deepEqual(readdirSync(join(out, "slices", id, "notes")), ["on-the-other-disk.md"]);
  assert.deepEqual(packed.slices.find((s) => s.id === id).notRead, [a.root]);
});

test("activity that is only in the home hours keeps the home copy", () => {
  const home = tempHome();
  const { m, local } = clone(home, "a");
  note(m, "seed");
  ok(m("option", "track", "on"));
  ok(m("track", "start", "--title-internal", "Work"));
  const { id } = ok(m("where"));
  ok(m("local", "--import"));
  const db = new DatabaseSync(join(slice(home, id), "time.sqlite"));
  const row = db.prepare("SELECT id FROM intervals").get();
  db.prepare("INSERT INTO activity (interval_id, ts_ms, source) VALUES (?, ?, ?)").run(row.id, 1_790_000_000_000, "prompt");
  db.close();

  const moved = ok(m("local", "--move", "--delete-home"));

  assert.deepEqual([moved.purged, moved.differs], [null, ["time.sqlite"]]);
  assert.equal(existsSync(join(local, "time.sqlite")), true);
});

test("split --copy leaves the hours and a running clock with the first project", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  ok(a.m("option", "track", "on", "--all"));
  ok(a.m("track", "start", "--title-internal", "Work"));
  ok(b.m("split", "--copy"));

  const { chunks } = ok(a.m("track", "report", "--all"));

  assert.equal(chunks.filter((c) => /Work/.test(JSON.stringify(c))).length, 1);
  assert.equal(ok(b.m("heartbeat")).track.runningCount, 0);
});

test("time tracking does not go off while a clock runs in the home copy or in another clone of the project", () => {
  const home = tempHome();
  const a = clone(home, "a");
  ok(a.m("option", "track", "on", "--all"));
  ok(a.m("track", "start", "--title-internal", "At home"));
  ok(a.m("local"));

  for (const scope of [["--all"], []]) {
    const refused = err(a.m("option", "track", "off", ...scope));
    const stop = /mental track stop --dir "([^"]+)"/.exec(refused.message);
    assert.ok(stop, refused.message);
    if (!scope.length) ok(a.m("track", "stop", "--dir", stop[1]));
  }
  ok(a.m("option", "track", "off"));

  const second = clone(home, "a2");
  ok(second.m("local"));
  ok(a.m("option", "track", "on"));
  ok(second.m("track", "start", "--title-internal", "In the second clone"));
  assert.match(err(a.m("option", "track", "off")).message, /1 running interval/);
});

test("a hand-over that is refused for a reference changes nothing", () => {
  const home = tempHome();
  const { m } = clone(home, "a");
  note(m, "seed");
  ok(m("option", "track", "on"));
  ok(m("track", "start", "--title-internal", "Work"));

  assert.equal(err(m("handoff", "--title", "Trial", "--resume", RESUME, "--ref", "docs/sk-foo.md", "--share", join(home, "share"))).code, "secrets");

  const hb = ok(m("heartbeat"));
  assert.equal(hb.track.runningCount, 1);
  assert.doesNotMatch(JSON.stringify(hb.handoff ?? {}), /Trial/);
});

test("restore --replace says that it replaced the home copy, and counts a local store on its own", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  ok(a.m("local"));
  note(b.m, "Packed");
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  note(b.m, "Only at home");

  const [row] = ok(a.m("restore", "--from", out, "--replace", "--confirm", "REPLACE")).slices;

  assert.deepEqual([row.action, row.removed, row.wrote], ["replaced", 1, 1]);
  assert.deepEqual([row.localStores[0].root, row.localStores[0].wrote], [a.local, 1]);
});
