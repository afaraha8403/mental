import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { CATALOG as COMMANDS } from "../bin/lib/catalog.mjs";
import { cmdLogin } from "../bin/commands/login.mjs";
import * as proClient from "../bin/lib/pro-client.mjs";
const { createProClient, ProError, resolveProServer } = proClient;
const resolveStoredServer = (...a) => proClient.resolveStoredServer(...a);
import { loadProCredentials, proCredentialsPath } from "../bin/lib/pro.mjs";
import { insertHop, listLocalHops, parseHopWire } from "../bin/lib/pro-hops.mjs";
import { syncHops } from "../bin/lib/pro-sync.mjs";
import { CLI, gitEnv } from "./helpers.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { NO_BG, envelope, loginHome, makeHome, mentalAsync, startMental, writeHopFile } from "./pro-helpers.mjs";

const sha = (t) => createHash("sha256").update(t, "utf8").digest("hex");
const PRJ = "prj_" + "x".repeat(20);
const TOKEN = `mtl_dev_${"a".repeat(32)}`;
const syncArgs = (h, client, extra = {}) => ({
  home: h.home, env: { XDG_CACHE_HOME: join(h.home, ".cache") }, localId: h.id, root: h.bundle, gitRoot: h.root, serverProjectId: PRJ, client, ...extra,
});
const hopRow = (wire, seq) => ({ key: sha(wire), hash: sha(wire), kind: "hop", visibility: "private", body: wire, seq, deleted: false });

/** A throwaway HTTP server for hostile-server tests. */
async function rawServer(handler) {
  const hits = [];
  const srv = createServer((req, res) => {
    hits.push(req.url);
    handler(req, res, hits.length);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}`, hits, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }) };
}

// ---------------------------------------------------------------- C2

test("C2: any server URL must be https, or http on loopback; anything else is a usage error", () => {
  for (const ok of ["https://app.getmental.dev", "http://127.0.0.1:8787", "http://localhost:3", "http://[::1]:9/"]) {
    assert.doesNotThrow(() => resolveProServer({ MENTAL_PRO_SERVER: ok }, null), ok);
  }
  for (const bad of ["http://127.0.0.2:18787", "http://example.com", "ftp://x.example", "not a url", "http://localhost.evil.example", "http://127.0.0.1.evil.example", "javascript:alert(1)"]) {
    assert.throws(() => resolveProServer({ MENTAL_PRO_SERVER: bad }, null), (e) => e instanceof ProError && e.code === "usage", bad);
    assert.throws(() => resolveStoredServer({ MENTAL_PRO_SERVER: bad }, { server: "https://x.example" }), (e) => e instanceof ProError && e.code === "usage", bad);
  }
});

test("C2: a stored token goes only to the server saved in pro.json; a different override is ignored with a warning", () => {
  const creds = { server: "https://x.example/" };
  assert.deepEqual(resolveStoredServer({}, creds), { server: "https://x.example", warning: null });
  assert.equal(resolveStoredServer({ MENTAL_PRO_SERVER: "https://x.example" }, creds).warning, null);
  const r = resolveStoredServer({ MENTAL_PRO_SERVER: "http://127.0.0.1:9" }, creds);
  assert.equal(r.server, "https://x.example");
  assert.match(r.warning, /MENTAL_PRO_SERVER/);
});

test("C2: sync, pro status, logout and login --approve never send the stored token to an override server", async () => {
  const real = await startFakeProServer();
  const evil = await startFakeProServer();
  try {
    const h = makeHome();
    const d = loginHome(h.home, real);
    const env = { MENTAL_PRO_SERVER: evil.url, ...NO_BG };

    const sync = await mentalAsync(h.home, h.root, ["sync", "--json"], env);
    assert.equal(envelope(sync).ok, true, sync.stdout + sync.stderr);
    assert.ok(envelope(sync).warnings.some((w) => /MENTAL_PRO_SERVER/.test(w)), "JSON warnings entry");
    assert.match(sync.stderr, /MENTAL_PRO_SERVER/, "warning on stderr");

    const status = await mentalAsync(h.home, h.root, ["pro", "status", "--json"], env);
    assert.equal(envelope(status).data.server, real.url, "status shows the server the token goes to");
    assert.ok(envelope(status).warnings.length > 0);

    const approve = await mentalAsync(h.home, h.root, ["login", "--approve", "BCDF-GHJK", "--json"], env);
    assert.match(approve.stdout, /not_found|"ok":false/);

    const logout = await mentalAsync(h.home, h.root, ["logout", "--json"], env);
    assert.equal(envelope(logout).data.revoked, true, "revoked on the saved server");

    assert.equal(evil.state.log.length, 0, "the override server saw no request at all");
    assert.ok(real.requests("GET", "/v1/me").length + real.requests("POST", "/v1/projects").length > 0);
    for (const r of real.state.log) assert.ok(!r.headers.authorization || r.headers.authorization.endsWith(d.token));
  } finally {
    await real.close();
    await evil.close();
  }
});

test("C2: a bad override is a usage error and makes no request; a fresh login may use a valid override and rewrites pro.json", async () => {
  const real = await startFakeProServer();
  const other = await startFakeProServer({ approveAfterPolls: 1 });
  try {
    const h = makeHome();
    loginHome(h.home, real);
    const bad = await mentalAsync(h.home, h.root, ["sync", "--json"], { MENTAL_PRO_SERVER: "http://127.0.0.2:1", ...NO_BG });
    assert.equal(bad.status, 2);
    assert.equal(envelope(bad).error.code, "usage");
    assert.equal(real.state.log.length, 0);

    const badLogin = await mentalAsync(h.home, h.root, ["login", "--no-open", "--json"], { MENTAL_PRO_SERVER: "http://example.com", MENTAL_PRO_POLL_SCALE: "0.02" });
    assert.equal(badLogin.status, 2);
    assert.equal(envelope(badLogin).error.code, "usage");

    const fresh = await mentalAsync(h.home, h.root, ["login", "--no-open", "--json"], { MENTAL_PRO_SERVER: other.url, MENTAL_PRO_POLL_SCALE: "0.02" });
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(loadProCredentials(h.home).server, other.url);
    assert.equal(real.state.log.length, 0, "the old server got nothing, in particular not the old token");
    for (const r of other.state.log) assert.ok(!r.headers.authorization || !r.headers.authorization.includes(loadProCredentials(h.home).token) || r.path === "/v1/me");
  } finally {
    await real.close();
    await other.close();
  }
});

test("every device API call sends X-Mental-Protocol: 1 (the fake now answers 426 to any route without it)", async () => {
  const fake = await startFakeProServer({ approveAfterPolls: 1 });
  try {
    const h = makeHome();
    const login = await mentalAsync(h.home, h.root, ["login", "--no-open", "--json"], { MENTAL_PRO_SERVER: fake.url, MENTAL_PRO_POLL_SCALE: "0.02" });
    assert.equal(login.status, 0, login.stderr);
    writeHopFile(h.bundle, "2026-05-01", [{ time: "09:00", title: "one" }]);
    assert.equal(envelope(await mentalAsync(h.home, h.root, ["sync", "--json"], { MENTAL_PRO_SERVER: fake.url, ...NO_BG })).ok, true);
    const c = createProClient({ server: fake.url, token: loadProCredentials(h.home).token });
    await c.me();
    await c.listProjects(null);
    await c.deviceCode("x", "linux");
    await assert.rejects(c.deviceToken("mtl_dvc_x"), (e) => e.code === "expired_token");
    assert.ok(fake.state.log.length >= 8);
    for (const r of fake.state.log) assert.equal(r.headers["x-mental-protocol"], "1", r.path);
    const raw = await fetch(`${fake.url}/v1/device/code`, { method: "POST", body: "{}" });
    assert.equal(raw.status, 426, "positive control: the fixture enforces the header on unauthenticated routes too");
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- C6

test("C6: a server that always says more:true with a stuck last_seq cannot loop the pull", async () => {
  const h = makeHome();
  const wire = "2026-01-01\n10:00 loop\nx";
  const srv = await rawServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url.includes("/changes")) res.end(JSON.stringify({ ok: true, changes: [hopRow(wire, 1)], last_seq: 1, more: true }));
    else res.end('{"ok":true}');
  });
  try {
    const client = createProClient({ server: srv.url, token: TOKEN });
    const r = await Promise.race([syncHops(syncArgs(h, client)), new Promise((res) => setTimeout(() => res("LOOPING"), 5000))]);
    assert.notEqual(r, "LOOPING");
    assert.ok(srv.hits.length <= 5, `served ${srv.hits.length} requests`);
    assert.equal(r.pulled, 1);
  } finally {
    await srv.close();
  }
});

test("C6: at most 1,000 pages per sync, even when every page advances", async () => {
  const h = makeHome();
  let calls = 0;
  const client = { push: async () => ({ ok: true, results: [] }), changes: async (_p, since) => { calls += 1; return { ok: true, changes: [{ key: "n", hash: "n", kind: "note", body: "x", seq: since + 1, deleted: false }], last_seq: since + 1, more: true }; } };
  const r = await syncHops(syncArgs(h, client));
  assert.equal(calls, 1000);
  assert.equal(r.lastSeq, 1000, "progress up to the cap is kept");
});

test("C6: at most 256 MiB of pulled bodies per sync", async () => {
  const h = makeHome();
  const big = "y".repeat(1024 * 1024);
  let calls = 0;
  const client = { push: async () => ({ ok: true, results: [] }), changes: async (_p, since) => { calls += 1; return { ok: true, changes: [{ key: "n", hash: "n", kind: "note", body: big, seq: since + 1, deleted: false }], last_seq: since + 1, more: true }; } };
  await syncHops(syncArgs(h, client));
  assert.ok(calls <= 257, `made ${calls} calls`);
  assert.ok(calls >= 256);
});

test("C6: a response body over 8 MiB is cut off with response_too_large", async () => {
  let written = 0;
  const srv = await rawServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    const chunk = Buffer.alloc(1024 * 1024, "a");
    const pump = () => {
      while (written < 64 * 1024 * 1024) {
        written += chunk.length;
        if (!res.write(chunk)) return void res.once("drain", pump);
      }
      res.end();
    };
    pump();
  });
  try {
    const client = createProClient({ server: srv.url, token: TOKEN });
    await assert.rejects(client.me(), (e) => e instanceof ProError && e.code === "response_too_large");
    assert.ok(written < 64 * 1024 * 1024, "the client stopped reading instead of downloading everything");
  } finally {
    await srv.close();
  }
});

test("C6: control characters in a server error message are stripped before they reach the terminal", async () => {
  const srv = await rawServer((req, res) => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: { code: "bad\u001b[2Jcode", message: "\u001b[31mred\u001b[0m\u0007 line\nnext\u009b" } }));
  });
  try {
    const err = await createProClient({ server: srv.url, token: TOKEN }).me().catch((e) => e);
    assert.ok(err instanceof ProError);
    assert.doesNotMatch(err.message, /[\u0000-\u001f\u007f-\u009f]/);
    assert.doesNotMatch(err.code, /[\u0000-\u001f\u007f-\u009f]/);
    assert.match(err.message, /red/);
  } finally {
    await srv.close();
  }
});

test("C6: hop wire bodies with control characters are refused; tab and newline stay legal", () => {
  assert.ok(parseHopWire("2026-01-01\n10:00 fine\tgood\nbody\twith tab"));
  for (const bad of ["2026-01-01\n10:00 \u001b[31mred\nbody", "2026-01-01\n10:00 ok\nbody \u001b[2J", "2026-01-01\n10:00 ok\nbody\u0000", "2026-01-01\n10:00 ok\nbody\u0085x", "2026-01-01\n10:00 \u009bok\nb", "2026-01-01\n10:00 ok\nb\u007f"]) {
    assert.equal(parseHopWire(bad), null, JSON.stringify(bad));
  }
  const h = makeHome();
  assert.deepEqual(insertHop(h.bundle, "2026-01-01\n10:00 \u001b[31mred\nbody"), { added: false, invalid: true });
  assert.equal(existsSync(join(h.bundle, "journal")), false);
});

test("C6: pulled hostile hops are counted as rejected and never written (control chars, over 1 MiB)", async () => {
  const h = makeHome();
  const ansi = "2026-01-01\n10:00 \u001b[31mred\nbody";
  const nul = "2026-01-01\n11:00 ok\nbody\u0000";
  const huge = `2026-01-02\n10:00 big\n${"z".repeat(1024 * 1024 + 1)}`;
  const fine = "2026-01-03\n10:00 fine\nbody";
  const client = { push: async () => ({ ok: true, results: [] }), changes: async () => ({ ok: true, last_seq: 4, more: false, changes: [hopRow(ansi, 1), hopRow(nul, 2), hopRow(huge, 3), hopRow(fine, 4)] }) };
  const r = await syncHops(syncArgs(h, client));
  assert.equal(r.rejected, 3);
  assert.equal(r.pulled, 1);
  const files = existsSync(join(h.bundle, "journal")) ? readdirSync(join(h.bundle, "journal")) : [];
  assert.deepEqual(files, ["2026-01-03.md"]);
  assert.doesNotMatch(readFileSync(join(h.bundle, "journal", "2026-01-03.md"), "utf8"), /\u001b/);
});

test("C6: a 500 from changes is retried with smaller pages down to 50, then fails cleanly", async () => {
  const h = makeHome();
  const limits = [];
  const mk = (failures) => ({ push: async () => ({ ok: true, results: [] }), changes: async (_p, _s, { limit }) => { limits.push(limit); if (limits.length <= failures) throw new ProError("internal", "boom", { status: 500 }); return { ok: true, changes: [], last_seq: 0, more: false }; } });
  await syncHops(syncArgs(h, mk(1)));
  assert.deepEqual(limits, [500, 125]);
  limits.length = 0;
  await assert.rejects(syncHops(syncArgs(h, mk(99))), (e) => e instanceof ProError && e.status === 500);
  assert.deepEqual(limits, [500, 125, 50], "never without an end");
  limits.length = 0;
  await syncHops(syncArgs(h, mk(1), { pageLimit: 60 }));
  assert.deepEqual(limits, [60, 50], "never below the floor of 50");
});

test("C6: against the fake, a 500 above limit 250 recovers by halving", async () => {
  const fake = await startFakeProServer();
  try {
    const h = makeHome();
    const d = loginHome(h.home, fake);
    fake.state.changes500AboveLimit = 250;
    const client = createProClient({ server: fake.url, token: d.token });
    const { project } = await client.createProject({ name: "p", kind: "repo", origin: "github.com/x/y" });
    const r = await syncHops({ ...syncArgs(h, client), serverProjectId: project.id });
    assert.equal(r.pulled, 0);
    assert.deepEqual(fake.requests("GET", "/v1/spaces").map((q) => new URLSearchParams(q.query).get("limit")), ["500", "125"]);
  } finally {
    await fake.close();
  }
});

test("C6: pages that end early on the server byte budget are followed to the end", async () => {
  const fake = await startFakeProServer();
  try {
    const a = makeHome();
    const b = makeHome();
    loginHome(a.home, fake);
    loginHome(b.home, fake);
    writeHopFile(a.bundle, "2026-05-01", [1, 2, 3, 4, 5].map((n) => ({ time: `0${n}:00`, title: `hop ${n}` })));
    const env = { MENTAL_PRO_SERVER: fake.url, ...NO_BG };
    assert.equal(envelope(await mentalAsync(a.home, a.root, ["sync", "--json"], env)).data.pushed, 5);
    fake.state.changesByteBudget = 1;
    const r = envelope(await mentalAsync(b.home, b.root, ["sync", "--json"], env));
    assert.equal(r.data.pulled, 5);
    assert.equal(listLocalHops(b.bundle).length, 5);
    assert.ok(fake.requests("GET", "/v1/spaces").length >= 5);
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- quota

test("quota_exceeded: reported by sync and pro status, one push only, local data untouched", async () => {
  const fake = await startFakeProServer();
  try {
    const h = makeHome();
    loginHome(h.home, fake);
    writeHopFile(h.bundle, "2026-05-01", [1, 2, 3, 4, 5].map((n) => ({ time: `0${n}:00`, title: `hop ${n}` })));
    const before = readFileSync(join(h.bundle, "journal", "2026-05-01.md"), "utf8");
    fake.state.quota = 2;
    const env = { MENTAL_PRO_SERVER: fake.url, ...NO_BG };
    const r = envelope(await mentalAsync(h.home, h.root, ["sync", "--json"], env));
    assert.equal(r.ok, true);
    assert.equal(r.data.pushed, 2);
    assert.equal(r.data.rejected, 3);
    assert.equal(r.data.quotaExceeded.count, 3);
    assert.equal(r.data.quotaExceeded.keys.length, 3);
    assert.equal(fake.requests("POST", "/v1/spaces").length, 1, "no retry loop");
    assert.equal(readFileSync(join(h.bundle, "journal", "2026-05-01.md"), "utf8"), before, "local data never deleted");

    const text = await mentalAsync(h.home, h.root, ["sync"], env);
    assert.match(text.stdout, /quota/i);
    assert.equal(fake.requests("POST", "/v1/spaces").length, 2, "the next sync tries once more, never in a loop");

    const status = await mentalAsync(h.home, h.root, ["pro", "status"], env);
    assert.match(status.stdout, /quota/i);
    assert.match(status.stdout, /3/);
    const sj = envelope(await mentalAsync(h.home, h.root, ["pro", "status", "--json"], env));
    assert.equal(sj.data.lastSync.quotaExceeded.count, 3);
    assert.ok(sj.data.lastSync.quotaExceeded.keys.every((k) => /^[0-9a-f]{64}$/.test(k)));
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- C14

test("C14: login help and the bad-token hint recommend `--token -`", async () => {
  assert.match(COMMANDS.login.usage, /--token -/);
  assert.match(COMMANDS.login.flags.find((f) => f.name === "token").summary, /stdin/i);
  assert.match(COMMANDS.login.flags.find((f) => f.name === "token").summary, /process list|recommended|visible/i);
  const h = makeHome();
  const r = await mentalAsync(h.home, h.root, ["login", "--token", "nope", "--json"], { MENTAL_PRO_SERVER: "http://127.0.0.1:9" });
  assert.equal(r.status, 2);
  assert.match(envelope(r).error.hint, /--token -/);
});

test("C14: `login --token -` reads the token from stdin; a token on the command line gets a warning", async () => {
  const fake = await startFakeProServer();
  try {
    const h = makeHome();
    const d = fake.issueDevice("acc_default00000000000", "piped");
    const run = (args, stdin) => {
      const child = spawn(process.execPath, [CLI, ...args], { cwd: h.root, env: { ...gitEnv(h.home), MENTAL_PRO_SERVER: fake.url, ...NO_BG }, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (x) => (out += x));
      child.stderr.on("data", (x) => (err += x));
      child.stdin.end(stdin);
      return new Promise((res) => child.on("close", (status) => res({ status, stdout: out, stderr: err })));
    };
    const piped = await run(["login", "--token", "-", "--json"], `${d.token}\n`);
    assert.equal(piped.status, 0, piped.stderr + piped.stdout);
    assert.equal(loadProCredentials(h.home).token, d.token);
    assert.equal(envelope(piped).warnings, undefined, "no warning when the token is piped");
    assert.doesNotMatch(piped.stdout + piped.stderr, /mtl_dev_/);

    const d2 = fake.issueDevice("acc_default00000000000", "argv");
    const argv = await mentalAsync(h.home, h.root, ["login", "--token", d2.token, "--json"], { MENTAL_PRO_SERVER: fake.url, ...NO_BG });
    assert.equal(argv.status, 0, argv.stderr);
    assert.ok(envelope(argv).warnings.some((w) => /--token -/.test(w)));
    assert.match(argv.stderr, /--token -/);
  } finally {
    await fake.close();
  }
});

test("C14: a failed owner-only ACL on pro.json is a warning (stderr + JSON warnings), not silence", async () => {
  const fake = await startFakeProServer();
  try {
    const h = makeHome();
    const d = fake.issueDevice("acc_default00000000000", "acl");
    let err = "";
    let out = "";
    const sink = (set) => ({ write: (s) => void set(s) });
    const code = await cmdLogin(
      { home: h.home, env: { MENTAL_PRO_SERVER: fake.url }, json: true, flags: { token: d.token } },
      { stdout: sink((s) => (out += s)), stderr: sink((s) => (err += s)), saveCredentials: (home) => ({ path: proCredentialsPath(home), aclApplied: false }) },
    );
    assert.equal(code, 0);
    assert.ok(JSON.parse(out).warnings.some((w) => /owner-only|permissions|ACL/i.test(w)));
    assert.match(err, /owner-only|permissions|ACL/i);
  } finally {
    await fake.close();
  }
});

// ---------------------------------------------------------------- re-audit: hostile seq

const BAD_SEQS = [["1e300", 1e300], ["negative", -1], ["string", "12"], ["fraction", 1.5], ["null", null], ["unsafe integer", 2 ** 53]];
const { openLedger } = await import("../bin/lib/pro-ledger.mjs");
const ledgerOf = (h) => openLedger(h.home, h.id, PRJ, { XDG_CACHE_HOME: join(h.home, ".cache") });

for (const [name, bad] of BAD_SEQS) {
  test(`re-audit: a pulled change with a ${name} seq is a malformed response; cursor and ledger stay clean`, async () => {
    const h = makeHome();
    const wire = "2026-01-01\n10:00 hostile\nx";
    const client = { push: async () => ({ ok: true, results: [] }), changes: async () => ({ ok: true, changes: [hopRow(wire, 3), hopRow(wire + "y", bad)], last_seq: 3, more: false }) };
    await assert.rejects(syncHops(syncArgs(h, client)), (e) => e instanceof ProError && e.code === "bad_response");
    const l = ledgerOf(h);
    try {
      assert.equal(l.lastSeq(), 0);
      assert.equal(l.all().size, 0);
    } finally {
      l.close();
    }
    assert.equal(existsSync(join(h.bundle, "journal", "2026-01-01.md")), false, "nothing from the bad page is applied");
  });

  test(`re-audit: a pull page with a ${name} last_seq is a malformed response; the cursor stays`, async () => {
    const h = makeHome();
    const client = { push: async () => ({ ok: true, results: [] }), changes: async () => ({ ok: true, changes: [], last_seq: bad, more: false }) };
    await assert.rejects(syncHops(syncArgs(h, client)), (e) => e instanceof ProError && e.code === "bad_response");
    const l = ledgerOf(h);
    try {
      assert.equal(l.lastSeq(), 0);
    } finally {
      l.close();
    }
  });

  test(`re-audit: a push result with a ${name} seq is a malformed response; no ledger row is written`, async () => {
    const h = makeHome();
    writeHopFile(h.bundle, "2026-02-02", [{ time: "09:00", title: "Local hop" }]);
    const client = {
      push: async (_p, batch) => ({ ok: true, results: batch.map((c) => ({ key: c.key, status: "ok", seq: bad })) }),
      changes: async () => ({ ok: true, changes: [], last_seq: 0, more: false }),
    };
    await assert.rejects(syncHops(syncArgs(h, client)), (e) => e instanceof ProError && e.code === "bad_response");
    const l = ledgerOf(h);
    try {
      assert.equal(l.all().size, 0);
      assert.equal(l.lastSeq(), 0);
    } finally {
      l.close();
    }
  });
}

test("re-audit: a real HTTP server answering seq 1e300 cannot poison the stored cursor", async () => {
  const h = makeHome();
  const wire = "2026-01-01\n10:00 loop\nx";
  const srv = await rawServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url.includes("/changes")) res.end('{"ok":true,"changes":[],"last_seq":1e300,"more":false}');
    else res.end('{"ok":true,"results":[]}');
  });
  try {
    const client = createProClient({ server: srv.url, token: TOKEN });
    await assert.rejects(syncHops(syncArgs(h, client)), (e) => e instanceof ProError && e.code === "bad_response");
    const l = ledgerOf(h);
    try {
      assert.equal(l.lastSeq(), 0);
    } finally {
      l.close();
    }
  } finally {
    await srv.close();
  }
});
