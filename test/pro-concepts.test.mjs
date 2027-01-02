import { test } from "node:test";
import { localDate } from "../bin/lib/okf.mjs";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { applyTag } from "../bin/lib/retag.mjs";
import { listLocalHops } from "../bin/lib/pro-hops.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { NO_BG, envelope, mentalAsync } from "./pro-helpers.mjs";
import { conceptDevice, conceptText, pushedChanges, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { enrolled } from "./pro-team-helpers.mjs";

const prjOf = (r) => r.data.project.serverProjectId;
const POSTS_AFTER = (fake, mark) => fake.state.log.slice(mark).filter((r) => r.method === "POST");

test("every record type round-trips A→B byte-identical and a no-op sync changes nothing", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    await a.run(["journal", "--title", "first hop", "--body", "Hop body.", "--resume", "next", "--json"]);
    const decision = await a.decide("Keep it small");
    const attention = await a.attention("Check the thing");
    const note = await a.note("A fact");
    a.put("notes/nested/deep.md", conceptText({ title: "Nested", body: "Résumé: naïve café — ✓ 日本語" }));
    a.put("decisions/crlf.md", conceptText({ type: "Decision", title: "Windows line endings" }).replace(/\n/g, "\r\n"));
    assert.equal((await a.run(["status"])).status, 0);

    const first = await a.sync();
    assert.equal(first.ok, true, JSON.stringify(first));
    const prj = prjOf(first);
    assert.equal(first.data.records.pushed, 6, "decision, attention, note, nested note, crlf decision, status");
    assert.deepEqual(
      serverRecords(fake, prj).map((r) => r.kind).sort(),
      ["attention", "decision", "decision", "hop", "note", "note", "status"],
    );
    const second = await b.sync();
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.data.records.pulled, 6);
    assert.equal(second.data.records.conflicts, 0);
    assert.deepEqual(b.tree(), a.tree(), "every synced file is byte-identical on B");
    assert.ok(b.read("decisions/crlf.md").includes("\r\n"), "CRLF bytes are kept, not normalized");
    assert.ok(b.read("notes/nested/deep.md").includes("Résumé: naïve café — ✓ 日本語"));
    assert.deepEqual([decision, attention, note].every((p) => b.read(p) === a.read(p)), true);
    // The server stores exactly the file bytes and their sha256.
    for (const r of serverRecords(fake, prj).filter((x) => x.kind !== "hop")) {
      assert.equal(r.body, a.read(r.key));
    }

    await a.sync();
    const before = { a: a.tree(), b: b.tree() };
    const mark = fake.state.log.length;
    for (const d of [a, b, a, b]) {
      const r = await d.sync();
      assert.equal(r.data.pushed, 0);
      assert.equal(r.data.pulled, 0);
    }
    assert.deepEqual({ a: a.tree(), b: b.tree() }, before, "a no-op sync changes zero bytes");
    assert.deepEqual(POSTS_AFTER(fake, mark), [], "a no-op sync sends zero changes");
  } finally {
    await fake.close();
  }
});

test("an edit on one device reaches the other and a no-op round trip stays quiet", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    const path = await a.decide("Pick a store");
    await a.sync();
    await b.sync();
    assert.equal((await a.run(["decide", "--path", path, "--status", "decided", "--json"])).status, 0);
    const r = await a.sync();
    assert.equal(r.data.records.pushed, 1);
    const pulled = await b.sync();
    assert.equal(pulled.data.records.pulled, 1);
    assert.equal(pulled.data.records.conflicts, 0);
    assert.match(b.read(path), /status: decided/);
    assert.equal(b.conflicts().length, 0);
    assert.deepEqual(b.tree(), a.tree());
  } finally {
    await fake.close();
  }
});

const D = "decisions/2026-01-01-store.md";
const baseDecision = () => conceptText({ type: "Decision", title: "Store choice", tags: "[]", body: "Original reasoning." });
const handEdit = (who) => (d) => appendFileSync(d.abs(D), `\nHand edit by ${who}.\n`);
const updateEdit = (who) => async (d) => {
  const r = await d.run(["decide", "--path", D, "--description", `Updated by ${who}`, "--json"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
};
const retagEdit = () => (d) => assert.equal(applyTag(d.abs(D), "storage"), true);
const supersedeEdit = () => async (d) => {
  const r = await d.run(["supersede", D, "--by", "decisions/2026-02-02-newer.md", "--json"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
};

const MATRIX = [
  ["retag vs hand edit", retagEdit(), handEdit("B")],
  ["supersede vs offline decide update", supersedeEdit(), updateEdit("B")],
  ["hand edit vs retag", handEdit("A"), retagEdit()],
  ["offline update vs offline update", updateEdit("A"), updateEdit("B")],
  ["hand edit vs hand edit", handEdit("A"), handEdit("B")],
];

for (const [name, editA, editB] of MATRIX) {
  test(`conflict matrix: ${name} keeps both versions, one notice, no tombstone`, async () => {
    const fake = await startFakeProServer();
    try {
      const a = await conceptDevice(fake);
      const b = await conceptDevice(fake);
      a.put(D, baseDecision());
      a.put("decisions/2026-02-02-newer.md", conceptText({ type: "Decision", title: "Newer choice" }));
      const first = await a.sync();
      const prj = prjOf(first);
      await b.sync();
      assert.deepEqual(b.tree(), a.tree());

      await editA(a);
      await editB(b);
      const versionA = a.read(D);
      const versionB = b.read(D);
      assert.notEqual(versionA, versionB);
      assert.notEqual(versionA, baseDecision());
      assert.notEqual(versionB, baseDecision());

      for (let round = 0; round < 3; round += 1) {
        for (const d of [a, b]) {
          const r = await d.sync();
          assert.equal(r.ok, true, JSON.stringify(r));
        }
      }
      // A pushed first, so A's version won the path everywhere and B's survives under conflicts/.
      assert.equal(a.read(D), versionA);
      assert.equal(b.read(D), versionA);
      assert.equal(b.read(`conflicts/${D}`), versionB, "B's version survives byte for byte");
      assert.deepEqual(a.conflicts(), []);
      assert.deepEqual(b.conflicts(), [`conflicts/${D}`]);
      assert.equal(serverRecords(fake, prj).find((r) => r.key === D).body, versionA);

      // Exactly one notice, on the device that kept a copy (B), kind verify, tag sync. A's copy of the
      // notice would point at a conflicts/ file A does not have, so notices never travel.
      assert.equal(a.conflictItems(D).length, 0, "A never receives a notice about B's copy");
      const items = b.conflictItems(D);
      assert.equal(items.length, 1, `${items.length} notices on one device`);
      assert.equal(items[0].data.kind, "verify");
      assert.deepEqual(items[0].data.tags, ["sync"]);
      assert.equal(items[0].data.status, "open");
      assert.deepEqual(a.tree(), b.tree(), "both devices converge");
      // Nothing was ever deleted on the wire, and conflicts/ never travelled.
      assert.deepEqual(pushedChanges(fake).filter((c) => c.deleted), []);
      assert.deepEqual(serverRecords(fake, prj).filter((r) => r.deleted), []);
      assert.deepEqual(pushedChanges(fake).filter((c) => c.key.startsWith("conflicts/")), [], "conflicts/ never travels");
      assert.equal(serverRecords(fake, prj).some((r) => r.body === versionB), false, "B's version was refused by the server, not stored");
    } finally {
      await fake.close();
    }
  });
}

test("a resolved conflict notice is reopened by the next conflict on the same path, never duplicated", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    a.put(D, baseDecision());
    await a.sync();
    await b.sync();
    for (const round of [1, 2]) {
      handEdit(`A${round}`)(a);
      handEdit(`B${round}`)(b);
      for (const d of [a, b, a, b]) assert.equal((await d.sync()).ok, true);
      const items = b.conflictItems(D);
      assert.equal(items.length, 1, `round ${round}`);
      if (round === 1) {
        const rel = items[0].rel;
        const r = await b.run(["attention", "--path", rel, "--status", "resolved", "--json"]);
        assert.equal(r.status, 0, r.stderr + r.stdout);
        for (const d of [b, a, b]) await d.sync();
      }
    }
    assert.equal(b.conflicts().length, 2, "a second copy gets its own name; the first is never overwritten");
    assert.equal(b.conflictItems(D)[0].data.status, "open", "reopened");
  } finally {
    await fake.close();
  }
});

test("status never raises a conflict: a device with a placeholder or older status takes the server's", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    assert.equal((await a.run(["status"])).status, 0);
    await a.sync();
    // B's own journal makes B create the "Not yet derived" placeholder; it must not be pushed.
    await b.run(["journal", "--title", "b work", "--resume", "next", "--json"]);
    assert.match(b.read("status/current.md"), /Not yet derived/);
    const r = await b.sync();
    assert.equal(r.data.records.conflicts, 0);
    assert.deepEqual(pushedChanges(fake).filter((c) => c.kind === "status").length, 1, "only A's derived status was sent");
    assert.equal(b.read("status/current.md"), a.read("status/current.md"));
    // Both derive again: the clash is settled by the server's copy with no conflicts/ entry and no notice.
    assert.equal((await b.run(["status"])).status, 0);
    assert.equal((await a.run(["status"])).status, 0);
    for (const d of [a, b, a, b]) assert.equal((await d.sync()).ok, true);
    assert.deepEqual(b.conflicts(), []);
    assert.deepEqual(a.conflicts(), []);
    assert.equal(b.read("status/current.md"), a.read("status/current.md"));
  } finally {
    await fake.close();
  }
});

/** A device whose ledger has `n` synced notes. */
async function withNotes(fake, n, prefix = "n") {
  const a = await conceptDevice(fake);
  const b = await conceptDevice(fake);
  for (let i = 0; i < n; i += 1) a.put(`notes/${prefix}${i}.md`, conceptText({ title: `Note ${i}` }));
  const first = await a.sync();
  assert.equal(first.data.records.pushed, n);
  await b.sync();
  return { a, b, prj: prjOf(first) };
}

test("a delete on A propagates to B when B is unchanged", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, prj } = await withNotes(fake, 8);
    a.rm("notes/n3.md");
    const r = await a.sync();
    assert.equal(r.data.records.deletedRemote, 1);
    assert.equal(r.data.deletesHeld, 0);
    const tomb = serverRecords(fake, prj).find((x) => x.key === "notes/n3.md");
    assert.equal(tomb.deleted, true);
    assert.equal(tomb.hash, "-");
    const pulled = await b.sync();
    assert.equal(pulled.data.records.deletedLocal, 1);
    assert.equal(b.read("notes/n3.md"), null);
    assert.deepEqual(b.tree(), a.tree());
    // Quiet afterwards: no resurrection, no repeat tombstone.
    const mark = fake.state.log.length;
    for (const d of [a, b, a]) assert.equal((await d.sync()).data.pushed, 0);
    assert.deepEqual(POSTS_AFTER(fake, mark), []);
    assert.equal(a.read("notes/n3.md"), null);
  } finally {
    await fake.close();
  }
});

test("a delete on A while B edited keeps B's edit and recreates it on A", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, prj } = await withNotes(fake, 8);
    a.rm("notes/n2.md");
    await a.sync();
    appendFileSync(b.abs("notes/n2.md"), "\nB edited this offline.\n");
    const edited = b.read("notes/n2.md");
    const rb = await b.sync();
    assert.equal(rb.ok, true, JSON.stringify(rb));
    assert.equal(b.read("notes/n2.md"), edited, "B's edit survives");
    assert.deepEqual(b.conflicts(), [], "this is a recreate, not a conflict");
    const live = serverRecords(fake, prj).find((x) => x.key === "notes/n2.md");
    assert.equal(live.deleted, false);
    assert.equal(live.body, edited);
    const recreate = pushedChanges(fake).filter((c) => c.key === "notes/n2.md" && !c.deleted).at(-1);
    assert.equal(recreate.base, "-", "recreate sends base \"-\"");
    await a.sync();
    assert.equal(a.read("notes/n2.md"), edited, "recreated on A");
    for (const d of [b, a, b]) await d.sync();
    assert.deepEqual(a.tree(), b.tree());
  } finally {
    await fake.close();
  }
});

test("a file recreated locally at a tombstoned path is pushed as a recreate", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, prj } = await withNotes(fake, 8);
    a.rm("notes/n1.md");
    await a.sync();
    await b.sync();
    assert.equal(b.read("notes/n1.md"), null);
    b.put("notes/n1.md", conceptText({ title: "Note one again" }));
    assert.equal((await b.sync()).ok, true);
    assert.equal(serverRecords(fake, prj).find((x) => x.key === "notes/n1.md").deleted, false);
    await a.sync();
    assert.equal(a.read("notes/n1.md"), b.read("notes/n1.md"));
    assert.deepEqual([a.conflicts(), b.conflicts()], [[], []]);
  } finally {
    await fake.close();
  }
});

test("mass-delete hold: 21 deletes are held, other changes go, --confirm-deletes sends them, background never does", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, prj } = await withNotes(fake, 30);
    for (let i = 0; i < 21; i += 1) a.rm(`notes/n${i}.md`);
    a.put("notes/brand-new.md", conceptText({ title: "Brand new" }));
    const held = await a.sync();
    assert.equal(held.data.deletesHeld, 21);
    assert.equal(held.data.records.deletedRemote, 0);
    assert.equal(held.data.records.pushed, 1, "the new note still went");
    assert.deepEqual(serverRecords(fake, prj).filter((r) => r.deleted), []);
    assert.match(readFileSync(join(a.home, ".cache", "mental", `${a.id}.pro-sync.json`), "utf8"), /"deletesHeld":21/);
    const status = envelope(await a.run(["pro", "status", "--json"]));
    assert.equal(status.data.deletesHeld, 21);

    // A background run (even one that is passed the flag) never confirms.
    const bg = envelope(await a.run(["sync", "--background", "--confirm-deletes", "--json"]));
    assert.equal(bg.data.deletesHeld, 21);
    assert.deepEqual(serverRecords(fake, prj).filter((r) => r.deleted), []);
    const b1 = await b.sync();
    assert.equal(b1.data.records.deletedLocal, 0, "B still has every file");

    const sent = await a.sync(["--confirm-deletes"]);
    assert.equal(sent.data.records.deletedRemote, 21);
    assert.equal(sent.data.deletesHeld, 0);
    assert.equal(serverRecords(fake, prj).filter((r) => r.deleted).length, 21);
    // The same guard now holds the 21 deletes on the receiving side (changed with the pull-side hold).
    const b2 = await b.sync();
    assert.equal(b2.data.records.deletedLocal, 0);
    assert.equal(b2.data.pullDeletesHeld, 21);
    const b3 = await b.sync(["--confirm-deletes"]);
    assert.equal(b3.data.records.deletedLocal, 21);
    assert.deepEqual(b.tree(), a.tree());
  } finally {
    await fake.close();
  }
});

test("mass-delete hold boundaries: 20 of 100 goes through; 11 of 40 (over 25%) is held", async () => {
  const fake = await startFakeProServer();
  try {
    const big = await withNotes(fake, 100);
    for (let i = 0; i < 20; i += 1) big.a.rm(`notes/n${i}.md`);
    const ok = await big.a.sync();
    assert.equal(ok.data.deletesHeld, 0);
    assert.equal(ok.data.records.deletedRemote, 20, "20 deletes in 100 is neither over 20 nor over 25%");
  } finally {
    await fake.close();
  }
  const fake2 = await startFakeProServer();
  try {
    const small = await withNotes(fake2, 40);
    for (let i = 0; i < 11; i += 1) small.a.rm(`notes/n${i}.md`);
    const held = await small.a.sync();
    assert.equal(held.data.deletesHeld, 11, "11 of 41 rows is over 25%");
    assert.deepEqual(serverRecords(fake2, small.prj).filter((r) => r.deleted), []);
  } finally {
    await fake2.close();
  }
});

test("a whole directory removed by hand is held, never silently tombstoned", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, prj } = await withNotes(fake, 6);
    rmSync(a.abs("notes"), { recursive: true });
    const r = await a.sync();
    assert.equal(r.data.deletesHeld, 6);
    assert.equal(serverRecords(fake, prj).filter((x) => x.deleted).length, 0);
  } finally {
    await fake.close();
  }
});

test("visibility on the wire follows Appendix B", async () => {
  const team = await enrolled(["ali"]);
  const { fake, ali: a } = team;
  try {
    await a.decide("Team decision");
    await a.decide("Private decision", "Because.", ["--private"]);
    await a.attention("Thread item", "thread");
    await a.attention("Direction item", "direction");
    await a.attention("Concern item", "concern");
    await a.attention("Verify item", "verify");
    await a.attention("Raised by Tom", "thread", ["--from", "Tom"]);
    await a.attention("Private thread", "thread", ["--private"]);
    await a.note("Team note");
    await a.note("Private note", "A fact.", ["--private"]);
    await a.note("Unredacted note", "A fact.", ["--no-redact"]);
    await a.decide("Unredacted decision", "Because.", ["--no-redact"]);
    await a.attention("Unredacted thread", "thread", ["--no-redact"]);
    a.put("notes/hand-private.md", conceptText({ title: "Hand private", extra: "visibility: private\n" }));
    a.put("notes/hand-redact.md", conceptText({ title: "Hand redact", extra: "redact: false\n" }));
    a.put("notes/hand-from.md", conceptText({ title: "Hand from", extra: "from: Sam\n" }));
    const r = await a.sync();
    assert.equal(r.ok, true, JSON.stringify(r));
    const vis = Object.fromEntries(Object.entries(visibilityByKey(fake, prjOf(r))).map(([k, v]) => [k.replace(/^.*\d{4}-\d{2}-\d{2}-/, "").replace(/^(decisions|attention|notes)\//, "").replace(/\.md$/, ""), v]));
    assert.deepEqual(vis, {
      "team-decision": "team",
      "private-decision": "private",
      "thread-item": "team",
      "direction-item": "private",
      "concern-item": "private",
      "verify-item": "team",
      "raised-by-tom": "private",
      "private-thread": "private",
      "team-note": "team",
      "private-note": "private",
      "unredacted-note": "private",
      "unredacted-decision": "private",
      "unredacted-thread": "private",
      "hand-private": "private",
      "hand-redact": "private",
      "hand-from": "private",
    });
  } finally {
    await team.close();
  }
});

test("--private writes visibility: private; --no-redact writes redact: false; defaults add nothing", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const plain = await a.note("Plain note");
    const priv = await a.note("Private note", "Fact.", ["--private"]);
    const raw = await a.note("Raw note", "Fact.", ["--no-redact"]);
    const decision = await a.decide("Raw decision", "Because.", ["--no-redact", "--private"]);
    const attention = await a.attention("Raw attention", "thread", ["--no-redact"]);
    assert.doesNotMatch(a.read(plain), /visibility|redact/);
    assert.match(a.read(priv), /^visibility: private$/m);
    assert.doesNotMatch(a.read(priv), /redact/);
    assert.match(a.read(raw), /^redact: false$/m);
    assert.match(a.read(decision), /^visibility: private$/m);
    assert.match(a.read(decision), /^redact: false$/m);
    assert.match(a.read(attention), /^redact: false$/m);
    // Updating keeps the keys and adding the flag later stamps it.
    assert.equal((await a.run(["decide", "--path", decision, "--status", "decided", "--json"])).status, 0);
    assert.match(a.read(decision), /^visibility: private$/m);
    assert.match(a.read(decision), /^redact: false$/m);
    assert.equal((await a.run(["decide", "--path", decision, "--description", "x", "--no-redact", "--json"])).status, 0);
    assert.equal(a.read(decision).match(/^redact: false$/gm).length, 1);
    // Output other than the new keys is the same as before: the note keeps its usual frontmatter order.
    assert.match(a.read(plain), /^---\ntype: Note\ntitle: Plain note\ndescription: Plain note\ntags: \[t1\]\ntimestamp: .+\nstatus: active\n(head: [0-9a-f]+\n)?---\n/);
    // The help text lists the flag for each writer.
    for (const cmd of ["decide", "attention", "note"]) {
      const h = await a.run([cmd, "--help"]);
      assert.match(h.stdout, /--private/, cmd);
    }
  } finally {
    await fake.close();
  }
});

test("cache loss on both homes yields conflict copies only where content truly differs", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    for (const d of [a]) {
      await d.run(["journal", "--title", "one", "--resume", "next", "--json"]);
      await d.decide("D one");
      await d.decide("D two");
      await d.decide("D three");
      await d.note("N one");
      await d.attention("Att one");
    }
    const first = await a.sync();
    const prj = prjOf(first);
    await b.sync();
    // History moves on: A edits one decision and syncs; B edits another and does not.
    const [one, two] = ["D one", "D two"].map((t) => `decisions/${localDate()}-${t.toLowerCase().replace(/ /g, "-")}.md`);
    const stamp = (d) => (rel, text) => appendFileSync(d.abs(rel), text);
    stamp(a)(one, "\nA's later edit.\n");
    await a.sync();
    stamp(b)(two, "\nB's offline edit.\n");
    const bEdited = b.read(two);
    const recordsBefore = serverRecords(fake, prj).length;
    const hopsBefore = listLocalHops(a.bundle).length;

    a.dropCache();
    b.dropCache();
    for (const d of [a, b]) assert.equal(existsSync(d.cache()), false);

    const ra = await a.sync();
    assert.equal(ra.ok, true, JSON.stringify(ra));
    assert.equal(ra.data.records.conflicts, 0, "A matches the server everywhere");
    assert.deepEqual(a.conflicts(), []);
    const rb = await b.sync();
    assert.equal(rb.ok, true, JSON.stringify(rb));
    assert.equal(rb.data.records.conflicts, 2, "B differs on exactly the two decisions");
    assert.deepEqual(b.conflicts(), [`conflicts/${one}`, `conflicts/${two}`]);
    assert.equal(b.read(`conflicts/${two}`), bEdited, "B's offline edit is kept");
    assert.equal(b.read(two), a.read(two));
    assert.equal(b.read(one), a.read(one));
    for (const d of [a, b, a, b]) assert.equal((await d.sync()).ok, true);
    assert.deepEqual(a.tree(), b.tree());
    assert.equal(b.conflictItems(one).length + b.conflictItems(two).length, 2);
    assert.deepEqual(pushedChanges(fake).filter((c) => c.deleted), [], "no false tombstones");
    // Notices never travel, so the server gained nothing; hops did not duplicate.
    assert.equal(serverRecords(fake, prj).length, recordsBefore);
    for (const d of [a, b]) {
      const hops = listLocalHops(d.bundle);
      assert.equal(new Set(hops.map((h) => h.key)).size, hops.length);
      assert.equal(hops.length, hopsBefore);
    }
  } finally {
    await fake.close();
  }
});

test("cache loss with identical content produces no conflict, no push and no tombstone", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, prj } = await withNotes(fake, 9);
    a.dropCache();
    b.dropCache();
    const mark = fake.state.log.length;
    const before = { a: a.tree(), b: b.tree() };
    const seqBefore = fake.state.spaces.get(prj).lastSeq;
    for (const d of [a, b, a]) {
      const r = await d.sync();
      assert.equal(r.data.records.conflicts, 0);
      assert.equal(r.data.pulled, 0, "nothing is rewritten locally");
    }
    assert.equal(fake.state.spaces.get(prj).lastSeq, seqBefore, "the server's idempotent answer stores nothing new");
    assert.deepEqual({ a: a.tree(), b: b.tree() }, before);
    assert.deepEqual(pushedChanges(fake).filter((c) => c.deleted), []);
    assert.equal(serverRecords(fake, prj).length, 9);
    assert.ok(POSTS_AFTER(fake, mark).every((r) => r.body.changes.every((c) => c.base === null)), "rebuilt ledger resends only as base null, which the server answers with the equal hash");
  } finally {
    await fake.close();
  }
});

test("conflicts/ never appears in search, list, heartbeat, brief, doctor or on the wire", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    a.put(D, baseDecision());
    await a.sync();
    await b.sync();
    appendFileSync(a.abs(D), "\nalphaquartz edit.\n");
    appendFileSync(b.abs(D), "\nbetaquartz edit.\n");
    for (const d of [a, b, a, b]) await d.sync();
    assert.deepEqual(b.conflicts(), [`conflicts/${D}`]);

    const hit = envelope(await b.run(["search", "betaquartz", "--json"]));
    assert.deepEqual(hit.data.hits, [], "the copy is not searchable");
    const alpha = envelope(await b.run(["search", "alphaquartz", "--json"]));
    assert.equal(alpha.data.hits.length, 1);
    assert.equal(alpha.data.hits[0].path, D);
    const all = envelope(await b.run(["search", "choice", "--json", "--any"]));
    assert.ok(all.data.hits.length >= 1);
    assert.equal(all.data.hits.some((r) => r.path.startsWith("conflicts/")), false);

    const list = envelope(await b.run(["list", "--type", "Decision", "--json"]));
    assert.equal(JSON.stringify(list).includes("conflicts/"), false);
    assert.equal(list.data.items.length, 1);
    const listAll = await b.run(["list", "--json", "--all"]);
    assert.equal(listAll.stdout.includes('"path":"conflicts/'), false);

    for (const cmd of [["heartbeat"], ["brief"], ["status"], ["doctor"], ["pulse"]]) {
      const r = await b.run([...cmd, "--json"]);
      assert.doesNotMatch(r.stdout, /"path":\s*"conflicts\//, cmd.join(" "));
      assert.doesNotMatch(r.stdout, /"(?:file|abs)":\s*"[^"]*conflicts\//, cmd.join(" "));
    }
    const heart = envelope(await b.run(["heartbeat", "--json"]));
    assert.equal(JSON.stringify(heart).includes("Sync conflict"), true, "the notice itself is visible");
    assert.equal(pushedChanges(fake).some((c) => c.key.startsWith("conflicts/")), false);
    assert.equal(fake.sawText('"key":"conflicts/'), false);
  } finally {
    await fake.close();
  }
});

test("pro status shows conflicts, held deletes, held-back records and quota rejections", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b } = await withNotes(fake, 6);
    appendFileSync(a.abs("notes/n0.md"), "\nA.\n");
    appendFileSync(b.abs("notes/n0.md"), "\nB.\n");
    await a.sync();
    b.put("notes/leaky.md", conceptText({ title: "Leaky", body: "the db password is hunter2hunter2" }));
    // 5 of 6 notes: the hold needs at least 5 deletes once the fraction rule applies.
    for (let i = 1; i < 6; i += 1) b.rm(`notes/n${i}.md`);
    const r = await b.sync();
    assert.equal(r.data.deletesHeld, 5);
    assert.deepEqual(r.data.heldRecords, [{ path: "notes/leaky.md", kinds: r.data.heldRecords[0].kinds }]);
    assert.equal(fake.sawText("hunter2hunter2"), false, "a held record never leaves");
    const st = envelope(await b.run(["pro", "status", "--json"]));
    assert.equal(st.data.conflicts, 1);
    assert.equal(st.data.deletesHeld, 5);
    assert.equal(st.data.heldRecords.length, 1);
    assert.equal(st.data.heldRecords[0].path, "notes/leaky.md");
    assert.equal(st.data.quotaRejections, 0);
    const text = (await b.run(["pro", "status", "--plain"])).stdout;
    assert.match(text, /conflicts: 1/);
    assert.match(text, /held deletes: 5/);
    assert.match(text, /held back notes\/leaky\.md/);

    fake.state.quota = 0;
    b.put("notes/over-quota.md", conceptText({ title: "Over quota" }));
    const q = await b.sync();
    assert.ok(q.data.quotaExceeded.count >= 1);
    const st2 = envelope(await b.run(["pro", "status", "--json"]));
    assert.ok(st2.data.quotaRejections >= 1);
    assert.match((await b.run(["pro", "status", "--plain"])).stdout, /quota rejections: \d+/);
  } finally {
    await fake.close();
  }
});

test("a pulled record with a hostile key or body is refused and writes nothing", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    await a.note("Seed");
    const first = await a.sync();
    const prj = prjOf(first);
    const space = fake.state.spaces.get(prj);
    const acc = "acc_default00000000000";
    const { createHash } = await import("node:crypto");
    const put = (key, kind, body) => {
      space.lastSeq += 1;
      space.records.set(`${acc}|${key}`, { author_id: acc, key, kind, visibility: "private", hash: createHash("sha256").update(body).digest("hex"), body, deleted: false, seq: space.lastSeq, device_id: "dev_x", updated_at: 1 });
    };
    for (const key of ["notes/../../escape.md", "notes/.hidden.md", "notes//double.md", "notes/a\\b.md", "other/x.md", "notes/not-md.txt", "/abs/x.md", "notes/ctl\u0007.md"]) put(key, "note", "x\n");
    put("notes/escape-body.md", "note", "ansi \u001b[2J clears the screen\n");
    put("decisions/wrong-kind.md", "note", "x\n");
    put("notes/good.md", "note", "fine\n");
    // A teammate's record is not pulled into OKF in M2.
    space.lastSeq += 1;
    space.records.set("acc_other0000000000000|notes/theirs.md", { author_id: "acc_other0000000000000", key: "notes/theirs.md", kind: "note", visibility: "team", hash: createHash("sha256").update("theirs\n").digest("hex"), body: "theirs\n", deleted: false, seq: space.lastSeq, device_id: "dev_y", updated_at: 1 });
    const b = await conceptDevice(fake);
    const r = await b.sync();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(Object.keys(b.tree()).sort(), ["notes/good.md", "notes/seed.md"]);
    assert.ok(r.data.rejected >= 10);
    assert.equal(existsSync(join(b.home, "escape.md")), false);
    assert.equal(existsSync(join(b.bundle, "escape.md")), false);
  } finally {
    await fake.close();
  }
});

test("sync without logging in opens no connection and project commands refuse", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    await a.note("Offline note");
    rmSync(join(a.home, ".mental", "pro.json"));
    const r = await mentalAsync(a.home, a.root, ["project", "link", "--json"], { MENTAL_PRO_SERVER: fake.url, ...NO_BG });
    assert.equal(envelope(r).error.code, "not-logged-in");
    assert.equal(fake.state.log.length, 0);
  } finally {
    await fake.close();
  }
});


const LEAK = "the db password is hunter2hunter2";

test("a held-back local edit never leaves, and a server edit still keeps it as a conflict copy", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, prj } = await withNotes(fake, 6);
    appendFileSync(a.abs("notes/n0.md"), "\nA's honest edit.\n");
    await a.sync();
    appendFileSync(b.abs("notes/n0.md"), `\n${LEAK}\n`);
    const leaky = b.read("notes/n0.md");
    const r = await b.sync();
    assert.equal(r.data.heldRecords.length, 0, "the pull came first, so nothing is left to hold");
    assert.equal(r.data.records.conflicts, 1, "B's edit is kept under conflicts/ even though it was never sent");
    assert.equal(b.read("conflicts/notes/n0.md"), leaky);
    assert.equal(b.read("notes/n0.md"), a.read("notes/n0.md"));
    assert.equal(fake.sawText("hunter2hunter2"), false);
    assert.equal(serverRecords(fake, prj).some((x) => x.body?.includes("hunter2hunter2")), false);
  } finally {
    await fake.close();
  }
});

test("a server tombstone for a locally changed (held-back) file keeps the file, and the next push recreates it", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, prj } = await withNotes(fake, 8);
    a.rm("notes/n4.md");
    await a.sync();
    appendFileSync(b.abs("notes/n4.md"), `\n${LEAK}\n`);
    const held = await b.sync();
    assert.equal(held.data.heldRecords.length, 1);
    assert.equal(held.data.records.deletedLocal, 0, "the changed file is not deleted");
    assert.ok(b.read("notes/n4.md").includes("hunter2hunter2"));
    assert.equal(serverRecords(fake, prj).find((x) => x.key === "notes/n4.md").deleted, true);
    // The person removes the secret; the next sync recreates the record with base "-".
    b.put("notes/n4.md", conceptText({ title: "Note 4", body: "Kept, and clean now." }));
    const again = await b.sync();
    assert.equal(again.data.records.pushed, 1);
    assert.equal(pushedChanges(fake).filter((c) => c.key === "notes/n4.md" && !c.deleted).at(-1).base, "-");
    assert.equal(serverRecords(fake, prj).find((x) => x.key === "notes/n4.md").deleted, false);
    await a.sync();
    assert.equal(a.read("notes/n4.md"), b.read("notes/n4.md"));
  } finally {
    await fake.close();
  }
});

test("records with titles in another script, a date and a confirmation keep all of it on both devices", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    const data = async (d, ...args) => {
      const r = await d.run([...args, "--json"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return envelope(r).data;
    };
    const first = await data(a, "note", "--title", "日本語", "--body", "one", "--tag", "dev", "--until", "2099-01-31");
    await data(a, "confirm", first.path, "--by", "Seán O'Brien");
    await data(b, "note", "--title", "Redis の設定", "--body", "two", "--tag", "dev");
    await data(a, "note", "--title", "Redis のメモ", "--body", "three", "--tag", "dev");
    for (const d of [a, b, a]) assert.equal((await d.sync()).data.records.conflicts, 0);
    assert.deepEqual(b.tree(), a.tree());
    const { items } = await data(b, "list", "--type", "Note");
    assert.deepEqual(items.map((i) => i.title).sort(), ["Redis のメモ", "Redis の設定", "日本語"]);
    const got = items.find((i) => i.path === first.path);
    assert.deepEqual([got.until, got.trust], ["2099-01-31", "confirmed"]);
  } finally {
    await fake.close();
  }
});
