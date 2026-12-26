import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { networkStatus } from "../bin/lib/network.mjs";
import { removeHop } from "../bin/lib/pro-hops.mjs";
import { serverRecords } from "./pro-concept-helpers.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { enroll, startTeam, ORIGIN_NORM, accountId, SCALE } from "./pro-team-helpers.mjs";
import { m4Team, presenceBody } from "./pro-m4-helpers.mjs";
import { NO_BG, envelope, loginHome, makeHome, mentalAsync } from "./pro-helpers.mjs";
import { tempHome } from "./helpers.mjs";

const ALI = accountId("ali");
const PAUL = accountId("paul");

/** Pushes one change as `dev`, the way a client would (no CLI command flips a hop to private). */
async function pushAs(fake, pid, dev, change) {
  const res = await fetch(`${fake.url}/v1/spaces/${pid}/push`, {
    method: "POST",
    headers: { authorization: `Bearer ${dev.deviceInfo.token}`, "x-mental-protocol": "1", "content-type": "application/json" },
    body: JSON.stringify({ changes: [change] }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

/** Turns a team record the author already pushed into a private one: the server keeps a retraction. */
const flipPrivate = (t, dev, rec) => pushAs(t.fake, t.pid, dev, { key: rec.key, kind: rec.kind, visibility: "private", base: rec.hash, hash: rec.hash, body: rec.body });

const hopRecords = (t, dev) => serverRecords(t.fake, t.pid).filter((r) => r.kind === "hop" && r.author_id === dev.account);
const peerJournal = (viewer, who) => viewer.overlayFiles(who).filter((f) => f.startsWith("journal/"));

async function enrolled(names) {
  const t = await startTeam(names);
  for (const d of Object.values(t.devices)) await enroll(t, d);
  return t;
}

test("a team hop turned private is retracted: peers drop that hop from the overlay journal and keep the others", async () => {
  const t = await enrolled(["ali", "paul"]);
  try {
    const { ali, paul } = t.devices;
    await paul.hop("Paul first hop");
    await paul.hop("Paul second hop");
    assert.equal((await paul.sync()).ok, true);
    await ali.sync();
    const [file] = peerJournal(ali, paul);
    assert.match(readFileSync(join(ali.overlay(paul), file), "utf8"), /Paul first hop[\s\S]*Paul second hop|Paul second hop[\s\S]*Paul first hop/);
    const first = hopRecords(t, paul).find((r) => r.body.includes("Paul first hop"));
    await flipPrivate(t, paul, first);
    const got = await ali.sync();
    assert.equal(got.ok, true, JSON.stringify(got));
    assert.equal(got.data.peers.removed, 1);
    const left = readFileSync(join(ali.overlay(paul), file), "utf8");
    assert.doesNotMatch(left, /Paul first hop/);
    assert.match(left, /Paul second hop/);
    // The last hop takes the file with it.
    await flipPrivate(t, paul, hopRecords(t, paul).find((r) => r.body.includes("Paul second hop")));
    await ali.sync();
    assert.deepEqual(peerJournal(ali, paul), []);
  } finally {
    await t.close();
  }
});

test("a withdrawal that meets an unreadable folder is tried again", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const t = await enrolled(["ali", "paul"]);
  try {
    const { ali, paul } = t.devices;
    await paul.hop("Paul first hop");
    await paul.sync();
    await ali.sync();
    const dir = join(ali.overlay(paul), "journal");
    await flipPrivate(t, paul, hopRecords(t, paul)[0]);
    // The names can be listed, but no file can be looked at.
    chmodSync(dir, 0o400);
    try {
      await ali.sync();
    } finally {
      chmodSync(dir, 0o700);
    }
    assert.equal(peerJournal(ali, paul).length, 1);
    await ali.sync();
    assert.deepEqual(peerJournal(ali, paul), []);
  } finally {
    await t.close();
  }
});

test("a retraction for a hop or record this device never held is a no-op, and overlay removals never trip the mass-delete hold", async () => {
  const t = await enrolled(["ali", "paul", "sam"]);
  try {
    const { ali, paul, sam } = t.devices;
    await ali.decide("Ali keeps this");
    await ali.sync();
    await paul.hop("Paul hop");
    const keys = [];
    for (let i = 0; i < 6; i += 1) keys.push(await paul.decide(`Paul decision ${i}`));
    assert.equal((await paul.sync()).ok, true);
    await ali.sync();
    assert.equal(ali.overlayFiles(paul).length, 7);
    for (const r of serverRecords(t.fake, t.pid).filter((x) => x.author_id === paul.account && x.visibility === "team")) await flipPrivate(t, paul, r);
    const got = await ali.sync();
    assert.equal(got.ok, true, JSON.stringify(got));
    assert.equal(got.data.peers.removed, 7);
    assert.equal(got.data.pullDeletesHeld, 0, "six removals against one own record would trip the guard if overlay deletes counted");
    assert.deepEqual(ali.overlayFiles(paul), []);
    assert.equal(Object.keys(ali.tree()).length, 1, "Ali's own record is untouched");
    // Sam reads from the start: seven retractions for things Sam never held.
    const fresh = await sam.sync();
    assert.equal(fresh.ok, true, JSON.stringify(fresh));
    assert.equal(fresh.data.peers.removed, 0);
    assert.equal(fresh.data.pullDeletesHeld, 0);
    assert.deepEqual(fresh.data.rejectedRecords, []);
    assert.deepEqual(sam.overlayFiles(paul), []);
  } finally {
    await t.close();
  }
});

test("removeHop ignores keys that are not a hop hash, and files that are not dated journals", () => {
  const dir = tempHome("mental-removehop-");
  mkdirSync(join(dir, "journal"), { recursive: true });
  writeFileSync(join(dir, "journal", "notes.md"), "## 10:00 — x\n");
  assert.equal(removeHop(dir, "../x"), false);
  assert.equal(removeHop(dir, "a".repeat(64)), false);
  assert.equal(removeHop(join(dir, "missing"), "a".repeat(64)), false);
  rmSync(dir, { recursive: true, force: true });
});

test("the fake server retracts like the real one: peers get a body-less tombstone, the author does not, a flip back to team removes it", async () => {
  const t = await enrolled(["ali", "paul"]);
  try {
    const { ali, paul } = t.devices;
    await paul.hop("Paul hop");
    await paul.sync();
    const rec = hopRecords(t, paul)[0];
    await flipPrivate(t, paul, rec);
    const view = async (dev) => (await (await fetch(`${t.fake.url}/v1/spaces/${t.pid}/changes?since=0`, { headers: { authorization: `Bearer ${dev.deviceInfo.token}`, "x-mental-protocol": "1" } })).json()).changes;
    const forAli = (await view(ali)).filter((c) => c.key === rec.key);
    assert.deepEqual(forAli.map(({ seq: _s, device_id: _d, ...c }) => c), [{ author_id: paul.account, key: rec.key, kind: "hop", visibility: "team", hash: "-", body: null, deleted: true, updated_at: 0 }]);
    assert.equal((await view(paul)).filter((c) => c.key === rec.key).every((c) => c.visibility === "private"), true);
    await pushAs(t.fake, t.pid, paul, { key: rec.key, kind: "hop", visibility: "team", base: rec.hash, hash: rec.hash, body: rec.body });
    assert.equal((await view(ali)).filter((c) => c.key === rec.key).every((c) => c.deleted !== true), true);
  } finally {
    await t.close();
  }
});

/** Joins a repo that has another origin, so `mental join` prints its clone suggestion. */
async function joinWithOrigins(origins) {
  const fake = await startFakeProServer({ approveAfterPolls: null });
  const pid = fake.createTeamProject({ name: "Odd", origins, ownerAccountId: ALI, ownerHandle: "ali" });
  fake.addMember(pid, PAUL, "paul");
  const env = { MENTAL_PRO_SERVER: fake.url, ...NO_BG, ...SCALE };
  const { home, root } = makeHome({ origin: "git@github.com:someone/else.git" });
  loginHome(home, fake, PAUL);
  const r = await mentalAsync(home, root, ["join", fake.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes", "--json"], env);
  await fake.close();
  assert.equal(r.status, 3, r.stderr + r.stdout);
  return { body: envelope(r), pid };
}

test("the clone suggestion needs a strict host[:port]/path origin; anything looser prints no command, only the project id and a hint", async () => {
  for (const origin of ["localhost/team/repo", "github.com/a/b/c/d/e", "github.com/a/b%20c"]) {
    const { body, pid } = await joinWithOrigins([origin]);
    assert.equal(body.data.suggestedClone, null, origin);
    assert.doesNotMatch(body.error.hint, /git clone/, origin);
    assert.ok(body.error.hint.includes(pid), `${origin}: the hint names the project id`);
    assert.equal(body.error.hint.includes(origin), false, `${origin}: the admin's text is not echoed`);
  }
  const ok = await joinWithOrigins(["git.example.com/team/repo.git"]);
  assert.equal(ok.body.data.suggestedClone, "git clone https://git.example.com/team/repo.git");
});

test("a 404 for the project fails closed: project_unknown, nothing pushed, and the team cut-off stays", async () => {
  const t = await enrolled(["ali", "paul"]);
  try {
    const { paul } = t.devices;
    const linkedAt = paul.binding().teamLinkedAt;
    assert.ok(linkedAt);
    rmSync(paul.projectDir, { recursive: true, force: true });
    t.fake.state.forceProjectStatus = 404;
    await paul.hop("Written while the lookup 404s");
    const before = t.fake.requests("POST", "/v1/spaces/").length;
    const r = await paul.sync();
    assert.equal(r.status, 1, JSON.stringify(r));
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "project_unknown");
    assert.ok(r.error.hint, "a hint says what to do");
    assert.equal(t.fake.requests("POST", "/v1/spaces/").length, before, "nothing was pushed");
    assert.equal(paul.binding().teamLinkedAt, linkedAt, "the cut-off is kept");
    t.fake.state.forceProjectStatus = null;
    assert.equal((await paul.sync()).ok, true, "once the server knows the project again, sync works");
  } finally {
    await t.close();
  }
});

/** A journal day file whose only hop has a Resume line. `visibility: team` opts the day in. */
function writeDay(dev, date, { optIn = false, time = "10:15" } = {}) {
  const dir = join(dev.bundle, "journal");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${date}.md`),
    `---\ntype: Journal\ntitle: Journal — ${date}\ndescription: Work log.\ntags: [journal]\ntimestamp: ${date}T09:00:00.000Z\nstatus: active\n${optIn ? "visibility: team\n" : ""}---\n# ${date}\n\n## ${time} — Reworked billing proration\nResume: finish the proration edge cases\nAgainst: plans/billing.md\n`,
  );
}

test("presence falls back to the latest hop only when that hop is team-visible; a history hop leaves focus, last and plan empty", async () => {
  const t = await m4Team();
  try {
    writeDay(t.ali, "2026-01-05");
    await t.ali.publish();
    let body = presenceBody(t.ali.presenceOnServer()[0]);
    assert.equal(body.focus, null, "a hop from before the link never becomes the focus");
    assert.equal(body.last, null);
    assert.equal(body.plan, null);
    const raw = t.ali.presenceOnServer()[0].body;
    assert.equal(raw.includes("proration") || raw.includes("billing.md"), false, "the private hop's text is not in the presence record");

    writeDay(t.ali, "2026-01-05", { optIn: true });
    await t.ali.publish();
    body = presenceBody(t.ali.presenceOnServer()[0]);
    assert.equal(body.focus.source, "resume");
    assert.equal(body.focus.text, "finish the proration edge cases");
    assert.equal(body.last, "Reworked billing proration");

    // A set focus still wins, and an expired or missing one does not reopen the private hop.
    writeDay(t.ali, "2026-01-05");
    await t.ali.focus("Work on the sync pull");
    await t.ali.publish();
    assert.equal(presenceBody(t.ali.presenceOnServer()[0]).focus.source, "focus");
  } finally {
    await t.close();
  }
});

test("the doctor network row for pro says that team projects also share presence", () => {
  const home = tempHome("mental-net-row-");
  const row = networkStatus(home, null, {}).find((r) => r.id === "pro");
  assert.match(row.sends, /team projects also share presence \(branch, touched paths, focus\)/);
  assert.equal(row.network, true);
  assert.equal(row.off, "mental logout");
});
