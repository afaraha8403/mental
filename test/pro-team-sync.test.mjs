import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadBindings } from "../bin/lib/bindings.mjs";
import { readTree, pushedChanges, serverRecords, conceptText, visibilityByKey } from "./pro-concept-helpers.mjs";
import { enroll, startTeam, walkFiles } from "./pro-team-helpers.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { conceptDevice } from "./pro-concept-helpers.mjs";
import { envelope } from "./pro-helpers.mjs";

/** A team of three, everyone joined and synced once. */
async function enrolled() {
  const team = await startTeam();
  const { ali, paul, sam } = team.devices;
  for (const d of [ali, paul, sam]) await enroll(team, d);
  return { ...team, ali, paul, sam };
}

const sync = async (d, flags = []) => {
  const r = await d.sync(flags);
  assert.equal(r.status, 0, JSON.stringify(r));
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.data;
};

test("a team-visible decision reaches the others' overlay, never their bundle, search, list or heartbeat", async () => {
  const t = await enrolled();
  try {
    const rel = await t.paul.decide("Adopt the zebra protocol", "Zebra beats giraffe for sync.");
    await sync(t.paul);
    for (const viewer of [t.ali, t.sam]) {
      const got = await sync(viewer);
      assert.equal(got.peers.written, 1);
      assert.deepEqual(got.peers.authors, [t.paul.account]);
      assert.deepEqual(viewer.overlayFiles(t.paul), [rel]);
      assert.equal(readFileSync(join(viewer.overlay(t.paul), rel), "utf8"), t.paul.read(rel));
      assert.equal(viewer.read(rel), null, "not in the OKF bundle");
      assert.deepEqual(Object.keys(viewer.tree()), [], "the viewer's bundle has no synced files at all");
      const search = await viewer.json(["search", "zebra"]);
      assert.deepEqual(search.data.hits, [], "search never sees peer data");
      assert.equal(search.data.total, 0);
      const list = await viewer.json(["list", "--type", "Decision"]);
      assert.equal(JSON.stringify(list).includes("zebra"), false);
      for (const cmd of [["heartbeat"], ["status"], ["brief"]]) {
        const out = await viewer.run([...cmd, "--json"]);
        assert.equal(out.stdout.includes("zebra"), false, `${cmd[0]} stays out of the overlay`);
      }
    }
    assert.equal((await t.paul.json(["search", "zebra"])).data.hits.length, 1, "positive control: the author finds it");
    const sentBefore = pushedChanges(t.fake).length;
    const again = await sync(t.ali);
    // `status` above derived Ali's own status, which syncs (private). Nothing of Paul's goes back.
    assert.deepEqual(pushedChanges(t.fake).slice(sentBefore).map((c) => c.key), again.pushed ? ["status/current.md"] : []);
    assert.equal(again.peers.written, 0, "a second sync rewrites nothing");
  } finally {
    await t.close();
  }
});

test("the overlay is never pushed: a viewer's pushes carry only the viewer's own records", async () => {
  const t = await enrolled();
  try {
    await t.paul.decide("Paul's rule");
    await t.paul.note("Paul's fact");
    await t.paul.hop("Paul hop");
    await sync(t.paul);
    await sync(t.ali);
    await sync(t.sam);
    const before = pushedChanges(t.fake).length;
    await t.ali.decide("Ali's rule");
    await sync(t.ali);
    await sync(t.ali);
    const sent = pushedChanges(t.fake).slice(before);
    assert.equal(sent.length, 1);
    assert.match(sent[0].key, /^decisions\//);
    assert.deepEqual(t.fake.liveKeys(t.pid, t.ali.account), [sent[0].key]);
    assert.equal(t.sam.overlayFiles(t.ali).length, 0, "Sam has not synced since");
    await sync(t.sam);
    assert.deepEqual(t.sam.overlayFiles(t.ali), [sent[0].key]);
  } finally {
    await t.close();
  }
});

test("every private trigger keeps a record out of teammates' overlays", async () => {
  const t = await enrolled();
  try {
    const priv = [
      await t.paul.note("Private flag note", "x", ["--private"]),
      await t.paul.decide("Private flag decision", "x", ["--private"]),
      await t.paul.attention("A concern", "concern"),
      await t.paul.attention("A direction", "direction"),
      await t.paul.note("No redact note", "x", ["--no-redact"]),
    ];
    t.paul.put("notes/from-tom.md", conceptText({ title: "From Tom", extra: "from: Tom\n" }));
    t.paul.put("notes/upper.md", conceptText({ title: "Upper", extra: "Visibility: PRIVATE\n" }));
    t.paul.put("notes/bom.md", `﻿\n${conceptText({ title: "Bom", extra: "visibility: private\n" })}`);
    t.paul.put("notes/redact-off.md", conceptText({ title: "Redact off", extra: "REDACT:   Off\n" }));
    t.paul.put("notes/broken.md", "no frontmatter at all\n");
    priv.push("notes/from-tom.md", "notes/upper.md", "notes/bom.md", "notes/redact-off.md", "notes/broken.md");
    const open = [await t.paul.note("Open note"), await t.paul.decide("Open decision"), await t.paul.attention("Open thread", "thread")];
    await sync(t.paul);
    const vis = visibilityByKey(t.fake, t.pid);
    for (const k of priv) assert.equal(vis[k], "private", k);
    for (const k of open) assert.equal(vis[k], "team", k);
    for (const viewer of [t.ali, t.sam]) {
      await sync(viewer);
      assert.deepEqual(viewer.overlayFiles(t.paul), [...open].sort());
      for (const k of priv) assert.equal(existsSync(join(viewer.overlay(t.paul), k)), false, k);
    }
    // Paul still has every private file, and the server still has his private copies for his other devices.
    for (const k of priv) assert.notEqual(t.paul.read(k), null);
  } finally {
    await t.close();
  }
});

test("a peer record that the server labels wrongly is still kept out: private label, or private in its own text", async () => {
  const t = await enrolled();
  try {
    const body = conceptText({ title: "Mislabelled", extra: "visibility: private\n" });
    t.fake.inject(t.pid, { author_id: t.paul.account, key: "notes/mislabelled.md", kind: "note", body, visibility: "team" });
    t.fake.inject(t.pid, { author_id: t.paul.account, key: "notes/labelled.md", kind: "note", body: conceptText({ title: "Labelled" }), visibility: "private" });
    t.fake.state.leakPrivate = true;
    const got = await sync(t.ali);
    assert.deepEqual(t.ali.overlayFiles(t.paul), []);
    assert.deepEqual(got.rejectedRecords.map((r) => `${r.key}:${r.reason}`).sort(), ["notes/labelled.md:visibility", "notes/mislabelled.md:private"]);
  } finally {
    await t.close();
  }
});

test("hops: a teammate's hops reach the overlay journal and never the viewer's own journal", async () => {
  const t = await enrolled();
  try {
    await t.paul.hop("Paul found the cause");
    const sent = await sync(t.paul);
    assert.equal(sent.pushed >= 1, true);
    await t.ali.hop("Ali own hop");
    await sync(t.ali);
    await sync(t.sam);
    const [day] = readdirSync(join(t.ali.bundle, "journal"));
    const mine = readFileSync(join(t.ali.bundle, "journal", day), "utf8");
    assert.match(mine, /Ali own hop/);
    assert.doesNotMatch(mine, /Paul found the cause/);
    for (const viewer of [t.ali, t.sam]) {
      const files = viewer.overlayFiles(t.paul);
      assert.equal(files.length, 1);
      assert.match(files[0], /^journal\/\d{4}-\d{2}-\d{2}\.md$/);
      assert.match(readFileSync(join(viewer.overlay(t.paul), files[0]), "utf8"), /Paul found the cause/);
    }
    // Sam sees Ali's hop in Ali's folder, and Sam's own journal has neither.
    assert.equal(t.sam.overlayFiles(t.ali).length, 1);
    assert.equal(existsSync(join(t.sam.bundle, "journal")), false, "Sam wrote no hop and pulled none into the bundle");
    const hopRecords = serverRecords(t.fake, t.pid).filter((r) => r.kind === "hop");
    assert.ok(hopRecords.length >= 2);
    assert.ok(hopRecords.every((r) => r.visibility === "team"), "hops of a team project are team-visible");
  } finally {
    await t.close();
  }
});

test("a peer's tombstone removes the overlay file, and only that file", async () => {
  const t = await enrolled();
  try {
    const gone = await t.paul.decide("Will be withdrawn");
    const kept = await t.paul.note("Stays");
    await sync(t.paul);
    await t.ali.decide("Ali keeps this");
    await sync(t.ali);
    assert.deepEqual(t.ali.overlayFiles(t.paul), [gone, kept].sort());
    t.paul.rm(gone);
    await sync(t.paul);
    const got = await sync(t.ali);
    assert.equal(got.peers.removed, 1);
    assert.deepEqual(t.ali.overlayFiles(t.paul), [kept]);
    assert.equal(Object.keys(t.ali.tree()).length, 1, "Ali's own record is untouched");
    assert.equal(existsSync(join(t.ali.bundle, "conflicts")), false, "an overlay delete leaves no conflict copy");
  } finally {
    await t.close();
  }
});

test("Ali's own records never land in his overlay, and come back to his other device as plain OKF", async () => {
  const t = await enrolled();
  try {
    const rel = await t.ali.decide("Ali's own decision");
    await sync(t.ali);
    await sync(t.ali);
    assert.equal(existsSync(join(t.ali.projectDir, "peers", t.ali.account)), false);
    assert.equal(existsSync(join(t.ali.projectDir, "peers")), false, "no peers at all while Ali is the only writer");
    const second = conceptDevice(t.fake, {}, t.ali.account);
    second.name = "ali2";
    const link = await second.run(["project", "link", "--project", t.pid, "--json"]);
    assert.equal(link.status, 0, link.stderr + link.stdout);
    const got = await second.sync();
    assert.equal(got.ok, true, JSON.stringify(got));
    assert.equal(second.read(rel) !== null, true, "own records from another device go to OKF");
    assert.equal(existsSync(join(second.home, ".cache", "mental", "pro", t.pid, "peers")), false);
  } finally {
    await t.close();
  }
});

test("pro status shows the team project, its member count and the overlay count per handle", async () => {
  const t = await enrolled();
  try {
    await t.paul.decide("One");
    await t.paul.note("Two");
    await t.paul.hop("Three");
    await sync(t.paul);
    await t.sam.decide("Sam one");
    await sync(t.sam);
    await sync(t.ali);
    const status = await t.ali.json(["pro", "status"]);
    assert.equal(status.ok, true);
    assert.equal(status.data.team.name, "Garde Robe");
    assert.equal(status.data.team.memberCount, 3);
    const byHandle = Object.fromEntries(status.data.team.overlay.map((o) => [o.handle, o.records]));
    assert.deepEqual(byHandle, { paul: 3, sam: 1 });
    const human = await t.ali.run(["pro", "status"]);
    assert.match(human.stdout, /team project: Garde Robe — 3 member\(s\)/);
    assert.match(human.stdout, /teammate paul: 3 record\(s\)/);
    assert.match(human.stdout, /teammate sam: 1 record\(s\)/);
  } finally {
    await t.close();
  }
});

test("the members cache is refreshed when a new teammate's records arrive", async () => {
  const t = await startTeam();
  try {
    const { ali, paul, sam } = t.devices;
    await enroll(t, ali);
    const info = () => JSON.parse(readFileSync(join(ali.projectDir, "project.json"), "utf8"));
    assert.deepEqual(info().members.map((m) => m.handle), ["ali"], "the cache is as old as Ali's join");
    await enroll(t, paul);
    await enroll(t, sam, "sam-new");
    await sam.decide("Newcomer decision");
    await sync(sam);
    const before = t.fake.requests("GET", `/v1/projects/${t.pid}`).length;
    await sync(ali);
    assert.equal(t.fake.requests("GET", `/v1/projects/${t.pid}`).length, before + 1, "one refresh for the unknown author");
    assert.deepEqual(info().members.map((m) => m.handle).sort(), ["ali", "paul", "sam-new"]);
    const status = await ali.json(["pro", "status"]);
    assert.equal(status.data.team.overlay[0].handle, "sam-new");
    assert.equal(status.data.team.memberCount, 3);
  } finally {
    await t.close();
  }
});

test("a removed member's next sync purges the overlay and the link, keeps their own records, and the rest are unaffected", async () => {
  const t = await enrolled();
  try {
    const mine = await t.paul.decide("Paul's own work stays");
    const ali = await t.ali.decide("Ali's decision");
    await sync(t.paul);
    await sync(t.ali);
    await sync(t.paul);
    await sync(t.sam);
    assert.deepEqual(t.paul.overlayFiles(t.ali), [ali]);
    const bundleBefore = t.paul.tree();
    t.fake.removeMember(t.pid, t.paul.account);

    const r = await t.paul.run(["sync"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /You were removed from the team project/);
    assert.match(r.stdout, /Your own records are untouched/);
    assert.equal(existsSync(t.paul.projectDir), false, "the whole project cache, overlay included, is gone");
    assert.equal(t.paul.binding().serverProjectId, undefined, "unlinked");
    assert.deepEqual(t.paul.tree(), bundleBefore, "own OKF records are byte-identical");
    assert.notEqual(t.paul.read(mine), null);
    const status = await t.paul.json(["pro", "status"]);
    assert.equal(status.data.project.serverProjectId, null);
    assert.equal(status.data.team, null);

    // Nothing is linked now. The next foreground sync behaves as for any repo: it finds no project Paul
    // can see for this origin and makes his own, which never holds a teammate's record.
    t.fake.state.proAccounts.add(t.paul.account);
    const again = await t.paul.sync();
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(again.data.linked, "created");
    assert.notEqual(again.data.project.serverProjectId, t.pid);
    assert.equal(t.fake.requests("GET", `/v1/spaces/${t.pid}/changes`).length > 0, true);
    assert.equal(t.fake.state.log.filter((q) => q.path.startsWith(`/v1/spaces/${t.pid}/`) && q.headers.authorization === undefined).length, 0);

    // Ali and Sam are unaffected.
    for (const d of [t.ali, t.sam]) {
      const got = await sync(d);
      assert.equal(got.project.serverProjectId, t.pid);
    }
    assert.deepEqual(t.sam.overlayFiles(t.ali), [ali]);
    assert.equal(t.ali.binding().serverProjectId, t.pid);
  } finally {
    await t.close();
  }
});

test("--json purge reports purged:true; a background sync purges silently", async () => {
  const t = await enrolled();
  try {
    await t.paul.decide("Mine");
    await sync(t.paul);
    await sync(t.ali);
    t.fake.removeMember(t.pid, t.paul.account);
    const bg = await t.paul.run(["sync", "--background"]);
    assert.equal(bg.status, 0);
    assert.equal(existsSync(t.paul.projectDir), false);
    assert.equal(t.paul.binding().serverProjectId, undefined);

    // Same through --json for Sam.
    t.fake.removeMember(t.pid, t.sam.account);
    const body = await t.sam.json(["sync"]);
    assert.equal(body.ok, true);
    assert.equal(body.data.purged, true);
    assert.equal(body.data.project.serverProjectId, t.pid);
    assert.equal(existsSync(t.sam.projectDir), false);
  } finally {
    await t.close();
  }
});

test("a purge that comes with the project lookup (stale cache) deletes the same things", async () => {
  const t = await enrolled();
  try {
    await t.paul.decide("Mine");
    await sync(t.paul);
    await sync(t.ali);
    const file = join(t.ali.projectDir, "project.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), fetchedAt: 0 }));
    const spaceCalls = t.fake.requests("GET", `/v1/spaces/${t.pid}/`).length;
    t.fake.removeMember(t.pid, t.ali.account);
    const body = await t.ali.json(["sync"]);
    assert.equal(body.data.purged, true);
    assert.equal(existsSync(t.ali.projectDir), false);
    assert.equal(t.fake.requests("GET", `/v1/spaces/${t.pid}/`).length, spaceCalls, "no space request was needed");
  } finally {
    await t.close();
  }
});

test("a 403 without purge does not delete anything", async () => {
  const t = await enrolled();
  try {
    await t.paul.decide("Mine");
    await sync(t.paul);
    await sync(t.ali);
    const before = walkFiles(t.ali.projectDir);
    t.fake.state.forceSpaceStatus = null;
    t.fake.state.memberInfo.get(t.pid).delete(t.ali.account);
    const r = await t.ali.sync();
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "forbidden");
    assert.deepEqual(walkFiles(t.ali.projectDir), before);
    assert.equal(t.ali.binding().serverProjectId, t.pid);
  } finally {
    await t.close();
  }
});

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
    const live = fake.liveKeys(pid, "acc_default00000000000");
    assert.deepEqual(live, [keep]);
    const requests = fake.requests("POST", `/v1/spaces/${pid}/push`).slice(1);
    assert.ok(requests.length >= 1);
    for (const req of requests.slice(1)) assert.equal(req.body.changes.every((c) => c.deleted), true, "after a rejection only deletes are sent");
  } finally {
    await fake.close();
  }
});

test("an account project learns its kind once and never grows an overlay", async () => {
  const fake = await startFakeProServer();
  try {
    const d = conceptDevice(fake, {});
    await d.decide("Solo decision");
    const a = await d.sync();
    assert.equal(a.ok, true, JSON.stringify(a));
    const pid = a.data.project.serverProjectId;
    await d.sync();
    await d.sync();
    assert.equal(fake.requests("GET", `/v1/projects/${pid}`).length, 1, "cached after the first answer");
    assert.equal(existsSync(join(d.home, ".cache", "mental", "pro", pid, "peers")), false);
    const status = await d.json(["pro", "status"]);
    assert.equal(status.data.team, null);
    const vis = visibilityByKey(fake, pid);
    assert.deepEqual(Object.values(vis), ["team"], "kind check still decides: a non-private record is team");
  } finally {
    await fake.close();
  }
});

test("team hops are team-visible while a personal project keeps hops private", async () => {
  const fake = await startFakeProServer();
  try {
    const d = conceptDevice(fake, {});
    assert.equal((await d.run(["journal", "--title", "Solo hop", "--resume", "next", "--json"])).status, 0);
    const a = await d.sync();
    const hops = serverRecords(fake, a.data.project.serverProjectId).filter((r) => r.kind === "hop");
    assert.equal(hops.length, 1);
    assert.equal(hops[0].visibility, "private");
  } finally {
    await fake.close();
  }
});

test("the CLI never reads or writes the overlay outside sync and pro status (search, list, heartbeat see none of it)", async () => {
  const t = await enrolled();
  try {
    await t.paul.decide("Quokka policy", "Unique marker quokka.");
    await sync(t.paul);
    await sync(t.ali);
    assert.equal(t.ali.overlayFiles(t.paul).length, 1);
    for (const args of [["list"], ["list", "--type", "Decision"], ["heartbeat"], ["status"]]) {
      const out = await t.ali.run([...args, "--json"]);
      assert.equal(out.stdout.toLowerCase().includes("quokka"), false, args.join(" "));
    }
    const out = await t.ali.run(["search", "quokka", "--json"]);
    assert.deepEqual(envelope(out).data.hits, []);
  } finally {
    await t.close();
  }
});
