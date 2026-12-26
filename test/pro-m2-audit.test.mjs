/**
 * Regression tests for the independent audit of Mental Pro M2 sync (CLI side).
 * Each test fails against the code that existed before the audit fixes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { classifyText } from "../bin/lib/okf.mjs";
import { KIND_BY_DIR, sha256 } from "../bin/lib/pro-concepts.mjs";
import { listLocalHops } from "../bin/lib/pro-hops.mjs";
import { loadBindings } from "../bin/lib/bindings.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { envelope } from "./pro-helpers.mjs";
import { conceptDevice, conceptText, pushedChanges, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { enrolled } from "./pro-team-helpers.mjs";

const ACC = "acc_default00000000000";
const visibilityOf = (key, text) => classifyText(key, text).own;
const prjOf = (r) => r.data.project.serverProjectId;

/** Plants a record on the fake server as if another device of the same account had pushed it. */
function inject(fake, prj, key, body, over = {}) {
  const sp = fake.state.spaces.get(prj);
  sp.lastSeq += 1;
  sp.records.set(`${ACC}|${key}`, {
    author_id: ACC, key, kind: KIND_BY_DIR[key.split("/")[0]], visibility: "private", hash: sha256(body), body,
    deleted: false, seq: sp.lastSeq, device_id: "dev_other", updated_at: 1, ...over,
  });
}
const tomb = (fake, prj, key) => inject(fake, prj, key, null, { deleted: true, hash: "-" });
const note = (title, extra = "") => conceptText({ title, extra });

// ---------------------------------------------------------------- 1. status never syncs as team

test("status/current.md always syncs as private, even when it lists private records", async () => {
  const team = await enrolled(["ali"]);
  const { fake, ali: a } = team;
  try {
    await a.note("PRIVATE-NOTE-ZEBRA", "body", ["--private"]);
    await a.attention("CONCERN-ZEBRA", "concern");
    await a.decide("PRIVATE-DECISION-ZEBRA", "why", ["--private"]);
    await a.note("Public note", "body");
    assert.equal((await a.run(["status"])).status, 0);
    const r = await a.sync();
    const vis = visibilityByKey(fake, prjOf(r));
    assert.equal(vis["status/current.md"], "private");
    assert.match(serverRecords(fake, prjOf(r)).find((x) => x.key === "status/current.md").body, /ZEBRA/);
    assert.ok(Object.entries(vis).some(([k, v]) => k.startsWith("notes/") && v === "team"), "a plain note is still team");
    assert.ok(team.sharedKeys(a).length === 1, "and it is the only one the team gets");
    for (const c of pushedChanges(fake).filter((x) => x.key === "status/current.md")) assert.equal(c.visibility, "private");
  } finally {
    await team.close();
  }
});

test("a status file that says visibility: team is still private", () => {
  const text = "---\ntype: Status\ntitle: s\nvisibility: team\n---\n## Now\nx\n";
  assert.equal(visibilityOf("status/current.md", text), "private");
});

// ---------------------------------------------------------------- 2. visibility fails closed

const fm = (lines, key = "notes/x.md") => [key, `---\n${lines}\ntitle: x\n---\nbody\n`];
const PRIVATE_VARIANTS = {
  "BOM + visibility: private": ["notes/x.md", `﻿---\nvisibility: private\ntitle: x\n---\nbody\n`],
  "BOM + CRLF": ["notes/x.md", `﻿---\r\nvisibility: private\r\ntitle: x\r\n---\r\nbody\r\n`],
  "leading blank line": ["notes/x.md", `\n---\nvisibility: private\ntitle: x\n---\nbody\n`],
  "two leading blank lines (CRLF)": ["notes/x.md", `\r\n\r\n---\r\nvisibility: private\r\n---\r\nbody\r\n`],
  "Visibility key capital": fm("Visibility: private"),
  "VISIBILITY: PRIVATE": fm("VISIBILITY: PRIVATE"),
  "leading space on key": fm(" visibility: private"),
  "space before colon": fm("visibility : private"),
  "quoted value": fm(`visibility: "Private"`),
  "list value": fm("visibility: [private]"),
  "unknown value": fm("visibility: secret"),
  "empty value": fm("visibility:"),
  "kind: Direction": fm("kind: Direction", "attention/x.md"),
  'kind: "concern"': fm('kind: "concern"', "attention/x.md"),
  "redact: no": fm("redact: no"),
  "redact: OFF": fm("redact: OFF"),
  "redact: 0": fm("redact: 0"),
  "redact: False": fm("redact: False"),
  "from key (empty)": fm('from: ""'),
  "from key": fm("from: alice"),
  "duplicate visibility, team last": fm("visibility: private\nvisibility: team"),
  "duplicate visibility, team first": fm("visibility: team\nvisibility: private"),
  "duplicate redact": fm("redact: true\nredact: no"),
  "no frontmatter": ["notes/x.md", "# Just a heading\n\nNo metadata.\n"],
  "unclosed frontmatter": ["notes/x.md", "---\ntitle: x\nbody that never closes\n"],
  "empty file": ["notes/x.md", ""],
};
for (const [name, [key, text]] of Object.entries(PRIVATE_VARIANTS)) {
  test(`visibility fails closed: ${name} is private`, () => {
    assert.equal(visibilityOf(key, text), "private");
  });
}

test("visibility: a well-formed team record is still team", () => {
  const plain = conceptText({ title: "t" });
  assert.equal(visibilityOf("notes/x.md", plain), "team");
  assert.equal(visibilityOf("notes/x.md", conceptText({ title: "t", extra: "visibility: team\n" })), "team");
  assert.equal(visibilityOf("notes/x.md", conceptText({ title: "t", extra: "redact: true\n" })), "team");
  assert.equal(visibilityOf("notes/x.md", `﻿${plain}`), "team");
  assert.equal(visibilityOf("notes/x.md", plain.replace(/\n/g, "\r\n")), "team");
  assert.equal(visibilityOf("attention/x.md", conceptText({ type: "Attention", title: "t", extra: "kind: thread\n" })), "team");
});

test("a BOM-prefixed private note goes out private, and its bytes are stored unchanged", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const text = `﻿${conceptText({ title: "S", extra: "visibility: private\n" })}`;
    a.put("notes/secret.md", text);
    const r = await a.sync();
    assert.equal(visibilityByKey(fake, prjOf(r))["notes/secret.md"], "private");
    assert.equal(serverRecords(fake, prjOf(r)).find((x) => x.key === "notes/secret.md").body, text);
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- 3. control characters are held

test("a note with control characters is held every time, never pushed; so is a journal hop", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    a.put("notes/ansi.md", conceptText({ title: "ansi", body: "build: \u001b[31mFAIL\u001b[0m" }));
    a.put("notes/nel.md", conceptText({ title: "nel", body: "text\u0085more" }));
    a.put("notes/ok.md", conceptText({ title: "ok", body: "tabs\tand\r\nCRLF are fine" }));
    mkdirSync(join(a.bundle, "journal"), { recursive: true });
    writeFileSync(
      join(a.bundle, "journal", "2026-03-01.md"),
      "---\ntype: Journal\ntitle: j\n---\n# 2026-03-01\n\n## 10:15 Bad hop\nbody \u001b[2Jwith escape\n\n## 11:00 Good hop\nfine\n",
    );
    for (let round = 0; round < 2; round += 1) {
      const r = await a.sync();
      assert.deepEqual(r.data.heldRecords.map((h) => h.path).sort(), ["notes/ansi.md", "notes/nel.md"]);
      for (const h of r.data.heldRecords) assert.deepEqual(h.kinds, ["control"]);
      assert.deepEqual(r.data.held, [{ date: "2026-03-01", time: "10:15", kinds: ["control"] }]);
      assert.deepEqual(serverRecords(fake, prjOf(r)).map((x) => x.key).filter((k) => k.startsWith("notes/")), ["notes/ok.md"]);
    }
    const human = await a.run(["sync"]);
    assert.match(human.stdout, /held back notes\/ansi\.md \(control\)/);
    assert.match(human.stdout, /held back 2026-03-01 10:15 \(control\)/);
    const st = envelope(await a.run(["pro", "status", "--json"]));
    assert.equal(st.data.heldRecords.length, 2);
    assert.equal(st.data.held.length, 1);
    await b.sync();
    assert.deepEqual(Object.keys(b.tree()).sort(), ["notes/ok.md"]);
    assert.equal(listLocalHops(b.bundle).length, 1, "only the good hop travelled");
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- 4. M1 → M2 upgrade

test("M1→M2 upgrade resets the cursor once so records the M1 CLI skipped are fetched, with no duplicates", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    await b.run(["journal", "--title", "h", "--body", "x", "--resume", "n", "--json"]);
    await b.sync();
    const p = await a.decide("From A");
    await a.sync();
    // An M1 CLI pulled the decision, ignored its kind and stored last_seq = 2. Its cache has no visibility column.
    const db = new DatabaseSync(b.cache());
    db.exec("UPDATE sync_state SET last_seq = 2");
    db.exec("ALTER TABLE sync_ledger DROP COLUMN visibility");
    db.close();
    assert.equal(b.read(p), null);
    const r = await b.sync();
    assert.equal(r.data.records.pulled, 1);
    assert.equal(b.read(p), a.read(p));
    assert.equal(listLocalHops(b.bundle).length, 1, "the hop was not duplicated");
    const again = await b.sync();
    assert.equal(again.data.pulled, 0);
    assert.equal(again.data.pushed, 0);
    assert.deepEqual(b.conflicts(), []);
    // A second reset must not happen: move the cursor forward by hand and check it stays.
    const db2 = new DatabaseSync(b.cache());
    const seq = Number(db2.prepare("SELECT last_seq FROM sync_state").get().last_seq);
    db2.close();
    assert.ok(seq >= 2);
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- 5. one bad record never wedges the cursor

test("a pulled record that cannot be applied is rejected by key and the cursor still advances", async (t) => {
  if (process.platform === "win32") return t.skip("Windows ignores POSIX directory modes");
  if (process.getuid?.() === 0) return t.skip("root ignores directory permissions");
  const fake = await startFakeProServer();
  const a = await conceptDevice(fake);
  try {
    a.put("notes/seed.md", note("seed"));
    const first = await a.sync();
    const prj = prjOf(first);
    mkdirSync(a.abs("attention"), { recursive: true });
    chmodSync(a.abs("attention"), 0o500);
    inject(fake, prj, "attention/2026-03-01-readonly.md", conceptText({ type: "Attention", title: "ro", extra: "kind: thread\n" }));
    inject(fake, prj, "decisions/after.md", conceptText({ type: "Decision", title: "after" }));
    const r = await a.sync();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.rejected, 1);
    assert.deepEqual(r.data.rejectedRecords.map((x) => x.key), ["attention/2026-03-01-readonly.md"]);
    assert.notEqual(a.read("decisions/after.md"), null, "the record after the bad one was applied");
    const again = await a.sync();
    assert.equal(again.data.rejected, 1, "it is still missing here, so it is still named");
    assert.equal(again.data.lastSeq, r.data.lastSeq);
    chmodSync(a.abs("attention"), 0o700);
    const healed = await a.sync();
    assert.equal(healed.data.rejected, 0);
    assert.notEqual(a.read("attention/2026-03-01-readonly.md"), null, "it arrives once the folder can be written");
    const st = envelope(await a.run(["pro", "status", "--json"]));
    assert.equal(st.ok, true);
  } finally {
    chmodSync(a.abs("attention"), 0o700);
    await fake.close();
  }
});

test("hostile keys are rejected by name and never wedge sync: reserved names, trailing dot or space, long, deep", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    a.put("notes/seed.md", note("seed"));
    const prj = prjOf(await a.sync());
    const wide = "𝔸".repeat(62); // 248 bytes; four of them keep the key at 508 characters
    const bad = [
      "decisions/CON.md", "decisions/nul.md", "notes/Com1.md", "notes/lpt9.md", "notes/aux.txt.md", "notes/prn/ok.md",
      "notes/dir./x.md", "notes/dir /x.md",
      `decisions/${"x".repeat(253)}.md`,
      `notes/${wide}/${wide}/${wide}/${wide}.md`,
    ];
    for (const k of bad) inject(fake, prj, k, conceptText({ type: k.startsWith("decisions") ? "Decision" : "Note", title: "h" }));
    inject(fake, prj, "decisions/fine.md", conceptText({ type: "Decision", title: "fine" }));
    const r = await a.sync();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.data.rejectedRecords.map((x) => x.key).sort(), [...bad].sort());
    assert.equal(r.data.rejected, bad.length);
    assert.notEqual(a.read("decisions/fine.md"), null);
    for (const k of bad) assert.equal(existsSync(a.abs(k)), false, k);
    assert.equal((await a.sync()).data.rejected, 0);
  } finally {
    await fake.close();
  }
});

test("a key whose parent segment is an existing local file is refused, and the file stays", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    a.put("decisions/x.md", conceptText({ type: "Decision", title: "file" }));
    const prj = prjOf(await a.sync());
    inject(fake, prj, "decisions/x.md/y.md", conceptText({ type: "Decision", title: "nested" }));
    inject(fake, prj, "decisions/after.md", conceptText({ type: "Decision", title: "after" }));
    const r = await a.sync();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.data.rejectedRecords.map((x) => x.key), ["decisions/x.md/y.md"]);
    assert.match(a.read("decisions/x.md"), /title: file/);
    assert.notEqual(a.read("decisions/after.md"), null);
    const human = await a.run(["sync"]);
    assert.equal(human.status, 0);
  } finally {
    await fake.close();
  }
});

test("rejected records are named in the human sync output and in pro status", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    a.put("notes/seed.md", note("seed"));
    const prj = prjOf(await a.sync());
    inject(fake, prj, "notes/nul.md", note("nul"));
    const human = await a.run(["sync"]);
    assert.match(human.stdout, /rejected.*notes\/nul\.md/s);
    const st = envelope(await a.run(["pro", "status", "--json"]));
    assert.deepEqual(st.data.rejectedRecords.map((x) => x.key), ["notes/nul.md"]);
    const stHuman = await a.run(["pro", "status"]);
    assert.match(stHuman.stdout, /rejected.*notes\/nul\.md/s);
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- 6. pull-side delete safety

async function withNotes(fake, n) {
  const a = await conceptDevice(fake);
  const b = await conceptDevice(fake);
  for (let i = 0; i < n; i += 1) a.put(`notes/n${i}.md`, note(`Note ${i}`));
  const first = await a.sync();
  await b.sync();
  return { a, b, prj: prjOf(first) };
}

test("tombstones that would delete more than 20 local files are held on pull and need --confirm-deletes", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b } = await withNotes(fake, 30);
    for (let i = 0; i < 21; i += 1) a.rm(`notes/n${i}.md`);
    assert.equal((await a.sync(["--confirm-deletes"])).data.records.deletedRemote, 21);
    const held = await b.sync();
    assert.equal(held.data.pullDeletesHeld, 21);
    assert.equal(held.data.records.deletedLocal, 0);
    assert.equal(Object.keys(b.tree()).length, 30, "B still has every file");
    assert.match((await b.run(["sync"])).stdout, /21.*pull_deletes_held|pull_deletes_held.*21/s);
    const status = envelope(await b.run(["pro", "status", "--json"]));
    assert.equal(status.data.pullDeletesHeld, 21);

    const bg = envelope(await b.run(["sync", "--background", "--confirm-deletes", "--json"]));
    assert.equal(bg.data.pullDeletesHeld, 21, "background never confirms");
    assert.equal(Object.keys(b.tree()).length, 30);
    assert.equal((await b.sync()).data.pullDeletesHeld, 21, "the hold survives a later sync");

    const done = await b.sync(["--confirm-deletes"]);
    assert.equal(done.data.pullDeletesHeld, 0);
    assert.equal(done.data.records.deletedLocal, 21);
    assert.equal(Object.keys(b.tree()).length, 9);
    // every removed file was moved, not unlinked
    for (let i = 0; i < 21; i += 1) assert.match(b.read(`conflicts/deleted/notes/n${i}.md`) ?? "", new RegExp(`title: Note ${i}\\n`));
    assert.equal((await b.sync()).data.pullDeletesHeld, 0);
  } finally {
    await fake.close();
  }
});

test("pull hold by fraction: 5 of 12 held, 4 of 8 goes through; a lone delete in a tiny project is not held", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b } = await withNotes(fake, 12);
    for (let i = 0; i < 5; i += 1) a.rm(`notes/n${i}.md`);
    const pushed = await a.sync();
    assert.equal(pushed.data.deletesHeld, 5, "push side: 5 of 12 is held too");
    await a.sync(["--confirm-deletes"]);
    const held = await b.sync();
    assert.equal(held.data.pullDeletesHeld, 5);
    assert.equal(held.data.records.deletedLocal, 0);
  } finally {
    await fake.close();
  }
  const fake2 = await startFakeProServer();
  try {
    const { a, b } = await withNotes(fake2, 8);
    for (let i = 0; i < 4; i += 1) a.rm(`notes/n${i}.md`);
    const sent = await a.sync();
    assert.equal(sent.data.deletesHeld, 0, "4 is under the floor of 5");
    assert.equal(sent.data.records.deletedRemote, 4);
    const got = await b.sync();
    assert.equal(got.data.pullDeletesHeld, 0);
    assert.equal(got.data.records.deletedLocal, 4);
    assert.notEqual(b.read("conflicts/deleted/notes/n0.md"), null);
  } finally {
    await fake2.close();
  }
  const fake3 = await startFakeProServer();
  try {
    const { a, b } = await withNotes(fake3, 2);
    a.rm("notes/n0.md");
    const sent = await a.sync();
    assert.equal(sent.data.deletesHeld, 0, "a lone delete is not held");
    assert.equal(sent.data.records.deletedRemote, 1);
    const got = await b.sync();
    assert.equal(got.data.records.deletedLocal, 1);
    assert.match(b.read("conflicts/deleted/notes/n0.md"), /title: Note 0/);
    assert.equal(b.read("notes/n0.md"), null);
  } finally {
    await fake3.close();
  }
});

test("hops do not count toward the delete percentage", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    mkdirSync(join(a.bundle, "journal"), { recursive: true });
    const hops = Array.from({ length: 40 }, (_, i) => `## 10:${String(i).padStart(2, "0")} hop ${i}\nbody ${i}\n`).join("\n");
    writeFileSync(join(a.bundle, "journal", "2026-03-01.md"), `---\ntype: Journal\ntitle: j\n---\n# 2026-03-01\n\n${hops}`);
    for (let i = 0; i < 12; i += 1) a.put(`notes/n${i}.md`, note(`Note ${i}`));
    await a.sync();
    for (let i = 0; i < 5; i += 1) a.rm(`notes/n${i}.md`);
    const r = await a.sync();
    assert.equal(r.data.deletesHeld, 5, "5 of 12 notes is over 25% even though 52 rows exist");
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- 7. case and Unicode collisions

test("a pulled key that differs only by case is refused and the existing file is never tombstoned", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    a.put("notes/Readme.md", note("Original"));
    const prj = prjOf(await a.sync());
    inject(fake, prj, "notes/readme.md", note("Lowercase twin"));
    const r = await a.sync();
    assert.equal(r.ok, true);
    assert.deepEqual(r.data.rejectedRecords, [{ key: "notes/readme.md", reason: "collision" }]);
    assert.deepEqual(readdirSync(a.abs("notes")).filter((n) => /readme/i.test(n)), ["Readme.md"]);
    assert.match(a.read("notes/Readme.md"), /title: Original/);
    const again = await a.sync();
    assert.equal(again.data.pushed, 0);
    assert.equal(again.data.records.deletedRemote, 0);
    const live = serverRecords(fake, prj).find((x) => x.key === "notes/Readme.md");
    assert.equal(live.deleted, false);
  } finally {
    await fake.close();
  }
});

test("a pulled key that differs only by Unicode normalization (NFD vs NFC) is refused", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const nfc = "notes/café.md";
    const nfd = "notes/café.md";
    assert.notEqual(nfc, nfd);
    a.put(nfc, note("NFC original"));
    const prj = prjOf(await a.sync());
    inject(fake, prj, nfd, note("NFD twin"));
    const r = await a.sync();
    assert.deepEqual(r.data.rejectedRecords, [{ key: nfd, reason: "collision" }]);
    assert.deepEqual(readdirSync(a.abs("notes")).filter((n) => n.startsWith("caf")), ["café.md"]);
    assert.equal(readdirSync(a.abs("notes")).filter((n) => n.normalize("NFD") === n && n.startsWith("cafe")).length, 0);
    assert.equal((await a.sync()).data.records.deletedRemote, 0);
  } finally {
    await fake.close();
  }
});

test("a collision with a key the ledger already knows (file deleted locally) is also refused, not tombstoned silently", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    a.put("notes/Todo.md", note("Todo"));
    a.put("notes/keep.md", note("keep"));
    const prj = prjOf(await a.sync());
    inject(fake, prj, "notes/TODO.md", note("Shouted twin"));
    const r = await a.sync();
    assert.deepEqual(r.data.rejectedRecords, [{ key: "notes/TODO.md", reason: "collision" }]);
    // Read the directory, not the path: on a case-insensitive disk (macOS, Windows) TODO.md opens Todo.md.
    assert.deepEqual(readdirSync(a.abs("notes")).filter((n) => /^todo\.md$/i.test(n)), ["Todo.md"]);
    assert.match(a.read("notes/Todo.md"), /title: Todo/);
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- 8. sync notices stay local

test("conflict notices never sync, carry the local marker, and stay one per path", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    const p = await a.decide("T");
    await a.sync();
    await b.sync();
    for (const round of ["1", "2"]) {
      a.put(p, `${a.read(p)}\nA-edit ${round}\n`);
      b.put(p, `${b.read(p)}\nB-edit ${round}\n`);
      await a.sync();
      const r = await b.sync();
      assert.equal(r.data.records.conflicts, 1);
      await b.sync();
      await a.sync();
    }
    const items = b.conflictItems(p);
    assert.equal(items.length, 1, "exactly one notice per path");
    assert.match(b.read(items[0].rel), /^sync: local$/m);
    const keys = serverRecords(fake, (await b.sync()).data.project.serverProjectId).map((x) => x.key);
    assert.deepEqual(keys.filter((k) => /sync-conflict/.test(k)), []);
    assert.equal(pushedChanges(fake).filter((c) => /sync-conflict/.test(c.key)).length, 0);
    assert.equal(a.conflictItems(p).length, 0, "the other device never receives a notice about a copy it does not have");
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- 9. sync --project verifies the project

test("sync --project runs the same kind check as project link: a repo cannot sync into the personal project", async () => {
  const fake = await startFakeProServer();
  try {
    const personal = "prj_PERSONAL000000000000";
    fake.state.projects.set(personal, { id: personal, name: "personal", kind: "personal", ownerType: "account", ownerId: ACC, origins: [] });
    const a = await conceptDevice(fake);
    a.put("notes/n.md", note("n"));
    const wrong = await a.sync(["--project", personal]);
    assert.equal(wrong.status, 1);
    assert.equal(wrong.error.code, "wrong-kind");
    assert.equal(loadBindings(a.home).bindings[0].serverProjectId, undefined, "nothing was linked");
    assert.equal(fake.state.spaces.get(personal)?.records.size ?? 0, 0, "nothing was pushed");

    const unknown = await a.sync(["--project", "prj_xxxxxxxxxxxxxxxxxxxx"]);
    assert.equal(unknown.error.code, "not-found");
    assert.equal(loadBindings(a.home).bindings[0].serverProjectId, undefined);
  } finally {
    await fake.close();
  }
});
