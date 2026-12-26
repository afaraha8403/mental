import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { conceptDevice, conceptText, pushedChanges, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { enroll, enrolled, startTeam } from "./pro-team-helpers.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { envelope } from "./pro-helpers.mjs";

/** Runs `fn` with a team in which everyone has joined. */
const withTeam = (names, fn) => async () => {
  const t = await enrolled(names);
  try {
    await fn(t);
  } finally {
    await t.close();
  }
};
const TWO = ["ali", "paul"];
const THREE = ["ali", "paul", "sam"];
const overlayText = (viewer, who) => viewer.overlayFiles(who).map((f) => readFileSync(join(viewer.overlay(who), f), "utf8")).join("\n");
const spaceReads = (t) => t.fake.requests("GET", "/v1/spaces/").length;

test("a teammate's decision reaches the others' copies, never their bundle, search, list or heartbeat", withTeam(THREE, async (t) => {
  const { ali, paul, sam } = t;
  const rel = await paul.decide("Adopt the zebra protocol", "Zebra beats giraffe for sync.");
  await paul.ok();
  for (const viewer of [ali, sam]) {
    assert.equal((await viewer.ok()).peers.written, 1);
    assert.deepEqual(viewer.overlayFiles(paul), [rel]);
    assert.equal(overlayText(viewer, paul), paul.read(rel));
    assert.deepEqual(Object.keys(viewer.tree()), [], "the viewer's bundle has no synced files at all");
    const search = await viewer.json(["search", "zebra"]);
    assert.deepEqual([search.data.hits, search.data.total], [[], 0], "search never sees a teammate's notes");
    for (const cmd of [["list", "--type", "Decision"], ["heartbeat"], ["status"], ["brief"]]) {
      const out = await viewer.run([...cmd, "--json"]);
      assert.equal(out.stdout.includes("zebra"), false, `${cmd[0]} stays out of the copies`);
    }
  }
  assert.equal((await paul.json(["search", "zebra"])).data.hits.length, 1, "positive control: the author finds it");
  assert.equal((await ali.ok()).peers.written, 0, "a second sync writes nothing again");
}));

test("own records that fill a page do not look like a sync that is stuck", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  const second = t.secondComputer(ali);
  await paul.decide("First of Paul");
  await paul.ok();
  await second.ok();
  await paul.decide("Second of Paul");
  await paul.ok();
  await ali.note("Ali knows");
  await ali.ok();
  t.fake.state.fullOwnPages = true;
  const r = await second.ok();
  assert.equal(r.partial, null);
  assert.equal(r.peers.written, 1);
}));

test("the copies are never pushed: a viewer sends only their own notes", withTeam(THREE, async (t) => {
  const { ali, paul, sam } = t;
  await paul.decide("Paul's rule");
  await paul.note("Paul's fact");
  await paul.hop("Paul hop");
  await paul.ok();
  await ali.ok();
  await sam.ok();
  const before = pushedChanges(t.fake).length;
  const mine = await ali.decide("Ali's rule");
  await ali.ok();
  await ali.ok();
  assert.deepEqual(pushedChanges(t.fake).slice(before).map((c) => c.key), [mine]);
  assert.deepEqual(t.fake.liveKeys(ali.pid, ali.account), [mine]);
  assert.deepEqual(sam.overlayFiles(ali), [], "Sam has not synced since");
  await sam.ok();
  assert.deepEqual(sam.overlayFiles(ali), [mine]);
}));

test("every private trigger keeps a note away from the team", withTeam(THREE, async (t) => {
  const { ali, paul, sam } = t;
  const priv = [
    await paul.note("Private flag note", "x", ["--private"]),
    await paul.decide("Private flag decision", "x", ["--private"]),
    await paul.attention("A concern", "concern"),
    await paul.attention("A direction", "direction"),
    await paul.note("No redact note", "x", ["--no-redact"]),
  ];
  const byHand = {
    "notes/from-tom.md": conceptText({ title: "From Tom", extra: "from: Tom\n" }),
    "notes/upper.md": conceptText({ title: "Upper", extra: "Visibility: PRIVATE\n" }),
    "notes/bom.md": `\uFEFF\n${conceptText({ title: "Bom", extra: "visibility: private\n" })}`,
    "notes/redact-off.md": conceptText({ title: "Redact off", extra: "REDACT:   Off\n" }),
    "notes/broken.md": "no frontmatter at all\n",
  };
  for (const [rel, text] of Object.entries(byHand)) paul.put(rel, text);
  priv.push(...Object.keys(byHand));
  const open = [await paul.note("Open note"), await paul.decide("Open decision"), await paul.attention("Open thread", "thread")].sort();
  await paul.ok();
  const vis = visibilityByKey(t.fake, paul.pid);
  for (const k of priv) assert.equal(vis[k], "private", k);
  assert.deepEqual(t.sharedKeys(paul), open);
  for (const viewer of [ali, sam]) {
    await viewer.ok();
    assert.deepEqual(viewer.overlayFiles(paul), open);
  }
  for (const k of priv) assert.notEqual(paul.read(k), null, "Paul still has it");
}));

test("a teammate's note that the server should not have sent is kept out", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  t.fake.injectPeer(t.sync, { author_id: paul.account, key: "notes/mislabelled.md", kind: "note", body: conceptText({ title: "Mislabelled", extra: "visibility: private\n" }) });
  t.fake.injectPeer(t.sync, { author_id: paul.account, key: "notes/labelled.md", kind: "note", body: conceptText({ title: "Labelled" }), visibility: "private" });
  t.fake.injectPeer(t.sync, { author_id: paul.account, key: "status/current.md", kind: "status", body: "---\ntype: Status\n---\nsecret titles\n" });
  const got = await ali.ok();
  assert.deepEqual(ali.overlayFiles(paul), []);
  assert.deepEqual(got.rejectedRecords.map((r) => `${r.key}:${r.reason}`).sort(), ["notes/labelled.md:visibility", "notes/mislabelled.md:private"]);
}));

test("hops: a teammate's hops reach the copies and never the viewer's own journal", withTeam(THREE, async (t) => {
  const { ali, paul, sam } = t;
  await paul.hop("Paul found the cause");
  await paul.ok();
  await ali.hop("Ali own hop");
  await ali.ok();
  await sam.ok();
  const [day] = readdirSync(join(ali.bundle, "journal"));
  const mine = readFileSync(join(ali.bundle, "journal", day), "utf8");
  assert.match(mine, /Ali own hop/);
  assert.doesNotMatch(mine, /Paul found the cause/);
  for (const viewer of [ali, sam]) {
    assert.match(viewer.overlayFiles(paul).join(), /^journal\/\d{4}-\d{2}-\d{2}\.md$/);
    assert.match(overlayText(viewer, paul), /Paul found the cause/);
  }
  assert.match(overlayText(sam, ali), /Ali own hop/);
  assert.equal(existsSync(join(sam.bundle, "journal")), false, "Sam wrote no hop and got none into the bundle");
}));

test("deleting a note takes it back from the team, and only that note", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  const gone = await paul.decide("Will be withdrawn");
  const kept = await paul.note("Stays");
  await paul.ok();
  await ali.decide("Ali keeps this");
  await ali.ok();
  assert.deepEqual(ali.overlayFiles(paul), [gone, kept].sort());
  paul.rm(gone);
  await paul.ok();
  const got = await ali.ok();
  assert.equal(got.peers.removed, 1);
  assert.deepEqual(ali.overlayFiles(paul), [kept]);
  assert.equal(Object.keys(ali.tree()).length, 1, "Ali's own note is untouched");
  assert.equal(existsSync(join(ali.bundle, "conflicts")), false, "no conflict copy");
}));

test("marking notes private takes them back: hops too, and it never trips the mass-delete guard", withTeam(THREE, async (t) => {
  const { ali, paul, sam } = t;
  await ali.decide("Ali keeps this");
  await ali.ok();
  await paul.hop("Paul hop");
  const keys = [];
  for (let i = 0; i < 6; i += 1) keys.push(await paul.decide(`Paul decision ${i}`));
  await paul.ok();
  await ali.ok();
  assert.equal(ali.overlayFiles(paul).length, 7);
  const [day] = readdirSync(join(paul.bundle, "journal"));
  for (const rel of [...keys, `journal/${day}`]) paul.put(rel, paul.read(rel).replace("---\n", "---\nvisibility: private\n"));
  await paul.ok();
  assert.deepEqual(t.sharedKeys(paul), []);
  const got = await ali.ok();
  assert.deepEqual([got.peers.removed, got.pullDeletesHeld, got.rejected], [7, 0, 0]);
  assert.deepEqual(ali.overlayFiles(paul), []);
  assert.equal(Object.keys(ali.tree()).length, 1, "Ali's own note is untouched");
  const fresh = await sam.ok();
  assert.deepEqual([fresh.peers.removed, fresh.pullDeletesHeld, fresh.rejected], [0, 0, 0], "Sam never had them");
}));

test("a person's own notes never land in their copies, and reach their other computer as plain files", withTeam(["ali"], async (t) => {
  const { ali } = t;
  const rel = await ali.decide("Ali's own decision");
  await ali.ok();
  await ali.ok();
  const second = t.secondComputer(ali);
  await second.ok();
  assert.equal(second.pid, ali.pid);
  assert.notEqual(second.read(rel), null);
  for (const d of [ali, second]) assert.equal(existsSync(join(d.projectDir, "peers")), false);
}));

test("pro status names the team sync and counts the copies per person", withTeam(THREE, async (t) => {
  const { ali, paul, sam } = t;
  await paul.decide("One");
  await paul.note("Two");
  await paul.hop("Three");
  await paul.ok();
  await sam.decide("Sam one");
  await sam.ok();
  await ali.ok();
  const { team } = (await ali.json(["pro", "status"])).data;
  assert.equal(team.repository, "afaraha8403/mental");
  assert.equal(team.state, "on");
  assert.deepEqual(Object.fromEntries(team.overlay.map((o) => [o.handle, o.records])), { paul: 3, sam: 1 });
  const human = (await ali.run(["pro", "status"])).stdout;
  assert.match(human, /afaraha8403\/mental/);
  assert.match(human, /paul: 3/);
  assert.match(human, /sam: 1/);
}));

test("a sync with nothing to do is one request, with a team too", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  await paul.decide("One");
  await paul.ok();
  await ali.ok();
  await ali.ok(["--background"]);
  const before = t.fake.state.log.length;
  await ali.run(["sync", "--background", "--json"]);
  assert.deepEqual(t.fake.state.log.slice(before).map((r) => `${r.method} ${r.path.split("/").at(-1)}`), ["GET changes"]);
}));

test("someone who has not joined shares nothing, gets nothing and is told how to join", async () => {
  const t = await startTeam(TWO);
  try {
    const { ali, paul } = t.devices;
    await enroll(t, paul);
    await paul.decide("Paul's rule");
    await paul.ok();
    await ali.decide("Ali's rule");
    const human = await ali.run(["sync"]);
    assert.match(human.stdout, /has team sync, and you have not joined\. Nothing of yours is shared\. Run `mental team join`/);
    assert.deepEqual(t.sharedKeys(ali), []);
    assert.equal(existsSync(join(ali.projectDir, "peers")), false);
    assert.equal(ali.teamInfo().reason, "not_joined");
  } finally {
    await t.close();
  }
});

for (const [name, end, reason] of [
  ["leaves", (t) => t.fake.leave(t.sync, t.paul.account), "not_joined"],
  ["is removed", (t) => t.fake.leave(t.sync, t.paul.account, { status: "removed" }), "removed"],
  ["sees team sync turned off", (t) => (t.sync.on = false), "off"],
]) {
  test(`a person who ${name} loses the others' notes at the next sync and keeps their own`, withTeam(THREE, async (t) => {
    const { ali, paul, sam } = t;
    await paul.decide("Paul's own work");
    await paul.ok();
    const rel = await ali.decide("Ali's decision");
    await ali.ok();
    await paul.ok();
    assert.deepEqual(paul.overlayFiles(ali), [rel]);
    const before = paul.tree();
    end(t);
    const got = await paul.ok();
    assert.equal(got.team.reason, reason);
    assert.equal(existsSync(join(paul.projectDir, "peers")), false);
    assert.deepEqual(paul.tree(), before, "their own files are byte-identical");
    const later = await paul.decide("Written after");
    await paul.ok();
    assert.ok(t.fake.liveKeys(paul.pid, paul.account).includes(later), "their own sync goes on");
    assert.equal(t.sharedKeys(paul).includes(later), false);
    if (reason === "off") return;
    await sam.ok();
    assert.deepEqual(sam.overlayFiles(ali), [rel], "the others go on");
  }));
}

test("when an admin also removes what a person shared, it goes from the others' computers", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  await paul.decide("Paul's rule");
  await paul.hop("Paul hop");
  await paul.ok();
  await ali.ok();
  assert.equal(ali.overlayFiles(paul).length, 2);
  t.fake.leave(t.sync, paul.account, { status: "removed", erase: true });
  assert.equal((await ali.ok()).peers.removed, 2);
  assert.deepEqual(ali.overlayFiles(paul), []);
}));

test("a stop that can end by itself keeps the notes that are here and says why", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  const rel = await paul.decide("Paul's rule");
  await paul.ok();
  await ali.ok();
  t.sync.paused = { reason: "unpaid", url: "https://example.com/pay" };
  const mine = await ali.decide("Written meanwhile");
  const human = await ali.run(["sync"]);
  assert.match(human.stdout, /team sync of afaraha8403\/mental: stopped: unpaid\. Open https:\/\/example\.com\/pay/);
  assert.deepEqual(ali.overlayFiles(paul), [rel]);
  t.sync.paused = null;
  await ali.ok();
  assert.deepEqual(t.sharedKeys(ali), [mine], "what was written meanwhile is shared then");
}));

test("a server that says nothing about the team leaves nothing of the others here", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  await paul.decide("Paul's rule");
  await paul.ok();
  await ali.ok();
  t.fake.state.teams.clear();
  const got = await ali.ok();
  assert.equal(got.team, null);
  assert.equal(existsSync(join(ali.projectDir, "peers")), false);
  assert.equal(existsSync(join(ali.projectDir, "team.json")), false);
}));

for (const status of [403, 402]) {
  test(`a project that this person may not sync any more (${status}) keeps no teammate's notes here`, withTeam(TWO, async (t) => {
    const { ali, paul } = t;
    await paul.decide("Paul's rule");
    await paul.ok();
    const own = await ali.decide("Ali's rule");
    await ali.ok();
    if (status === 402) t.fake.state.proAccounts.delete(ali.account);
    else t.fake.state.projects.get(ali.pid).ownerId = "acc_someoneelse000000000";
    const r = await ali.sync();
    assert.deepEqual([r.ok, r.error.code], [false, status === 402 ? "pro_required" : "forbidden"]);
    assert.equal(existsSync(join(ali.projectDir, "peers")), false);
    assert.equal(existsSync(join(ali.projectDir, "team.json")), false);
    assert.notEqual(ali.read(own), null);
    if (status === 402) t.fake.state.proAccounts.add(ali.account);
    else t.fake.state.projects.get(ali.pid).ownerId = ali.account;
    await ali.ok();
    assert.equal(ali.overlayFiles(paul).length, 1, "they come back when it works again");
  }));
}

test("a team space that starts again replaces everything that was here", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  await paul.decide("From the old space");
  await paul.ok();
  await ali.ok();
  t.sync.space.clear();
  t.sync.lastSeq = 0;
  t.sync.spaceGeneration = 2;
  t.fake.injectPeer(t.sync, { author_id: paul.account, key: "notes/new.md", kind: "note", body: conceptText({ title: "New" }) });
  await ali.ok();
  assert.deepEqual(ali.overlayFiles(paul), ["notes/new.md"]);
}));

test("many notes of the others come in pages, after the person's own", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  t.fake.state.teamPageLimit = 2;
  for (let i = 0; i < 5; i += 1) t.fake.injectPeer(t.sync, { author_id: paul.account, key: `notes/n${i}.md`, kind: "note", body: conceptText({ title: `N${i}` }) });
  const before = spaceReads(t);
  assert.equal((await ali.ok()).peers.written, 5);
  assert.equal(spaceReads(t) - before, 3);
  assert.equal(ali.overlayFiles(paul).length, 5);
}));

test("copies that could not be removed are removed by a later sync", { skip: process.platform === "win32" || process.getuid?.() === 0 }, withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  await paul.hop("Paul hop");
  const rel = await paul.decide("Paul's rule");
  await paul.ok();
  await ali.ok();
  const [day] = readdirSync(join(paul.bundle, "journal"));
  paul.put(`journal/${day}`, paul.read(`journal/${day}`).replace("---\n", "---\nvisibility: private\n"));
  await paul.ok();
  // The names can be listed, but no file can be looked at.
  chmodSync(join(ali.overlay(paul), "journal"), 0o400);
  await ali.sync();
  chmodSync(join(ali.overlay(paul), "journal"), 0o700);
  await ali.ok();
  assert.deepEqual(ali.overlayFiles(paul), [rel]);

  t.fake.leave(t.sync, ali.account);
  chmodSync(join(ali.overlay(paul), "decisions"), 0o500);
  const stuck = await ali.run(["sync"]);
  chmodSync(join(ali.overlay(paul), "decisions"), 0o700);
  assert.match(stuck.stdout, /could not be emptied/);
  assert.equal((await ali.json(["team", "show"])).data.team, false, "what is left is not shown");
  await ali.ok();
  assert.equal(existsSync(join(ali.projectDir, "peers")), false);
}));

test("what the team has not got yet, or still has, is said", withTeam(TWO, async (t) => {
  const { paul } = t;
  t.fake.state.holdCopies = true;
  await paul.decide("One");
  await paul.ok();
  assert.match((await paul.run(["sync"])).stdout, /1 of your note\(s\) have not reached the team yet/);
}));

test("a full space still receives deletes: tombstones go first and keep going after a quota rejection", async () => {
  const fake = await startFakeProServer();
  try {
    const d = conceptDevice(fake, {});
    const keep = await d.note("Keep one");
    const del1 = await d.note("Delete one");
    const del2 = await d.note("Delete two");
    const first = await d.sync();
    assert.equal(first.ok, true, JSON.stringify(first));
    const pid = first.data.project.serverProjectId;
    fake.state.quota = 3;
    d.rm(del1);
    d.rm(del2);
    // Four near-limit bodies cannot share one push, so the creates are spread over two requests.
    const big = "lorem ipsum ".repeat(75_000);
    for (let i = 0; i < 4; i += 1) d.put(`notes/big-${i}.md`, conceptText({ title: `Big ${i}`, body: big }));
    const before = pushedChanges(fake).length;
    const r = await d.sync();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.records.deletedRemote, 2, "both deletes reached the server");
    assert.equal(r.data.quotaExceeded.count >= 1, true);
    assert.equal(r.data.records.pushed, 0);
    const sent = pushedChanges(fake).slice(before);
    assert.equal(sent[0].deleted, true, "tombstones lead the first push");
    assert.equal(sent[1].deleted, true);
    assert.deepEqual(fake.liveKeys(pid, "acc_default00000000000"), [keep]);
    const requests = fake.requests("POST", `/v1/spaces/${pid}/push`).slice(1);
    assert.ok(requests.length >= 1);
    for (const req of requests.slice(1)) assert.equal(req.body.changes.every((c) => c.deleted), true, "after a rejection only deletes are sent");
  } finally {
    await fake.close();
  }
});

test("a repository without team sync shares nothing and never keeps a folder for the others", async () => {
  const fake = await startFakeProServer();
  try {
    const d = conceptDevice(fake, {});
    await d.decide("Solo decision");
    assert.equal((await d.run(["journal", "--title", "Solo hop", "--resume", "next", "--json"])).status, 0);
    const a = await d.sync();
    assert.equal(a.ok, true, JSON.stringify(a));
    const pid = a.data.project.serverProjectId;
    assert.equal(a.data.team, null);
    assert.deepEqual(serverRecords(fake, pid).map((r) => r.shared_from), [null, null]);
    assert.equal(existsSync(join(d.home, ".cache", "mental", "pro", pid, "peers")), false);
    assert.equal((await d.json(["pro", "status"])).data.team, null);
  } finally {
    await fake.close();
  }
});

test("the CLI reads the copies only for team questions (search, list and heartbeat see none of it)", withTeam(TWO, async (t) => {
  const { ali, paul } = t;
  await paul.decide("Quokka policy", "Unique marker quokka.");
  await paul.ok();
  await ali.ok();
  assert.equal(ali.overlayFiles(paul).length, 1);
  for (const args of [["list"], ["list", "--type", "Decision"], ["heartbeat"], ["status"]]) {
    const out = await ali.run([...args, "--json"]);
    assert.equal(out.stdout.toLowerCase().includes("quokka"), false, args.join(" "));
  }
  assert.deepEqual(envelope(await ali.run(["search", "quokka", "--json"])).data.hits, []);
}));
