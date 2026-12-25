import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { withFileLock } from "../bin/lib/atomic.mjs";
import { createProClient } from "../bin/lib/pro-client.mjs";
import { hasEntry } from "../bin/lib/pro-concepts.mjs";
import { readJournalFile } from "../bin/lib/pro-hops.mjs";
import { openLedger } from "../bin/lib/pro-ledger.mjs";
import { syncProblem, writeSyncState } from "../bin/lib/pro-run.mjs";
import { syncHops } from "../bin/lib/pro-sync.mjs";
import { cacheMentalDir } from "../bin/lib/watermark.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { tempDir } from "./helpers.mjs";
import { conceptDevice, conceptText, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { loginHome, waitFor } from "./pro-helpers.mjs";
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
const record = (fake, key) => serverRecords(fake, projectId(fake)).find((r) => r.key === key);
const envOf = (dev) => ({ XDG_CACHE_HOME: join(dev.home, ".cache") });
const at = (text, ms) => text.replace(/timestamp: .*/, `timestamp: ${new Date(ms).toISOString()}`);
const purge = (fake) => {
  const space = fake.state.spaces.get(projectId(fake));
  for (const [k, r] of space.records) if (r.deleted) space.records.delete(k);
  space.purgedSeq = space.lastSeq;
};
/** A sync run in this process whose client a test can change. */
const direct = (dev, fake, change, opts = {}) => {
  const client = createProClient({ server: fake.url, token: dev.deviceInfo.token });
  return syncHops({ home: dev.home, env: envOf(dev), localId: dev.id, root: dev.bundle, gitRoot: dev.root, serverProjectId: projectId(fake), client: { ...client, ...change(client) }, concepts: {}, ...opts });
};

test("a journal file asks for privacy in every way a note can", () => {
  const root = tempDir("mental-journal-privacy-");
  mkdirSync(join(root, "journal"));
  const asks = (head) => {
    writeFileSync(join(root, "journal", "2026-03-01.md"), `${head}# 2026-03-01\n\n## 09:00 — Hop\n\nResume: x\n`);
    return readJournalFile(root, "2026-03-01.md").asks;
  };
  const doc = (line) => `---\ntype: Journal\n${line}---\n`;
  assert.equal(asks(doc("")), null);
  assert.equal(asks(doc("visibility: team\n")), "team");
  for (const line of ["visibility: private\n", "Visibility: private\n", "visibility: team\nvisibility: private\n", "redact: false\n", "from: boss\n"]) assert.equal(asks(doc(line)), "private", line);
  assert.equal(asks(`\uFEFF${doc("visibility: private\n")}`), "private", "with a byte order mark");
  assert.equal(asks(`\n${doc("visibility: private\n")}`), "private", "after a blank line");
});

test("deletes wait for the whole pull when it stops early, and an empty page that promises more is no end", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  for (let i = 0; i < 30; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `n${i}` }));
  await a.sync();
  await b.sync();
  for (let i = 0; i < 4; i += 1) a.rm(`notes/n${i}.md`);
  await a.sync();
  let calls = 0;
  const r = await direct(b, fake, (c) => ({
    changes: async (...args) => ((calls += 1) === 1 ? { ...(await c.changes(...args)), more: true } : { ok: true, changes: [], last_seq: 999, more: true }),
  }));
  assert.equal(r.partial, "stalled");
  assert.ok(r.lastSeq < 999, `cursor ${r.lastSeq}`);
  assert.equal(r.records.deletedLocal, 0);
  const next = await b.sync();
  assert.equal(next.data.records.deletedLocal, 4);
}));

test("an edit that wins over a delete waits when a file blocks its folder", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/sub/doc.md", conceptText({ title: "doc" }));
  a.put("notes/other.md", conceptText({ title: "other" }));
  await a.sync();
  await b.sync();
  rmSync(b.abs("notes/sub"), { recursive: true });
  let raced = false;
  const r = await direct(b, fake, (c) => ({
    push: async (...args) => {
      if (!raced) {
        raced = true;
        a.put("notes/sub/doc.md", conceptText({ title: "doc", body: "Edited." }));
        await a.sync();
        writeFileSync(b.abs("notes/sub"), "in the way");
      }
      return c.push(...args);
    },
  }));
  assert.deepEqual(r.rejectedRecords.map((x) => x.reason).slice(0, 1), ["blocked"]);
  rmSync(b.abs("notes/sub"));
  await b.sync();
  assert.match(b.read("notes/sub/doc.md") ?? "", /Edited/);
  assert.equal(record(fake, "notes/sub/doc.md").deleted, false);
}));

test("a file is only there under its exact name", () => {
  const root = tempDir("mental-exact-");
  mkdirSync(join(root, "notes"));
  writeFileSync(join(root, "notes", "Foo.md"), "x");
  assert.equal(hasEntry(root, "notes/Foo.md"), true);
  assert.equal(hasEntry(root, "notes/foo.md"), false);
  assert.equal(hasEntry(root, "notes/none/foo.md"), false);
});

test("an older version from a backup is held when the server forgot the delete, too", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/doc.md", conceptText({ title: "doc", body: "One." }));
  await a.sync();
  const backup = tempDir("mental-restore-purged-");
  assert.equal((await a.run(["backup", "--out", backup, "--json"])).status, 0);
  a.put("notes/doc.md", conceptText({ title: "doc", body: "Two." }));
  await a.sync();
  await b.sync();
  b.rm("notes/doc.md");
  await b.sync();
  purge(fake);
  assert.equal((await a.run(["restore", "--from", backup, "--replace", "--confirm", "REPLACE", "--json"])).status, 0);
  const r = await a.sync();
  assert.deepEqual(r.data.heldRecords, [{ path: "notes/doc.md", kinds: ["restored_deleted"] }]);
  assert.equal(record(fake, "notes/doc.md"), undefined);
}));

test("a conflict answer without a visibility does not take a shared note back", withTeam(["ali"], async ({ fake, pid }, { ali }) => {
  const now = Date.now();
  ali.put("notes/plan.md", at(conceptText({ title: "Plan" }), now));
  await ali.sync();
  assert.equal(visibilityByKey(fake, pid)["notes/plan.md"], "team");
  ali.put("notes/plan.md", at(conceptText({ title: "Plan", body: "Mine." }), now));
  const team = { projectDir: ali.projectDir, linkedAt: ali.binding().teamLinkedAt };
  await direct(ali, fake, (c) => ({
    push: async (_p, changes) => ({
      ok: true, last_seq: 1,
      results: changes.map((x) => {
        const s = record(fake, x.key);
        return { key: x.key, status: "conflict", server: { hash: s.hash, seq: s.seq, deleted: false, body: s.body } };
      }),
    }),
  }), { team });
  ali.put("notes/plan.md", at(conceptText({ title: "Plan", body: "Next edit." }), now));
  const r = await ali.sync();
  assert.equal(r.data.keptPrivate, 0);
  assert.equal(visibilityByKey(fake, pid)["notes/plan.md"], "team");
}));

test("text a teammate took back is gone from the search index right after the sync", withTeam(["ali", "paul"], async (_team, { ali, paul }) => {
  const text = (extra) => at(conceptText({ type: "Decision", title: "Merger", body: "Xylophone plan.", extra }), Date.now());
  paul.put("decisions/merger.md", text(""));
  await paul.sync();
  await ali.sync();
  await ali.run(["search", "Xylophone", "--json"]);
  await ali.run(["related", "Xylophone", "--json"]);
  const rows = () => {
    const db = new DatabaseSync(ali.cache());
    try {
      return db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'team_fts'").get() ? db.prepare("SELECT * FROM team_fts").all() : [];
    } finally {
      db.close();
    }
  };
  const index = join(ali.projectDir, "peer-index.json");
  assert.ok(rows().length > 0 || existsSync(index), "the index knew it");
  paul.put("decisions/merger.md", text("visibility: private\n"));
  await paul.sync();
  await ali.sync();
  assert.deepEqual(rows(), []);
  assert.equal(existsSync(index) && /Xylophone/.test(readFileSync(index, "utf8")), false);
}));

test("a note from before the team link stays private after it was marked private for a while", withTeam(["ali"], async ({ fake, pid }, { ali }) => {
  const now = Date.now();
  ali.put("notes/old.md", conceptText({ title: "Old" }));
  await ali.sync();
  ali.put("notes/old.md", at(conceptText({ title: "Old", extra: "from: boss\n" }), now));
  await ali.sync();
  ali.put("notes/old.md", at(conceptText({ title: "Old", body: "Again." }), now));
  await ali.sync();
  assert.equal(visibilityByKey(fake, pid)["notes/old.md"], "private");
  ali.put("notes/marked.md", conceptText({ title: "Marked", extra: "visibility: private\n" }));
  await ali.sync();
  ali.put("notes/marked.md", at(conceptText({ title: "Marked" }), now));
  await ali.sync();
  assert.equal(visibilityByKey(fake, pid)["notes/marked.md"], "private", "also when it was marked from the start");
}));

test("a server that only manages small pages is asked for smaller and smaller ones", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  a.put("notes/a.md", conceptText({ title: "a" }));
  await a.sync();
  fake.state.changes500AboveLimit = 100;
  const r = await b.sync();
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.ok(b.read("notes/a.md"));
}));

test("a lock file dated in the future does not block for good", () => {
  const lock = join(tempDir("mental-future-lock-"), "x.lock");
  writeFileSync(lock, "");
  utimesSync(lock, new Date(Date.now() + 3600_000), new Date(Date.now() + 3600_000));
  assert.equal(withFileLock(lock, () => 1), 1);
});

test("a focus set while another sync runs is published after it", withTeam(["ali"], async ({ fake, pid }, { ali }) => {
  await ali.sync();
  const lock = join(cacheMentalDir(ali.home, envOf(ali)), `${ali.id}.pro-sync.lock`);
  writeFileSync(lock, "1 other\n");
  await ali.run(["focus", "Write the plan", "--json"], { MENTAL_PRO_BACKGROUND: "1" });
  await new Promise((done) => setTimeout(done, 700));
  rmSync(lock);
  await waitFor(() => serverRecords(fake, pid).some((r) => r.kind === "presence" && !r.deleted && /Write the plan/.test(r.body)), { what: "the focus on the server" });
}));

test("heartbeat hears about a full space, a lapsed plan and restored files that wait", () => {
  const home = tempDir("mental-problems-");
  const env = { XDG_CACHE_HOME: join(home, ".cache") };
  mkdirSync(join(home, ".mental"), { recursive: true });
  writeFileSync(join(home, ".mental", "pro.json"), "{}");
  const code = (state) => {
    writeSyncState(home, "x", env, /** @type {any} */ ({ at: new Date().toISOString(), ok: true, ...state }));
    return syncProblem(home, "x", env)?.code ?? null;
  };
  assert.equal(code({}), null);
  assert.equal(code({ paused: { reason: "pro_lapsed", graceUntil: null, count: 2 } }), "pro_lapsed");
  assert.equal(code({ quotaExceeded: { count: 3, keys: [] } }), "quota_exceeded");
  assert.equal(code({ heldRecords: [{ path: "notes/a.md", kinds: ["restored_deleted"] }] }), "restored_deleted");
});

test("a private hop that came back from the server is not told through presence", withTeam(["ali"], async ({ fake, pid }, { ali }) => {
  const day = new Date(Date.now() - 60_000);
  const two = (n) => String(n).padStart(2, "0");
  const date = `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
  ali.put(`journal/${date}.md`, `---\ntype: Journal\nvisibility: private\n---\n# ${date}\n\n## ${two(day.getHours())}:${two(day.getMinutes())} — Quiet outcome\n\nResume: quiet resume\n`);
  await ali.sync();
  renameSync(ali.bundle, `${ali.bundle}.away`);
  await ali.sync(["--background"]);
  await ali.sync(["--background"]);
  assert.match(ali.read(`journal/${date}.md`), /quiet resume/);
  const presence = serverRecords(fake, pid).filter((r) => r.kind === "presence" && !r.deleted);
  assert.equal(presence.length, 1);
  assert.doesNotMatch(presence[0].body, /quiet/i);
}));

test("a lost folder does not hide that someone else signed in", withTeam(["ali", "paul"], async ({ fake, pid }, { ali }) => {
  ali.put("notes/a.md", conceptText({ title: "a" }));
  await ali.sync();
  const ledger = openLedger(ali.home, ali.id, pid, envOf(ali));
  ledger.setInfo("account", null);
  ledger.close();
  loginHome(ali.home, fake, accountId("paul"));
  renameSync(ali.bundle, `${ali.bundle}.away`);
  ali.put("notes/before.md", at(conceptText({ title: "before" }), Date.now() - 1000));
  await ali.sync();
  assert.equal(visibilityByKey(fake, pid)["notes/before.md"], "private");
}));

test("a teammate's folder that could not be emptied is emptied by a later sync", { skip: process.getuid?.() === 0 || process.platform === "win32" }, withTeam(["ali", "paul"], async ({ fake, pid }, { ali, paul }) => {
  paul.put("notes/plan.md", at(conceptText({ title: "Plan" }), Date.now()));
  await paul.sync();
  await ali.sync();
  const dir = join(ali.overlay(paul), "notes");
  assert.ok(existsSync(join(dir, "plan.md")));
  paul.rm("notes/plan.md");
  await paul.sync();
  const space = fake.state.spaces.get(pid);
  for (const [k, r] of space.records) if (r.deleted) space.records.delete(k);
  space.purgedSeq = space.lastSeq;
  chmodSync(dir, 0o555);
  try {
    assert.equal((await ali.sync()).ok, true);
  } finally {
    chmodSync(dir, 0o755);
  }
  await ali.sync();
  assert.equal(existsSync(join(dir, "plan.md")), false);
}));

test("held deletes stay held when the project grows", withServer(async (fake) => {
  const a = conceptDevice(fake);
  const b = conceptDevice(fake);
  for (const n of ["a", "b", "c"]) a.put(`notes/${n}.md`, conceptText({ title: n }));
  await a.sync();
  await b.sync();
  for (const n of ["a", "b", "c"]) a.rm(`notes/${n}.md`);
  a.put("notes/new.md", conceptText({ title: "new" }));
  await a.sync(["--confirm-deletes"]);
  for (const flags of [[], ["--background"], []]) await b.sync(flags);
  for (const n of ["a", "b", "c", "new"]) assert.ok(b.read(`notes/${n}.md`), n);
  await b.sync(["--confirm-deletes"]);
  assert.equal(b.read("notes/a.md"), null);
  for (const n of ["new"]) b.rm(`notes/${n}.md`);
  await b.sync();
  assert.equal(record(fake, "notes/new.md").deleted, true, "a single delete later is an ordinary one");
}));

test("a folder lost in the middle of a restore does not turn into deletes", withServer(async (fake) => {
  const a = conceptDevice(fake);
  for (const n of ["n0", "n1"]) a.put(`notes/${n}.md`, conceptText({ title: n }));
  await a.sync();
  const restoredAt = new Date(Date.now() + 1000).toISOString();
  let calls = 0;
  const r = await direct(a, fake, (c) => ({
    changes: async (p, since) => ((calls += 1) === 1 ? { ...(await c.changes(p, since, 1)), more: true } : { ok: true, changes: [], last_seq: 999, more: true }),
  }), { restoredAt });
  assert.equal(r.partial, "stalled");
  rmSync(a.bundle, { recursive: true });
  await direct(a, fake, () => ({}), { restoredAt, concepts: { confirmDeletes: true } });
  assert.deepEqual(serverRecords(fake, projectId(fake)).filter((x) => x.deleted).map((x) => x.key), []);
  for (const n of ["n0", "n1"]) assert.match(a.read(`notes/${n}.md`) ?? "", new RegExp(n));
}));

test("a journal hop that is too large is held back once and stops nothing else", withServer(async (fake) => {
  const a = conceptDevice(fake);
  a.put("journal/2026-03-01.md", `---\ntype: Journal\n---\n# 2026-03-01\n\n## 09:00 — Huge\n\n${"x".repeat(5 * 1024 * 1024)}\n\n## 10:00 — Small\n\nResume: ok\n`);
  a.put("notes/a.md", conceptText({ title: "a" }));
  const r = await a.sync();
  assert.equal(r.status, 0);
  assert.deepEqual(r.data.held, [{ date: "2026-03-01", time: "09:00", kinds: ["size"] }]);
  assert.deepEqual(serverRecords(fake, projectId(fake)).map((x) => x.kind).sort(), ["hop", "note"]);
}));
