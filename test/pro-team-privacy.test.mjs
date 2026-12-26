import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { localDate } from "../bin/lib/okf.mjs";
import { conceptText, pushedChanges, serverRecords } from "./pro-concept-helpers.mjs";
import { enroll, enrolled, startTeam } from "./pro-team-helpers.mjs";

const DAY = "2026-03-01";
const day = (...hops) => `---\ntype: Journal\n---\n# ${DAY}\n\n${hops.map(([t, h, text = h]) => `## ${t} — ${h}\n\nResume: ${text}\n`).join("\n")}`;
const JOURNAL = `journal/${DAY}.md`;

/** Everything of this person that the team can read, as one text. */
const teamReads = (t, dev) => Object.values(t.shared(dev)).filter((r) => r.kind !== "presence").map((r) => `${r.key}\n${r.body}`).join("\n");
/** Every note and hop that the person's own space holds, as one text. */
const spaceHas = (t, dev) => serverRecords(t.fake, dev.pid).filter((r) => !r.deleted).map((r) => r.body).join("\n");

/** Runs `fn` for a person who has notes from before they joined. */
const withOld = (fn) => async () => {
  const t = await startTeam(["ali", "paul"]);
  try {
    const { ali, paul } = t.devices;
    ali.put(JOURNAL, day(["09:00", "Old hop"]));
    ali.put("notes/old.md", conceptText({ title: "Old note" }));
    ali.put("notes/asked.md", conceptText({ title: "Old note marked team", extra: "visibility: team\n" }));
    await enroll(t, ali);
    await fn({ ...t, ali, paul });
  } finally {
    await t.close();
  }
};

test("joining shares nothing that was there, whatever its text asks for; what is written after is shared", withOld(async (t) => {
  const { ali, paul } = t;
  assert.deepEqual(t.sharedKeys(ali), []);
  const rel = await ali.decide("New decision");
  await ali.hop("New hop");
  await ali.ok();
  assert.equal(t.sharedKeys(ali).length, 2);
  assert.ok(t.sharedKeys(ali).includes(rel));
  assert.match(spaceHas(t, ali), /Old note marked team/, "the person's own space has everything");
  await enroll(t, paul);
  const seen = paul.overlayFiles(ali).map((f) => readFileSync(join(paul.overlay(ali), f), "utf8")).join("\n");
  assert.match(seen, /New decision/);
  assert.match(seen, /New hop/);
  assert.doesNotMatch(seen, /Old/);
}));

test("old notes that this computer never sent are not shared either", async () => {
  const t = await startTeam(["ali"]);
  try {
    const { ali } = t.devices;
    await ali.ok();
    // Written without a connection, before the join.
    ali.put(JOURNAL, day(["09:00", "Old hop"]));
    ali.put("notes/old.md", conceptText({ title: "Old note" }));
    t.fake.join(t.sync, ali.account, "ali");
    await ali.ok();
    assert.deepEqual(t.sharedKeys(ali), []);
    assert.match(spaceHas(t, ali), /Old hop/);
  } finally {
    await t.close();
  }
});

test("a computer that was off during the join shares nothing that it had, also when the notes changed since", async () => {
  const t = await startTeam(["ali"]);
  try {
    const { ali } = t.devices;
    await ali.ok();
    const laptop = t.secondComputer(ali);
    await laptop.ok();
    laptop.put("notes/laptop.md", conceptText({ title: "On the laptop" }));
    laptop.put(JOURNAL, day(["10:00", "Laptop hop"]));
    t.fake.join(t.sync, ali.account, "ali");
    await ali.ok();
    await laptop.ok();
    assert.deepEqual(t.sharedKeys(ali), []);
    laptop.put("notes/laptop.md", conceptText({ title: "On the laptop", body: "Edited." }));
    laptop.put(JOURNAL, day(["10:00", "Laptop hop", "Edited."]));
    await laptop.ok();
    assert.deepEqual(t.sharedKeys(ali), []);
    laptop.put("notes/after.md", conceptText({ title: "After" }));
    await laptop.ok();
    assert.deepEqual(t.sharedKeys(ali), ["notes/after.md"]);
  } finally {
    await t.close();
  }
});

test("editing or renaming an old note or hop does not share it", withOld(async (t) => {
  const { ali } = t;
  ali.put(JOURNAL, day(["09:00", "Old hop", "with an edit"]));
  ali.put("notes/old.md", conceptText({ title: "Old note", body: "Edited." }));
  await ali.ok();
  assert.deepEqual(t.sharedKeys(ali), []);
  // The heading, the time and the name change too.
  ali.put(JOURNAL, day(["09:05", "Old hop with another title", "with an edit"]));
  ali.rm("notes/old.md");
  ali.put("notes/renamed.md", conceptText({ title: "Old note", body: "Edited again." }));
  await ali.ok();
  assert.deepEqual(t.sharedKeys(ali), []);
  assert.match(spaceHas(t, ali), /Old hop with another title/);
  assert.match(spaceHas(t, ali), /Edited again/);
}));

test("an old note that was edited or renamed before it was ever sent stays with the person", async () => {
  const t = await startTeam(["ali"]);
  try {
    const { ali } = t.devices;
    await ali.ok();
    const text = conceptText({ title: "Has a secret", body: `${["pass", "word"].join("")} = "${"hunter2".repeat(4)}"` });
    ali.put("notes/held.md", text);
    t.fake.join(t.sync, ali.account, "ali");
    assert.equal((await ali.ok()).heldRecords.length, 1);
    ali.rm("notes/held.md");
    ali.put("notes/clean.md", conceptText({ title: "Has a secret", body: "Not any more." }));
    await ali.ok();
    assert.ok(t.fake.liveKeys(ali.pid, ali.account).includes("notes/clean.md"));
    assert.deepEqual(t.sharedKeys(ali), []);
  } finally {
    await t.close();
  }
});

test("a shared note and a shared hop stay shared through edits, renames and an undo", async () => {
  const t = await enrolled(["ali"]);
  try {
    const { ali } = t;
    ali.put(JOURNAL, day(["09:00", "Hop", "first"]));
    ali.put("notes/a.md", conceptText({ title: "Note", body: "first" }));
    await ali.ok();
    ali.put(JOURNAL, day(["09:00", "Hop", "second"]));
    ali.put("notes/a.md", conceptText({ title: "Note", body: "second" }));
    await ali.ok();
    assert.equal(t.sharedKeys(ali).length, 2, "the first version of the hop is gone");
    assert.doesNotMatch(teamReads(t, ali), /first/);
    ali.put(JOURNAL, day(["09:07", "Hop", "third"]));
    ali.rm("notes/a.md");
    ali.put("notes/b.md", conceptText({ title: "Note", body: "third" }));
    await ali.ok();
    assert.equal(t.sharedKeys(ali).length, 2);
    assert.doesNotMatch(teamReads(t, ali), /first|second/);
    ali.put(JOURNAL, day(["09:00", "Hop", "second"]));
    await ali.ok();
    assert.match(teamReads(t, ali), /second/);
    assert.equal(t.sharedKeys(ali).length, 2, "the undone version is gone");
    // The versions that were replaced do not come back into the file.
    await ali.ok();
    const other = t.secondComputer(ali);
    await other.ok();
    for (const d of [ali, other]) assert.equal(d.read(JOURNAL).split("## ").length, 2, d.read(JOURNAL));
  } finally {
    await t.close();
  }
});

test("leaving and joining again: what was written in between is not shared", async () => {
  const t = await enrolled(["ali"]);
  try {
    const { ali } = t;
    ali.put("notes/first.md", conceptText({ title: "First" }));
    await ali.ok();
    t.fake.leave(t.sync, ali.account, { erase: true });
    await ali.ok();
    ali.put("notes/between.md", conceptText({ title: "Between" }));
    ali.put(JOURNAL, day(["09:00", "Between"]));
    // Joined again before this computer synced once.
    t.fake.join(t.sync, ali.account, "ali");
    await ali.ok();
    assert.deepEqual(t.sharedKeys(ali), []);
    ali.put("notes/first.md", conceptText({ title: "First", body: "Edited." }));
    ali.put("notes/after.md", conceptText({ title: "After" }));
    await ali.ok();
    assert.deepEqual(t.sharedKeys(ali), ["notes/after.md"], "an edit of a note from the first time does not share it again");
  } finally {
    await t.close();
  }
});

test("a computer that lost its cache shares nothing by guessing, and what is shared stays shared", async () => {
  const t = await enrolled(["ali"]);
  try {
    const { ali } = t;
    ali.put("notes/shared.md", conceptText({ title: "Shared" }));
    await ali.ok();
    ali.put("notes/unsent.md", conceptText({ title: "Unsent" }));
    ali.dropCache();
    await ali.ok();
    assert.deepEqual(t.sharedKeys(ali), ["notes/shared.md"]);
    ali.put("notes/shared.md", conceptText({ title: "Shared", body: "Edited." }));
    ali.put("notes/after.md", conceptText({ title: "After" }));
    await ali.ok();
    assert.deepEqual(t.sharedKeys(ali), ["notes/after.md", "notes/shared.md"]);
    assert.match(teamReads(t, ali), /Edited/);
  } finally {
    await t.close();
  }
});

test("another folder with old notes in the place of an empty one shares nothing", async () => {
  const t = await enrolled(["ali"]);
  try {
    const { ali } = t;
    const other = join(ali.home, "other-bundle");
    mkdirSync(join(other, "notes"), { recursive: true });
    rmSync(ali.bundle, { recursive: true, force: true });
    renameSync(other, ali.bundle);
    ali.put("notes/old.md", conceptText({ title: "Old" }));
    await ali.ok();
    assert.ok(t.fake.liveKeys(ali.pid, ali.account).includes("notes/old.md"));
    assert.deepEqual(t.sharedKeys(ali), []);
  } finally {
    await t.close();
  }
});

test("notes that a restore brings back are not shared", async () => {
  const t = await enrolled(["ali"]);
  try {
    const { ali } = t;
    ali.put("notes/unsent.md", conceptText({ title: "From the backup" }));
    ali.put(JOURNAL, day(["09:00", "From the backup"]));
    const pack = join(ali.home, "pack.zip");
    for (const args of [["backup", "--out", pack], ["restore", "--from", pack]]) {
      if (args[0] === "restore") {
        ali.rm("notes/unsent.md");
        ali.rm(JOURNAL);
      }
      const r = await ali.run([...args, "--json"]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
    }
    assert.notEqual(ali.read("notes/unsent.md"), null);
    await ali.ok();
    assert.match(spaceHas(t, ali), /From the backup/);
    assert.deepEqual(t.sharedKeys(ali), []);
  } finally {
    await t.close();
  }
});

test("taking a private mark away shares the note again only when it was shared before", withOld(async (t) => {
  const { ali } = t;
  const note = (title, mark) => conceptText({ title, extra: mark ? "visibility: private\n" : "" });
  ali.put("notes/new.md", note("New", false));
  await ali.ok();
  assert.deepEqual(t.sharedKeys(ali), ["notes/new.md"]);
  ali.put("notes/new.md", note("New", true));
  ali.put("notes/old.md", note("Old note", true));
  await ali.ok();
  assert.deepEqual(t.sharedKeys(ali), []);
  ali.put("notes/new.md", note("New", false));
  ali.put("notes/old.md", note("Old note", false));
  await ali.ok();
  assert.deepEqual(t.sharedKeys(ali), ["notes/new.md"]);
}));

test("today's journal: hops before the join stay, hops after it are shared, in one file", async () => {
  const t = await startTeam(["ali"]);
  try {
    const { ali } = t.devices;
    await ali.hop("Before the join");
    await enroll(t, ali);
    await ali.hop("After the join");
    await ali.ok();
    assert.match(teamReads(t, ali), /After the join/);
    assert.doesNotMatch(teamReads(t, ali), /Before the join/);
    assert.deepEqual(readdirSync(join(ali.bundle, "journal")), [`${localDate(new Date())}.md`]);
  } finally {
    await t.close();
  }
});

test("a note says that it is new only under the join that this computer knows", async () => {
  const t = await enrolled(["ali"]);
  try {
    const { ali } = t;
    ali.put("notes/a.md", conceptText({ title: "A" }));
    // The person leaves and joins again while this sync runs: its answer still named the first join.
    const push = pushedChanges(t.fake).length;
    t.fake.state.onChanges = () => {
      t.fake.state.onChanges = null;
      t.fake.leave(t.sync, ali.account);
      t.fake.join(t.sync, ali.account, "ali");
    };
    await ali.ok();
    assert.equal(pushedChanges(t.fake)[push].join, 1);
    assert.deepEqual(t.sharedKeys(ali), []);
  } finally {
    await t.close();
  }
});
