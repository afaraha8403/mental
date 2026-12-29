import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createProClient, ProError, resolveProServer } from "../bin/lib/pro-client.mjs";
import { networkStatus } from "../bin/lib/network.mjs";
import { loadProCredentials, proCredentialsPath, saveProCredentials } from "../bin/lib/pro.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { envelope, loginHome, makeHome, mentalAsync, startMental } from "./pro-helpers.mjs";

const SCALE = { MENTAL_PRO_POLL_SCALE: "0.02" };
const env = (fake, extra = {}) => ({ MENTAL_PRO_SERVER: fake.url, ...SCALE, ...extra });

test("login: full device flow polls until approved, saves pro.json, reports /v1/me", async () => {
  const fake = await startFakeProServer({ approveAfterPolls: 3 });
  try {
    const { home, root } = makeHome();
    const r = await mentalAsync(home, root, ["login", "--no-open", "--json", "--name", "laptop"], env(fake));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const body = envelope(r);
    assert.equal(body.ok, true);
    assert.equal(body.data.pro, true);
    assert.equal(body.data.device.name, "laptop");
    assert.equal(body.data.server, fake.url);
    assert.match(r.stderr, /enter the code [BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}/);
    assert.doesNotMatch(r.stdout, /mtl_dev_/, "the token is never printed");
    const creds = loadProCredentials(home);
    assert.equal(creds.server, fake.url);
    assert.match(creds.token, /^mtl_dev_[A-Za-z0-9]{32}$/);
    assert.equal(fake.state.pollCount, 3);
    for (const req of fake.state.log) assert.equal(req.headers["x-mental-protocol"], "1");
    assert.match(fake.requests("POST", "/v1/device/code")[0].headers["user-agent"], /^mental-cli\//);
    assert.equal(fake.requests("GET", "/v1/me")[0].headers.authorization, `Bearer ${creds.token}`);
  } finally {
    await fake.close();
  }
});

test("login: slow_down adds 5 s (scaled) to the polling interval", async () => {
  const fake = await startFakeProServer({ interval: 2, approveAfterPolls: 4, slowDownOnPolls: [2] });
  try {
    const { home, root } = makeHome();
    const r = await mentalAsync(home, root, ["login", "--no-open", "--json"], env(fake));
    assert.equal(r.status, 0, r.stderr);
    const t = fake.state.pollTimes;
    assert.equal(t.length, 4);
    const before = t[1] - t[0];
    const after = t[2] - t[1];
    assert.ok(after >= before + 60, `gap after slow_down (${after}ms) should exceed the earlier gap (${before}ms) by about 100ms`);
    assert.ok(after >= 100, `gap after slow_down is at least 5s * scale (${after}ms)`);
  } finally {
    await fake.close();
  }
});

test("login: an expired code ends with a clear error and no pro.json", async () => {
  for (const cfg of [{ approveAfterPolls: null, expiresIn: 1 }, { approveAfterPolls: null, expireAfterPolls: 2 }]) {
    const fake = await startFakeProServer(cfg);
    try {
      const { home, root } = makeHome();
      const r = await mentalAsync(home, root, ["login", "--no-open", "--json"], env(fake));
      assert.equal(r.status, 1, JSON.stringify(cfg));
      const body = envelope(r);
      assert.equal(body.ok, false);
      assert.equal(body.error.code, "expired_token");
      assert.match(body.error.message, /expired/i);
      assert.equal(existsSync(proCredentialsPath(home)), false);
    } finally {
      await fake.close();
    }
  }
});

test("login: a denied code leaves no pro.json", async () => {
  const fake = await startFakeProServer({ approveAfterPolls: null, denyAfterPolls: 2 });
  try {
    const { home, root } = makeHome();
    const r = await mentalAsync(home, root, ["login", "--no-open", "--json"], env(fake));
    assert.equal(r.status, 1);
    assert.equal(envelope(r).error.code, "access_denied");
    assert.equal(existsSync(proCredentialsPath(home)), false);
  } finally {
    await fake.close();
  }
});

test("login --token validates against /v1/me and rejects a bad token", async () => {
  const fake = await startFakeProServer();
  try {
    const { home, root } = makeHome();
    const good = fake.issueDevice("acc_default00000000000", "scripted");
    const ok = await mentalAsync(home, root, ["login", "--token", good.token, "--json"], env(fake));
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(envelope(ok).data.device.name, "scripted");
    assert.equal(loadProCredentials(home).deviceId, good.device_id);

    const other = makeHome();
    const bad = await mentalAsync(other.home, other.root, ["login", "--token", `mtl_dev_${"A".repeat(32)}`, "--json"], env(fake));
    assert.equal(bad.status, 1);
    assert.equal(envelope(bad).error.code, "unauthorized");
    assert.equal(existsSync(proCredentialsPath(other.home)), false);

    const malformed = await mentalAsync(other.home, other.root, ["login", "--token", "nope", "--json"], env(fake));
    assert.equal(malformed.status, 2);
    assert.equal(envelope(malformed).error.code, "usage");
    assert.equal(fake.requests("GET", "/v1/me").length, 2, "a malformed token never reaches the server");
  } finally {
    await fake.close();
  }
});

test("login --approve approves another device's pending code", async () => {
  const fake = await startFakeProServer({ approveAfterPolls: null });
  try {
    const a = makeHome();
    const b = makeHome();
    loginHome(a.home, fake);
    const pending = startMental(b.home, b.root, ["login", "--no-open", "--json"], env(fake));
    const code = await (async () => {
      for (let i = 0; i < 200; i++) {
        const m = pending.stderr().match(/code ([A-Z]{4}-[A-Z]{4})/);
        if (m) return m[1];
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("no user code printed");
    })();
    const approve = await mentalAsync(a.home, a.root, ["login", "--approve", code.toLowerCase(), "--json"], env(fake));
    assert.equal(approve.status, 0, approve.stderr + approve.stdout);
    assert.equal(envelope(approve).data.approved, true);
    const done = await pending.done;
    assert.equal(done.status, 0, done.stderr);
    assert.ok(loadProCredentials(b.home));

    const bad = await mentalAsync(a.home, a.root, ["login", "--approve", "12", "--json"], env(fake));
    assert.equal(bad.status, 2);
    const loggedOut = makeHome();
    const nope = await mentalAsync(loggedOut.home, loggedOut.root, ["login", "--approve", code, "--json"], env(fake));
    assert.equal(envelope(nope).error.code, "not-logged-in");
  } finally {
    await fake.close();
  }
});

test("logout revokes the device and clears pro.json", async () => {
  const fake = await startFakeProServer();
  try {
    const { home, root } = makeHome();
    loginHome(home, fake);
    const r = await mentalAsync(home, root, ["logout", "--json"], env(fake));
    assert.equal(r.status, 0);
    assert.deepEqual(envelope(r).data, { loggedOut: true, revoked: true, all: false, profile: "default" });
    assert.equal(existsSync(proCredentialsPath(home)), false);
    assert.ok([...fake.state.devices.values()].every((d) => d.revokedAt));
    const again = envelope(await mentalAsync(home, root, ["logout", "--json"], env(fake)));
    assert.equal(again.data.loggedOut, false);
  } finally {
    await fake.close();
  }
});

test("logout clears pro.json even when the server is unreachable", async () => {
  const fake = await startFakeProServer();
  const { home, root } = makeHome();
  loginHome(home, fake);
  await fake.close();
  const r = await mentalAsync(home, root, ["logout", "--json"], env(fake));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(envelope(r).data, { loggedOut: true, revoked: false, all: false, profile: "default" });
  assert.equal(existsSync(proCredentialsPath(home)), false);
});

test("pro status with no credentials and no network", async () => {
  const { home, root } = makeHome();
  const r = await mentalAsync(home, root, ["pro", "status", "--json"], { MENTAL_PRO_SERVER: "http://127.0.0.1:1" });
  assert.equal(r.status, 0);
  assert.equal(envelope(r).data.loggedIn, false);
  const bad = await mentalAsync(home, root, ["pro", "nope", "--json"]);
  assert.equal(bad.status, 2);
});

test("client maps statuses to typed errors and sends the protocol headers", async () => {
  const fake = await startFakeProServer();
  try {
    const d = fake.issueDevice("acc_default00000000000");
    const client = createProClient({ server: fake.url, token: d.token });
    assert.equal((await client.me()).device.id, d.device_id);
    const seen = fake.requests("GET", "/v1/me")[0].headers;
    assert.equal(seen["x-mental-protocol"], "1");
    assert.equal(seen.authorization, `Bearer ${d.token}`);
    for (const [status, code] of [[401, "unauthorized"], [402, "pro_required"], [426, "upgrade_required"], [429, "rate_limited"], [500, "internal"]]) {
      fake.state.forceStatus = status;
      await assert.rejects(client.me(), (e) => e instanceof ProError && e.code === code && e.status === status, String(status));
    }
    fake.state.forceStatus = null;
    const forbidden = await createProClient({ server: fake.url, token: d.token }).push("prj_nope", []).catch((e) => e);
    assert.equal(forbidden.code, "forbidden");
    await fake.close();
    await assert.rejects(client.me(), (e) => e instanceof ProError && e.code === "network" && /Could not reach/.test(e.message));
  } finally {
    await fake.close().catch(() => {});
  }
});

test("client retries once on a reset socket, then reports the reset as a network error", async () => {
  const fake = await startFakeProServer();
  try {
    const d = fake.issueDevice("acc_default00000000000");
    const client = createProClient({ server: fake.url, token: d.token });
    fake.state.resetRequests = 1;
    assert.equal((await client.me()).device.id, d.device_id);
    assert.equal(fake.requests("GET", "/v1/me").length, 2, "one reset, one retry");
    fake.state.resetRequests = 2;
    await assert.rejects(client.me(), (e) => e instanceof ProError && e.code === "network" && /ECONNRESET|UND_ERR_SOCKET|other side closed/i.test(e.message));
    assert.equal(fake.requests("GET", "/v1/me").length, 4, "no second retry");
  } finally {
    await fake.close();
  }
});

test("server resolution: MENTAL_PRO_SERVER, then credentials, then the default", () => {
  assert.equal(resolveProServer({ MENTAL_PRO_SERVER: "http://127.0.0.1:9/" }, { server: "https://x.example" }), "http://127.0.0.1:9");
  assert.equal(resolveProServer({}, { server: "https://x.example/" }), "https://x.example");
  assert.equal(resolveProServer({}, null), "https://app.getmental.dev");
});

test("networkStatus lists the pro row, active only with valid credentials", () => {
  const { home } = makeHome();
  const row = () => networkStatus(home, null, {}).find((r) => r.id === "pro");
  assert.equal(row().network, true);
  assert.equal(row().active, false);
  assert.equal(row().off, "mental logout");
  assert.match(row().sends, /app\.getmental\.dev/);
  saveProCredentials(home, { server: "https://app.getmental.dev", deviceId: "dev_1", token: `mtl_dev_${"a".repeat(32)}` });
  assert.equal(row().active, true);
});

test("auth login, status and logout do what login, pro status and logout do", async () => {
  const fake = await startFakeProServer({ approveAfterPolls: 1 });
  try {
    const { home, root } = makeHome();
    const auth = (...args) => mentalAsync(home, root, ["auth", ...args, "--json"], env(fake));
    assert.equal(envelope(await auth("status")).data.loggedIn, false);
    const login = envelope(await auth("login", "--no-open", "--name", "laptop"));
    assert.equal(login.data.device.name, "laptop");
    assert.equal(loadProCredentials(home).server, fake.url);
    assert.equal(envelope(await auth("status")).data.loggedIn, true);
    assert.equal(envelope(await auth("logout")).data.revoked, true);
    assert.equal(existsSync(proCredentialsPath(home)), false);
  } finally {
    await fake.close();
  }
});

test("auth refuses an unknown command and a flag of another command", async () => {
  const { home, root } = makeHome();
  for (const args of [["auth"], ["auth", "toString"], ["auth", "login", "--all"], ["auth", "logout", "--name", "x"]]) {
    const r = await mentalAsync(home, root, [...args, "--json"], {});
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(envelope(r).error.code, "usage");
  }
});
