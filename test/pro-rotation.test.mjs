import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createProClient } from "../bin/lib/pro-client.mjs";
import { proCredentialsPath } from "../bin/lib/pro.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { NO_BG, envelope, loginHome, makeHome, mentalAsync, startMental } from "./pro-helpers.mjs";

const DAY = 24 * 60 * 60 * 1000;
const ENV = (fake) => ({ ...NO_BG, MENTAL_PRO_SERVER: fake.url });
const sync = (h, fake, extra = []) => mentalAsync(h.home, h.root, ["sync", "--json", ...extra], ENV(fake));
const readPro = (home) => JSON.parse(readFileSync(proCredentialsPath(home), "utf8")).profiles.default;
const editPro = (home, fn) => {
  const file = JSON.parse(readFileSync(proCredentialsPath(home), "utf8"));
  fn(file.profiles.default);
  writeFileSync(proCredentialsPath(home), JSON.stringify(file));
};
/** Pretends the token was issued `ageMs` ago (or, with null, before rotation existed). */
const age = (home, ageMs) => editPro(home, (p) => (ageMs === null ? delete p.rotatedAt : (p.rotatedAt = Date.now() - ageMs)));

/** A logged-in, linked home. */
async function linked(fake) {
  const h = makeHome();
  loginHome(h.home, fake);
  const r = await sync(h, fake);
  assert.equal(envelope(r).ok, true, r.stdout);
  fake.state.rotations = 0;
  return h;
}

test("a sync renews a token that is older than 7 days, saves it, and uses it", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    const before = readPro(h.home);
    assert.ok(Date.now() - before.rotatedAt < 60_000, "login starts the rotation clock");

    age(h.home, 6 * DAY);
    assert.equal(envelope(await sync(h, fake)).ok, true);
    assert.equal(fake.state.rotations, 0, "6 days old: not due");

    age(h.home, 8 * DAY);
    fake.state.log.length = 0;
    const r = await sync(h, fake);
    assert.equal(envelope(r).ok, true, r.stdout);
    assert.equal(fake.state.rotations, 1);
    const after = readPro(h.home);
    assert.notEqual(after.token, before.token);
    assert.ok(Date.now() - after.rotatedAt < 60_000);
    assert.equal(fake.sawText(before.token), false, "the old token never appears in a body or URL");
    // The sync after the rotate used the new token for its requests.
    const spaceCalls = fake.requests("GET", "/v1/spaces/");
    assert.ok(spaceCalls.length > 0);
    assert.ok(spaceCalls.every((c) => c.headers.authorization === `Bearer ${after.token}`));

    // Not due again: no second rotation, and the device still works.
    assert.equal(envelope(await sync(h, fake)).ok, true);
    assert.equal(fake.state.rotations, 1);
    assert.deepEqual(fake.state.notices, []);
  } finally {
    await fake.close();
  }
});

test("a profile with no rotatedAt (from before rotation existed) is renewed on its first sync", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    const before = readPro(h.home);
    age(h.home, null);
    assert.equal(envelope(await sync(h, fake)).ok, true);
    assert.equal(fake.state.rotations, 1);
    const after = readPro(h.home);
    assert.notEqual(after.token, before.token);
    assert.ok(after.rotatedAt > 0);
  } finally {
    await fake.close();
  }
});

test("a crash between the server rotate and the local save leaves the device working; the next run rotates", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    age(h.home, 8 * DAY);
    const saved = readFileSync(proCredentialsPath(h.home), "utf8");
    const old = readPro(h.home);
    // The server has rotated; before the CLI can save, pro.json becomes a directory, so the atomic write fails.
    fake.state.onRotate = () => {
      rmSync(proCredentialsPath(h.home), { force: true });
      mkdirSync(proCredentialsPath(h.home));
      writeFileSync(`${proCredentialsPath(h.home)}/keep`, "x");
    };
    const first = await sync(h, fake);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.equal(envelope(first).ok, true, "the sync still works with the old token");
    assert.match(first.stdout, /Could not save the renewed/);
    assert.equal(fake.state.rotations, 1);
    assert.ok(fake.requests("GET", "/v1/spaces/").every((c) => c.headers.authorization === `Bearer ${old.token}`));

    // Back to what was on disk at the crash: the old token, still old. The next run rotates again.
    fake.state.onRotate = null;
    rmSync(proCredentialsPath(h.home), { recursive: true, force: true });
    writeFileSync(proCredentialsPath(h.home), saved);
    const second = await sync(h, fake);
    assert.equal(envelope(second).ok, true, second.stdout);
    assert.equal(fake.state.rotations, 2);
    const now = readPro(h.home);
    assert.notEqual(now.token, old.token);
    assert.deepEqual(fake.state.notices, [], "a crash never raises the copy alarm");
    assert.equal(envelope(await sync(h, fake)).ok, true);
  } finally {
    await fake.close();
  }
});

test("two concurrent syncs rotate exactly once and neither is flagged", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    age(h.home, 8 * DAY);
    fake.state.rotateDelayMs = 700;
    fake.state.log.length = 0;
    const a = startMental(h.home, h.root, ["sync", "--json"], ENV(fake));
    const b = startMental(h.home, h.root, ["sync", "--json"], ENV(fake));
    const [ra, rb] = await Promise.all([a.done, b.done]);
    assert.equal(envelope(ra).ok, true, ra.stdout);
    assert.equal(envelope(rb).ok, true, rb.stdout);
    assert.equal(fake.state.rotations, 1);
    assert.deepEqual(fake.state.notices, []);
    const tokens = new Set(fake.requests("GET", "/v1/spaces/").map((c) => c.headers.authorization));
    assert.equal(tokens.size, 1, "both runs used the saved new token");
    assert.equal(envelope(await sync(h, fake)).ok, true);
  } finally {
    await fake.close();
  }
});

/** A second machine with a byte copy of the first machine's pro.json. */
function copyLogin(from, fake) {
  const to = makeHome();
  mkdirSync(dirname(proCredentialsPath(to.home)), { recursive: true });
  cpSync(proCredentialsPath(from.home), proCredentialsPath(to.home));
  return to;
}

test("a copied pro.json used after the original rotated is caught: both are signed out and told to log in", async () => {
  const fake = await startFakeProServer();
  try {
    fake.state.retiredGraceMs = 0;
    const original = await linked(fake);
    const copy = copyLogin(original, fake);
    // The original rotates and keeps syncing, which retires the token the copy holds.
    age(original.home, 8 * DAY);
    assert.equal(envelope(await sync(original, fake)).ok, true);
    assert.equal(fake.state.rotations, 1);

    const stolen = await sync(copy, fake);
    assert.notEqual(stolen.status, 0);
    const error = envelope(stolen).error;
    assert.equal(error.code, "device_cloned");
    assert.match(error.message, /copied to another machine/);
    assert.match(`${error.message} ${error.hint ?? ""}`, /mental login/);
    assert.equal(fake.state.notices.length, 1);
    assert.equal(fake.state.notices[0].kind, "device.cloned");

    // The original was revoked too, and learns why.
    const owner = await sync(original, fake);
    assert.notEqual(owner.status, 0);
    assert.equal(envelope(owner).error.code, "device_cloned");
    assert.equal(fake.state.notices.length, 1, "one alarm, not one per request");
  } finally {
    await fake.close();
  }
});

test("a copy whose own token is also due is caught on its rotate request", async () => {
  const fake = await startFakeProServer();
  try {
    fake.state.retiredGraceMs = 0;
    const original = await linked(fake);
    age(original.home, 8 * DAY);
    const copy = copyLogin(original, fake);
    assert.equal(envelope(await sync(original, fake)).ok, true);
    fake.state.log.length = 0;
    const stolen = await sync(copy, fake);
    assert.equal(envelope(stolen).error.code, "device_cloned");
    assert.equal(fake.requests("GET", "/v1/spaces/").length, 0, "the copy never reached a project route");
  } finally {
    await fake.close();
  }
});

test("a run that held the old token a moment after the original rotated is told to retry, not revoked", async () => {
  const fake = await startFakeProServer();
  try {
    const original = await linked(fake); // default grace window
    const stale = copyLogin(original, fake);
    age(original.home, 8 * DAY);
    assert.equal(envelope(await sync(original, fake)).ok, true);
    const late = await sync(stale, fake);
    assert.equal(envelope(late).error.code, "token_rotated");
    assert.deepEqual(fake.state.notices, []);
    assert.equal(envelope(await sync(original, fake)).ok, true, "the original is untouched");
  } finally {
    await fake.close();
  }
});

test("a laptop offline for 30 days still works with its latest token and rotates on its next run", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    // Rotated and saved 30 days ago; the server has seen no other token for this device since.
    age(h.home, 30 * DAY);
    const before = readPro(h.home);
    const r = await sync(h, fake);
    assert.equal(envelope(r).ok, true, r.stdout);
    assert.equal(fake.state.rotations, 1);
    assert.notEqual(readPro(h.home).token, before.token);
    assert.deepEqual(fake.state.notices, []);
    assert.equal(envelope(await sync(h, fake)).ok, true);
  } finally {
    await fake.close();
  }
});

test("a request that holds a retired token re-reads pro.json on token_rotated and retries once with the newer one", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    const t0 = readPro(h.home).token;
    age(h.home, 8 * DAY);
    assert.equal(envelope(await sync(h, fake)).ok, true);
    const t1 = readPro(h.home).token;
    assert.notEqual(t0, t1);

    // Another process holds t0 in memory while pro.json already says t1.
    let reads = 0;
    const client = createProClient({ server: fake.url, token: t0, reloadToken: () => (reads++, t1) });
    assert.equal((await client.me()).ok, true);
    assert.equal(reads, 1);
    assert.equal((await client.me()).ok, true, "the client keeps the fresh token");
    assert.equal(reads, 1, "no second reload once the token is fresh");

    // Same token on disk: no retry loop, the existing message.
    const same = createProClient({ server: fake.url, token: t0, reloadToken: () => t0 });
    await assert.rejects(() => same.me(), (e) => e.code === "token_rotated" && /run the command again/.test(e.message));
    const none = createProClient({ server: fake.url, token: t0 });
    await assert.rejects(() => none.me(), (e) => e.code === "token_rotated");
    assert.deepEqual(fake.state.notices, [], "a retired token inside the grace window never raises the clone alarm");
  } finally {
    await fake.close();
  }
});
