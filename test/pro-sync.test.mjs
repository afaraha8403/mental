import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { syncDbPath } from "../bin/lib/index.mjs";
import { loadBindings, resolveOrCreateBinding } from "../bin/lib/bindings.mjs";
import { listLocalHops } from "../bin/lib/pro-hops.mjs";
import { syncHops } from "../bin/lib/pro-sync.mjs";
import { ProError, createProClient } from "../bin/lib/pro-client.mjs";
import { loadProCredentials } from "../bin/lib/pro.mjs";
import { linkRepoByOrigin } from "../bin/lib/pro-link.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { NO_BG, envelope, loginHome, makeHome, mentalAsync, readJournalBytes, writeHopFile } from "./pro-helpers.mjs";

const srv = (fake, extra = {}) => ({ MENTAL_PRO_SERVER: fake.url, ...NO_BG, ...extra });
const ORIGIN_NORM = "github.com/afaraha8403/mental";
const PRJ = (n) => `prj_${String(n).padStart(20, "x")}`;

/** A logged-in device with its repo and bundle. */
async function device(fake, opts = {}, accountId) {
  const h = makeHome(opts);
  loginHome(h.home, fake, accountId);
  h.sync = async (extra = [], env = {}) => mentalAsync(h.home, h.root, ["sync", "--json", ...extra], srv(fake, env));
  h.journal = async (title, body = "") => {
    const r = await mentalAsync(h.home, h.root, ["journal", "--json", "--title", title, "--body", body || `Notes for ${title}.`, "--resume", "next"], srv(fake));
    assert.equal(r.status, 0, r.stderr + r.stdout);
  };
  h.keys = () => listLocalHops(h.bundle).map((x) => x.key).sort();
  return h;
}

function assertNoDuplicates(h) {
  const hops = listLocalHops(h.bundle);
  assert.equal(new Set(hops.map((x) => x.key)).size, hops.length, "duplicate hop keys");
  const headings = Object.values(readJournalBytes(h.bundle)).join("\n").match(/^## /gm) || [];
  assert.equal(headings.length, hops.length, "a hop heading appears twice in the files");
  assert.doesNotMatch(Object.values(readJournalBytes(h.bundle)).join("\n"), /\(from backup\)/);
}

test("two homes on one account converge over three rounds with no duplicates", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await device(fake);
    const b = await device(fake);
    for (const t of ["alpha", "bravo", "charlie"]) await a.journal(t);
    const first = envelope(await a.sync());
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.data.linked, "created");
    assert.equal(first.data.pushed, 3);
    assert.equal(fake.requests("POST", "/v1/projects").length, 1);

    const second = envelope(await b.sync());
    assert.equal(second.data.linked, "existing", "B reuses the project A created for the same origin");
    assert.equal(second.data.pulled, 3);
    assert.deepEqual(b.keys(), a.keys());
    assert.equal(b.keys().length, 3);

    // Round 2: same day and different days, written on both devices.
    await a.journal("delta");
    await b.journal("echo");
    writeHopFile(a.bundle, "2026-03-01", [{ time: "09:00", title: "A old one" }, { time: "17:30", title: "A old two" }]);
    writeHopFile(b.bundle, "2026-03-02", [{ time: "08:15", title: "B old one" }]);
    // Round 3: more of both, including an interleaved time on a shared past day.
    for (const d of [a, b, a, b]) assert.equal(envelope(await d.sync()).ok, true);
    writeHopFile(b.bundle, "2026-03-01", [{ time: "09:00", title: "A old one" }, { time: "12:00", title: "B between" }, { time: "17:30", title: "A old two" }]);
    await a.journal("foxtrot");
    await b.journal("golf");
    for (const d of [a, b, a, b, a]) assert.equal(envelope(await d.sync()).ok, true);

    assert.deepEqual(b.keys(), a.keys());
    assert.equal(a.keys().length, 11, "3 + delta + echo + 2 + 1 + B between + foxtrot + golf");
    assertNoDuplicates(a);
    assertNoDuplicates(b);
    assert.equal(fake.recordCount(first.data.project.serverProjectId), a.keys().length);

    // Heading-time order inside the shared day file.
    const mar1 = readFileSync(join(b.bundle, "journal", "2026-03-01.md"), "utf8");
    const times = [...mar1.matchAll(/^## (\d\d:\d\d)/gm)].map((m) => m[1]);
    assert.deepEqual(times, [...times].sort());

    // A no-op sync changes no byte on either device.
    const before = [readJournalBytes(a.bundle), readJournalBytes(b.bundle)];
    for (const d of [a, b]) {
      const r = envelope(await d.sync());
      assert.equal(r.data.pulled, 0);
    }
    assert.deepEqual([readJournalBytes(a.bundle), readJournalBytes(b.bundle)], before);

    // The text asks for the team, and no team sync is on: that shares nothing.
    for (const req of fake.requests("POST", "/v1/spaces/")) {
      for (const c of req.body.changes) {
        assert.equal(c.kind, "hop");
        assert.deepEqual([c.visibility, c.join], ["team", undefined]);
        assert.equal(c.base, null);
      }
    }
  } finally {
    await fake.close();
  }
});

test("deleting the sqlite cache then syncing produces zero duplicates", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await device(fake);
    const b = await device(fake);
    for (const t of ["one", "two", "three"]) await a.journal(t);
    await a.sync();
    await b.sync();
    await b.journal("b-local");
    await b.sync();
    await a.sync();
    const server = envelope(await b.sync()).data.project.serverProjectId;
    const keys = b.keys();
    const bytes = readJournalBytes(b.bundle);
    const records = fake.recordCount(server);
    for (const d of [b, a]) rmSync(syncDbPath(d.home, d.id, { XDG_CACHE_HOME: join(d.home, ".cache") }), { force: true });
    const r = envelope(await b.sync());
    assert.equal(r.ok, true);
    assert.equal(r.data.pulled, 0, "everything pulled again is already local");
    assert.deepEqual(b.keys(), keys);
    assert.deepEqual(readJournalBytes(b.bundle), bytes);
    assert.equal(fake.recordCount(server), records);
    assert.equal(envelope(await a.sync()).data.pulled, 0);
    assertNoDuplicates(a);
    assertNoDuplicates(b);
  } finally {
    await fake.close();
  }
});

test("a CRLF journal yields the same keys and syncs as LF", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await device(fake);
    const b = await device(fake);
    const hops = [{ time: "10:00", title: "windows one", body: "line a\nline b" }, { time: "11:30", title: "windows two" }];
    writeHopFile(a.bundle, "2026-02-10", hops, { crlf: true });
    writeHopFile(b.bundle, "2026-02-10", hops);
    assert.ok(readFileSync(join(a.bundle, "journal", "2026-02-10.md"), "utf8").includes("\r\n"));
    assert.deepEqual(a.keys(), b.keys());
    await a.sync();
    const r = envelope(await b.sync());
    assert.equal(r.data.pulled, 0, "B already holds the same hops, byte-different line endings aside");
    assert.equal(fake.recordCount(r.data.project.serverProjectId), 2, "B's re-sent hops hit the same server keys");
  } finally {
    await fake.close();
  }
});

test("hops with a secret or a home path are held back, never sent, and listed by pro status", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await device(fake);
    const secret = "AKIAABCDEFGHIJKLMNOP";
    const token = `mtl_dev_${"Qq7".repeat(10)}ab`;
    writeHopFile(a.bundle, "2026-04-01", [
      { time: "09:00", title: "clean hop", body: "nothing sensitive" },
      { time: "10:00", title: "leaky hop", body: `aws key ${secret}` },
      { time: "11:00", title: "path hop", body: "edited /home/ali/secret-project/file.txt" },
      { time: "12:00", title: `title carries ${token}`, body: "x" },
    ]);
    const r = envelope(await a.sync());
    assert.equal(r.ok, true);
    assert.equal(r.data.pushed, 1);
    assert.equal(r.data.held.length, 3);
    assert.deepEqual(r.data.held.map((h) => h.time), ["10:00", "11:00", "12:00"]);
    assert.ok(r.data.held[0].kinds.includes("aws"));
    assert.ok(r.data.held[1].kinds.includes("home-path"));
    assert.ok(r.data.held[2].kinds.includes("mental-token"));
    for (const needle of [secret, "/home/ali", token, "leaky hop", "secret-project"]) assert.equal(fake.sawText(needle), false, `${needle} reached the server`);
    assert.equal(fake.sawText("clean hop"), true);

    const file = readFileSync(join(a.bundle, "journal", "2026-04-01.md"), "utf8");
    assert.ok(file.includes(secret) && file.includes("/home/ali/secret-project"), "held hops stay untouched on disk");

    const status = envelope(await mentalAsync(a.home, a.root, ["pro", "status", "--json"], srv(fake)));
    assert.equal(status.data.held.length, 3);
    assert.doesNotMatch(JSON.stringify(status), new RegExp(`${secret}|secret-project|${token}`));
    const text = await mentalAsync(a.home, a.root, ["pro", "status"], srv(fake));
    assert.match(text.stdout, /held back 2026-04-01 10:00 \(aws\)/);

    // Held hops are rescanned on the next run, not remembered as sent.
    const again = envelope(await a.sync());
    assert.equal(again.data.held.length, 3);
  } finally {
    await fake.close();
  }
});

test("an unreachable-from-here secret in a pulled hop is not rewritten; held hops are not pushed after a cache loss", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await device(fake);
    writeHopFile(a.bundle, "2026-04-02", [{ time: "09:00", title: "leak", body: "key sk-abcdefghijklmnop1234" }]);
    await a.sync();
    rmSync(syncDbPath(a.home, a.id, { XDG_CACHE_HOME: join(a.home, ".cache") }), { force: true });
    await a.sync();
    assert.equal(fake.sawText("sk-abcdefghijklmnop1234"), false);
  } finally {
    await fake.close();
  }
});

test("errors: 401 suggests login, 402 says Pro is not active, 426 shows the update hint; local files are untouched", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await device(fake);
    await a.journal("local work");
    await a.sync();
    await a.journal("more local work");
    const before = readJournalBytes(a.bundle);
    const keys = a.keys();

    fake.state.forceStatus = 401;
    let r = await a.sync();
    assert.equal(r.status, 1);
    assert.equal(envelope(r).error.code, "unauthorized");
    assert.match(envelope(r).error.hint, /mental login/);

    fake.state.forceStatus = 426;
    r = await a.sync();
    assert.equal(r.status, 1);
    assert.equal(envelope(r).error.code, "upgrade_required");
    assert.match(envelope(r).error.hint, /npm i -g github:afaraha8403\/mental/);

    fake.state.forceStatus = null;
    fake.state.proAccounts.clear();
    r = await a.sync();
    assert.equal(r.status, 1);
    assert.equal(envelope(r).error.code, "pro_required");
    assert.match(envelope(r).error.message, /pro/i);
    assert.match(envelope(r).error.hint, /Pro is not active/);

    assert.deepEqual(readJournalBytes(a.bundle), before);
    assert.deepEqual(a.keys(), keys);
    const status = envelope(await mentalAsync(a.home, a.root, ["pro", "status", "--json"], srv(fake)));
    assert.equal(status.data.lastSync.ok, false);
    assert.equal(status.data.lastSync.error.code, "pro_required");

    // Back to normal: the unsent hop goes out, nothing was lost.
    fake.state.proAccounts.add("acc_default00000000000");
    r = envelope(await a.sync());
    assert.equal(r.ok, true);
    assert.equal(r.data.pushed, 1);
  } finally {
    await fake.close();
  }
});

test("server down: foreground sync exits non-zero with a clear message and changes no local file", async () => {
  const fake = await startFakeProServer();
  const a = await device(fake);
  await a.journal("before outage");
  await a.sync();
  await a.journal("during outage");
  const before = readJournalBytes(a.bundle);
  await fake.close();
  const r = await a.sync();
  assert.equal(r.status, 1);
  const body = envelope(r);
  assert.equal(body.error.code, "network");
  assert.match(body.error.message, /Could not reach/);
  assert.deepEqual(readJournalBytes(a.bundle), before);
  const human = await mentalAsync(a.home, a.root, ["sync"], srv(fake));
  assert.equal(human.status, 1);
  assert.match(human.stderr, /Could not reach/);
});

test("linking: an existing project for the origin is reused, none creates one, two require --project", async () => {
  const fake = await startFakeProServer();
  try {
    const seed = (id, name, origin) => fake.state.projects.set(id, { id, name, kind: "repo", ownerType: "account", ownerId: "acc_default00000000000", origins: [origin] });

    seed(PRJ(1), "existing", ORIGIN_NORM);
    const reuse = await device(fake);
    let r = envelope(await reuse.sync());
    assert.equal(r.data.linked, "existing");
    assert.equal(r.data.project.serverProjectId, PRJ(1));
    assert.equal(fake.requests("POST", "/v1/projects").length, 0);
    assert.equal(loadBindings(reuse.home).bindings[0].serverProjectId, PRJ(1));
    assert.match(fake.requests("GET", "/v1/projects")[0].query, new RegExp(`origin=${encodeURIComponent(ORIGIN_NORM)}`));

    const fresh = await device(fake, { origin: "git@github.com:acme/brand-new.git", name: "fresh" });
    r = envelope(await fresh.sync());
    assert.equal(r.data.linked, "created");
    assert.equal(fake.requests("POST", "/v1/projects").length, 1);
    assert.equal(fake.requests("POST", "/v1/projects")[0].body.kind, "repo");
    assert.equal(fake.requests("POST", "/v1/projects")[0].body.origin, "github.com/acme/brand-new");
    assert.equal(fake.state.projects.get(r.data.project.serverProjectId).origins[0], "github.com/acme/brand-new");

    // Another computer creates the project between this one's question and its request.
    const client = createProClient({ server: fake.url, token: loadProCredentials(fresh.home).token });
    const raced = await linkRepoByOrigin({ ...client, listProjects: async () => ({ projects: [] }) }, { name: "fresh", origin: "github.com/acme/brand-new", create: true });
    assert.deepEqual(raced, { id: r.data.project.serverProjectId, how: "existing" });

    seed(PRJ(2), "dup one", "github.com/acme/twice");
    seed(PRJ(3), "dup two", "github.com/acme/twice");
    const twice = await device(fake, { origin: "https://github.com/acme/twice.git", name: "twice" });
    const ambiguous = await twice.sync();
    assert.equal(ambiguous.status, 2);
    assert.equal(envelope(ambiguous).error.code, "project-ambiguous");
    assert.match(envelope(ambiguous).error.hint, new RegExp(`${PRJ(2)}.*${PRJ(3)}`));
    assert.equal(loadBindings(twice.home).bindings[0].serverProjectId, undefined);
    const picked = envelope(await twice.sync(["--project", PRJ(3)]));
    assert.equal(picked.ok, true);
    assert.equal(picked.data.linked, "flag");
    assert.equal(loadBindings(twice.home).bindings[0].serverProjectId, PRJ(3));

    const badFlag = await twice.sync(["--project", "nope"]);
    assert.equal(badFlag.status, 2);

    const noOrigin = await device(fake, { origin: null, name: "local-only" });
    const lo = await noOrigin.sync();
    assert.equal(lo.status, 1);
    assert.equal(envelope(lo).error.code, "no-origin");
  } finally {
    await fake.close();
  }
});

test("sync without login or without a project explains itself", async () => {
  const { home, root } = makeHome();
  const r = await mentalAsync(home, root, ["sync", "--json"]);
  assert.equal(r.status, 1);
  assert.equal(envelope(r).error.code, "not-logged-in");
  assert.match(envelope(r).error.hint, /mental login/);
});

test("another account never receives private hops; a tombstone does not delete local hops", async () => {
  const fake = await startFakeProServer();
  try {
    fake.state.accounts.add("acc_other0000000000000");
    fake.state.proAccounts.add("acc_other0000000000000");
    const a = await device(fake);
    const mate = await device(fake, {}, "acc_other0000000000000");
    await a.journal("private to a");
    const synced = envelope(await a.sync());
    const prj = synced.data.project.serverProjectId;
    fake.state.members.set(prj, new Set(["acc_other0000000000000"]));
    const m = envelope(await mate.sync());
    assert.equal(m.ok, true);
    assert.equal(m.data.pulled, 0, "visibility private is served only to the author");
    assert.equal(mate.keys().length, 0);

    // A second device of the same account tombstones the key.
    const [key] = a.keys();
    const other = fake.issueDevice("acc_default00000000000", "second");
    const res = await fetch(`${fake.url}/v1/spaces/${prj}/push`, {
      method: "POST",
      headers: { Authorization: `Bearer ${other.token}`, "X-Mental-Protocol": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ changes: [{ key, kind: "hop", visibility: "private", base: key, hash: "-", deleted: true }] }),
    });
    assert.equal((await res.json()).results[0].status, "ok");
    const keep = readJournalBytes(a.bundle);
    const again = envelope(await a.sync());
    assert.equal(again.ok, true);
    assert.equal(again.data.pulled, 0);
    assert.deepEqual(readJournalBytes(a.bundle), keep, "M1 never deletes a local hop on a tombstone");
  } finally {
    await fake.close();
  }
});

test("syncHops: a conflict answer is treated as already-synced and a bad pulled body is rejected", async () => {
  const { home, root, bundle, id } = makeHome();
  const fake = await startFakeProServer();
  try {
    loginHome(home, fake);
    writeHopFile(bundle, "2026-05-01", [{ time: "09:00", title: "one" }]);
    const [hop] = listLocalHops(bundle);
    const calls = [];
    let pulls = 0;
    const client = {
      push: async (_p, changes) => {
        calls.push(["push", changes.length]);
        return { ok: true, results: changes.map((c) => ({ key: c.key, status: "conflict", server: { hash: c.hash, body: c.body, deleted: false, seq: 7 } })) };
      },
      // Another device sends the same hop between this run's pull and its push.
      changes: async () => (pulls += 1) === 1 ? { ok: true, last_seq: 0, more: false, changes: [] } : ({
        ok: true, last_seq: 10, more: false,
        changes: [
          { key: "k1", hash: "k1", kind: "hop", body: "../../etc/passwd\nx", seq: 8, deleted: false },
          { key: hop.key, hash: hop.key, kind: "hop", body: hop.wire, seq: 9, deleted: false },
          { key: "z", hash: "z", kind: "note", body: "ignored", seq: 10, deleted: false },
        ],
      }),
    };
    const args = { home, env: { XDG_CACHE_HOME: join(home, ".cache") }, localId: id, root: bundle, gitRoot: root, serverProjectId: PRJ(9), client };
    const r = await syncHops(args);
    assert.equal(r.pushed, 0);
    assert.equal(r.rejected, 1);
    assert.equal(r.pulled, 0);
    assert.equal(r.lastSeq, 10);
    const r2 = await syncHops(args);
    assert.deepEqual(calls, [["push", 1]], "the ledger remembers the hop, so it is not pushed twice");
    assert.equal(r2.lastSeq, 10);
    assert.equal(existsSync(join(bundle, "journal", "..", "..", "etc")), false);
  } finally {
    await fake.close();
  }
});

test("serverProjectId round-trips through bindings.json and survives later binding writes", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await device(fake);
    await a.sync();
    const id = loadBindings(a.home).bindings[0].serverProjectId;
    assert.match(id, /^prj_/);
    resolveOrCreateBinding({ gitRoot: a.root, origin: "git@github.com:afaraha8403/mental.git", home: a.home });
    await mentalAsync(a.home, a.root, ["journal", "--json", "--title", "t", "--resume", "r"], srv(fake));
    assert.equal(loadBindings(a.home).bindings[0].serverProjectId, id);
    const raw = JSON.parse(readFileSync(join(a.home, ".mental", "bindings.json"), "utf8"));
    assert.equal(raw.version, 1);
  } finally {
    await fake.close();
  }
});
