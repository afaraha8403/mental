/**
 * A store belongs to the project whose id it carries, wherever its folder goes. A backup is whole or it is not there.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { git, mental, tempHome } from "./helpers.mjs";
import { RESUME, clone, err, note, noteText, ok, put, slice, titles } from "./stores-helpers.mjs";

test("a backup that stops halfway leaves the last one whole, and the next one repairs the folder", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Project note");
  mkdirSync(join(home, "plain"));
  const outside = (...args) => mental(home, join(home, "plain"), [...args, "--json"]);
  ok(outside("note", "--title", "Personal note", "--tag", "demo"));
  const out = join(home, "backup");
  const { id } = ok(a.m("backup", "--out", out)).slices[0];
  const personal = readdirSync(join(out, "personal", "notes"));

  // Stopped while the new backup was made: the folder with the old one is untouched.
  mkdirSync(join(out, ".mental-new-backup", "slices"), { recursive: true });
  assert.equal(ok(a.m("restore", "--from", out, "--replace", "--confirm", "REPLACE")).slices[0].removed, 0);

  // Stopped at each step while the new one took its place.
  const previous = join(out, ".mental-previous-backup");
  mkdirSync(previous);
  renameSync(join(out, "backup.json"), join(previous, "backup.json.leaving"));
  assert.equal(err(a.m("restore", "--from", previous)).code, "usage");
  assert.equal(ok(a.m("restore", "--from", out, "--replace", "--confirm", "REPLACE")).slices[0].removed, 0);
  assert.equal(existsSync(previous), false);
  mkdirSync(previous);
  renameSync(join(out, "backup.json"), join(previous, "backup.json.leaving"));
  renameSync(join(out, "slices"), join(previous, "slices"));
  renameSync(a.root, `${a.root}-away`);
  ok(outside("backup", "--out", out));
  assert.deepEqual(readdirSync(out).sort(), ["backup.json", "personal", "slices"]);
  assert.deepEqual(readdirSync(join(out, "personal", "notes")), personal);
  assert.deepEqual(readdirSync(join(out, "slices", id, "notes")), ["project-note.md"]);

  rmSync(join(out, "personal"), { recursive: true });
  assert.match(err(outside("restore", "--from", out, "--replace", "--confirm", "REPLACE")).message, /not complete/);
  assert.equal(existsSync(join(home, ".mental", "notes", "personal-note.md")), true);
});

for (const place of ["missing", "an empty folder"]) {
  test(`both versions stay in the backup while the clone with the newer one is ${place}`, () => {
    const home = tempHome();
    const a = clone(home, "a");
    note(a.m, "Seed");
    const { id } = ok(a.m("where"));
    ok(a.m("local", "--import"));
    put(slice(home, id), "notes/shared.md", noteText("Shared", "Version-home"));
    put(a.local, "notes/shared.md", noteText("Shared", "Version-local", "2026-10-05T00:00:00.000Z"));
    const [out, plain] = [join(home, "backup"), join(home, "plain")];
    mkdirSync(plain);
    ok(a.m("backup", "--out", out));
    renameSync(a.root, `${a.root}-away`);
    if (place !== "missing") mkdirSync(a.root);

    for (let i = 0; i < 2; i++) assert.deepEqual(ok(mental(home, plain, ["backup", "--out", out, "--json"])).slices[0].notRead, [a.root]);

    assert.match(readFileSync(join(out, "slices", id, "notes", "shared.md"), "utf8"), /Version-local/);
    assert.match(readFileSync(join(out, "other-versions", id, "1", "notes", "shared.md"), "utf8"), /Version-home/);
    assert.equal(existsSync(join(out, "other-versions", id, "2")), false);
  });
}

test("a merge of journal days keeps remarks and odd bytes, and a day that cannot be merged stays apart", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const { id } = ok(a.m("where"));
  ok(a.m("local"));
  const day = (entry, remark = "") => `---\ntype: Journal${remark}\ntimestamp: "2026-10-01T00:00:00Z"\n---\n\n# Day\n\n${entry}\n`;
  put(a.local, "journal/2026-10-01.md", day("## 10:00 — Local\nHere.", " # preserve this remark"));
  put(slice(home, id), "journal/2026-10-01.md", day("## 11:00 — Home\nThere."));
  const odd = Buffer.concat([Buffer.from(day("## 10:00 — Odd\nByte ")), Buffer.from([0xfe])]);
  put(a.local, "journal/2026-10-02.md", odd);
  put(slice(home, id), "journal/2026-10-02.md", day("## 11:00 — Home\nThere."));
  const common = "## 13:00 — Common\nSame.";
  put(a.local, "journal/2026-10-03.md", day(common));
  put(slice(home, id), "journal/2026-10-03.md", day(common).replace("# Day\n\n", "\n09:00 handwritten summary\nimportant loose text\n\n"));
  const out = join(home, "backup");

  ok(a.m("backup", "--out", out));
  const all = readdirSync(out, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name)));
  assert.ok(all.some((b) => b.equals(odd)));
  assert.ok(all.some((b) => /preserve this remark/.test(b.toString())));
  assert.ok(all.some((b) => /important loose text/.test(b.toString())));

  const done = ok(a.m("local", "--import"));
  const merged = readFileSync(join(a.local, "journal", "2026-10-01.md"), "utf8");
  assert.match(merged, /type: Journal # preserve this remark/);
  assert.match(merged, /11:00 — Home/);
  assert.ok(readFileSync(join(a.local, "journal", "2026-10-02.md")).equals(odd));
  assert.deepEqual(done.differs, ["journal/2026-10-02.md"]);
  assert.match(readFileSync(join(a.local, "journal", "2026-10-03.md"), "utf8"), /important loose text/);
});

for (const remotes of ["without remotes", "with other remotes, after a command ran in it"]) {
  test(`a store ${remotes} that takes the folder of an old one keeps its own project`, () => {
    const home = tempHome();
    const origin = (name) => (remotes === "without remotes" ? null : `git@github.com:acme/${name}.git`);
    const a = clone(home, "a", origin("a"));
    const b = clone(tempHome(), "b", origin("b"));
    for (const [c, title] of [[a, "Of A"], [b, "Of B"]]) {
      ok(c.m("local"));
      note(c.m, title);
      ok(c.m("option", "track", "on", "--all"));
      ok(c.m("track", "start", "--title-internal", `Work ${title}`));
    }
    const { id } = ok(a.m("where"));
    const out = join(home, "backup");
    ok(a.m("backup", "--out", out));
    renameSync(a.root, `${a.root}-old`);
    renameSync(b.root, a.root);
    if (remotes !== "without remotes") ok(a.m("status"));
    const plain = join(home, "plain");
    mkdirSync(plain);
    const at = (...args) => mental(home, plain, [...args, "--json"]);

    ok(at("restore", "--from", out));
    ok(at("note", "--project", id, "--title", "For A", "--tag", "demo"));
    assert.doesNotMatch(JSON.stringify(ok(at("track", "report", "--all")).chunks.find((c) => c.id === id) ?? {}), /Work Of B/);
    assert.deepEqual(titles(a.m), ["Of B"]);
    assert.notEqual(ok(a.m("where")).id, id);
  });
}

test("a split clone that takes the folder of the first one keeps its own notes and clock", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  ok(a.m("local"));
  note(a.m, "Of A");
  const { id } = ok(a.m("where"));
  ok(b.m("split"));
  ok(b.m("local"));
  ok(b.m("option", "track", "on", "--all"));
  ok(b.m("track", "start", "--title-internal", "Work in B"));
  renameSync(a.root, `${a.root}-old`);
  renameSync(b.root, a.root);
  const plain = join(home, "plain");
  mkdirSync(plain);

  assert.equal(err(mental(home, plain, ["note", "--project", id, "--title", "For A", "--tag", "demo", "--json"])).code, "not-found");
  assert.deepEqual(titles(a.m), []);
  const { chunks } = ok(mental(home, plain, ["track", "report", "--all", "--json"]));
  assert.doesNotMatch(JSON.stringify(chunks.find((c) => c.id === id) ?? {}), /Work in B/);
});

test("a local store without a remote stays known when it gets one, when it moves, and next to its copy", () => {
  const home = tempHome();
  const a = clone(home, "a", null);
  ok(a.m("local"));
  note(a.m, "Mine");
  const { id } = ok(a.m("where"));
  ok(a.m("option", "track", "on", "--all"));
  ok(a.m("track", "start", "--title-internal", "Work"));
  const plain = join(home, "plain");
  mkdirSync(plain);
  const at = (...args) => mental(home, plain, [...args, "--json"]);
  for (const origin of ["git@github.com:acme/new.git", "file:///tmp/repo.git"]) {
    git(a.root, ["config", "remote.origin.url", origin], home);
    assert.deepEqual(ok(at("list", "--project", id, "--type", "Note")).items.map((x) => x.title), ["Mine"]);
    assert.match(JSON.stringify(ok(at("track", "report", "--all")).chunks), /Work/);
    assert.match(err(at("option", "track", "off", "--all")).message, /1 running interval/);
  }

  git(a.root, ["remote", "remove", "origin"], home);
  renameSync(a.root, `${a.root}-new`);
  const moved = (...args) => mental(home, `${a.root}-new`, [...args, "--json"]);
  assert.equal(ok(moved("where")).id, id);
  assert.equal(ok(moved("backup", "--out", join(home, "backup"))).slices[0].notRead, undefined);

  cpSync(`${a.root}-new`, `${a.root}-copy`, { recursive: true });
  const copy = (...args) => mental(home, `${a.root}-copy`, [...args, "--json"]);
  note(copy, "In the copy");
  assert.notEqual(ok(copy("where")).id, id);
  assert.equal(ok(moved("where")).id, id);
});

test("split says to stop a clock that runs in the local store first", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a"), clone(home, "b")];
  ok(a.m("option", "track", "on", "--all"));
  ok(a.m("track", "start", "--title-internal", "Work"));
  ok(b.m("local", "--import"));

  assert.match(err(b.m("split", "--copy")).message, /track stop/);
  ok(b.m("track", "stop"));
  ok(b.m("split", "--copy"));
  assert.equal(ok(b.m("heartbeat")).track.runningCount, 0);
});

test("the stop command that `option track off` names works when only this project has tracking on", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  ok(a.m("option", "track", "on"));
  ok(a.m("track", "start", "--title-internal", "At home"));
  ok(a.m("local"));

  const stop = /mental track stop --dir "([^"]+)"/.exec(err(a.m("option", "track", "off")).message);
  ok(a.m("track", "stop", "--dir", stop[1]));
  ok(a.m("option", "track", "off"));
});

test("a hand-over that cannot be made for a long reference or a file as the target changes nothing", () => {
  const home = tempHome();
  const { m } = clone(home, "a");
  note(m, "seed");
  ok(m("option", "track", "on"));
  ok(m("track", "start", "--title-internal", "Work"));
  const file = put(home, "taken", "A file.");

  for (const [ref, share] of [["docs/sk-abcdefghijklmnop.md", join(home, "share")], ["docs/plan.md", file]]) {
    err(m("handoff", "--title", "Trial", "--resume", RESUME, "--ref", ref, "--share", share));
    const hb = ok(m("heartbeat"));
    assert.equal(hb.track.runningCount, 1);
    assert.doesNotMatch(JSON.stringify(hb.handoff ?? {}), /Trial/);
  }
});

test("a record without a timestamp is judged by the time of its file, also in a backup", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const { id } = ok(a.m("where"));
  ok(a.m("local"));
  const [older, newer] = [put(a.local, "notes/bare.md", "# Older\n"), put(slice(home, id), "notes/bare.md", "# Newer\n")];
  utimesSync(older, 100, 100);
  utimesSync(newer, 200, 200);

  ok(a.m("backup", "--out", join(home, "backup")));

  assert.match(readFileSync(join(home, "backup", "slices", id, "notes", "bare.md"), "utf8"), /Newer/);
});
