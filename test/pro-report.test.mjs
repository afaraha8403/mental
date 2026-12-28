import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { envelope, loginHome, makeHome, mentalAsync, NO_BG, writeHopFile } from "./pro-helpers.mjs";

let fake;
before(async () => {
  fake = await startFakeProServer();
});
after(() => fake.close());

const logFile = (home) => join(home, ".cache", "mental", "pro-log.jsonl");
const logOf = (home) => readFileSync(logFile(home), "utf8").trim().split("\n").map((line) => JSON.parse(line));

async function synced() {
  const h = makeHome();
  const device = loginHome(h.home, fake);
  await mentalAsync(h.home, h.root, ["note", "--title", "Payroll of Berta", "--body", "Berta earns 9000", "--tag", "hr", "--json"], NO_BG);
  const r = await mentalAsync(h.home, h.root, ["sync", "--json"], NO_BG);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { ...h, device };
}

describe("mental pro report", () => {
  it("shows ids, counts and the log, and no token, note text, note name or home folder", async () => {
    const { home, root, device } = await synced();
    const r = await mentalAsync(home, root, ["pro", "report"], NO_BG);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`deviceId: ${device.device_id}`));
    assert.match(r.stdout, /"path":"\/v1\/spaces\/prj_\w+\/push"/);
    assert.match(r.stdout, /"event":"sync","ok":true/);
    for (const secret of [device.token, "mtl_dev", "Berta", "berta", "9000", home, "origin="]) assert.ok(!r.stdout.includes(secret), secret);
  });

  it("names the server's request id for a server failure, in the message and in the log", async () => {
    const { home, root } = await synced();
    fake.state.requestId = "req_abc123";
    fake.state.forceSpaceStatus = 500;
    try {
      const failed = envelope(await mentalAsync(home, root, ["sync", "--json"], NO_BG));
      assert.match(failed.error.message, /Reference: req_abc123$/);
      const report = envelope(await mentalAsync(home, root, ["pro", "report", "--json"], NO_BG)).data;
      assert.match(report.lastSync.error.message, /req_abc123/);
      assert.ok(report.log.some((e) => e.event === "request" && e.status === 500 && e.request_id === "req_abc123" && typeof e.ms === "number"));
      assert.equal(report.log.at(-1).ok, false);
    } finally {
      fake.state.forceSpaceStatus = null;
      fake.state.requestId = null;
    }
  });

  it("says why a background sync stopped, which has no screen", async () => {
    const { home, root } = await synced();
    writeFileSync(join(home, ".mental", "pro.json"), readFileSync(join(home, ".mental", "pro.json"), "utf8").replaceAll(fake.url, "http://127.0.0.1:9"));
    await mentalAsync(home, root, ["sync", "--background"], NO_BG);
    const last = logOf(home).at(-1);
    assert.equal(last.command, "sync --background");
    assert.equal(last.code, "network");
  });

  it("keeps the reason why this computer could not write a record", async () => {
    const { home, root, bundle } = await synced();
    const other = makeHome();
    loginHome(other.home, fake);
    writeHopFile(other.bundle, "2026-01-05", [{ time: "10:00", title: "From the other computer" }]);
    await mentalAsync(other.home, other.root, ["sync"], NO_BG);
    rmSync(join(bundle, "journal"), { recursive: true, force: true });
    writeFileSync(join(bundle, "journal"), "a file where a folder belongs");
    assert.equal(envelope(await mentalAsync(home, root, ["sync", "--json"], NO_BG)).data.rejected, 1);
    const entry = logOf(home).find((e) => e.event === "record");
    assert.equal(entry.kind, "hop");
    assert.match(entry.code, /^E[A-Z]+$/);
    assert.match(entry.stack, /\n\s+at /);
    assert.ok(!JSON.stringify(entry).includes(home));
  });

  it("keeps the stack of a failure that stops the sync on this computer", async () => {
    const { home, root } = await synced();
    const crash = "data:text/javascript,globalThis.encodeURIComponent=()=>{throw new TypeError('broken here')}";
    const r = envelope(await mentalAsync(home, root, ["sync", "--json"], { ...NO_BG, NODE_OPTIONS: `--import "${crash}"` }));
    assert.equal(r.error?.code, "local_error", JSON.stringify(r));
    assert.match(logOf(home).findLast((e) => e.event === "sync").stack, /\n\s+at /);
  });

  it("works before a login and when the login itself failed", async () => {
    const h = makeHome();
    const before = envelope(await mentalAsync(h.home, h.root, ["pro", "report", "--json"], NO_BG)).data;
    assert.deepEqual([before.loggedIn, before.log], [false, []]);
    await mentalAsync(h.home, h.root, ["login", "--no-open", "--json"], { ...NO_BG, MENTAL_PRO_SERVER: "http://127.0.0.1:9" });
    const afterwards = envelope(await mentalAsync(h.home, h.root, ["pro", "report", "--json"], NO_BG)).data;
    assert.deepEqual(afterwards.log.map((e) => [e.command, e.path, e.code]), [["login", "/v1/device/code", "network"]]);
  });

  it("starts a new file when the log is large and still reads the old one", async () => {
    const { home, root } = await synced();
    writeFileSync(logFile(home), `${JSON.stringify({ event: "old" })}\n`.repeat(70_000));
    await mentalAsync(home, root, ["sync"], NO_BG);
    assert.ok(statSync(logFile(home)).size < 100_000);
    const { log } = envelope(await mentalAsync(home, root, ["pro", "report", "--json"], NO_BG)).data;
    assert.equal(log.length, 60);
    assert.equal(log[0].event, "old");
    assert.ok(log.some((e) => e.event === "sync" && e.ok));
  });

  it("never fails a sync because the log cannot be written", async () => {
    const { home, root } = await synced();
    rmSync(logFile(home));
    mkdirSync(logFile(home));
    assert.equal((await mentalAsync(home, root, ["sync"], NO_BG)).status, 0);
  });
});
