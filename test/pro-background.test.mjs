import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cacheMentalDir } from "../bin/lib/watermark.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { envelope, loginHome, makeHome, mentalAsync, sleep, waitFor } from "./pro-helpers.mjs";

const GUARD = pathToFileURL(fileURLToPath(new URL("./fixtures/no-sockets.mjs", import.meta.url))).href;
const ENV = (fake) => ({ MENTAL_PRO_SERVER: fake.url });
const cacheFile = (h, suffix) => join(cacheMentalDir(h.home, { XDG_CACHE_HOME: join(h.home, ".cache") }), `${h.id}.pro-sync.${suffix}`);
const changeRequests = (fake) => fake.requests("GET", "/v1/spaces/").filter((r) => r.path.endsWith("/changes"));
const write = (h, fake, title) => mentalAsync(h.home, h.root, ["journal", "--json", "--title", title, "--resume", "next"], ENV(fake));

/** A logged-in, linked device with a clean request log. */
async function linked(fake) {
  const h = makeHome();
  loginHome(h.home, fake);
  const r = await mentalAsync(h.home, h.root, ["sync", "--json"], { ...ENV(fake), MENTAL_PRO_BACKGROUND: "0" });
  assert.equal(envelope(r).ok, true, r.stdout);
  fake.state.log.length = 0;
  return h;
}

test("a write on a linked, logged-in project starts at most one background sync per 60 s", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    for (const t of ["one", "two", "three"]) {
      const r = await write(h, fake, t);
      assert.equal(r.status, 0);
      assert.equal(envelope(r).ok, true);
    }
    await waitFor(() => changeRequests(fake).length >= 1, { what: "the background sync" });
    await sleep(600);
    assert.equal(changeRequests(fake).length, 1, "three quick writes produce one sync");
    const pushes = fake.requests("POST", "/v1/spaces/").filter((r) => r.path.endsWith("/push"));
    assert.equal(pushes.length, 1);
    assert.ok(pushes[0].body.changes.length >= 1);
    assert.ok(existsSync(cacheFile(h, "stamp")));
    await waitFor(() => !existsSync(cacheFile(h, "lock")), { what: "lock release" });

    // Once the stamp is a minute old, the next write syncs again.
    const old = new Date(Date.now() - 61_000);
    utimesSync(cacheFile(h, "stamp"), old, old);
    await write(h, fake, "four");
    await waitFor(() => changeRequests(fake).length >= 2, { what: "the second background sync" });
    await sleep(300);
    assert.equal(changeRequests(fake).length, 2);
    const status = envelope(await mentalAsync(h.home, h.root, ["pro", "status", "--json"], ENV(fake)));
    assert.equal(status.data.lastSync.ok, true);
    assert.equal(status.data.lastSync.mode, "background");
  } finally {
    await fake.close();
  }
});

test("heartbeat, status and brief also start the background sync", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    let expected = 0;
    for (const cmd of ["heartbeat", "status", "brief"]) {
      const r = await mentalAsync(h.home, h.root, [cmd, "--json"], ENV(fake));
      assert.equal(r.status, 0, `${cmd}: ${r.stderr}`);
      expected += 1;
      await waitFor(() => changeRequests(fake).length >= expected, { what: `${cmd} sync` });
      await waitFor(() => !existsSync(cacheFile(h, "lock")), { what: "lock release" });
      const old = new Date(Date.now() - 61_000);
      utimesSync(cacheFile(h, "stamp"), old, old);
    }
    assert.equal(changeRequests(fake).length, 3);
  } finally {
    await fake.close();
  }
});

test("no pro.json: no spawn and no request; an unlinked project does not spawn either", async () => {
  const fake = await startFakeProServer();
  try {
    const out = makeHome();
    await write(out, fake, "offline");
    await mentalAsync(out.home, out.root, ["heartbeat", "--json"], ENV(fake));
    const unlinked = makeHome();
    loginHome(unlinked.home, fake);
    await write(unlinked, fake, "logged in but not linked");
    await sleep(700);
    assert.equal(fake.state.log.length, 0, "the server never saw a request");
    for (const h of [out, unlinked]) assert.equal(existsSync(cacheFile(h, "stamp")), false);
  } finally {
    await fake.close();
  }
});

test("a held lock stops an overlapping background run; a stale lock is replaced", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    mkdirSync(join(h.home, ".cache", "mental"), { recursive: true });
    writeFileSync(cacheFile(h, "lock"), "999999\n");
    const busy = await mentalAsync(h.home, h.root, ["sync", "--background"], ENV(fake));
    assert.equal(busy.status, 0);
    assert.equal(fake.state.log.length, 0, "no overlapping run");
    assert.ok(existsSync(cacheFile(h, "lock")), "the other holder's lock is left alone");
    const old = new Date(Date.now() - 300_000);
    utimesSync(cacheFile(h, "lock"), old, old);
    const run = await mentalAsync(h.home, h.root, ["sync", "--background"], ENV(fake));
    assert.equal(run.status, 0);
    assert.equal(changeRequests(fake).length, 1);
    assert.equal(existsSync(cacheFile(h, "lock")), false, "released after the run");
  } finally {
    await fake.close();
  }
});

test("a failing background sync never changes the write's result and shows in pro status", async () => {
  const fake = await startFakeProServer();
  try {
    const h = await linked(fake);
    const plain = makeHome();
    const baseline = await write(plain, fake, "baseline");
    fake.state.forceStatus = 401;
    const r = await write(h, fake, "baseline");
    assert.equal(r.status, 0);
    assert.equal(r.stderr, "");
    const a = envelope(r);
    const b = envelope(baseline);
    assert.equal(a.ok, true);
    assert.deepEqual(Object.keys(a.data).sort(), Object.keys(b.data).sort(), "same envelope as a free user's write");
    const status = await waitFor(async () => {
      const s = envelope(await mentalAsync(h.home, h.root, ["pro", "status", "--json"], ENV(fake)));
      return s.data.lastSync && !s.data.lastSync.ok ? s : null;
    }, { what: "the failure to be recorded" });
    assert.equal(status.data.lastSync.error.code, "unauthorized");
    assert.equal(status.data.lastSync.mode, "background");
    const human = await mentalAsync(h.home, h.root, ["pro", "status"], ENV(fake));
    assert.match(human.stdout, /last sync FAILED.*unauthorized/);

    const stamp = readFileSync(cacheFile(h, "stamp"), "utf8");
    // Server gone entirely: the write is still fine.
    await fake.close();
    const old = new Date(Date.now() - 61_000);
    utimesSync(cacheFile(h, "stamp"), old, old);
    const paused = await write(h, fake, "still signed out");
    assert.equal(paused.status, 0);
    assert.equal(readFileSync(cacheFile(h, "stamp"), "utf8"), stamp, "no run starts while only signing in again can help");
    const later = new Date(Date.now() + 1000);
    utimesSync(join(h.home, ".mental", "pro.json"), later, later);
    const down = await write(h, fake, "server is down");
    assert.equal(down.status, 0);
    assert.equal(envelope(down).ok, true);
    await waitFor(async () => envelope(await mentalAsync(h.home, h.root, ["pro", "status", "--json"], ENV(fake))).data.lastSync?.error?.code === "network", { what: "network failure to be recorded" });
  } finally {
    await fake.close().catch(() => {});
  }
});

test("with pro.json but no link, commands open no sockets and spawn nothing under the socket guard", async () => {
  const fake = await startFakeProServer();
  try {
    const h = makeHome();
    loginHome(h.home, fake);
    const log = join(h.home, "sockets.log");
    const env = { NODE_OPTIONS: `--import ${GUARD}`, MENTAL_SOCKET_LOG: log, MENTAL_PRO_SERVER: fake.url };
    for (const args of [["heartbeat", "--json"], ["status", "--json"], ["journal", "--json", "--title", "t", "--resume", "r"], ["pro", "status", "--json"]]) {
      const r = await mentalAsync(h.home, h.root, args, env);
      assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    }
    await sleep(400);
    assert.equal(existsSync(log), false, "no socket was attempted");
    assert.equal(fake.state.log.length, 0);
    assert.deepEqual(readdirSync(join(h.home, ".cache", "mental")).filter((n) => n.endsWith(".stamp")), []);
  } finally {
    await fake.close();
  }
});
