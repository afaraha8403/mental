import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { envelope } from "./pro-helpers.mjs";
import { m4Team, readyForPresence } from "./pro-m4-helpers.mjs";
import { mergeDevices } from "../bin/lib/team-related.mjs";

/** A second computer of Ali. */
async function secondDevice(t) {
  const d = readyForPresence(t, t.secondComputer(t.ali));
  await d.ok();
  return d;
}

const presenceFiles = (viewer, who) => viewer.overlayFiles(who).filter((f) => f.startsWith("presence"));

test("two computers of one person each tell what happens there", async () => {
  const t = await m4Team();
  try {
    const ali2 = await secondDevice(t);
    await t.ali.publish();
    await ali2.publish();
    const keys = t.ali.presenceOnServer().map((r) => r.key).sort();
    assert.deepEqual(keys, [t.ali, ali2].map((d) => `presence/${d.deviceInfo.device_id}`).sort());
  } finally {
    await t.close();
  }
});

test("a peer sees one merged view of a teammate's devices, with each device's branch", async () => {
  const t = await m4Team();
  try {
    const ali2 = await secondDevice(t);
    ali2.gitRun(["checkout", "-b", "feature-b"]);
    writeFileSync(join(t.ali.root, "a.ts"), "x\n");
    writeFileSync(join(ali2.root, "b.ts"), "x\n");
    await t.ali.focus("Alpha work", ["--path", "a.ts"]);
    await t.ali.publish();
    await new Promise((r) => setTimeout(r, 30));
    await ali2.focus("Beta work", ["--path", "b.ts"]);
    await ali2.publish();
    await t.paul.ok();
    assert.equal(presenceFiles(t.paul, t.ali).length, 2);
    const shown = envelope(await t.paul.run(["team", "show", "--json"]));
    const rows = shown.data.peers.filter((p) => p.handle === "ali");
    assert.equal(rows.length, 1, "one entry per person");
    const [ali] = rows;
    assert.equal(ali.devices.length, 2);
    assert.deepEqual(ali.devices.map((d) => d.branch).sort(), ["feature-b", "main"]);
    assert.equal(ali.focus.text, "Beta work", "the newest focus wins");
    assert.deepEqual([...ali.paths].sort(), ["a.ts", "b.ts"], "paths from both devices are unioned");
    assert.ok(ali.branches.some((b) => b.name === "feature-b") && ali.branches.some((b) => b.name === "main"));
    const text = (await t.paul.run(["team", "show"])).stdout;
    assert.match(text, /device [^ ]+ — .*branch feature-b/);
    assert.match(text, /device [^ ]+ — .*branch main/);
  } finally {
    await t.close();
  }
});

test("staleness follows the newest device", async () => {
  const t = await m4Team();
  try {
    const ali2 = await secondDevice(t);
    await t.ali.publish();
    await ali2.publish();
    await t.paul.ok();
    const dir = join(t.paul.overlay(t.ali), "presence");
    const files = readdirSync(dir).sort();
    assert.equal(files.length, 2);
    const age = (name, ms) => {
      const f = join(dir, name);
      const j = JSON.parse(readFileSync(f, "utf8"));
      j.at = Date.now() - ms;
      writeFileSync(f, JSON.stringify(j));
    };
    const stale = async () => envelope(await t.paul.run(["team", "show", "ali", "--json"])).data.peers[0].stale;
    age(files[0], 4 * 86400_000);
    assert.equal(await stale(), "fresh", "one old device does not make the person stale");
    age(files[1], 4 * 86400_000);
    assert.equal(await stale(), "dormant");
  } finally {
    await t.close();
  }
});

test("a presence key that is not presence/<safe device id> is rejected", async () => {
  const t = await m4Team();
  try {
    for (const key of ["presence", "presence/../evil", "presence/a/b", "presence/", "presence/dev id", "presence2"]) {
      t.fake.injectPeer(t.sync, { author_id: t.paul.account, key, kind: "presence", body: JSON.stringify({ v: 1, branch: "x" }) });
    }
    const r = await t.ali.ok();
    assert.equal(r.rejected, 6);
    assert.deepEqual(readdirSync(join(t.ali.projectDir, "peers", t.paul.account)).filter((n) => n.startsWith("presence")), []);
  } finally {
    await t.close();
  }
});

test("mergeDevices: newest device sets staleness, newest focus wins, paths are unioned and capped", () => {
  const pres = (over) => ({ v: 1, updatedAt: null, via: "cli", branch: "main", head: null, ahead: 0, behind: 0, paths: [], focus: null, last: null, plan: null, branches: [], ...over });
  const focus = (text, at) => ({ text, at, paths: [], tags: [], source: "focus" });
  const many = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}/${i}.ts`);
  const older = { deviceId: "dev_a", hash: "h1", at: 1_000, presence: pres({ branch: "old", focus: focus("later focus", "2026-01-02T00:00:00.000Z"), paths: many("a", 40), last: "old last" }) };
  const newer = { deviceId: "dev_b", hash: "h2", at: 2_000, presence: pres({ branch: "new", focus: focus("earlier focus", "2026-01-01T00:00:00.000Z"), paths: many("b", 40) }) };
  const m = mergeDevices([older, newer]);
  assert.equal(m.at, 2_000);
  assert.equal(m.hash, "h2");
  assert.equal(m.presence.branch, "new");
  assert.equal(m.presence.focus.text, "later focus");
  assert.equal(m.presence.paths.length, 50);
  assert.equal(m.presence.paths[0], "b/0.ts", "the newest device's paths come first");
  assert.equal(m.presence.last, "old last", "a field the newest device lacks comes from an older one");
});
