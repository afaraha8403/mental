import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hasEntry } from "../bin/lib/pro-concepts.mjs";
import { openLedger } from "../bin/lib/pro-ledger.mjs";
import { buildPresence } from "../bin/lib/team-presence.mjs";
import { cacheMentalDir } from "../bin/lib/watermark.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { conceptDevice, conceptText, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { loginHome, writeHopFile } from "./pro-helpers.mjs";
import { accountId, enrollAll, startTeam } from "./pro-team-helpers.mjs";

const withServer = (fn) => async () => {
  const fake = await startFakeProServer();
  try {
    await fn(fake);
  } finally {
    await fake.close();
  }
};
const withTeam = (names, fn) => async () => {
  const team = await startTeam(names);
  try {
    await enrollAll(team, names.map((n) => team.devices[n]));
    await fn(team, team.devices);
  } finally {
    await team.close();
  }
};
const projectId = (fake) => [...fake.state.projects.keys()][0];
const envOf = (dev) => ({ XDG_CACHE_HOME: join(dev.home, ".cache") });
const deletedKeys = (fake) => serverRecords(fake, projectId(fake)).filter((r) => r.deleted).map((r) => r.key).sort();
const changeRequests = (fake) => fake.requests("GET", "/v1/spaces/").filter((r) => r.path.endsWith("/changes"));
/** Calls `fn` when the nth request whose path matches `re` arrives, before the server answers it. */
function onRequest(fake, re, n, fn) {
  const push = fake.state.log.push.bind(fake.state.log);
  let seen = 0;
  fake.state.log.push = (r) => {
    if (re.test(r.path) && (seen += 1) === n) fn(r);
    return push(r);
  };
  return () => {
    fake.state.log.push = push;
  };
}

for (const flags of [[], ["--background"]]) {
  for (const count of [1, 2]) {
    test(`a lost project folder comes back from the server (${count} note(s), ${flags[0] ?? "foreground"})`, withServer(async (fake) => {
      const a = conceptDevice(fake);
      const b = conceptDevice(fake);
      const names = ["a", "b"].slice(0, count);
      for (const n of names) a.put(`notes/${n}.md`, conceptText({ title: n }));
      await a.sync();
      await b.sync();
      b.put("notes/new.md", conceptText({ title: "new" }));
      await b.sync();
      renameSync(a.bundle, `${a.bundle}.away`);
      await a.sync(flags);
      await a.sync(flags);
      assert.deepEqual(deletedKeys(fake), [], "nothing is deleted on the server");
      for (const n of [...names, "new"]) assert.ok(a.read(`notes/${n}.md`), `${n} is back`);
    }));
  }
}

test("a project folder that is replaced during a sync sends no deletes", withServer(async (fake) => {
  const a = conceptDevice(fake);
  a.put("notes/a.md", conceptText({ title: "a" }));
  await a.sync();
  const undo = onRequest(fake, /\/changes$/, 1, () => {
    renameSync(a.bundle, `${a.bundle}.away`);
    mkdirSync(join(a.bundle, "notes"), { recursive: true });
  });
  await a.sync();
  undo();
  await a.sync();
  assert.deepEqual(deletedKeys(fake), []);
  assert.ok(a.read("notes/a.md"));
}));

test("deleting the only note is still sent as a delete", withServer(async (fake) => {
  const a = conceptDevice(fake);
  a.put("notes/a.md", conceptText({ title: "a" }));
  await a.sync();
  a.rm("notes/a.md");
  await a.sync();
  assert.deepEqual(deletedKeys(fake), ["notes/a.md"]);
}));

test("presence says nothing about a journal day that is marked private", withTeam(["ali"], async (_team, { ali }) => {
  const day = new Date();
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  const time = `${String(day.getHours()).padStart(2, "0")}:${String(day.getMinutes()).padStart(2, "0")}`;
  const file = join(ali.bundle, "journal", `${date}.md`);
  const write = (visibility) => {
    mkdirSync(join(ali.bundle, "journal"), { recursive: true });
    writeFileSync(file, `---\ntype: Journal\ntitle: ${date}\n${visibility}---\n# ${date}\n\n## ${time} — Secret outcome\n\nResume: secret resume\n`);
  };
  const build = () => buildPresence({ home: ali.home, env: { ...process.env, ...envOf(ali) }, localId: ali.id, root: ali.bundle, gitRoot: ali.root, teamLinkedAt: ali.binding().teamLinkedAt }).wire;
  write("");
  assert.match(build(), /secret resume/, "an ordinary day is shared");
  write("visibility: private\n");
  assert.doesNotMatch(build(), /secret/i, "neither the hop nor the branch intent taken from it");
}));

test("a long re-read below the purge mark ends, and still knows why it started", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  for (const n of ["a", "b", "c", "d"]) a.put(`notes/${n}.md`, conceptText({ title: n }));
  await a.sync();
  await b.sync();
  a.rm("notes/a.md");
  await a.sync();
  const space = fake.state.spaces.get(projectId(fake));
  for (const [k, r] of space.records) if (r.deleted) space.records.delete(k);
  space.purgedSeq = space.lastSeq;
  fake.state.changesByteBudget = 1;
  fake.state.log.length = 0;
  const r = await b.sync();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(changeRequests(fake).length < 10, `${changeRequests(fake).length} requests`);
  assert.equal(r.data.partial, null);
  assert.equal(b.read("notes/a.md"), null);
  assert.deepEqual(serverRecords(fake, projectId(fake)).filter((x) => !x.deleted).map((x) => x.key), ["notes/b.md", "notes/c.md", "notes/d.md"]);
}));

test("signing in as someone else in the same team project shares nothing that was written before", withTeam(["ali", "paul"], async ({ fake, pid }, { ali }) => {
  ali.put("notes/old.md", conceptText({ title: "Old" }));
  await ali.sync();
  assert.equal(visibilityByKey(fake, pid)["notes/old.md"], "private");
  loginHome(ali.home, fake, accountId("paul"));
  const now = new Date(Date.now() - 1000).toISOString();
  ali.put("notes/old.md", conceptText({ title: "Old", body: "Edited later." }).replace(/timestamp: .*/, `timestamp: ${now}`));
  const r = await ali.sync();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(serverRecords(fake, pid).filter((x) => x.key === "notes/old.md").map((x) => x.visibility), ["private", "private"]);
  ali.put("notes/fresh.md", conceptText({ title: "Fresh" }).replace(/timestamp: .*/, `timestamp: ${new Date(Date.now() + 60_000).toISOString()}`));
  await ali.sync();
  assert.equal(visibilityByKey(fake, pid)["notes/fresh.md"], "team", "work after the switch is shared as usual");
}));

test("a run that lost its lock writes nothing over the run that took over", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  await a.sync();
  for (let i = 0; i < 4; i += 1) b.put(`notes/n${i}.md`, conceptText({ title: `n${i}` }));
  await b.sync();
  fake.state.changesByteBudget = 1;
  const pid = projectId(fake);
  const lock = join(cacheMentalDir(a.home, envOf(a)), `${a.id}.pro-sync.lock`);
  const undo = onRequest(fake, /\/changes$/, 3, () => {
    writeFileSync(lock, "1 successor\n");
    const other = openLedger(a.home, a.id, pid, envOf(a));
    other.setLastSeq(500);
    other.close();
  });
  const r = await a.sync();
  undo();
  assert.equal(r.error?.code, "sync_busy", JSON.stringify(r));
  const after = openLedger(a.home, a.id, pid, envOf(a));
  assert.equal(after.lastSeq(), 500);
  after.close();
  rmSync(lock, { force: true });
}));

test("a record the disk refused is forgotten when the server no longer has it", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/keep.md", conceptText({ title: "keep" }));
  await a.sync();
  await b.sync();
  b.put("notes/deep.txt", "x");
  writeFileSync(b.abs("notes/deep"), "a file where a folder must go");
  a.put("notes/deep/x.md", conceptText({ title: "x" }));
  await a.sync();
  await b.sync();
  a.rm("notes/deep/x.md");
  await a.sync();
  const space = fake.state.spaces.get(projectId(fake));
  for (const [k, r] of space.records) if (r.deleted) space.records.delete(k);
  space.purgedSeq = space.lastSeq;
  rmSync(b.abs("notes/deep"));
  await b.sync();
  assert.equal(b.read("notes/deep/x.md"), null);
}));

test("many renames that only change case go through the mass-delete guard", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  for (let i = 0; i < 6; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `n${i}` }));
  await a.sync();
  await b.sync();
  for (let i = 0; i < 6; i += 1) {
    // Renamed, not written and removed: on a disk that ignores case both names are one file.
    renameSync(a.abs(`notes/n${i}.md`), a.abs(`notes/N${i}.md`));
    a.put(`notes/N${i}.md`, conceptText({ title: `n${i}`, body: "Renamed." }));
  }
  await a.sync(["--confirm-deletes"]);
  const held = await b.sync();
  assert.equal(held.data.pullDeletesHeld, 6, JSON.stringify(held.data));
  assert.equal(held.data.rejected, 0, "a rename that waits is not an error");
  for (let i = 0; i < 6; i += 1) assert.ok(b.read(`notes/n${i}.md`));
  await b.sync(["--confirm-deletes"]);
  for (let i = 0; i < 6; i += 1) {
    assert.equal(hasEntry(b.bundle, `notes/n${i}.md`), false);
    assert.equal(hasEntry(b.bundle, `notes/N${i}.md`), true);
    assert.match(b.read(`notes/N${i}.md`), /Renamed/);
  }
}));

test("a folder whose name only changes case is renamed on the other device, and it ends there", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/Sub/doc.md", conceptText({ title: "doc" }));
  await a.sync();
  await b.sync();
  renameSync(a.abs("notes/Sub"), a.abs("notes/sub"));
  await a.sync();
  const got = await b.sync();
  assert.equal(got.data.rejected, 0, JSON.stringify(got.data));
  for (const d of [a, b]) assert.deepEqual([hasEntry(d.bundle, "notes/sub/doc.md"), hasEntry(d.bundle, "notes/Sub/doc.md")], [true, false]);
  const seq = fake.state.spaces.get(projectId(fake)).lastSeq;
  await a.sync();
  await b.sync();
  assert.equal(fake.state.spaces.get(projectId(fake)).lastSeq, seq);
}));

test("a teammate's withdrawn note that could not be removed is removed by a later sync", { skip: process.getuid?.() === 0 || process.platform === "win32" }, withTeam(["ali", "paul"], async (_team, { ali, paul }) => {
  const fresh = (extra) => conceptText({ title: "Plan", extra }).replace(/timestamp: .*/, `timestamp: ${new Date().toISOString()}`);
  paul.put("notes/plan.md", fresh("visibility: team\n"));
  await paul.sync();
  await ali.sync();
  const copy = join(ali.overlay(paul), "notes", "plan.md");
  assert.ok(existsSync(copy));
  paul.put("notes/plan.md", fresh("visibility: private\n"));
  await paul.sync();
  chmodSync(join(ali.overlay(paul), "notes"), 0o555);
  try {
    await ali.sync();
    assert.ok(existsSync(copy), "the folder refused");
  } finally {
    chmodSync(join(ali.overlay(paul), "notes"), 0o755);
  }
  await ali.sync();
  assert.equal(existsSync(copy), false);
}));

test("a ledger from before accounts were remembered is read again, not trusted", withTeam(["ali", "paul"], async ({ fake, pid }, { ali }) => {
  ali.put("notes/old.md", conceptText({ title: "Old" }));
  await ali.sync();
  const ledger = openLedger(ali.home, ali.id, pid, envOf(ali));
  ledger.setInfo("account", null);
  ledger.close();
  loginHome(ali.home, fake, accountId("paul"));
  ali.put("notes/old.md", conceptText({ title: "Old", body: "Edited." }).replace(/timestamp: .*/, `timestamp: ${new Date(Date.now() - 1000).toISOString()}`));
  await ali.sync();
  assert.deepEqual(serverRecords(fake, pid).filter((x) => x.key === "notes/old.md").map((x) => x.visibility), ["private", "private"]);
}));

test("the last hop of a session is in the journal after a lost folder too", withServer(async (fake) => {
  const a = conceptDevice(fake);
  writeHopFile(a.bundle, "2026-02-01", [{ time: "09:00", title: "First" }]);
  await a.sync();
  renameSync(a.bundle, `${a.bundle}.away`);
  await a.sync();
  assert.match(readFileSync(a.abs("journal/2026-02-01.md"), "utf8"), /First/);
}));

test("background syncs of a project without a folder do not read the server again each time", withTeam(["ali"], async ({ fake }, { ali }) => {
  rmSync(ali.bundle, { recursive: true, force: true });
  await ali.sync(["--background"]);
  fake.state.log.length = 0;
  await ali.sync(["--background"]);
  assert.deepEqual(changeRequests(fake).map((r) => /since=0/.test(r.query)), [false]);
}));
