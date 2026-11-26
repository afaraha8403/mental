/**
 * End-to-end suite for Mental Pro M1 (plus the M2 project scenario, 13): the real CLI, the real Worker (`wrangler dev`, local D1 and
 * Durable Objects) and the real dashboard in Chromium. Run with `npm run e2e`.
 *
 * Tests run in order and share state (accounts, devices, the project). Scenario numbers follow the
 * M1 verification list; isolation (10), protocol (11) and accessibility (12) run before account
 * deletion (9) because deletion destroys the data they need.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { loadProCredentials, proCredentialsPath } from "../../bin/lib/pro.mjs";
import { envelope, makeHome, mentalAsync, readJournalBytes, sleep, startMental, waitFor, writeHopFile } from "../../test/pro-helpers.mjs";
import { startServer } from "./harness.mjs";

const rid = randomBytes(4).toString("hex");
const EMAIL1 = `one-${rid}@e2e.test`;
const EMAIL2 = `two-${rid}@e2e.test`;
const USER_CODE_RE = /([BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4})/;
const origin = () => `git@github.com:e2e/${randomBytes(6).toString("hex")}.git`;

/** @type {Awaited<ReturnType<typeof startServer>>} */
let server;
/** @type {import("playwright").Browser} */
let browser;
const spawned = [];
const s = /** @type {Record<string, any>} */ ({});

const base = () => server.base;
const cliEnv = (extra = {}) => ({ MENTAL_PRO_SERVER: base(), MENTAL_SKIP_UPDATE_CHECK: "1", MENTAL_PRO_BACKGROUND: "0", ...extra });
const cli = (h, args, extra) => mentalAsync(h.home, h.root, args, cliEnv(extra));
const cliJson = async (h, args, extra) => {
  const r = await cli(h, args, extra);
  return { r, env: envelope(r) };
};

/** HTTP against the Worker with a browser context's cookies. */
async function dash(ctx, method, path, body) {
  const r = await ctx.request.fetch(base() + path, {
    method,
    headers: { Origin: base(), "Content-Type": "application/json" },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON (SPA html)
  }
  return { status: r.status(), json, headers: r.headers() };
}

/** HTTP against the device API with a bearer token. */
async function deviceApi(token, method, path, { body, protocol = "1" } = {}) {
  const r = await fetch(base() + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "X-Mental-Protocol": protocol, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

/** Requests a magic link in the browser, reads it from the dev outbox and returns it. */
async function requestLink(page, email) {
  const before = (await server.outbox(email)).length;
  await page.goto(`${base()}/`);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  const msgs = await waitFor(async () => {
    const m = await server.outbox(email);
    return m.length > before ? m : null;
  }, { what: `mail to ${email}` });
  const link = /http:\/\/localhost:\d+\/auth\/verify\?token=mtl_lnk_[A-Za-z0-9]+/.exec(msgs[0].text)?.[0];
  assert.ok(link, `no sign-in link in mail: ${msgs[0].text}`);
  return link;
}

/** Full browser sign-in. Returns the context, page and the verify response body. */
async function signIn(email, viewport) {
  const ctx = await browser.newContext(viewport ? { viewport } : {});
  const page = await ctx.newPage();
  const link = await requestLink(page, email);
  await page.goto(link);
  await page.getByRole("heading", { name: "Confirm sign in" }).waitFor();
  const [resp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/auth/verify") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Sign in" }).click(),
  ]);
  const verify = await resp.json();
  await page.getByRole("navigation", { name: "Main" }).waitFor();
  return { ctx, page, verify };
}

/** Starts `mental login`, returns the CLI handle and the code it printed. */
async function startLogin(h, name) {
  const run = startMental(h.home, h.root, ["login", "--no-open", "--json", "--name", name], cliEnv());
  spawned.push(run.child);
  const code = await waitFor(() => USER_CODE_RE.exec(run.stderr())?.[1], { what: `user code for ${name}` });
  return { run, code };
}

/** Types a code into /device and approves it. Returns the page for further checks. */
async function approveInBrowser(page, code, expectName) {
  await page.goto(`${base()}/device`);
  const input = page.getByLabel("Code from your terminal");
  await input.click();
  await input.pressSequentially(code);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText(/Only approve if you just ran/).waitFor();
  assert.ok(await page.getByText(expectName, { exact: true }).isVisible(), "device name shown for review");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("heading", { name: "Device approved" }).waitFor();
}

/** Pairs a home through the browser and returns its credentials. */
async function pair(h, page, name) {
  const { run, code } = await startLogin(h, name);
  await approveInBrowser(page, code, name);
  const done = await run.done;
  assert.equal(done.status, 0, done.stderr);
  const out = JSON.parse(done.stdout);
  assert.equal(out.ok, true);
  return loadProCredentials(h.home);
}

/** Every hop section across the journal, keyed by file, for set comparison. */
function hopSet(h) {
  const out = [];
  for (const [name, latin1] of Object.entries(readJournalBytes(h.bundle))) {
    const text = Buffer.from(latin1, "latin1").toString("utf8");
    const body = text.replace(/\r\n/g, "\n").split(/^---\n[\s\S]*?\n---\n/m).pop();
    for (const sec of body.split(/^## /m).slice(1)) out.push(`${name}|${sec.trim()}`);
  }
  return out.sort();
}
const titles = (h) => hopSet(h).map((x) => x.split("\n")[0].replace(/^[^|]*\|\d\d:\d\d — /, ""));

async function journal(h, title, extra) {
  const { r, env } = await cliJson(h, ["journal", "--json", "--title", title, "--resume", `next after ${title}`], extra);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(env.ok, true);
}
async function sync(h, extra) {
  const { r, env } = await cliJson(h, ["sync", "--json"], extra);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(env.ok, true, r.stdout);
  return env.data;
}

before(async () => {
  server = await startServer();
  browser = await chromium.launch();
  s.origin = origin();
  s.A = makeHome({ origin: s.origin });
  s.B = makeHome({ origin: s.origin });
  s.C = makeHome({ origin: origin() });
  s.D = makeHome({ origin: origin() });
}, { timeout: 150_000 });

after(async () => {
  for (const c of spawned) {
    try {
      c.kill("SIGKILL");
    } catch {
      // already exited
    }
  }
  await browser?.close().catch(() => {});
  server?.stop();
  for (const k of ["A", "B", "C", "D", "M2"]) if (s[k]) rmSync(s[k].home, { recursive: true, force: true });
});

describe("Mental Pro M1 end to end", { concurrency: false }, () => {
  test("1. browser sign-in: GET never signs in, POST does, cookie is HttpOnly", async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const link = await requestLink(page, EMAIL1);
    await page.goto(link);
    await page.getByRole("heading", { name: "Confirm sign in" }).waitFor();
    assert.equal((await ctx.cookies()).find((c) => c.name === "__Host-mtl_ses"), undefined, "GET must not set a session");
    assert.equal((await dash(ctx, "GET", "/v1/dash/me")).status, 401, "GET of the link must not sign in");
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/auth/verify") && r.request().method() === "POST"),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    const verify = await resp.json();
    assert.equal(verify.ok, true);
    assert.equal(verify.account.email, EMAIL1);
    assert.equal(verify.account.created, true);
    await page.getByRole("navigation", { name: "Main" }).waitFor();
    const cookie = (await ctx.cookies()).find((c) => c.name === "__Host-mtl_ses");
    assert.ok(cookie, "session cookie set");
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.secure, true);
    assert.equal(cookie.sameSite, "Lax");
    assert.equal(await page.evaluate(() => document.cookie.includes("mtl_ses")), false, "script cannot read the cookie");
    const me = await dash(ctx, "GET", "/v1/dash/me");
    assert.equal(me.status, 200);
    assert.ok(me.json.entitlements.some((e) => e.feature === "pro"), "preview grant gives pro");
    // The link is single use.
    const replay = await ctx.request.fetch(`${base()}/auth/verify`, { method: "POST", headers: { Origin: base(), "Content-Type": "application/json" }, data: JSON.stringify({ token: link.split("token=")[1] }) });
    assert.equal(replay.status(), 401);
    for (const [path, heading] of [["/projects", "Projects"], ["/account", "Account"]]) {
      await page.goto(base() + path);
      await page.reload();
      await page.getByRole("heading", { name: heading, level: 1 }).waitFor();
      await page.getByRole("navigation", { name: "Main" }).waitFor();
    }
    s.ctx1 = ctx;
    s.page1 = page;
  });

  test("2. device A pairs through the browser and shows on the Devices page", async () => {
    const { run, code } = await startLogin(s.A, "e2e-device-A");
    await approveInBrowser(s.page1, code, "e2e-device-A");
    const done = await run.done;
    assert.equal(done.status, 0, done.stderr);
    const out = JSON.parse(done.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.data.device.name, "e2e-device-A");
    assert.equal(out.data.pro, true);
    const file = proCredentialsPath(s.A.home);
    assert.ok(existsSync(file), "pro.json exists");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const { env: st } = await cliJson(s.A, ["pro", "status", "--json"]);
    assert.equal(st.data.loggedIn, true);
    assert.equal(st.data.server, base());
    assert.equal(st.data.deviceId, out.data.device.id);
    s.devA = loadProCredentials(s.A.home);
    await s.page1.goto(`${base()}/`);
    await s.page1.getByRole("heading", { name: "e2e-device-A" }).waitFor();
    // A used code cannot be approved a second time.
    const again = await dash(s.ctx1, "POST", "/v1/dash/device/approve", { user_code: code });
    assert.equal(again.status, 409);
  });

  test("3. device B pairs with `mental login --approve` from device A", async () => {
    const { run, code } = await startLogin(s.B, "e2e-device-B");
    const { r, env } = await cliJson(s.A, ["login", "--approve", code, "--json"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(env.data.approved, true);
    const done = await run.done;
    assert.equal(done.status, 0, done.stderr);
    assert.equal(JSON.parse(done.stdout).data.device.name, "e2e-device-B");
    s.devB = loadProCredentials(s.B.home);
    assert.ok(s.devB.deviceId && s.devB.deviceId !== s.devA.deviceId);
    const devices = (await dash(s.ctx1, "GET", "/v1/dash/devices")).json.devices.map((d) => d.name).sort();
    assert.deepEqual(devices, ["e2e-device-A", "e2e-device-B"]);
  });

  test("4. two devices converge: same-day and other-day hops, no duplicates, no-op sync is byte-identical", async () => {
    // Round 1: A writes today (two hops) plus an older day; B pulls.
    await journal(s.A, "A round1 one");
    await journal(s.A, "A round1 two");
    writeHopFile(s.A.bundle, "2026-01-05", [{ time: "09:00", title: "A old day" }]);
    const a1 = await sync(s.A);
    assert.ok(a1.project.serverProjectId.startsWith("prj_"));
    assert.equal(a1.pushed, 3);
    const b1 = await sync(s.B);
    assert.equal(b1.pulled, 3, "B gets exactly A's hops");
    assert.equal(b1.pushed, 0);
    assert.deepEqual(titles(s.B), titles(s.A));
    assert.equal(b1.project.serverProjectId, a1.project.serverProjectId, "same origin links the same project");

    // Round 2: B writes the same day as A and a different day.
    await journal(s.B, "B round2 one");
    await journal(s.B, "B round2 two");
    writeHopFile(s.B.bundle, "2026-01-06", [{ time: "10:00", title: "B other day" }]);
    const b2 = await sync(s.B);
    assert.equal(b2.pushed, 3);
    const a2 = await sync(s.A);
    assert.equal(a2.pulled, 3);

    // Round 3: both write, then sync both twice.
    await journal(s.A, "A round3");
    await journal(s.B, "B round3");
    await sync(s.A);
    await sync(s.B);
    await sync(s.A);
    await sync(s.B);

    const setA = hopSet(s.A);
    const setB = hopSet(s.B);
    assert.deepEqual(setA, setB, "identical hop sets");
    assert.equal(new Set(titles(s.A)).size, titles(s.A).length, "no duplicate hops");
    assert.equal(setA.length, 8);
    for (const t of ["A round1 one", "A round1 two", "A old day", "B round2 one", "B round2 two", "B other day", "A round3", "B round3"]) {
      assert.ok(titles(s.A).includes(t), `A has ${t}`);
    }

    const bytesA = readJournalBytes(s.A.bundle);
    const bytesB = readJournalBytes(s.B.bundle);
    const na = await sync(s.A);
    const nb = await sync(s.B);
    assert.deepEqual([na.pushed, na.pulled, nb.pushed, nb.pulled], [0, 0, 0, 0]);
    assert.deepEqual(readJournalBytes(s.A.bundle), bytesA, "no-op sync changes zero bytes on A");
    assert.deepEqual(readJournalBytes(s.B.bundle), bytesB, "no-op sync changes zero bytes on B");
    s.projectId = na.project.serverProjectId;
  });

  test("5. background sync starts after a write, never waits, and runs at most once per 60 s", async () => {
    const env = cliEnv({ MENTAL_PRO_BACKGROUND: "1" });
    const t0 = Date.now();
    const w1 = await mentalAsync(s.A.home, s.A.root, ["journal", "--json", "--title", "BG one", "--resume", "next"], env);
    const elapsed = Date.now() - t0;
    assert.equal(w1.status, 0, w1.stderr);
    assert.ok(elapsed < 5000, `journal returned in ${elapsed} ms`);
    // The server must receive the hop without any foreground `mental sync` on A.
    await waitFor(async () => {
      await sync(s.B);
      return titles(s.B).includes("BG one");
    }, { timeout: 20000, step: 1000, what: "background push of 'BG one'" });
    // A second write inside the 60 s window must not spawn another sync.
    await mentalAsync(s.A.home, s.A.root, ["journal", "--json", "--title", "BG two", "--resume", "next"], env);
    await sleep(5000);
    await sync(s.B);
    assert.ok(!titles(s.B).includes("BG two"), "second write within 60 s was not pushed by a second background sync");
    // Foreground sync still delivers it: nothing was lost.
    await sync(s.A);
    await sync(s.B);
    assert.ok(titles(s.B).includes("BG two"));
    assert.deepEqual(hopSet(s.A), hopSet(s.B));
  });

  test("6. hops with a token or an absolute home path are held back and never reach B", async () => {
    const fakeToken = `ghp_${"a1B2".repeat(9)}`;
    writeHopFile(s.A.bundle, "2026-01-10", [
      { time: "10:00", title: "leaky token", body: `deploy key ${fakeToken}` },
      { time: "11:00", title: "leaky path", body: "see /home/someone/x for details" },
      { time: "12:00", title: "clean hop" },
    ]);
    const a = await sync(s.A);
    assert.equal(a.held.length, 2, JSON.stringify(a.held));
    assert.equal(a.pushed, 1, "only the clean hop is pushed");
    const { env: st } = await cliJson(s.A, ["pro", "status", "--json"]);
    assert.equal(st.data.held.length, 2);
    assert.deepEqual(st.data.held.map((h) => h.time).sort(), ["10:00", "11:00"]);
    await sync(s.B);
    const all = JSON.stringify(readJournalBytes(s.B.bundle));
    assert.ok(!all.includes("ghp_") && !all.includes("/home/someone"), "forbidden content never reached B's disk");
    assert.ok(titles(s.B).includes("clean hop"));
    const raw = await deviceApi(s.devB.token, "GET", `/v1/spaces/${s.projectId}/changes?since=0&limit=1000`);
    assert.equal(raw.status, 200);
    const wire = JSON.stringify(raw.json);
    assert.ok(!wire.includes("ghp_") && !wire.includes("/home/someone"), "forbidden content never reached the server");
  });

  test("7. revoking device B stops it at once, leaves its files alone, and A keeps syncing", async () => {
    const page = s.page1;
    await page.goto(`${base()}/`);
    await page.getByRole("button", { name: "Revoke e2e-device-B" }).click();
    await page.getByRole("button", { name: "Yes, revoke" }).click();
    const item = page.locator("li.item", { hasText: "e2e-device-B" });
    await item.locator(".badge.off").waitFor();
    const before = readJournalBytes(s.B.bundle);
    const { r, env } = await cliJson(s.B, ["sync", "--json"]);
    assert.notEqual(r.status, 0);
    assert.equal(env.ok, false);
    assert.equal(env.error.code, "unauthorized");
    assert.match(env.error.hint, /mental login/);
    assert.deepEqual(readJournalBytes(s.B.bundle), before, "B's local files untouched");
    assert.equal((await deviceApi(s.devB.token, "GET", "/v1/me")).status, 401);
    await journal(s.A, "A after revoke");
    const a = await sync(s.A);
    assert.equal(a.pushed, 1);
  });

  test("8. logout removes pro.json and revokes the device on the server", async () => {
    const { r, env } = await cliJson(s.A, ["logout", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(env.ok, true);
    assert.ok(!existsSync(proCredentialsPath(s.A.home)), "pro.json removed");
    assert.equal((await deviceApi(s.devA.token, "GET", "/v1/me")).status, 401);
    await s.page1.goto(`${base()}/`);
    const item = s.page1.locator("li.item", { hasText: "e2e-device-A" });
    await item.locator(".badge.off").waitFor();
    const { env: st } = await cliJson(s.A, ["pro", "status", "--json"]);
    assert.equal(st.data.loggedIn, false);
  });

  test("10. isolation: a second account sees nothing of account 1 and gets 403 on its project", async () => {
    const two = await signIn(EMAIL2, undefined);
    assert.equal(two.verify.account.created, true);
    s.ctx2 = two.ctx;
    s.page2 = two.page;
    s.devC = await pair(s.C, two.page, "e2e-device-C");
    const devs = (await dash(two.ctx, "GET", "/v1/dash/devices")).json.devices;
    assert.deepEqual(devs.map((d) => d.name), ["e2e-device-C"]);
    assert.deepEqual((await dash(two.ctx, "GET", "/v1/dash/projects")).json.projects, []);
    const one = (await dash(s.ctx1, "GET", "/v1/dash/projects")).json.projects;
    assert.ok(one.some((p) => p.id === s.projectId), "account 1 owns the project");
    assert.ok(!(await dash(s.ctx1, "GET", "/v1/dash/devices")).json.devices.some((d) => d.name === "e2e-device-C"));
    await two.page.goto(`${base()}/`);
    assert.equal(await two.page.getByText("e2e-device-A").count(), 0, "UI hides other account's devices");
    for (const [method, path, body] of [
      ["GET", `/v1/spaces/${s.projectId}/changes?since=0`],
      ["POST", `/v1/spaces/${s.projectId}/push`, { changes: [] }],
    ]) {
      const r = await deviceApi(s.devC.token, method, path, { body });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.json.error.code, "forbidden");
    }
    const list = await deviceApi(s.devC.token, "GET", `/v1/projects?origin=${encodeURIComponent(s.origin)}`);
    assert.deepEqual(list.json.projects, [], "project lookup by origin does not leak across accounts");
    // Account 2's session cannot approve account 1's devices or see its pending codes.
    assert.equal((await dash(two.ctx, "GET", "/v1/dash/device?user_code=BCDF-GHJK")).status, 404);
  });

  test("11. protocol 99 gets 426 and the CLI maps it to the update hint (direct call and via a rewriting proxy)", async () => {
    const direct = await deviceApi(s.devC.token, "GET", "/v1/me", { protocol: "99" });
    assert.equal(direct.status, 426);
    assert.equal(direct.json.error.code, "upgrade_required");
    // Real CLI through a tiny proxy that rewrites X-Mental-Protocol to 99.
    const proxy = createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = { ...req.headers, "x-mental-protocol": "99" };
      delete headers.host;
      delete headers.connection;
      delete headers["content-length"];
      const up = await fetch(base() + req.url, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks) });
      res.writeHead(up.status, { "Content-Type": "application/json" });
      res.end(await up.text());
    });
    await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
    const credFile = proCredentialsPath(s.C.home);
    const saved = readFileSync(credFile, "utf8");
    try {
      const url = `http://127.0.0.1:${proxy.address().port}`;
      // A stored token never follows MENTAL_PRO_SERVER: the override is ignored with a warning.
      const ignored = await cliJson(s.C, ["sync", "--json"], { MENTAL_PRO_SERVER: url });
      assert.equal(ignored.r.status, 0, ignored.r.stderr);
      assert.ok((ignored.env.warnings || []).some((w) => /MENTAL_PRO_SERVER/.test(w)), "override warning");
      // A stored server that answers 426 maps to the update hint.
      writeFileSync(credFile, JSON.stringify({ ...JSON.parse(saved), server: url }), { mode: 0o600 });
      const { r, env } = await cliJson(s.C, ["sync", "--json"]);
      assert.notEqual(r.status, 0);
      assert.equal(env.error.code, "upgrade_required");
      assert.match(env.error.hint, /npm i -g @balacode\/mental/);
    } finally {
      writeFileSync(credFile, saved, { mode: 0o600 });
      proxy.close();
    }
    // Without the proxy the same CLI works.
    assert.equal((await sync(s.C)).pushed, 0);
  });

  test("12. accessibility smoke: labels, keyboard use and a 390 px viewport", async () => {
    const mobile = { width: 390, height: 844 };
    const noOverflow = async (page, what) => {
      const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      assert.ok(sw <= iw, `${what}: horizontal scroll (${sw} > ${iw})`);
    };
    const labelled = async (page, what) => {
      const bad = await page.evaluate(() =>
        [...document.querySelectorAll("input, select, textarea")]
          .filter((el) => el.type !== "hidden" && !(el.labels && el.labels.length) && !el.getAttribute("aria-label") && !el.getAttribute("aria-labelledby"))
          .map((el) => el.outerHTML.slice(0, 80)),
      );
      assert.deepEqual(bad, [], `${what}: unlabeled controls`);
    };
    const axe = async (page, what) => {
      const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
      const serious = res.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""));
      assert.deepEqual(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), [], `${what}: axe`);
    };

    // Sign-in page, signed out, keyboard only.
    const out = await browser.newContext({ viewport: mobile });
    const p = await out.newPage();
    await p.goto(`${base()}/`);
    await p.getByRole("heading", { name: "Sign in", level: 1 }).waitFor();
    await labelled(p, "sign-in");
    await noOverflow(p, "sign-in");
    await axe(p, "sign-in");
    const before = (await server.outbox(`kb-${rid}@e2e.test`)).length;
    await p.keyboard.press("Tab"); // skip link
    await p.keyboard.press("Tab");
    for (let i = 0; i < 4 && !(await p.evaluate(() => document.activeElement?.id === "email")); i++) await p.keyboard.press("Tab");
    assert.equal(await p.evaluate(() => document.activeElement?.id), "email", "email field reachable by keyboard");
    await p.keyboard.type(`kb-${rid}@e2e.test`);
    await p.keyboard.press("Enter");
    await p.getByRole("heading", { name: "Check your email" }).waitFor();
    assert.equal((await server.outbox(`kb-${rid}@e2e.test`)).length, before + 1, "keyboard submit sent the link");
    await out.close();

    // Signed-in pages, as account 2, at 390 px.
    const ctx = await browser.newContext({ viewport: mobile, storageState: await s.ctx2.storageState() });
    const page = await ctx.newPage();
    await page.goto(`${base()}/device`);
    await page.getByRole("heading", { name: "Approve a device", level: 1 }).waitFor();
    await labelled(page, "device");
    await noOverflow(page, "device");
    await axe(page, "device");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("alert").waitFor(); // empty input shows an error, not a silent failure
    await page.goto(`${base()}/`);
    await page.getByRole("heading", { name: "e2e-device-C" }).waitFor();
    await labelled(page, "devices");
    await noOverflow(page, "devices");
    await axe(page, "devices");
    await page.getByRole("button", { name: "Rename e2e-device-C" }).click();
    await labelled(page, "devices (rename form)");
    await noOverflow(page, "devices (rename form)");
    await ctx.close();
  });

  test("13. (M2) projects: create, rename, export download, delete, in the browser", async () => {
    const page = s.page1;
    const h = makeHome({ origin: origin() });
    s.M2 = h;
    const creds = await pair(h, page, "e2e-device-M2");
    await page.goto(`${base()}/projects`);
    await page.getByRole("heading", { name: "Projects", level: 1 }).waitFor();

    await page.getByLabel("Project name").first().fill("e2e-made");
    await page.getByRole("button", { name: "Create project" }).click();
    const made = page.getByRole("heading", { name: "e2e-made", level: 2 });
    await made.waitFor();
    const list = (await dash(s.ctx1, "GET", "/v1/dash/projects")).json.projects;
    const project = list.find((p) => p.name === "e2e-made");
    assert.ok(project, "created project is listed by the API");
    assert.equal(project.kind, "repo");

    await page.getByRole("button", { name: "Rename e2e-made" }).click();
    const nameField = page.locator(`#name-${project.id}`);
    await nameField.fill("e2e-renamed");
    await page.getByRole("button", { name: "Save" }).click();
    await page.getByRole("heading", { name: "e2e-renamed", level: 2 }).waitFor();
    assert.ok((await dash(s.ctx1, "GET", "/v1/dash/projects")).json.projects.some((p) => p.name === "e2e-renamed"));

    // A device pushes a record, so the export has something to prove.
    const body = "m2 export body é";
    const hash = createHash("sha256").update(body).digest("hex");
    const pushed = await deviceApi(creds.token, "POST", `/v1/spaces/${project.id}/push`, {
      body: { changes: [{ key: "notes/m2.md", kind: "note", visibility: "private", base: null, hash, body }] },
    });
    assert.equal(pushed.status, 200, JSON.stringify(pushed.json));

    await page.goto(`${base()}/account`);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Export my data" }).click(),
    ]);
    assert.match(download.suggestedFilename(), /^mental-export-\d{4}-\d{2}-\d{2}\.json$/);
    const exported = JSON.parse(readFileSync(await download.path(), "utf8"));
    assert.equal(exported.account.emails[0].email, EMAIL1);
    const mine = exported.projects.find((p) => p.project.id === project.id);
    assert.ok(mine, "export lists the project");
    assert.equal(mine.project.name, "e2e-renamed");
    assert.deepEqual(mine.records.map((r) => [r.key, r.body, r.deleted]), [["notes/m2.md", body, false]]);

    await page.goto(`${base()}/projects`);
    await page.getByRole("button", { name: "Delete e2e-renamed" }).click();
    const confirmButton = page.getByRole("button", { name: "Delete project" });
    assert.equal(await confirmButton.isDisabled(), true, "delete needs the typed name");
    await page.getByLabel(/Type e2e-renamed to confirm/).fill("e2e-renamed");
    await confirmButton.click();
    await page.getByRole("heading", { name: "e2e-renamed", level: 2 }).waitFor({ state: "detached" });
    assert.ok(!(await dash(s.ctx1, "GET", "/v1/dash/projects")).json.projects.some((p) => p.id === project.id));
    assert.equal((await deviceApi(creds.token, "GET", `/v1/spaces/${project.id}/changes`)).status, 403, "the space is gone");
  });

  test("14. static assets served without the Worker carry the security headers", async () => {
    const html = await (await fetch(`${base()}/`)).text();
    const asset = /\/assets\/[^"]+\.js/.exec(html)?.[0];
    assert.ok(asset, "index.html references a hashed asset");
    for (const path of ["/", "/projects", "/account", asset]) {
      const res = await fetch(base() + path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'.*frame-ancestors 'none'/, `${path} CSP`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${path} nosniff`);
      assert.equal(res.headers.get("x-frame-options"), "DENY", `${path} frame options`);
      assert.match(res.headers.get("strict-transport-security") ?? "", /max-age=\d+/, `${path} HSTS`);
      assert.equal(res.headers.get("referrer-policy"), "no-referrer", `${path} referrer policy`);
    }
  });

  test("9. account deletion: tokens die, projects vanish, the same email starts a fresh account", async () => {
    const one = await signIn(EMAIL1, undefined);
    assert.equal(one.verify.account.created, false, "second sign-in finds the same account");
    const devD = await pair(s.D, one.page, "e2e-device-D");
    const d = await sync(s.D);
    const projects = (await dash(one.ctx, "GET", "/v1/dash/projects")).json.projects;
    assert.ok(projects.some((p) => p.id === d.project.serverProjectId));
    assert.ok(projects.some((p) => p.id === s.projectId));
    assert.equal((await deviceApi(devD.token, "GET", "/v1/me")).status, 200);

    await one.page.goto(`${base()}/account`);
    const del = one.page.getByRole("button", { name: "Delete my account" });
    assert.equal(await del.isDisabled(), true, "delete needs the typed confirmation");
    await one.page.getByLabel("Type DELETE to confirm").fill("DELETE");
    await del.click();
    await one.page.getByText("Your account and its data were deleted.").waitFor();

    assert.equal((await deviceApi(devD.token, "GET", "/v1/me")).status, 401, "device token dies with the account");
    assert.equal((await dash(one.ctx, "GET", "/v1/dash/me")).status, 401, "session dies with the account");
    const { env } = await cliJson(s.D, ["sync", "--json"]);
    assert.equal(env.error.code, "unauthorized");

    const again = await signIn(EMAIL1, undefined);
    assert.equal(again.verify.account.created, true, "same email gets a new account");
    assert.notEqual(again.verify.account.id, one.verify.account.id);
    assert.deepEqual((await dash(again.ctx, "GET", "/v1/dash/projects")).json.projects, []);
    assert.deepEqual((await dash(again.ctx, "GET", "/v1/dash/devices")).json.devices, []);
    // Account 2 is untouched by account 1's deletion.
    assert.equal((await deviceApi(s.devC.token, "GET", "/v1/me")).status, 200);
    await again.ctx.close();
    await one.ctx.close();
  });
});
