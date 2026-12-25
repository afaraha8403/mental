import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ProError } from "../bin/lib/pro-client.mjs";
import { acquireSyncLock, syncProblem, writeSyncState } from "../bin/lib/pro-run.mjs";
import { syncHops } from "../bin/lib/pro-sync.mjs";
import { buildPresence } from "../bin/lib/team-presence.mjs";
import { cacheMentalDir } from "../bin/lib/watermark.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { conceptDevice, conceptText, pushedChanges, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { envelope, loginHome, waitFor, writeHopFile } from "./pro-helpers.mjs";
import { accountId, enroll, startTeam } from "./pro-team-helpers.mjs";

const withServer = (fn) => async () => {
  const fake = await startFakeProServer();
  try {
    await fn(fake);
  } finally {
    await fake.close();
  }
};
const withTeam = (fn) => async () => {
  const team = await startTeam(["ali"]);
  try {
    await enroll(team, team.devices.ali);
    await fn(team, team.devices.ali);
  } finally {
    await team.close();
  }
};
const projectId = (fake) => [...fake.state.projects.keys()][0];
const live = (fake) => serverRecords(fake, projectId(fake)).filter((r) => !r.deleted).map((r) => r.key).sort();
const envOf = (dev) => ({ XDG_CACHE_HOME: join(dev.home, ".cache") });
const cacheFile = (dev, suffix) => join(cacheMentalDir(dev.home, envOf(dev)), `${dev.id}.pro-sync.${suffix}`);
const changeRequests = (fake) => fake.requests("GET", "/v1/spaces/").filter((r) => r.path.endsWith("/changes"));

test("a damaged sync cache is set aside and rebuilt; nothing is deleted anywhere", withServer(async (fake) => {
  const a = conceptDevice(fake);
  for (const n of ["a", "b", "c"]) a.put(`notes/${n}.md`, conceptText({ title: n }));
  await a.sync();
  const before = a.tree();
  writeFileSync(a.cache(), "this is not a database ".repeat(400));
  const r = await a.sync();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(live(fake), ["notes/a.md", "notes/b.md", "notes/c.md"]);
  assert.deepEqual(a.tree(), before);
  assert.deepEqual(a.conflicts(), []);
  assert.ok(existsSync(`${a.cache()}.damaged`));
}));

test("signing in as someone else on the same computer starts from that account's own records", withServer(async (fake) => {
  for (const who of ["ali", "paul"]) fake.state.proAccounts.add(accountId(who));
  const a = conceptDevice(fake, {}, accountId("ali"));
  a.put("notes/a.md", conceptText({ title: "a" }));
  a.put("notes/gone.md", conceptText({ title: "gone" }));
  assert.equal((await a.sync()).ok, true);
  const pid = projectId(fake);
  // The project moves with the person: what the old account wrote is a stranger's record now.
  fake.state.projects.get(pid).ownerId = accountId("paul");
  loginHome(a.home, fake, accountId("paul"));
  a.rm("notes/gone.md");
  const r = await a.sync();
  assert.equal(r.ok, true, JSON.stringify(r));
  const paul = serverRecords(fake, pid).filter((x) => x.author_id === accountId("paul"));
  assert.deepEqual(paul.map((x) => [x.key, x.deleted]), [["notes/a.md", false]], "no delete is sent for a record this account never had");
  assert.match(a.read("notes/a.md"), /title: a/);
}));

test("a device away for longer than the server keeps deletes removes what was deleted meanwhile", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  for (const n of ["keep", "drop", "edited"]) a.put(`notes/${n}.md`, conceptText({ title: n }));
  await a.sync();
  await b.sync();
  a.rm("notes/drop.md");
  a.rm("notes/edited.md");
  await a.sync();
  const space = fake.state.spaces.get(projectId(fake));
  for (const [k, r] of space.records) if (r.deleted) space.records.delete(k);
  space.purgedSeq = space.lastSeq;
  a.put("notes/new.md", conceptText({ title: "new" }));
  await a.sync();
  b.put("notes/edited.md", conceptText({ title: "edited", body: "Work of the long trip." }));
  const r = await b.sync();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(b.read("notes/drop.md"), null, "deleted here too");
  assert.deepEqual(b.deleted(), ["conflicts/deleted/notes/drop.md"], "and still recoverable");
  assert.match(b.read("notes/edited.md"), /long trip/);
  assert.deepEqual(live(fake), ["notes/edited.md", "notes/keep.md", "notes/new.md"]);
  fake.state.log.length = 0;
  await b.sync();
  assert.equal(changeRequests(fake).length, 1, "the long read happens once");
}));

test("a server that lost its records gets them back from the device", withServer(async (fake) => {
  const a = conceptDevice(fake);
  for (const n of ["a", "b"]) a.put(`notes/${n}.md`, conceptText({ title: n }));
  writeHopFile(a.bundle, "2026-02-01", [{ time: "09:00", title: "First" }]);
  await a.sync();
  const before = a.tree();
  fake.state.spaces.delete(projectId(fake));
  const r = await a.sync();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(live(fake).length, 3);
  assert.deepEqual(a.tree(), before);
}));

test("a rename that only changes case reaches the other device as one file", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/Plan.md", conceptText({ title: "Plan" }));
  a.put("notes/other.md", conceptText({ title: "Other" }));
  await a.sync();
  await b.sync();
  renameSync(a.abs("notes/Plan.md"), a.abs("notes/plan.md"));
  await a.sync();
  const r = await b.sync();
  assert.equal(r.data.rejected, 0, JSON.stringify(r.data.rejectedRecords));
  assert.deepEqual(readdirSync(b.abs("notes")).sort(), ["other.md", "plan.md"]);
  await b.sync();
  assert.deepEqual(live(fake), ["notes/other.md", "notes/plan.md"]);
}));

test("editing a record from before the team link keeps it private and says so; asking for the team shares it", withTeam(async (team, ali) => {
  ali.put("notes/old.md", conceptText({ title: "Old" }));
  await ali.sync();
  assert.equal(visibilityByKey(team.fake, team.pid)["notes/old.md"], "private");
  const today = new Date().toISOString();
  ali.put("notes/old.md", conceptText({ title: "Old", body: "Edited." }).replace(/timestamp: .*/, `timestamp: ${today}`));
  const r = await ali.sync();
  assert.equal(visibilityByKey(team.fake, team.pid)["notes/old.md"], "private");
  assert.equal(r.data.keptPrivate, 1);
  ali.put("notes/old.md", conceptText({ title: "Old", body: "Shared.", extra: "visibility: team\n" }));
  await ali.sync();
  assert.equal(visibilityByKey(team.fake, team.pid)["notes/old.md"], "team");
}));

test("a day marked private in its journal file is not shared, also when it is marked later", withTeam(async (team, ali) => {
  const { date, time } = (() => {
    const d = new Date();
    const two = (n) => String(n).padStart(2, "0");
    return { date: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, time: `${two(d.getHours())}:${two(d.getMinutes())}` };
  })();
  writeHopFile(ali.bundle, date, [{ time, title: "Client call" }]);
  await ali.sync();
  const hop = () => serverRecords(team.fake, team.pid).find((r) => r.kind === "hop" && r.body?.includes("Client call"));
  assert.equal(hop().visibility, "team");
  const file = join(ali.bundle, "journal", `${date}.md`);
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.startsWith("---\n") ? text.replace("---\n", "---\nvisibility: private\n") : `---\nvisibility: private\n---\n${text}`);
  await ali.sync();
  assert.equal(hop().visibility, "private");
}));

test("two syncs started together finish one after the other and send each record once", withServer(async (fake) => {
  const a = conceptDevice(fake);
  await a.sync();
  for (let i = 0; i < 20; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `n${i}` }));
  const both = await Promise.all([a.sync(), a.sync()]);
  assert.deepEqual(both.map((r) => r.ok), [true, true], JSON.stringify(both.map((r) => r.error)));
  assert.equal(pushedChanges(fake).filter((c) => c.kind === "note").length, 20);
}));

test("a run that lost its lock stops instead of writing over the run that took it", withServer(async (fake) => {
  const a = conceptDevice(fake);
  await a.sync();
  const lock = await acquireSyncLock(a.home, a.id, envOf(a), { waitMs: 0 });
  assert.equal(await acquireSyncLock(a.home, a.id, envOf(a), { waitMs: 150 }), null);
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(cacheFile(a, "lock"), old, old);
  const next = await acquireSyncLock(a.home, a.id, envOf(a), { waitMs: 0 });
  assert.throws(() => lock.check(), (e) => e instanceof ProError && e.code === "sync_busy");
  lock.release();
  next.check();
  next.release();
}));

test("a write just after a heartbeat is sent when the gap ends, and a clock that jumped back blocks nothing", withServer(async (fake) => {
  const a = conceptDevice(fake);
  await a.sync();
  fake.state.log.length = 0;
  const env = { MENTAL_PRO_BACKGROUND: "1" };
  const stamp = (msAgo) => {
    const at = new Date(Date.now() - msAgo);
    writeFileSync(cacheFile(a, "stamp"), "x\n");
    utimesSync(cacheFile(a, "stamp"), at, at);
  };
  stamp(14_000);
  assert.equal((await a.run(["heartbeat", "--json"], env)).status, 0);
  assert.equal(changeRequests(fake).length, 0);
  await a.run(["journal", "--title", "Last words", "--resume", "next", "--json"], env);
  await waitFor(() => pushedChanges(fake).some((c) => c.body?.includes("Last words")), { what: "the delayed sync" });
  await waitFor(() => !existsSync(cacheFile(a, "lock")), { what: "the lock" });
  fake.state.log.length = 0;
  stamp(-3600_000);
  await a.run(["heartbeat", "--json"], env);
  await waitFor(() => changeRequests(fake).length === 1, { what: "the sync after the clock moved" });
}));

test("a push that is too slow in one piece arrives in smaller ones", withServer(async (fake) => {
  const a = conceptDevice(fake);
  for (let i = 0; i < 12; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `n${i}`, body: "x".repeat(60_000) }));
  const stored = new Map();
  let seq = 0;
  const client = {
    me: async () => ({ account: { id: "acc_1" }, device: { id: "dev_1" } }),
    changes: async () => ({ ok: true, changes: [], last_seq: seq, more: false }),
    push: async (_p, changes) => {
      if (Buffer.byteLength(JSON.stringify(changes)) > 200_000) throw Object.assign(new ProError("network", "slow"), { timedOut: true });
      return { ok: true, last_seq: seq + changes.length, results: changes.map((c) => (stored.set(c.key, c), { key: c.key, status: "ok", seq: (seq += 1) })) };
    },
  };
  const r = await syncHops({ home: a.home, env: envOf(a), localId: a.id, root: a.bundle, gitRoot: a.root, serverProjectId: `prj_${"1".repeat(20)}`, client, concepts: {} });
  assert.equal(r.records.pushed, 12);
  assert.equal(stored.size, 12);
}));

test("heartbeat and doctor name a sync that only a person can fix, and stay quiet otherwise", withServer(async (fake) => {
  const a = conceptDevice(fake);
  await a.sync();
  assert.equal("sync" in envelope(await a.run(["heartbeat", "--json"])).data, false);
  fake.state.forceStatus = 401;
  await a.sync();
  const beat = envelope(await a.run(["heartbeat", "--json"])).data;
  assert.equal(beat.sync.code, "unauthorized");
  assert.ok(beat.sync.since, "when it last worked");
  assert.match((await a.run(["heartbeat"])).stdout, /Sync\s+.*\(unauthorized\)/);
  const doctor = envelope(await a.run(["doctor", "--offline", "--json"])).data;
  assert.equal(doctor.checks.find((c) => c.id === "sync").level, "warn");
}));

test("server text in a sync problem is one short plain line", withServer(async (fake) => {
  const a = conceptDevice(fake);
  writeSyncState(a.home, a.id, envOf(a), /** @type {any} */ ({ at: "x", ok: false, error: { code: "forbidden", message: `one\ntwo\u001b[31m\u202e ${"z".repeat(500)}` } }));
  const p = syncProblem(a.home, a.id, envOf(a));
  assert.match(p.message, /^one two \[31m z+$/);
  assert.equal(p.message.length <= 200, true);
}));

test("presence reads the branch, the distance to its upstream and the branch's files", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", a.root, ...args], { stdio: "pipe" });
  const commit = (name) => {
    writeFileSync(join(a.root, name), name);
    git("add", name);
    git("commit", "-m", name);
  };
  commit("base.txt");
  git("branch", "-M", "main");
  git("checkout", "-q", "-b", "feature");
  commit("upstream.txt");
  git("branch", "shared");
  git("reset", "-q", "--hard", "main");
  commit("one.txt");
  commit("two.txt");
  git("branch", "--set-upstream-to=shared");
  writeFileSync(join(a.root, "open.txt"), "x");
  const { body } = buildPresence({ home: a.home, env: { ...process.env, ...envOf(a) }, localId: a.id, root: a.bundle, gitRoot: a.root });
  assert.deepEqual([body.branch, body.ahead, body.behind], ["feature", 2, 1]);
  assert.deepEqual([...body.paths].sort(), ["one.txt", "open.txt", "two.txt"]);
}));
