import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listLocalHops } from "../bin/lib/pro-hops.mjs";
import { openLedger } from "../bin/lib/pro-ledger.mjs";
import { loadProCredentials, saveProCredentials } from "../bin/lib/pro.mjs";
import { conceptDevice, conceptText, serverRecords } from "./pro-concept-helpers.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { accountId, enrollAll, startTeam } from "./pro-team-helpers.mjs";

const sync = async (d, flags = []) => {
  const r = await d.sync(flags);
  assert.equal(r.status, 0, JSON.stringify(r));
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
};
const sameHops = (d) => listLocalHops(d.bundle, []).map((h) => h.heading).sort();
const live = (fake, prj, who) => serverRecords(fake, prj).filter((r) => r.author_id === who && !r.deleted);
/** A record dated before joining stays private unless it says so (Appendix C addendum 1). */
const TEAM = "visibility: team\n";
const suffixOf = (id) => id.replace(/^acc_/, "").slice(0, 6);

/** Ali, Paul and Sam in one team project; everyone joined and synced once, with colliding and distinct records. */
async function mergedWorld() {
  const t = await startTeam();
  const { ali, paul, sam } = t.devices;
  await enrollAll(t, [ali, paul, sam]);
  ali.put("decisions/topic.md", conceptText({ type: "Decision", title: "Topic", extra: TEAM, body: "Ali's take" }));
  paul.put("decisions/topic.md", conceptText({ type: "Decision", title: "Topic", extra: TEAM, body: "Paul's take" }));
  const same = conceptText({ title: "Shared fact", extra: TEAM, body: "Identical on both." });
  ali.put("notes/same.md", same);
  paul.put("notes/same.md", same);
  paul.put("notes/paul-only.md", conceptText({ title: "Paul only", extra: TEAM, body: "Only Paul wrote this." }));
  paul.put("notes/paul-private.md", conceptText({ title: "Paul private", extra: "visibility: private\n", body: "Paul keeps this." }));
  await ali.hop("ali hop");
  await paul.hop("paul hop");
  for (const d of [ali, paul, sam]) await sync(d);
  for (const d of [ali, paul, sam]) await sync(d);
  return t;
}

test("a device of the merged-away account adopts the surviving account, re-pulls, and loses nothing", async () => {
  const t = await mergedWorld();
  const { ali, paul, sam } = t.devices;
  try {
    const A = accountId("ali");
    const B = accountId("paul");
    const prj = t.pid;
    const paulBefore = paul.tree();
    assert.equal(loadProCredentials(paul.home).accountId, B);

    t.fake.merge(B, A);
    const mark = t.fake.state.log.length;
    const r = await sync(paul);
    // The profile now names the surviving account, and the person was told once, in one line.
    assert.equal(loadProCredentials(paul.home).accountId, A);
    assert.equal(r.warnings.filter((w) => /merged/i.test(w)).length, 1);
    assert.match(r.warnings.find((w) => /merged/i.test(w)), new RegExp(A));
    // The first answer names the new account: the cursor and the ledger were reset, and the pull restarted at 0.
    const pulls = t.fake.state.log.slice(mark).filter((x) => x.method === "GET" && x.path === `/v1/spaces/${prj}/changes`);
    assert.equal(pulls[1].query.includes("since=0&"), true, pulls.map((p) => p.query).join(" "));

    // The merged differing decision is a `.merged-` file with Paul's content; the key keeps Ali's.
    const mergedKey = `decisions/topic.merged-${suffixOf(B)}.md`;
    assert.ok(existsSync(paul.abs(mergedKey)), "the .merged- file exists locally");
    assert.match(paul.read(mergedKey), /Paul's take/);
    assert.match(paul.read("decisions/topic.md"), /Ali's take/);
    // Paul's old version of the clashing key is kept, not lost: as the .merged- file and as a conflict copy.
    assert.equal(Object.values(paulBefore).filter((x) => /Paul's take/.test(x)).length, 1);
    assert.ok(paul.conflicts().some((c) => c.endsWith("decisions/topic.md")));
    // Nothing else changed, and nothing was lost.
    for (const [rel, text] of Object.entries(paulBefore)) {
      if (rel === "decisions/topic.md") continue;
      assert.equal(paul.tree()[rel], text, `${rel} is unchanged`);
    }
    assert.ok(paul.read("notes/paul-private.md"));
    assert.ok(paul.read("notes/paul-only.md"));
    assert.deepEqual(sameHops(paul).filter((h) => /paul hop|ali hop/.test(h)).length, 2, "both hops, once each");

    // The server holds the union once: every record is Ali's, none twice, and Paul's team keys are tombstoned.
    const mine = live(t.fake, prj, A).map((x) => x.key).sort();
    assert.equal(new Set(mine).size, mine.length);
    assert.ok(mine.includes(mergedKey));
    assert.ok(mine.includes("notes/paul-private.md"));
    assert.equal(live(t.fake, prj, B).length, 0);
    assert.equal(serverRecords(t.fake, prj).some((x) => x.author_id === B && x.key === "notes/paul-private.md"), false, "a private record leaves no tombstone");

    // A second sync is quiet.
    const again = await sync(paul);
    assert.equal(again.data.pushed, 0);
    assert.equal(again.data.records.conflicts, 0);
    assert.equal(again.warnings?.length ?? 0, 0, "the notice appears once");

    // Ali's own device receives the re-keyed records as her own; Sam's overlay drops Paul and shows Ali's.
    await sync(ali);
    assert.ok(ali.read(mergedKey), "Ali's device gets the .merged- file");
    assert.match(ali.read(mergedKey), /Paul's take/);
    assert.ok(ali.read("notes/paul-only.md"), "and Paul's note");
    const s = await sync(sam);
    assert.deepEqual(sam.overlayFiles(paul).filter((f) => f !== undefined), [], "Paul's overlay is withdrawn");
    assert.ok(sam.overlayFiles(ali).includes(mergedKey));
    assert.equal(sam.overlayFiles(ali).includes("notes/paul-private.md"), false, "a private record never reaches a teammate");
    assert.equal(s.data.rejected, 0);
    // Everyone converges.
    for (const d of [ali, paul, sam]) await sync(d);
    assert.deepEqual(paul.tree()["decisions/topic.md"], ali.tree()["decisions/topic.md"]);
    assert.deepEqual(Object.keys(paul.tree()).sort(), Object.keys(ali.tree()).sort());
    assert.equal(live(t.fake, prj, A).length, mine.length, "no sync after the merge created a duplicate");
  } finally {
    await t.close();
  }
});

test("without a team: a merged device re-pulls its own project with zero duplicates and zero losses", async () => {
  const fake = await startFakeProServer();
  try {
    const A = accountId("alice");
    const B = accountId("bob");
    fake.state.proAccounts.add(A);
    fake.state.proAccounts.add(B);
    const make = async (id) => {
      const d = await conceptDevice(fake, {}, id);
      saveProCredentials(d.home, { server: fake.url, deviceId: d.deviceInfo.device_id, token: d.deviceInfo.token, accountId: id });
      return d;
    };
    const bob = await make(B);
    await make(A);
    await bob.run(["journal", "--title", "bob one", "--body", "Hop body.", "--resume", "next", "--json"]);
    const decision = await bob.decide("Keep bob's decision");
    bob.put("notes/bob.md", conceptText({ title: "Bob note", body: "Bob wrote this." }));
    const first = await sync(bob);
    const prj = first.data.project.serverProjectId;
    const keysBefore = live(fake, prj, B).map((x) => x.key).sort();
    const treeBefore = bob.tree();
    assert.ok(keysBefore.length >= 3);

    fake.merge(B, A);
    const mark = fake.state.log.length;
    const r = await sync(bob);
    assert.equal(r.warnings.filter((w) => /merged/i.test(w)).length, 1);
    assert.equal(loadProCredentials(bob.home).accountId, A);
    assert.equal(fake.state.log.slice(mark).some((x) => x.path === `/v1/spaces/${prj}/changes` && x.query.includes("since=0")), true);
    // Zero loss and zero duplicates, locally and on the server.
    assert.deepEqual(bob.tree(), treeBefore);
    assert.equal(r.data.records.conflicts, 0);
    assert.equal(bob.conflicts().length, 0);
    assert.equal(r.data.pushed, 0, "the merged records already exist under the new author");
    assert.deepEqual(live(fake, prj, A).map((x) => x.key).sort(), keysBefore);
    assert.equal(live(fake, prj, B).length, 0);
    assert.ok(bob.read(decision));
    const ledger = openLedger(bob.home, bob.id, prj, { XDG_CACHE_HOME: join(bob.home, ".cache") });
    try {
      assert.equal(ledger.all().size >= keysBefore.length - 1, true, "the ledger was rebuilt by the re-pull");
    } finally {
      ledger.close();
    }
    const quiet = await sync(bob);
    assert.equal(quiet.warnings?.length ?? 0, 0);
    assert.equal(quiet.data.pushed + quiet.data.pulled, 0);
  } finally {
    await fake.close();
  }
});

test("an unchanged account, or a profile that never recorded one, resets nothing", async () => {
  const fake = await startFakeProServer();
  try {
    const A = accountId("carol");
    fake.state.proAccounts.add(A);
    const d = await conceptDevice(fake, {}, A);
    // Older profile files carry no account id: the first sync just learns it.
    assert.equal(loadProCredentials(d.home).accountId, undefined);
    await d.run(["journal", "--title", "one", "--resume", "next", "--json"]);
    const first = await sync(d);
    assert.equal(loadProCredentials(d.home).accountId, A);
    assert.equal(first.warnings?.length ?? 0, 0);
    const prj = first.data.project.serverProjectId;
    const mark = fake.state.log.length;
    const second = await sync(d);
    assert.equal(second.warnings?.length ?? 0, 0);
    assert.equal(fake.state.log.slice(mark).some((x) => x.path === `/v1/spaces/${prj}/changes` && x.query.includes("since=0")), false, "the cursor was kept");
  } finally {
    await fake.close();
  }
});

test("a background sync adopts the merge silently and `mental pro status` still says so", async () => {
  const fake = await startFakeProServer();
  try {
    const A = accountId("dana");
    const B = accountId("erin");
    fake.state.proAccounts.add(A);
    fake.state.proAccounts.add(B);
    const d = await conceptDevice(fake, {}, B);
    saveProCredentials(d.home, { server: fake.url, deviceId: d.deviceInfo.device_id, token: d.deviceInfo.token, accountId: B });
    await d.run(["journal", "--title", "one", "--resume", "next", "--json"]);
    await sync(d);
    fake.merge(B, A);
    const bg = await d.run(["sync", "--background", "--json"]);
    assert.equal(bg.status, 0, bg.stderr);
    assert.equal(loadProCredentials(d.home).accountId, A);
    const status = await d.run(["pro", "status", "--json"]);
    assert.match(JSON.parse(status.stdout).data.lastSync.accountMerged.to, new RegExp(A));
    const text = await d.run(["pro", "status"]);
    assert.match(text.stdout, /account merged: this device now acts as/);
    assert.equal(existsSync(join(d.home, ".mental", "pro.json")) && readFileSync(join(d.home, ".mental", "pro.json"), "utf8").includes(B), false, "the old account id is gone from pro.json");
  } finally {
    await fake.close();
  }
});
