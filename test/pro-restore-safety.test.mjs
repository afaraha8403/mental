import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectSliceDir } from "../bin/lib/bindings.mjs";
import { initRepo, tempDir, tempHome } from "./helpers.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { conceptDevice, conceptText, pushedChanges, serverRecords } from "./pro-concept-helpers.mjs";
import { NO_BG, envelope, loginHome, mentalAsync } from "./pro-helpers.mjs";

/** A fresh machine on the same account that restores `backup` (the "wiped laptop" of Appendix F4). */
async function restoredMachine(fake, from, sliceId, { accountId, restoreFirst = true } = {}) {
  const home = tempHome("mental-restore-new-");
  const repo = initRepo(home, {});
  loginHome(home, fake, accountId);
  const env = { MENTAL_PRO_SERVER: fake.url, ...NO_BG };
  const m = {
    home,
    root: repo.root,
    bundle: projectSliceDir(home, sliceId),
    run: (args) => mentalAsync(home, repo.root, args, env),
    async sync(flags = []) {
      const r = await m.run(["sync", "--json", ...flags]);
      return { ...envelope(r), status: r.status };
    },
    read: (rel) => (existsSync(join(m.bundle, rel)) ? readFileSync(join(m.bundle, rel), "utf8") : null),
  };
  if (restoreFirst) {
    const r = await m.run(["restore", "--from", from, "--json"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  return m;
}

/** Device A backs up, device B deletes `decisions/…use-sqlite` and syncs. */
async function deletedAfterBackup(fake) {
  const a = await conceptDevice(fake);
  const b = await conceptDevice(fake);
  const path = await a.decide("Use sqlite");
  const first = await a.sync();
  const prj = first.data.project.serverProjectId;
  await b.sync();
  const backup = tempDir("mental-restore-bk-");
  const bk = await a.run(["backup", "--out", backup, "--json"]);
  assert.equal(bk.status, 0, bk.stderr);
  b.rm(path);
  const del = await b.sync();
  assert.equal(del.data.records.deletedRemote, 1);
  return { a, b, path, prj, backup };
}

test("a restore from an older backup never resurrects a record another device deleted", async () => {
  const fake = await startFakeProServer();
  try {
    const { b, path, prj, backup, a } = await deletedAfterBackup(fake);
    const n = await restoredMachine(fake, backup, a.id);
    assert.ok(n.read(path), "restore put the old file back");
    const s = await n.sync();
    assert.equal(s.ok, true, JSON.stringify(s));
    const rec = serverRecords(fake, prj).find((r) => r.key === path);
    assert.equal(rec.deleted, true, "the server tombstone must survive");
    assert.equal(s.data.records.pushed, 0);
    assert.deepEqual(s.data.heldRecords, [{ path, kinds: ["restored_deleted"] }]);
    const bs = await b.sync();
    assert.equal(bs.data.pulled, 0);
    assert.equal(b.read(path), null, "the deleting device never gets the record back");
  } finally {
    await fake.close();
  }
});

const heldPaths = (s) => s.data.heldRecords.filter((h) => h.kinds.includes("restored_deleted")).map((h) => h.path);
const bin = (n, rel) => existsSync(join(n.bundle, ...rel.split("/")));

test("the held file is listed by sync, by pro status, and on every later sync until it is settled", async () => {
  const fake = await startFakeProServer();
  try {
    const { path, backup, a } = await deletedAfterBackup(fake);
    const n = await restoredMachine(fake, backup, a.id);
    const first = await n.sync();
    assert.equal(first.data.reconcile, true);
    assert.deepEqual(heldPaths(first), [path]);
    const second = await n.sync();
    assert.deepEqual(heldPaths(second), [path], "still held, still not pushed");
    assert.equal(second.data.records.pushed, 0);
    assert.equal(second.data.reconcile, true, "reconcile mode lasts while a held item is unresolved");
    const text = (await n.run(["sync"])).stdout;
    assert.match(text, /restored_deleted/);
    assert.match(text, /--accept-deletes/);
    const status = envelope(await n.run(["pro", "status", "--json"]));
    assert.deepEqual(status.data.heldRecords, [{ path, kinds: ["restored_deleted"] }]);
    assert.match((await n.run(["pro", "status"])).stdout, /restored_deleted/);
    assert.ok(n.read(path), "the file itself is untouched while held");
  } finally {
    await fake.close();
  }
});

test("mental sync --accept-deletes moves held files to conflicts/deleted/ and ends reconcile mode", async () => {
  const fake = await startFakeProServer();
  try {
    const { path, prj, backup, a } = await deletedAfterBackup(fake);
    const n = await restoredMachine(fake, backup, a.id);
    await n.sync();
    const s = await n.sync(["--accept-deletes"]);
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.deepEqual(heldPaths(s), []);
    assert.equal(n.read(path), null);
    assert.ok(bin(n, `conflicts/deleted/${path}`), "the file is kept, not destroyed");
    assert.equal(serverRecords(fake, prj).find((r) => r.key === path).deleted, true);
    const next = await n.sync();
    assert.equal(next.data.reconcile, false, "reconcile mode ended");
    assert.deepEqual(heldPaths(next), []);
    assert.equal(next.data.records.pushed, 0);
  } finally {
    await fake.close();
  }
});

test("mental sync --keep-restored re-creates held records with base '-' and other devices receive them", async () => {
  const fake = await startFakeProServer();
  try {
    const { b, path, prj, backup, a } = await deletedAfterBackup(fake);
    const n = await restoredMachine(fake, backup, a.id);
    await n.sync();
    const s = await n.sync(["--keep-restored"]);
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.deepEqual(heldPaths(s), []);
    assert.equal(s.data.records.pushed, 1);
    const sent = pushedChanges(fake).filter((c) => c.key === path && !c.deleted).at(-1);
    assert.equal(sent.base, "-");
    assert.equal(serverRecords(fake, prj).find((r) => r.key === path).deleted, false);
    assert.ok(n.read(path));
    assert.equal((await b.sync()).data.pulled, 1);
    assert.ok(b.read(path));
    assert.equal((await n.sync()).data.reconcile, false);
  } finally {
    await fake.close();
  }
});

test("--accept-deletes and --keep-restored together is a usage error; a background run never settles", async () => {
  const fake = await startFakeProServer();
  try {
    const { path, backup, a } = await deletedAfterBackup(fake);
    const n = await restoredMachine(fake, backup, a.id);
    await n.sync();
    const both = await n.sync(["--accept-deletes", "--keep-restored"]);
    assert.notEqual(both.status, 0);
    const bg = await n.run(["sync", "--background", "--accept-deletes", "--json"]);
    assert.equal(bg.status, 0);
    assert.ok(n.read(path), "a background run leaves the held file alone");
    assert.deepEqual(heldPaths(await n.sync()), [path]);
  } finally {
    await fake.close();
  }
});

test("a backup taken after the delete restores nothing held", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    const path = await a.decide("Use sqlite");
    await a.decide("Keep this one");
    await a.sync();
    await b.sync();
    b.rm(path);
    await b.sync();
    await a.sync();
    assert.equal(a.read(path), null);
    const backup = tempDir("mental-restore-bk-");
    await a.run(["backup", "--out", backup, "--json"]);
    const n = await restoredMachine(fake, backup, a.id);
    const s = await n.sync();
    assert.equal(s.ok, true);
    assert.deepEqual(s.data.heldRecords, []);
    assert.equal(n.read(path), null);
    assert.equal(s.data.records.pushed, 0);
    assert.equal(s.data.records.deletedLocal, 0);
    assert.equal((await n.sync()).data.reconcile, false);
  } finally {
    await fake.close();
  }
});

test("E6: an old backup restored on a new machine never sends resurrected records to the device that keeps syncing", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, path, prj, backup } = await deletedAfterBackup(fake);
    await a.sync();
    assert.equal(a.read(path), null, "the old device applied the delete");
    const keeper = await a.decide("Still wanted");
    await a.sync();
    const n = await restoredMachine(fake, backup, a.id);
    const s = await n.sync();
    assert.deepEqual(heldPaths(s), [path]);
    assert.equal(a.read(path), null);
    const again = await a.sync();
    assert.equal(again.data.pulled, 0, "nothing from the restored machine reaches the old device");
    assert.equal(a.read(path), null);
    await b.sync();
    assert.equal(b.read(path), null, "the deleting device does not get it back either");
    assert.ok(b.read(keeper), "its only news is the live record");
    assert.equal(serverRecords(fake, prj).find((r) => r.key === path).deleted, true);
    assert.ok(n.read(keeper), "live records still reach the restored machine");
    await n.sync(["--keep-restored"]);
    assert.equal((await a.sync()).data.pulled, 1, "only an explicit --keep-restored sends the record back");
  } finally {
    await fake.close();
  }
});

test("a ledger lost without a restore is reconciled too: stale files facing a tombstone are held", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    const path = await a.decide("Use sqlite");
    const first = await a.sync();
    await b.sync();
    b.rm(path);
    await b.sync();
    a.dropCache();
    const s = await a.sync();
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.deepEqual(heldPaths(s), [path]);
    assert.equal(serverRecords(fake, first.data.project.serverProjectId).find((r) => r.key === path).deleted, true);
    assert.equal((await b.sync()).data.pulled, 0);
  } finally {
    await fake.close();
  }
});

test("a restore with no deletes holds nothing, and reconcile mode ends after one clean sync", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const path = await a.decide("Use sqlite");
    await a.sync();
    const backup = tempDir("mental-restore-bk-");
    await a.run(["backup", "--out", backup, "--json"]);
    const n = await restoredMachine(fake, backup, a.id);
    const s = await n.sync();
    assert.equal(s.data.reconcile, true);
    assert.deepEqual(s.data.heldRecords, []);
    assert.equal(s.data.records.pushed, 0, "the identical live record is adopted, not pushed again");
    assert.ok(n.read(path));
    const next = await n.sync();
    assert.equal(next.data.reconcile, false);
  } finally {
    await fake.close();
  }
});

test("a live record that replaces the tombstone clears the hold", async () => {
  const fake = await startFakeProServer();
  try {
    const { b, path, backup, a } = await deletedAfterBackup(fake);
    const n = await restoredMachine(fake, backup, a.id);
    assert.deepEqual(heldPaths(await n.sync()), [path]);
    const again = await b.decide("Use sqlite", "A different reason.");
    assert.equal(again, path);
    await b.sync();
    const s = await n.sync();
    assert.deepEqual(heldPaths(s), []);
    assert.match(n.read(path), /A different reason\./);
  } finally {
    await fake.close();
  }
});

test("hop-only projects are unaffected by a restore: hops sync once, nothing is held", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const r = await a.run(["journal", "--title", "Did a thing", "--body", "Body", "--resume", "Next step — open loops: none", "--json"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const first = await a.sync();
    const prj = first.data.project.serverProjectId;
    const before = serverRecords(fake, prj).length;
    const backup = tempDir("mental-restore-bk-");
    await a.run(["backup", "--out", backup, "--json"]);
    const n = await restoredMachine(fake, backup, a.id);
    const s = await n.sync();
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.deepEqual(s.data.heldRecords, []);
    assert.deepEqual(s.data.held, []);
    assert.equal(serverRecords(fake, prj).length, before, "no hop is duplicated");
    assert.equal(s.data.pushed, 0);
  } finally {
    await fake.close();
  }
});

test("restore stamps restoredAt on restored bindings; an ambiguous restore keeps its action", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    await a.decide("Use sqlite");
    await a.sync();
    const backup = tempDir("mental-restore-bk-");
    await a.run(["backup", "--out", backup, "--json"]);
    const stamp = (home, id) => JSON.parse(readFileSync(join(home, ".mental", "bindings.json"), "utf8")).bindings.find((x) => x.id === id)?.restoredAt;
    assert.equal(stamp(a.home, a.id), undefined);
    const own = envelope(await a.run(["restore", "--from", backup, "--json"]));
    assert.equal(own.data.slices[0].action, "merged");
    assert.ok(Date.parse(stamp(a.home, a.id)) > 0);
    // Another binding on this home already uses the same origin: the old ambiguous path is unchanged.
    const other = await conceptDevice(fake);
    const amb = envelope(await other.run(["restore", "--from", backup, "--json"]));
    assert.equal(amb.data.slices[0].action, "skipped-ambiguous");
    assert.ok(Date.parse(stamp(other.home, a.id)) > 0);
    const dry = await conceptDevice(fake);
    await dry.run(["restore", "--from", backup, "--dry-run", "--json"]);
    assert.equal(stamp(dry.home, a.id), undefined, "a dry run stamps nothing");
    // The merged home still syncs cleanly: its ledger knows the file.
    const s = await a.sync();
    assert.equal(s.data.reconcile, true);
    assert.equal(s.data.records.pushed, 0);
    assert.equal((await a.sync()).data.reconcile, false);
  } finally {
    await fake.close();
  }
});

/** Device A backs up, device B deletes the record, and A pulls the tombstone (ledger row "-"). */
async function tombstonePulledOnSameHome(fake) {
  const a = await conceptDevice(fake);
  const b = await conceptDevice(fake);
  const path = await a.decide("Use sqlite");
  const first = await a.sync();
  const prj = first.data.project.serverProjectId;
  await b.sync();
  const backup = tempDir("mental-restore-same-");
  const bk = await a.run(["backup", "--out", backup, "--json"]);
  assert.equal(bk.status, 0, bk.stderr);
  b.rm(path);
  await b.sync();
  await a.sync();
  assert.equal(a.read(path), null, "a pulled the tombstone");
  return { a, b, path, prj, backup };
}

test("a restore on the SAME home after the tombstone was pulled never resurrects the record", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, path, prj, backup } = await tombstonePulledOnSameHome(fake);
    const r = await a.run(["restore", "--from", backup, "--json"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(a.read(path), "restore put the old file back");
    const s = await a.sync();
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.equal(s.data.records.pushed, 0);
    assert.deepEqual(heldPaths(s), [path]);
    assert.equal(serverRecords(fake, prj).find((x) => x.key === path).deleted, true);
    await b.sync();
    assert.equal(b.read(path), null, "the deleting device never gets the record back");
    const again = await a.sync();
    assert.deepEqual(heldPaths(again), [path], "still held on the next sync");
  } finally {
    await fake.close();
  }
});

test("a second restore after --accept-deletes is held again; --keep-restored re-creates it", async () => {
  const fake = await startFakeProServer();
  try {
    const { a, b, path, prj, backup } = await tombstonePulledOnSameHome(fake);
    await a.run(["restore", "--from", backup, "--json"]);
    await a.sync();
    const acc = await a.sync(["--accept-deletes"]);
    assert.deepEqual(heldPaths(acc), []);
    assert.equal(a.read(path), null);
    await a.run(["restore", "--from", backup, "--json"]);
    assert.ok(a.read(path));
    const s = await a.sync();
    assert.equal(s.data.records.pushed, 0);
    assert.deepEqual(heldPaths(s), [path]);
    assert.equal(serverRecords(fake, prj).find((x) => x.key === path).deleted, true);
    const kept = await a.sync(["--keep-restored"]);
    assert.deepEqual(heldPaths(kept), []);
    assert.equal(serverRecords(fake, prj).find((x) => x.key === path).deleted, false);
    await b.sync();
    assert.ok(b.read(path));
  } finally {
    await fake.close();
  }
});

test("a file the user re-creates after a delete, with no restore, still syncs as a recreate", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    const path = await a.decide("Use sqlite");
    const first = await a.sync();
    const prj = first.data.project.serverProjectId;
    await b.sync();
    b.rm(path);
    await b.sync();
    await a.sync();
    assert.equal(a.read(path), null);
    a.put(path, b.read(path) ?? conceptText({ type: "Decision", title: "Use sqlite again" }));
    const s = await a.sync();
    assert.equal(s.data.records.pushed, 1);
    assert.deepEqual(heldPaths(s), []);
    assert.equal(serverRecords(fake, prj).find((x) => x.key === path).deleted, false);
  } finally {
    await fake.close();
  }
});
