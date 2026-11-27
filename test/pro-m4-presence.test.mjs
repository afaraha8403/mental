import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { conceptDevice, serverRecords } from "./pro-concept-helpers.mjs";
import { accountId } from "./pro-team-helpers.mjs";
import { ageOverlayPresence, m4Team, presenceBody } from "./pro-m4-helpers.mjs";
import { localDate } from "../bin/lib/okf.mjs";

const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

/** Writes today's journal with one hop whose Resume line is `resume`. */
function writeResumeHop(dev, { title = "Wired the retry", resume }) {
  const dir = join(dev.bundle, "journal");
  mkdirSync(dir, { recursive: true });
  const date = localDate();
  // Stamp the hop with the current minute: enroll() links the team two minutes
  // earlier, so the hop is always after the link, whatever the time of day.
  const now = new Date();
  const hm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  writeFileSync(
    join(dir, `${date}.md`),
    `---\ntype: Journal\ntitle: Journal — ${date}\ndescription: Work log.\ntags: [journal]\ntimestamp: 2026-01-01T00:00:00.000Z\nstatus: active\n---\n# ${date}\n\n## ${hm} — ${title}\nResume: ${resume}\n`,
  );
}

test("presence is published by a background sync of a team project, with the planned shape and no decisions field", async () => {
  const t = await m4Team();
  try {
    await t.paul.decide("Team visible rule", "Why.", ["--status", "decided"]);
    await t.ali.publish();
    const recs = t.ali.presenceOnServer();
    assert.equal(recs.length, 1);
    assert.match(recs[0].key, /^presence\/dev_[A-Za-z0-9]+$/);
    assert.equal(recs[0].visibility, "team");
    const body = presenceBody(recs[0]);
    assert.equal(body.v, 1);
    assert.deepEqual(Object.keys(body).sort(), ["ahead", "behind", "branch", "branches", "focus", "head", "last", "paths", "plan", "updatedAt", "v", "via"]);
    assert.equal("decisions" in body, false, "teammates already get team-visible decisions through the overlay");
    assert.equal(body.branch, "main");
    assert.match(body.head.sha, /^[0-9a-f]{40}$/);
    assert.equal(body.head.subject, "init");
    assert.ok(Array.isArray(body.paths) && body.paths.every((p) => !p.startsWith("/") && !p.includes("..")));
    assert.deepEqual(body.branches.map((b) => b.name), ["main"]);
    assert.equal(JSON.stringify(body).includes(t.ali.home), false, "no absolute path of this machine");
  } finally {
    await t.close();
  }
});

test("presence goes out only when it changed, and a foreground sync leaves it alone", async () => {
  const t = await m4Team();
  try {
    await t.ali.publish();
    assert.equal(t.ali.presenceOnServer().length, 1);
    const seq = () => t.ali.presenceOnServer()[0].seq;
    const first = seq();
    await t.ali.publish();
    assert.equal(seq(), first, "nothing changed: nothing sent");
    await t.ali.focus("Add retry to sync pull", ["--path", "bin/lib/pro-sync.mjs"]);
    await t.ali.publish();
    assert.ok(seq() > first, "a new focus changes the presence");
    assert.equal(presenceBody(t.ali.presenceOnServer()[0]).focus.text, "Add retry to sync pull");
    const second = seq();
    writeFileSync(join(t.ali.root, "dirty.txt"), "x\n");
    const fg = await t.ali.sync();
    assert.equal(fg.ok, true);
    assert.equal(seq(), second, "foreground sync does not publish presence");
    await t.ali.publish();
    assert.ok(seq() > second);
    assert.ok(presenceBody(t.ali.presenceOnServer()[0]).paths.includes("dirty.txt"));
    assert.equal(t.fake.requests("POST", "/v1/spaces/").flatMap((r) => r.body?.changes ?? []).filter((c) => c.kind === "presence" && !c.deleted).length, 3, "exactly three presence pushes in this test");
  } finally {
    await t.close();
  }
});

test("a presence record only ever carries team visibility and the author's own handle-free key", async () => {
  const t = await m4Team();
  try {
    await t.sam.publish();
    const [rec] = t.sam.presenceOnServer();
    assert.equal(rec.visibility, "team");
    assert.equal(rec.author_id, t.sam.account);
    assert.equal(t.fake.liveKeys(t.pid, t.sam.account).some((k) => /^presence\/dev_/.test(k)), true);
  } finally {
    await t.close();
  }
});

test("presence is never published for an account project or a personal bundle", async () => {
  const fake = await startFakeProServer();
  try {
    const dev = conceptDevice(fake);
    const first = await dev.sync();
    assert.equal(first.ok, true, JSON.stringify(first));
    await dev.run(["focus", "Solo task", "--path", "a.txt", "--json"]);
    const bg = await dev.run(["sync", "--background", "--json"]);
    assert.equal(bg.status, 0);
    const pid = first.data.project.serverProjectId;
    assert.deepEqual(serverRecords(fake, pid).filter((r) => r.kind === "presence"), []);
    assert.equal(fake.sawText('"kind":"presence"'), false);
  } finally {
    await fake.close();
  }
});

test("a resume line with a credential and a home path is redacted: the secret and the path never reach the server", async () => {
  const t = await m4Team();
  try {
    writeResumeHop(t.ali, { resume: `rotate ${SECRET} then edit /home/ali/secret/notes.txt next` });
    await t.ali.publish();
    const [rec] = t.ali.presenceOnServer();
    const body = presenceBody(rec);
    assert.equal(body.focus.source, "resume");
    assert.match(body.focus.text, /^\[REDACTED:/, "the field that tripped the scan is replaced whole");
    assert.equal(t.fake.sawText(SECRET), false);
    assert.equal(t.fake.sawText("/home/ali/secret"), false);
    assert.equal(rec.body.includes("notes.txt"), false);
    assert.equal(body.head.subject, "init", "other fields still publish");
    assert.equal(body.branch, "main");
  } finally {
    await t.close();
  }
});

test("a credential alone is redacted inline; the .env value, the outcome title and the focus text too", async () => {
  const t = await m4Team();
  try {
    writeFileSync(join(t.ali.root, ".env"), "SERVICE_PASSWORD=hunter2-hunter2-9\n");
    writeResumeHop(t.ali, { title: `Rotated ${SECRET}`, resume: `use ${SECRET} for the retry` });
    await t.ali.focus("Rotate hunter2-hunter2-9 today", ["--path", "src/a.ts"]);
    await t.ali.publish();
    const body = presenceBody(t.ali.presenceOnServer()[0]);
    assert.equal(body.last, "Rotated [REDACTED:github]");
    assert.equal(body.focus.source, "focus");
    assert.equal(body.focus.text, "Rotate [REDACTED:env] today");
    assert.deepEqual(body.focus.paths, ["src/a.ts"]);
    assert.equal(t.fake.sawText(SECRET), false);
    assert.equal(t.fake.sawText("hunter2-hunter2-9"), false);
    // The resume line stands in only when no focus is set.
    const stored = JSON.parse(readFileSync(join(t.ali.home, ".cache", "mental", `${t.ali.id}.team.json`), "utf8"));
    assert.equal(stored.focus.text, "Rotate hunter2-hunter2-9 today", "the local focus keeps the original; only the published copy is redacted");
  } finally {
    await t.close();
  }
});

test("paths in presence are repo-relative only, capped at 50, and an unsafe name is left out", async () => {
  const t = await m4Team();
  try {
    for (let i = 0; i < 60; i += 1) writeFileSync(join(t.ali.root, `f${String(i).padStart(2, "0")}.txt`), "x\n");
    await t.ali.publish();
    const body = presenceBody(t.ali.presenceOnServer()[0]);
    assert.equal(body.paths.length, 50);
    assert.ok(body.paths.every((p) => /^[\w./-]+$/.test(p)));
  } finally {
    await t.close();
  }
});

test("a teammate's presence lands in the overlay validated: unknown fields, bad paths and control characters are dropped", async () => {
  const t = await m4Team();
  try {
    const evil = {
      v: 1, updatedAt: "2026-11-26T10:00:00.000Z", via: "cursor", branch: "feat/x", head: { sha: "a".repeat(40), subject: "s\u001b[31mred" },
      ahead: 2, behind: -4, paths: ["src/ok.ts", "/etc/passwd", "../up.ts", "C:\\win.ts", "a/../b.ts", "x".repeat(400)],
      focus: { text: "do\u0007 it\nnow", at: "not a date", paths: ["src/ok.ts"], tags: ["good", "BAD TAG!", "x"], source: "bogus" },
      last: null, plan: "/abs/plan.md", branches: [{ name: "feat/x", intent: "intent", firstSeen: "2026-11-25T00:00:00Z", lastSeen: "x" }, { name: 5 }],
      decisions: [{ title: "should be dropped" }], extra: "unknown",
    };
    t.fake.inject(t.pid, { author_id: t.paul.account, key: "presence", kind: "presence", body: JSON.stringify(evil) });
    const got = await t.ali.pull();
    assert.equal(got.rejected, 0);
    const stored = JSON.parse(readFileSync(join(t.ali.overlay(t.paul), "presence.json"), "utf8")).presence;
    assert.equal("decisions" in stored, false);
    assert.equal("extra" in stored, false);
    assert.deepEqual(stored.paths, ["src/ok.ts"]);
    assert.equal(stored.plan, null);
    assert.equal(stored.behind, 0);
    assert.equal(stored.head.subject, "s [31mred");
    assert.equal(stored.focus.text, "do it now");
    assert.equal(stored.focus.source, "focus");
    assert.deepEqual(stored.focus.tags, ["good"]);
    assert.equal(stored.focus.at, null);
    assert.deepEqual(stored.branches.map((b) => b.name), ["feat/x"]);
    assert.equal(stored.via, "cursor");
  } finally {
    await t.close();
  }
});

test("presence that is not valid presence is rejected and not stored; a private presence never lands", async () => {
  const t = await m4Team();
  try {
    t.fake.inject(t.pid, { author_id: t.paul.account, key: "presence", kind: "presence", body: "{not json" });
    t.fake.inject(t.pid, { author_id: t.sam.account, key: "presence", kind: "presence", body: JSON.stringify({ v: 2 }) });
    const big = JSON.stringify({ v: 1, branch: "b", last: "y".repeat(40_000) });
    t.fake.inject(t.pid, { author_id: t.paul.account, key: "presence-2", kind: "presence", body: big });
    const got = await t.ali.pull();
    assert.equal(got.rejected, 3);
    assert.deepEqual(t.ali.overlayFiles(t.paul), []);
    assert.deepEqual(t.ali.overlayFiles(t.sam), []);
    t.fake.state.leakPrivate = true;
    t.fake.inject(t.pid, { author_id: t.paul.account, key: "presence", kind: "presence", body: JSON.stringify({ v: 1, branch: "p" }), visibility: "private" });
    const again = await t.ali.pull();
    assert.equal(again.rejected, 1);
    assert.deepEqual(t.ali.overlayFiles(t.paul), []);
  } finally {
    await t.close();
  }
});

test("a viewer's pull of presence never changes the viewer's own bundle and a second pull rewrites nothing", async () => {
  const t = await m4Team();
  try {
    await t.paul.focus("Rework restore", ["--path", "bin/lib/restore.mjs"]);
    await t.paul.publish();
    const before = JSON.stringify(t.ali.tree());
    const one = await t.ali.pull();
    assert.equal(one.peers.presence, 1);
    assert.equal(t.ali.overlayFiles(t.paul).length, 1);
    assert.match(t.ali.overlayFiles(t.paul)[0], /^presence\/dev_[A-Za-z0-9]+\.json$/);
    assert.equal(JSON.stringify(t.ali.tree()), before);
    const two = await t.ali.pull();
    assert.equal(two.peers.presence, 0);
    assert.equal(two.peers.written, 0);
  } finally {
    await t.close();
  }
});

test("a teammate's tombstoned presence is removed from the overlay", async () => {
  const t = await m4Team();
  try {
    await t.paul.publish();
    await t.ali.pull();
    const [file] = t.ali.overlayFiles(t.paul);
    assert.match(file, /^presence\/dev_[A-Za-z0-9]+\.json$/);
    t.fake.inject(t.pid, { author_id: t.paul.account, key: file.replace(/\.json$/, ""), kind: "presence", deleted: true });
    await t.ali.pull();
    assert.deepEqual(t.ali.overlayFiles(t.paul), []);
  } finally {
    await t.close();
  }
});

test("another device of the same person has its own presence key: neither overwrites the other", async () => {
  const t = await m4Team();
  try {
    await t.ali.publish();
    const [mine] = t.ali.presenceOnServer();
    // A second device of Ali's publishes under its own key.
    t.fake.inject(t.pid, { author_id: t.ali.account, key: "presence/dev_otherdevice", kind: "presence", body: JSON.stringify({ v: 1, branch: "other-device" }) });
    await t.ali.focus("Local change", ["--path", "z.ts"]);
    await t.ali.publish();
    const recs = t.ali.presenceOnServer();
    assert.equal(recs.length, 2);
    const now = presenceBody(recs.find((r) => r.key === mine.key));
    assert.equal(now.focus.text, "Local change");
    assert.equal(presenceBody(recs.find((r) => r.key === "presence/dev_otherdevice")).branch, "other-device");
  } finally {
    await t.close();
  }
});

test("self publish health: heartbeat shows lastPushOk true after a publish and false after a failing sync", async () => {
  const t = await m4Team();
  try {
    await t.ali.publish();
    let hb = (await t.ali.json(["heartbeat"])).data;
    assert.equal(hb.team.self.lastPushOk, true);
    assert.ok(hb.team.self.lastPushAt);
    assert.equal(hb.team.self.lastError, null);
    t.fake.state.forceSpaceStatus = 500;
    const failed = await t.ali.sync();
    assert.equal(failed.status, 1);
    hb = (await t.ali.json(["heartbeat"])).data;
    assert.equal(hb.team.self.lastPushOk, false);
    assert.ok(hb.team.self.lastError, "the error is shown so an agent can tell its user");
    const human = await t.ali.run(["heartbeat"]);
    assert.match(human.stdout, /your presence is not reaching teammates/);
    t.fake.state.forceSpaceStatus = null;
    await t.ali.sync();
    await t.ali.focus("again");
    await t.ali.publish();
    hb = (await t.ali.json(["heartbeat"])).data;
    assert.equal(hb.team.self.lastPushOk, true);
  } finally {
    await t.close();
  }
});

test("a failing presence push is recorded, never thrown: the background sync still exits 0", async () => {
  const t = await m4Team();
  try {
    await t.ali.focus("x");
    t.fake.state.forceSpaceStatus = 500;
    const bg = await t.ali.run(["sync", "--background", "--json"]);
    assert.equal(bg.status, 0, "a background sync never fails its caller");
    t.fake.state.forceSpaceStatus = null;
    assert.deepEqual(t.ali.presenceOnServer(), []);
  } finally {
    await t.close();
  }
});

test("stale and dormant labels: fresh under 2 hours, stale over 2 hours, dormant over 3 days", async () => {
  const t = await m4Team();
  try {
    await t.paul.focus("Working", ["--path", "src/p.ts"]);
    await t.paul.publish();
    await t.ali.pull();
    const label = async () => (await t.ali.json(["heartbeat"])).data.team.peers[0];
    assert.equal((await label()).stale, "fresh");
    ageOverlayPresence(t.ali, t.paul, 3 * 3600_000);
    const stale = await label();
    assert.equal(stale.stale, "stale");
    assert.ok(stale.ageMin >= 180);
    ageOverlayPresence(t.ali, t.paul, 4 * 86400_000);
    assert.equal((await label()).stale, "dormant");
    const status = (await t.ali.json(["status"])).data;
    assert.equal("teamLine" in status, false, "a dormant teammate is not mentioned to the hook");
  } finally {
    await t.close();
  }
});

test("a person who is no longer a project member is not shown, even if their presence is still in the cache", async () => {
  const t = await m4Team();
  try {
    await t.paul.publish();
    await t.ali.pull();
    assert.equal((await t.ali.json(["heartbeat"])).data.team.peers.length, 1);
    const file = join(t.ali.projectDir, "project.json");
    const info = JSON.parse(readFileSync(file, "utf8"));
    info.members = info.members.filter((m) => m.accountId !== t.paul.account);
    writeFileSync(file, JSON.stringify(info));
    assert.equal((await t.ali.json(["heartbeat"])).data.team.peers.length, 0);
  } finally {
    await t.close();
  }
});
