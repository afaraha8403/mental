import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { conceptDevice, conceptText, serverRecords } from "./pro-concept-helpers.mjs";
import { writeHopFile } from "./pro-helpers.mjs";

const COUNTER = fileURLToPath(new URL("./io-counter.mjs", import.meta.url));

/** Runs a test body against a fresh fake server and always closes it. */
const withServer = (fn) => async () => {
  const fake = await startFakeProServer();
  try {
    await fn(fake);
  } finally {
    await fake.close();
  }
};

/** One background sync, ten seconds on so every file has settled, with its disk counts. */
async function backgroundIo(dev, n) {
  const out = join(dev.home, `io-${n}.json`);
  const r = await dev.run(["sync", "--background", "--json"], {
    NODE_OPTIONS: `--import ${COUNTER}`,
    MENTAL_TEST_IO_OUT: out,
    MENTAL_TEST_NOW: String(Date.now() + 10_000 * n),
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(readFileSync(out, "utf8"));
}

const seed = (dev, n) => {
  for (let i = 0; i < n; i += 1) dev.put(`notes/n${i}.md`, conceptText({ title: `N${i}` }));
  writeHopFile(dev.bundle, "2026-02-01", [{ time: "09:00", title: "First" }]);
};

/** What the real space does to tombstones after 30 days: the row is gone. */
const purge = (fake) => {
  for (const space of fake.state.spaces.values()) for (const [k, r] of space.records) if (r.deleted) space.records.delete(k);
};

test("a sync with nothing changed reads no Markdown file", withServer(async (fake) => {
  const dev = conceptDevice(fake);
  seed(dev, 12);
  await dev.sync();
  await backgroundIo(dev, 1);
  const io = await backgroundIo(dev, 2);
  assert.deepEqual(io.md, []);
}));

test("a sync after one edit reads only that file", withServer(async (fake) => {
  const dev = conceptDevice(fake);
  seed(dev, 12);
  await dev.sync();
  await backgroundIo(dev, 1);
  dev.put("notes/n3.md", conceptText({ title: "N3", body: "Changed." }));
  const io = await backgroundIo(dev, 2);
  assert.deepEqual([...new Set(io.md)], ["notes/n3.md"]);
  assert.match(serverRecords(fake, [...fake.state.projects.keys()][0]).find((r) => r.key === "notes/n3.md").body, /Changed\./);
}));

test("an edit that keeps the size and puts the modified time back is still sent", withServer(async (fake) => {
  const dev = conceptDevice(fake);
  seed(dev, 3);
  await dev.sync();
  await backgroundIo(dev, 1);
  const before = statSync(dev.abs("notes/n1.md"));
  dev.put("notes/n1.md", dev.read("notes/n1.md").replace("Body text.", "Body TEXT."));
  utimesSync(dev.abs("notes/n1.md"), before.atime, before.mtime);
  await backgroundIo(dev, 2);
  assert.match(serverRecords(fake, [...fake.state.projects.keys()][0]).find((r) => r.key === "notes/n1.md").body, /Body TEXT\./);
}));

test("losing the cache folder never deletes anything on the server", withServer(async (fake) => {
  const dev = conceptDevice(fake);
  seed(dev, 12);
  await dev.sync();
  await backgroundIo(dev, 1);
  rmSync(join(dev.home, ".cache"), { recursive: true, force: true });
  await backgroundIo(dev, 2);
  const live = serverRecords(fake, [...fake.state.projects.keys()][0]).filter((r) => r.kind === "note" && !r.deleted);
  assert.equal(live.length, 12);
}));

test("a pull that breaks off continues from the last finished page", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  for (let i = 0; i < 40; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `N${i}`, body: "z".repeat(2000) }));
  await a.sync();
  fake.state.changesByteBudget = 20_000;
  let pages = 0;
  const push = fake.state.log.push.bind(fake.state.log);
  fake.state.log.push = (r) => {
    if (/\/changes$/.test(r.path) && (pages += 1) === 3) fake.state.forceSpaceStatus = 429;
    return push(r);
  };
  const broken = await b.sync();
  assert.equal(broken.ok, false);
  fake.state.log.push = push;
  fake.state.forceSpaceStatus = null;
  const from = fake.state.log.length;
  const again = await b.sync();
  assert.equal(again.ok, true, JSON.stringify(again.error));
  const first = fake.state.log.slice(from).find((r) => /\/changes$/.test(r.path));
  assert.notEqual(new URLSearchParams(first.query).get("since"), "0");
  assert.equal(Object.keys(b.tree()).filter((k) => k.startsWith("notes/")).length, 40);
}));

test("a file can be created again after the server purged its tombstone", withServer(async (fake) => {
  const dev = conceptDevice(fake);
  dev.put("notes/plan.md", conceptText({ title: "Plan" }));
  await dev.sync();
  dev.rm("notes/plan.md");
  await dev.sync();
  purge(fake);
  dev.put("notes/plan.md", conceptText({ title: "Plan", body: "Second life." }));
  const r = await dev.sync();
  assert.equal(r.data.rejected, 0, JSON.stringify(r.data.rejectedRecords));
  assert.match(serverRecords(fake, [...fake.state.projects.keys()][0]).find((x) => x.key === "notes/plan.md").body, /Second life\./);
}));

test("deleting a file whose record the server already purged settles", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/plan.md", conceptText({ title: "Plan" }));
  await a.sync();
  await b.sync();
  a.rm("notes/plan.md");
  await a.sync();
  purge(fake);
  b.rm("notes/plan.md");
  assert.equal((await b.sync()).data.rejected, 0);
  assert.equal((await b.sync()).data.rejected, 0);
}));

test("one sync asks who the account is at most once", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/plan.md", conceptText({ title: "Plan" }));
  await a.sync();
  await b.sync();
  a.put("notes/plan.md", conceptText({ title: "Plan", body: "Edited." }));
  await a.sync();
  const from = fake.state.log.length;
  await b.sync();
  assert.equal(fake.state.log.slice(from).filter((r) => r.path === "/v1/me").length, 1);
}));
