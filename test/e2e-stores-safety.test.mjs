/**
 * Nothing that a person wrote may disappear: every flow here once lost a record, or put it in the wrong project.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { copyHomeRecords, deleteHomeSlice } from "../bin/lib/stores.mjs";
import { CLI, git, gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";

const ORIGIN = "git@github.com:acme/shop.git";
const RESUME = "Continue in src/pay.ts — open loops: none";

function ok(r) {
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout).data;
}

function err(r) {
  assert.notEqual(r.status, 0, r.stdout);
  return JSON.parse(r.stdout).error;
}

/** A clone in which `.mental` is ignored, with its commands. */
function clone(home, name, origin = ORIGIN) {
  const { root } = initRepo(home, { origin, name });
  mental(home, root, ["doctor", "--fix-ignore", "--json"]);
  return { root, local: join(root, ".mental"), m: (...args) => mental(home, root, [...args, "--json"]) };
}

const slice = (home, id) => join(home, ".mental", "projects", id);
const titles = (m) => ok(m("list", "--all")).items.filter((x) => x.type !== "Journal").map((x) => x.title).sort();
const note = (m, title, body = "Text.") => ok(m("note", "--title", title, "--tag", "demo", "--body", body));

function put(root, rel, text) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
const noteText = (title, body, timestamp = "2026-10-01T00:00:00.000Z") =>
  stringifyFrontmatter({ type: "Note", title, tags: ["demo"], timestamp, status: "active" }, `# ${title}\n\n${body}\n`);

test("restore does not touch another project that now has the folder of the old one", () => {
  const home = tempHome();
  const a = clone(home, "a", "git@github.com:acme/a.git");
  const b = clone(home, "b", "git@github.com:acme/b.git");
  for (const [c, title] of [[a, "Of A"], [b, "Of B"]]) {
    ok(c.m("local"));
    note(c.m, title);
  }
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  renameSync(a.root, `${a.root}-old`);
  renameSync(b.root, a.root);

  ok(a.m("restore", "--from", out, "--replace", "--confirm", "REPLACE"));

  assert.deepEqual(titles(a.m), ["Of B"]);
});

test("restore --replace from a backup without local stores deletes nothing in a local store", () => {
  const home = tempHome();
  const { m } = clone(home, "a");
  ok(m("local"));
  note(m, "Only here");
  const out = join(home, "backup");
  const { id } = ok(m("where"));
  mkdirSync(join(out, "slices", id), { recursive: true });
  writeFileSync(join(out, "backup.json"), JSON.stringify({ version: 1, personal: false, slices: [{ id, name: "a", origins: ["github.com/acme/shop"] }] }));

  const done = ok(m("restore", "--from", out, "--replace", "--confirm", "REPLACE"));

  assert.equal(done.slices[0].removed, undefined);
  assert.equal(done.slices[0].action, "merged", "the answer does not say that the store was replaced");
  assert.deepEqual(titles(m), ["Only here"]);
});

test("two versions of one record both survive a backup and a restore", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  ok(a.m("local"));
  const { id } = ok(a.m("where"));
  ok(b.m("status"));
  const mine = put(a.local, "notes/shared.md", noteText("Shared", "LocalVersion"));
  put(slice(home, id), "notes/shared.md", noteText("Shared", "HomeVersion", "2026-10-02T00:00:00.000Z"));
  const out = join(home, "backup");

  const packed = ok(a.m("backup", "--out", out));
  assert.deepEqual(packed.slices[0].differs, ["notes/shared.md"]);
  assert.match(readFileSync(join(out, "slices", id, "notes", "shared.md"), "utf8"), /HomeVersion/);
  const other = join(out, "other-versions", id, "1", "notes", "shared.md");
  assert.match(readFileSync(other, "utf8"), /LocalVersion/);

  const back = ok(a.m("restore", "--from", out));
  assert.match(readFileSync(mine, "utf8"), /LocalVersion/);
  assert.deepEqual(back.slices[0].localStores[0].differs, ["notes/shared.md"]);
  assert.match(readFileSync(join(slice(home, id), "notes", "shared.md"), "utf8"), /HomeVersion/);
});

for (const side of ["local", "home"]) {
  test(`text without a heading in a ${side} journal day survives the move`, () => {
    const home = tempHome();
    const { m, local } = clone(home, "a");
    ok(m("note", "--title", "seed", "--tag", "demo"));
    const { id } = ok(m("where"));
    ok(m("local"));
    const odd = "# Day\n\n## \nhandwritten text\n";
    const day = "# Day\n\n## 10:00 — Review\nCheck this.\n";
    put(local, "journal/2026-10-01.md", side === "local" ? odd : day);
    put(slice(home, id), "journal/2026-10-01.md", side === "local" ? day : odd);

    ok(m("local", "--move", "--delete-home"));

    const left = [local, slice(home, id)].map((r) => join(r, "journal", "2026-10-01.md")).filter((f) => existsSync(f)).map((f) => readFileSync(f, "utf8")).join("\n");
    assert.match(left, /handwritten text/);
    assert.match(left, /Check this\./);
  });
}

test("a leftover folder that says something else is not overwritten by the home copy", () => {
  const home = tempHome();
  const { m, local } = clone(home, "a");
  note(m, "seed", "Home text.");
  const file = put(local, "notes/seed.md", noteText("seed", "Leftover text."));

  const moved = ok(m("local", "--move", "--delete-home"));

  assert.deepEqual([moved.purged, moved.differs], [null, ["notes/seed.md"]]);
  assert.match(readFileSync(file, "utf8"), /Leftover text\./);
});

test("a leftover folder in the old layout still becomes a normal local store, and the home copy can go", () => {
  const home = tempHome();
  const { m, local } = clone(home, "a");
  put(local, "notes/old.md", "# Old fact\n\nStill true.\n");

  const moved = ok(m("local", "--move", "--delete-home"));

  assert.ok(moved.purged, JSON.stringify(moved.differs));
  assert.deepEqual(titles(m), ["Old fact"]);
  assert.match(readFileSync(join(local, "notes", "old.md"), "utf8"), /^---\ntype: Note/);
});

test("a link into the home copy does not count as a second copy", { skip: process.platform === "win32" }, () => {
  const home = tempHome();
  const { m, local } = clone(home, "a");
  const { path } = note(m, "seed");
  const { id } = ok(m("where"));
  ok(m("local"));
  symlinkSync(join(slice(home, id), path), join(local, path));

  assert.equal(ok(m("local", "--move", "--delete-home")).purged, null);

  assert.match(readFileSync(join(local, path), "utf8"), /seed/);
});

test("hours that were changed only at home keep the home copy", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  note(a.m, "seed");
  const { id } = ok(a.m("where"));
  ok(a.m("option", "track", "on"));
  const started = ok(a.m("track", "start", "--title-internal", "At start"));
  const timer = started.id ?? started.focused?.id ?? started.interval?.id;
  assert.ok(timer, JSON.stringify(started));
  ok(a.m("local", "--import"));
  ok(b.m("track", "stop", "--id", timer, "--title-internal", "OnlyAtHome"));
  ok(a.m("track", "focus", "--id", timer));
  rmSync(b.root, { recursive: true, force: true });

  const moved = ok(a.m("local", "--move", "--delete-home"));

  assert.deepEqual([moved.purged, moved.differs], [null, ["time.sqlite"]]);
  assert.ok(existsSync(join(slice(home, id), "time.sqlite")));
});

test("a record that another process writes during the move arrives too", () => {
  const home = tempHome();
  const [from, to] = [join(home, "slice"), join(home, "store")];
  put(from, "notes/a.md", noteText("a", "A."));
  assert.deepEqual(copyHomeRecords(from, to), { copied: ["notes/a.md"], differs: [] });
  put(from, "notes/late.md", noteText("late", "Late."));

  assert.deepEqual(deleteHomeSlice(from, to), { purged: true, copied: ["notes/late.md"], differs: [] });
  assert.ok(existsSync(join(to, "notes", "late.md")));
  assert.deepEqual(readdirSync(home).filter((n) => n.startsWith("slice")), []);

  put(from, "notes/a.md", noteText("a", "Changed late."));
  assert.deepEqual(deleteHomeSlice(from, to), { purged: false, copied: [], differs: ["notes/a.md"] });
  assert.match(readFileSync(join(from, "notes", "a.md"), "utf8"), /Changed late/, "the home copy is back in its place");
});

test("the home copy stays while another clone reads it", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  note(a.m, "Shared by both");
  ok(b.m("status"));
  note(b.m, "From B");

  const moved = ok(a.m("local", "--move", "--delete-home"));

  assert.equal(moved.purged, null);
  assert.equal(moved.usedBy.length, 1);
  assert.deepEqual(titles(b.m), ["From B", "Shared by both"]);
  assert.deepEqual(titles(a.m), ["From B", "Shared by both"]);
});

test("the home copy also stays for a clone that got another git remote", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  note(b.m, "Read by both");
  ok(a.m("where"));
  git(b.root, ["remote", "set-url", "origin", "git@github.com:acme/renamed.git"], home);

  const moved = ok(a.m("local", "--move", "--delete-home"));

  assert.deepEqual([moved.purged, moved.usedBy], [null, [b.root]]);
  assert.deepEqual(titles(b.m), ["Read by both"]);
});

test("a backup folder and a hand-over folder never take each other's place", () => {
  const home = tempHome();
  const { m } = clone(home, "a");
  note(m, "seed");
  const [backup, share] = [join(home, "backup"), join(home, "share")];
  ok(m("backup", "--out", backup));
  assert.match(err(m("handoff", "--title", "Sending", "--resume", RESUME, "--share", backup)).message, /holds a Mental backup/);
  assert.equal(existsSync(join(backup, "HANDOFF.md")), false);
  ok(m("handoff", "--title", "Sending", "--resume", RESUME, "--share", share));
  ok(m("handoff", "--title", "Sending again", "--resume", RESUME, "--share", share));
  assert.match(err(m("backup", "--out", share)).message, /hand-over/);
});

test("import goes to the clone where it runs when a split project has the same origin", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  ok(a.m("status"));
  note(a.m, "Of A");
  ok(b.m("split"));
  ok(b.m("local"));
  const mate = tempHome();
  const c = clone(mate, "c");
  note(c.m, "From the teammate");
  const out = join(mate, "share");
  ok(c.m("handoff", "--title", "Over", "--resume", RESUME, "--share", out));

  ok(b.m("import", out));

  assert.deepEqual(titles(b.m), ["From the teammate"]);
  assert.deepEqual(titles(a.m), ["Of A"]);
  const elsewhere = join(home, "elsewhere");
  mkdirSync(elsewhere);
  assert.equal(err(mental(home, elsewhere, ["import", out, "--json"])).code, "ambiguous");
});

test("a hand-over that is refused for its own text changes nothing", () => {
  const home = tempHome();
  const { m } = clone(home, "a");
  note(m, "seed");
  ok(m("option", "track", "on"));
  ok(m("track", "start", "--title-internal", "Work"));

  assert.equal(err(m("handoff", "--title", "Once", "--resume", "work on sk-foo tomorrow", "--share", join(home, "share"))).code, "secrets");

  const hb = ok(m("heartbeat"));
  assert.equal(hb.track.runningCount, 1);
  assert.notEqual(hb.handoff?.resume, "work on sk-foo tomorrow");
});

test("time tracking does not go off everywhere while a clock runs in a second local store", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  for (const c of [a, b]) ok(c.m("local"));
  ok(b.m("option", "track", "on"));
  ok(b.m("track", "start", "--title-internal", "In B"));

  assert.match(err(a.m("option", "track", "off", "--all")).message, /1 running interval/);
  const report = ok(a.m("track", "report", "--all"));
  assert.match(report.skipped.map((s) => s.reason).join(), /other hours are in .*b/);
});

test("split --copy in a fork says so when there is nothing to copy, and creates no project", () => {
  const home = tempHome();
  const up = clone(home, "shop");
  ok(up.m("local"));
  note(up.m, "Upstream");
  renameSync(up.root, `${up.root}-moved`);
  const fork = clone(home, "fork", "git@github.com:ada/shop.git");
  git(fork.root, ["remote", "add", "upstream", ORIGIN], home);

  assert.equal(err(fork.m("split", "--copy")).code, "not-found");
  assert.equal(err(fork.m("status")).code, "fork", "still undecided");
});

test("output that could not be written is a failure", { skip: !existsSync("/dev/full") }, () => {
  const home = tempHome();
  const { root } = clone(home, "a");
  const r = spawnSync("/bin/sh", ["-c", `"${process.execPath}" "${CLI}" where --json > /dev/full`], { cwd: root, env: gitEnv(home), encoding: "utf8" });
  assert.notEqual(r.status, 0);
});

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
