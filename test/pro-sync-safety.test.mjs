import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { tempDir } from "./helpers.mjs";
import { conceptDevice, conceptText, pushedChanges, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { ORIGIN_NORM, accountId } from "./pro-team-helpers.mjs";

const withServer = (fn, opts) => async () => {
  const fake = await startFakeProServer(opts);
  try {
    await fn(fake);
  } finally {
    await fake.close();
  }
};
const projectId = (fake) => [...fake.state.projects.keys()][0];
const record = (fake, key) => serverRecords(fake, projectId(fake)).find((r) => r.key === key);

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

test("restoring an older backup with --replace never deletes newer records on the server", withServer(async (fake) => {
  const a = conceptDevice(fake);
  a.put("notes/old.md", conceptText({ title: "Old" }));
  await a.sync();
  const backup = tempDir("mental-restore-older-");
  assert.equal((await a.run(["backup", "--out", backup, "--json"])).status, 0);
  a.put("notes/later.md", conceptText({ title: "Later" }));
  await a.sync();
  const r = await a.run(["restore", "--from", backup, "--replace", "--confirm", "REPLACE", "--json"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(a.read("notes/later.md"), null);
  await a.sync();
  assert.equal(record(fake, "notes/later.md").deleted, false);
  assert.match(a.read("notes/later.md") ?? "", /Later/);
}));

test("a project folder that is missing never reads as deleted files", withServer(async (fake) => {
  const a = conceptDevice(fake);
  for (const n of ["a", "b", "c"]) a.put(`notes/${n}.md`, conceptText({ title: n }));
  await a.sync();
  renameSync(a.bundle, `${a.bundle}.away`);
  await a.sync();
  assert.deepEqual(serverRecords(fake, projectId(fake)).filter((r) => r.deleted).map((r) => r.key), []);
}));

test("a file replaced by a folder of the same name is not sent as a delete", withServer(async (fake) => {
  const a = conceptDevice(fake);
  a.put("notes/a.md", conceptText({ title: "a" }));
  await a.sync();
  a.rm("notes/a.md");
  a.put("notes/a.md/inner.txt", "x");
  await a.sync();
  assert.equal(record(fake, "notes/a.md").deleted, false);
}));

test("moving a repo from one team project to another keeps earlier records private", withServer(async (fake) => {
  const ali = accountId("ali");
  const one = fake.createTeamProject({ name: "One", origins: [ORIGIN_NORM], ownerAccountId: ali, ownerHandle: "ali" });
  const two = fake.createTeamProject({ name: "Two", origins: [], ownerAccountId: ali, ownerHandle: "ali" });
  const dev = conceptDevice(fake, {}, ali);
  assert.equal((await dev.sync(["--project", one])).ok, true);
  const file = join(dev.home, ".mental", "bindings.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.bindings.find((b) => b.id === dev.id).teamLinkedAt = "2024-01-01T00:00:00.000Z";
  writeFileSync(file, JSON.stringify(data));
  dev.put("notes/between.md", conceptText({ title: "Between" })); // timestamp 2026-03-01
  const r = await dev.sync(["--project", two]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(visibilityByKey(fake, two)["notes/between.md"], "private");
}, { ticketApproveAfterPolls: 2 }));

test("a project moved to a team while its cached type is fresh shares no history and mixes in no teammate hop", withServer(async (fake) => {
  const ali = accountId("ali");
  fake.state.proAccounts.add(ali);
  const dev = conceptDevice(fake, {}, ali);
  dev.put("notes/first.md", conceptText({ title: "First" }));
  await dev.sync();
  const pid = projectId(fake);
  fake.moveProjectToTeam(pid, { ownerHandle: "ali" });
  const body = "2026-02-02\n09:00 — Paul's work\nResume: next";
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256").update(body).digest("hex");
  fake.addMember(pid, accountId("paul"), "paul");
  fake.inject(pid, { author_id: accountId("paul"), key: hash, kind: "hop", body });
  dev.put("notes/history.md", conceptText({ title: "History" }));
  await dev.sync();
  assert.equal(visibilityByKey(fake, pid)["notes/history.md"], "private");
  assert.equal(dev.read("journal/2026-02-02.md"), null);
}));

test("a first sync that breaks off still treats restored files as restored", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  for (const n of ["a", "b"]) a.put(`notes/${n}.md`, conceptText({ title: n, body: "z".repeat(3000) }));
  await a.sync();
  for (const n of ["a", "b"]) b.put(`notes/${n}.md`, a.read(`notes/${n}.md`));
  a.rm("notes/b.md");
  await a.sync();
  fake.state.changesByteBudget = 1;
  const undo = onRequest(fake, /\/changes$/, 2, () => (fake.state.forceSpaceStatus = 429));
  assert.equal((await b.sync()).ok, false);
  undo();
  fake.state.forceSpaceStatus = null;
  const r = await b.sync();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(record(fake, "notes/b.md").deleted, true);
}));

test("a note deleted and created again elsewhere during one pull ends up here", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/a.md", conceptText({ title: "a" }));
  a.put("notes/z.md", conceptText({ title: "z" }));
  await a.sync();
  await b.sync();
  a.rm("notes/a.md");
  await a.sync();
  a.put("notes/z.md", conceptText({ title: "z", body: "Edited." }));
  await a.sync();
  fake.state.changesByteBudget = 1;
  const pid = projectId(fake);
  const undo = onRequest(fake, /\/changes$/, 2, () => {
    fake.inject(pid, { author_id: record(fake, "notes/z.md").author_id, key: "notes/a.md", kind: "note", body: conceptText({ title: "a", body: "Reborn." }), visibility: "private" });
  });
  const r = await b.sync();
  undo();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(b.read("notes/a.md") ?? "", /Reborn\./);
}));

test("a file edited here while a delete from elsewhere is being pulled keeps the edit", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/a.md", conceptText({ title: "a" }));
  a.put("notes/z.md", conceptText({ title: "z" }));
  await a.sync();
  await b.sync();
  a.rm("notes/a.md");
  await a.sync();
  a.put("notes/z.md", conceptText({ title: "z", body: "Edited." }));
  await a.sync();
  fake.state.changesByteBudget = 1;
  const undo = onRequest(fake, /\/changes$/, 2, () => b.put("notes/a.md", conceptText({ title: "a", body: "Local edit." })));
  await b.sync();
  undo();
  assert.match(b.read("notes/a.md") ?? "", /Local edit\./);
}));

test("a file created again while its delete is being sent is kept as a conflict copy", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/a.md", conceptText({ title: "a" }));
  await a.sync();
  await b.sync();
  b.rm("notes/a.md");
  // Between this run's pull and the server's answer to its push, both sides write the file.
  const undo = onRequest(fake, /\/push$/, 1, () => {
    fake.inject(projectId(fake), { author_id: record(fake, "notes/a.md").author_id, key: "notes/a.md", kind: "note", body: conceptText({ title: "a", body: "Server edit." }), visibility: "private" });
    b.put("notes/a.md", conceptText({ title: "a", body: "Born again here." }));
  });
  await b.sync();
  undo();
  const { readdirSync } = await import("node:fs");
  const all = readdirSync(b.bundle, { recursive: true }).map(String).filter((f) => f.endsWith(".md")).map((f) => readFileSync(join(b.bundle, f), "utf8")).join("\n");
  assert.match(all, /Born again here\./);
  assert.match(all, /Server edit\./);
}));

test("notes full of characters that JSON escapes stay under the server's request limit", withServer(async (fake) => {
  const a = conceptDevice(fake);
  for (const n of ["a", "b", "c"]) a.put(`notes/${n}.md`, conceptText({ title: n, body: '"'.repeat(900_000) }));
  const r = await a.sync();
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const sizes = fake.requests("POST", "/v1/spaces/").map((q) => Buffer.byteLength(q.raw));
  assert.ok(Math.max(...sizes) <= 4 * 1024 * 1024, `largest push was ${Math.max(...sizes)} bytes`);
  assert.equal(pushedChanges(fake).filter((c) => c.kind === "note").length, 3);
}));
