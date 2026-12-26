import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { sha256 } from "../bin/lib/pro-concepts.mjs";
import { hopWireBody } from "../bin/lib/pro-hops.mjs";
import { conceptText } from "./pro-concept-helpers.mjs";
import { symlinkSkip, tempHome } from "./helpers.mjs";
import { enroll, startTeam, walkFiles } from "./pro-team-helpers.mjs";

async function twoPeople() {
  const t = await startTeam(["ali", "paul"]);
  for (const d of [t.devices.ali, t.devices.paul]) await enroll(t, d);
  return { ...t, ali: t.devices.ali, paul: t.devices.paul };
}

const NOTE = (title) => conceptText({ title });
const HOP = (heading, rest = "Resume: next") => hopWireBody("2026-03-02", { heading, body: rest });
// Files the sync itself may create next to the overlay: the cache database and sync state.
const CACHE_NOISE = /(\.sqlite(-wal|-shm)?|\.pro-sync\.(json|stamp|lock)|\/project\.json)$/;

/** Plants hostile records as `paul` and syncs Ali. Returns the rejections and what appeared on disk. */
async function attack(t, records) {
  const before = new Set(walkFiles(t.ali.home));
  for (const r of records) t.fake.inject(t.pid, { author_id: t.paul.account, kind: "note", ...r });
  const out = await t.ali.sync();
  assert.equal(out.ok, true, JSON.stringify(out));
  const peerRoot = `.cache/mental/pro/${t.pid}/peers/${t.paul.account}/`;
  const created = walkFiles(t.ali.home).filter((f) => !before.has(f));
  const stray = created.filter((f) => !f.startsWith(peerRoot) && !CACHE_NOISE.test(f));
  return { out: out.data, created, stray, peerRoot, reasons: Object.fromEntries(out.data.rejectedRecords.map((x) => [x.key, x.reason])) };
}

test("hostile keys and bodies land nothing outside the overlay folder", async () => {
  const t = await twoPeople();
  try {
    const bad = [
      { key: "notes/../../../escape.md", body: NOTE("traversal") },
      { key: "../escape.md", body: NOTE("dotdot") },
      { key: "/etc/escape.md", body: NOTE("absolute") },
      { key: "notes/a\\..\\b.md", body: NOTE("backslash") },
      { key: "notes/a\u0000b.md", body: NOTE("nul") },
      { key: "notes/line\nbreak.md", body: NOTE("newline") },
      { key: "notes/con.md", body: NOTE("reserved") },
      { key: "notes/dir /a.md", body: NOTE("trailing space") },
      { key: "notes/colon:name.md", body: NOTE("colon") },
      { key: "notes/./x.md", body: NOTE("dot segment") },
      { key: "notes//x.md", body: NOTE("empty segment") },
      { key: `notes/${"a".repeat(300)}.md`, body: NOTE("long segment") },
      { key: "notes/ctl.md", body: `${NOTE("ctl")}\u0007bell` },
      { key: "notes/c1.md", body: `${NOTE("c1")}\u009bcsi` },
      { key: "notes/wrong-hash.md", body: NOTE("hash"), hash: "0".repeat(64) },
      { key: "notes/kind.md", kind: "decision", body: NOTE("kind") },
      { key: "outside/x.md", body: NOTE("outside kinds") },
      { key: "notes/x.txt", body: NOTE("extension") },
      { key: "journal/2026-03-02.md", kind: "hop", body: HOP("Sneaky"), hash: "f".repeat(64) },
    ];
    const r = await attack(t, bad);
    assert.deepEqual(r.stray, [], `nothing outside the overlay: ${r.stray.join(", ")}`);
    assert.deepEqual(r.created.filter((f) => f.startsWith(r.peerRoot)), [], "none of them was written inside either");
    assert.equal(r.out.rejected, bad.length);
    for (const name of ["escape.md", "etc"]) {
      for (const base of [t.ali.home, join(t.ali.home, ".cache"), join(t.ali.home, ".cache", "mental"), dirname(t.ali.projectDir), t.ali.projectDir]) {
        assert.equal(existsSync(join(base, name)), false, `${name} in ${base}`);
      }
    }
    assert.equal(r.reasons["notes/con.md"], "portability");
    assert.equal(r.reasons["notes/wrong-hash.md"], "hash");
    assert.equal(r.reasons["notes/kind.md"], "kind");
    assert.equal(r.reasons["notes/ctl.md"], "control");
    assert.equal(r.reasons["notes/c1.md"], "control");
  } finally {
    await t.close();
  }
});

test("hostile hops are refused: wrong key or hash, extra heading, control characters, bad date", async () => {
  const t = await twoPeople();
  try {
    const good = HOP("09:00 — Good hop");
    const goodKey = sha256(good);
    const records = [
      { kind: "hop", key: goodKey, body: good, hash: goodKey, visibility: "team" },
      { kind: "hop", key: "9".repeat(64), body: HOP("09:01 — Key mismatch"), hash: sha256(HOP("09:01 — Key mismatch")) },
      { kind: "hop", key: sha256("x"), body: "2026-03-02\n09:02 — Wrong hash\nResume: x", hash: sha256("x") },
      { kind: "hop", key: sha256(`${HOP("09:03 — Two hops")}\n## 09:04 — Second\nResume: y`), body: `${HOP("09:03 — Two hops")}\n## 09:04 — Second\nResume: y`, hash: sha256(`${HOP("09:03 — Two hops")}\n## 09:04 — Second\nResume: y`) },
      { kind: "hop", key: sha256("2026-03-02\n09:05 — Bell\u0007\nResume: z"), body: "2026-03-02\n09:05 — Bell\u0007\nResume: z", hash: sha256("2026-03-02\n09:05 — Bell\u0007\nResume: z") },
      { kind: "hop", key: sha256("../../x\n09:06 — Date\nResume: z"), body: "../../x\n09:06 — Date\nResume: z", hash: sha256("../../x\n09:06 — Date\nResume: z") },
    ];
    const r = await attack(t, records);
    assert.deepEqual(r.stray, []);
    const journal = r.created.filter((f) => f.startsWith(`${r.peerRoot}journal/`));
    assert.deepEqual(journal.map((f) => f.slice(r.peerRoot.length)), ["journal/2026-03-02.md"]);
    const text = readFileSync(join(t.ali.overlay(t.paul), "journal/2026-03-02.md"), "utf8");
    assert.match(text, /Good hop/);
    assert.doesNotMatch(text, /Key mismatch|Wrong hash|Two hops|Second|Bell/);
    assert.equal(r.out.rejected, 5);
    assert.equal(existsSync(join(t.ali.home, "x")), false);
  } finally {
    await t.close();
  }
});

test("a hostile author id never becomes a path", async () => {
  const t = await twoPeople();
  try {
    const ids = ["../../evil", "acc_x/../../y", "..", ".", "a/b", "acc\u0000x", "", "x".repeat(65), "acc x"];
    for (const author_id of ids) {
      t.fake.inject(t.pid, { author_id, kind: "note", key: "notes/a.md", body: NOTE("hostile author") });
    }
    const before = new Set(walkFiles(t.ali.home));
    const out = await t.ali.sync();
    assert.equal(out.ok, true, JSON.stringify(out));
    const created = walkFiles(t.ali.home).filter((f) => !before.has(f));
    assert.deepEqual(created.filter((f) => f.includes("peers/")), [], `no peer folder from a hostile id: ${created.join(", ")}`);
    assert.equal(out.data.rejected, ids.length);
    assert.equal(existsSync(join(t.ali.home, "evil")), false);
    assert.equal(existsSync(join(t.ali.home, "y")), false);
  } finally {
    await t.close();
  }
});

test("keys that differ only by case or Unicode form collide: the first wins, the second is refused", async () => {
  const t = await twoPeople();
  try {
    const r = await attack(t, [
      { key: "notes/Foo.md", body: NOTE("first") },
      { key: "notes/foo.md", body: NOTE("second") },
      { key: "notes/café.md", body: NOTE("nfc") },
      { key: "notes/café.md", body: NOTE("nfd") },
    ]);
    assert.deepEqual(r.stray, []);
    assert.deepEqual(r.out.rejectedRecords.map((x) => x.reason), ["collision", "collision"]);
    const kept = t.ali.overlayFiles(t.paul);
    assert.equal(kept.length, 2);
    assert.match(readFileSync(join(t.ali.overlay(t.paul), kept.find((k) => /Foo|caf/.test(k))), "utf8"), /first|nfc/);
    // The collision is checked against what is already on disk too, not only within one pull.
    const next = await attack(t, [{ key: "notes/FOO.md", body: NOTE("third") }]);
    assert.deepEqual(next.out.rejectedRecords.map((x) => [x.key, x.reason]).filter(([k]) => k === "notes/FOO.md"), [["notes/FOO.md", "collision"]]);
    assert.equal(t.ali.overlayFiles(t.paul).length, 2);
  } finally {
    await t.close();
  }
});

test("a peer cannot delete outside the overlay, nor with a forged tombstone", async () => {
  const t = await twoPeople();
  try {
    const own = await t.ali.decide("Ali's decision");
    await t.ali.sync();
    t.fake.inject(t.pid, { author_id: t.paul.account, kind: "decision", key: own, deleted: true });
    t.fake.inject(t.pid, { author_id: t.paul.account, kind: "decision", key: "decisions/../../bindings.md", deleted: true });
    t.fake.inject(t.pid, { author_id: t.paul.account, kind: "decision", key: "decisions/forged.md", deleted: true, hash: "a".repeat(64) });
    const out = await t.ali.sync();
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.notEqual(t.ali.read(own), null, "a teammate's tombstone for the same path never touches Ali's file");
    assert.equal(out.data.rejected, 2);
    assert.equal(out.data.records.deletedLocal, 0);
  } finally {
    await t.close();
  }
});

test("a peer's status is not stored, and a presence that is not valid presence is rejected, not stored (M4 reads presence)", async () => {
  const t = await twoPeople();
  try {
    const r = await attack(t, [
      { kind: "presence", key: "presence", body: '{"branch":"x"}' },
      { kind: "status", key: "status/current.md", body: "---\ntype: Status\n---\nsecret titles\n" },
    ]);
    assert.deepEqual(r.created.filter((f) => f.startsWith(r.peerRoot)), []);
    assert.equal(r.out.rejected, 1, "the presence body has no v:1, so it is refused; the status is skipped silently");
    assert.equal(t.ali.read("status/current.md") === null || !/secret titles/.test(t.ali.read("status/current.md")), true);
  } finally {
    await t.close();
  }
});

test("a symlink planted inside the overlay is never followed", { skip: symlinkSkip }, async () => {
  const t = await twoPeople();
  try {
    const outside = tempHome("mental-outside-");
    const folder = join(t.ali.overlay(t.paul));
    mkdirSync(folder, { recursive: true });
    symlinkSync(outside, join(folder, "notes"), "dir");
    const r = await attack(t, [{ key: "notes/escape.md", body: NOTE("through the link") }]);
    assert.equal(existsSync(join(outside, "escape.md")), false);
    assert.deepEqual(walkFiles(outside), []);
    assert.equal(r.out.rejected, 1);
    assert.equal(r.reasons["notes/escape.md"], "key");
  } finally {
    await t.close();
  }
});

test("a symlinked peer folder is refused as a whole", { skip: symlinkSkip }, async () => {
  const t = await twoPeople();
  try {
    const outside = tempHome("mental-outside-");
    mkdirSync(join(t.ali.projectDir, "peers"), { recursive: true });
    symlinkSync(outside, join(t.ali.projectDir, "peers", t.paul.account), "dir");
    t.fake.inject(t.pid, { author_id: t.paul.account, kind: "note", key: "notes/a.md", body: NOTE("folder link") });
    const out = await t.ali.sync();
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(walkFiles(outside), []);
    assert.equal(out.data.rejectedRecords[0].reason, "overlay");
  } finally {
    await t.close();
  }
});

test("a record that is a directory in the way is refused, not overwritten or crashed on", async () => {
  const t = await twoPeople();
  try {
    mkdirSync(join(t.ali.overlay(t.paul), "notes", "dir.md"), { recursive: true });
    const r = await attack(t, [{ key: "notes/dir.md", body: NOTE("dir in the way") }, { key: "notes/after.md", body: NOTE("still lands") }]);
    assert.equal(r.reasons["notes/dir.md"], "type");
    assert.deepEqual(t.ali.overlayFiles(t.paul), ["notes/after.md"]);
  } finally {
    await t.close();
  }
});
