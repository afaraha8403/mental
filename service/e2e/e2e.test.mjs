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
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { loadProCredentials, proCredentialsPath } from "../../bin/lib/pro.mjs";
import { git, initRepo, tempDir, tempHome } from "../../test/helpers.mjs";
import { projectSliceDir, resolveOrCreateBinding } from "../../bin/lib/bindings.mjs";
import { envelope, makeHome, mentalAsync, readJournalBytes, sleep, startMental, waitFor, writeHopFile } from "../../test/pro-helpers.mjs";
import { conceptText } from "../../test/pro-concept-helpers.mjs";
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

/** Clicks "Continue with GitHub" on the page that is open and authorizes as `login` on the fake GitHub consent page. */
async function continueWithGitHub(page, login) {
  await page.getByRole("link", { name: "Continue with GitHub" }).click();
  await page.getByRole("heading", { name: "Authorize Mental" }).waitFor();
  const [callback] = await Promise.all([
    page.waitForRequest((r) => r.url().startsWith(`${base()}/auth/github/callback`)),
    page.getByRole("button", { name: login === null ? "Cancel" : `Authorize as ${login}`, exact: true }).click(),
  ]);
  await page.waitForLoadState("networkidle");
  return callback.url();
}

/** The fake GitHub user whose login is the local part of `email` and whose primary address is `email`. Added on first use. */
function gitHubUser(email) {
  const login = email.split("@")[0];
  return server.github.fake.user(login) ?? server.github.fake.addUser({ login, email });
}

const seenAccounts = new Set();

/** Full browser sign-in through GitHub. Returns the context, the page and the account; `created` is true for a new account. */
async function signIn(email, viewport, { pro = true } = {}) {
  const ctx = await browser.newContext(viewport ? { viewport } : {});
  const page = await ctx.newPage();
  await page.goto(`${base()}/`);
  await continueWithGitHub(page, gitHubUser(email).login);
  // On a phone the navigation sits in the closed menu, so the Menu button is what shows you are signed in.
  if (viewport && viewport.width < 900) await page.getByRole("button", { name: "Menu" }).waitFor();
  else await page.getByRole("navigation", { name: "Main" }).waitFor();
  const { id } = (await dash(ctx, "GET", "/v1/dash/me")).json.account;
  const created = !seenAccounts.has(id);
  seenAccounts.add(id);
  // A new account has no Pro; grant it explicitly (see harness grantPro).
  if (pro && created) server.grantPro(email);
  return { ctx, page, account: { id, email, created } };
}

/** Starts `mental login`, returns the CLI handle and the code it printed. */
async function startLogin(h, name, extraArgs = []) {
  const run = startMental(h.home, h.root, ["login", "--no-open", "--json", "--name", name, ...extraArgs], cliEnv());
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
  for (const v of Object.values(s)) if (v && typeof v === "object" && typeof v.home === "string") rmSync(v.home, { recursive: true, force: true });
});

describe("Mental Pro M1 end to end", { concurrency: false }, () => {
  test("1. browser sign-in through GitHub: starting it signs nobody in, finishing it does, cookie is HttpOnly", async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${base()}/`);
    await page.getByRole("link", { name: "Continue with GitHub" }).click();
    await page.getByRole("heading", { name: "Authorize Mental" }).waitFor();
    assert.equal((await ctx.cookies()).find((c) => c.name === "__Host-mtl_ses"), undefined, "starting the sign-in must not set a session");
    assert.equal((await dash(ctx, "GET", "/v1/dash/me")).status, 401, "starting the sign-in must not sign in");
    await page.goto(`${base()}/`);
    await continueWithGitHub(page, gitHubUser(EMAIL1).login);
    await page.getByRole("navigation", { name: "Main" }).waitFor();
    const cookie = (await ctx.cookies()).find((c) => c.name === "__Host-mtl_ses");
    assert.ok(cookie, "session cookie set");
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.secure, true);
    assert.equal(cookie.sameSite, "Lax");
    assert.equal(await page.evaluate(() => document.cookie.includes("mtl_ses")), false, "script cannot read the cookie");
    const me = await dash(ctx, "GET", "/v1/dash/me");
    assert.equal(me.status, 200);
    assert.equal(me.json.account.emails[0].email, EMAIL1);
    seenAccounts.add(me.json.account.id);
    assert.deepEqual(me.json.entitlements, [], "a new account has no entitlement");
    assert.equal(me.json.pro.active, false, "a new account has no Pro");
    server.grantPro(EMAIL1);
    assert.equal((await dash(ctx, "GET", "/v1/dash/me")).json.pro.active, true, "an explicit grant gives Pro");
    for (const [path, heading] of [["/projects", "Projects"], ["/settings", "Settings"]]) {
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
    await s.page1.goto(`${base()}/devices`);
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
    await page.goto(`${base()}/devices`);
    await page.getByRole("button", { name: "Revoke e2e-device-B" }).click();
    await page.getByRole("button", { name: "Yes, revoke" }).click();
    const item = page.locator("li.item", { hasText: "e2e-device-B" });
    await item.locator(".badge.danger").waitFor();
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
    await s.page1.goto(`${base()}/devices`);
    // Device B shows "Approved by e2e-device-A", so match the item by its own heading, not by any text.
    const item = s.page1.locator("li.item").filter({ has: s.page1.getByRole("heading", { name: "e2e-device-A", exact: true }) });
    await item.locator(".badge.danger").waitFor();
    const { env: st } = await cliJson(s.A, ["pro", "status", "--json"]);
    assert.equal(st.data.loggedIn, false);
  });

  test("10. isolation: a second account sees nothing of account 1 and gets 403 on its project", async () => {
    const two = await signIn(EMAIL2, undefined);
    assert.equal(two.account.created, true);
    s.ctx2 = two.ctx;
    s.page2 = two.page;
    s.devC = await pair(s.C, two.page, "e2e-device-C");
    const devs = (await dash(two.ctx, "GET", "/v1/dash/devices")).json.devices;
    assert.deepEqual(devs.map((d) => d.name), ["e2e-device-C"]);
    assert.deepEqual((await dash(two.ctx, "GET", "/v1/dash/projects")).json.projects, []);
    const one = (await dash(s.ctx1, "GET", "/v1/dash/projects")).json.projects;
    assert.ok(one.some((p) => p.id === s.projectId), "account 1 owns the project");
    assert.ok(!(await dash(s.ctx1, "GET", "/v1/dash/devices")).json.devices.some((d) => d.name === "e2e-device-C"));
    await two.page.goto(`${base()}/devices`);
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
      const stored = JSON.parse(saved);
      const pointed = { ...stored, profiles: Object.fromEntries(Object.entries(stored.profiles).map(([n, pr]) => [n, { ...pr, server: url }])) };
      writeFileSync(credFile, JSON.stringify(pointed), { mode: 0o600 });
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
    const onGitHubLink = () => p.evaluate(() => document.activeElement?.textContent?.trim() === "Continue with GitHub");
    for (let i = 0; i < 6 && !(await onGitHubLink()); i++) await p.keyboard.press("Tab");
    assert.ok(await onGitHubLink(), "the GitHub link is reachable by keyboard");
    await p.keyboard.press("Enter");
    await p.getByRole("heading", { name: "Authorize Mental" }).waitFor();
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
    await page.goto(`${base()}/devices`);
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

    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").first().fill("e2e-made");
    await page.getByRole("button", { name: "Create project" }).click();
    const made = page.getByRole("link", { name: /e2e-made/ });
    await made.waitFor();
    const list = (await dash(s.ctx1, "GET", "/v1/dash/projects")).json.projects;
    const project = list.find((p) => p.name === "e2e-made");
    assert.ok(project, "created project is listed by the API");
    assert.equal(project.kind, "repo");

    await made.click();
    await page.getByRole("heading", { name: "e2e-made", level: 1 }).waitFor();
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByLabel("Project name").fill("e2e-renamed");
    await page.getByRole("button", { name: "Save name" }).click();
    await page.getByText("Renamed to e2e-renamed.").waitFor();
    await page.getByRole("heading", { name: "e2e-renamed", level: 1 }).waitFor();
    assert.ok((await dash(s.ctx1, "GET", "/v1/dash/projects")).json.projects.some((p) => p.name === "e2e-renamed"));

    // A device pushes a record, so the export has something to prove.
    const body = "m2 export body é";
    const hash = createHash("sha256").update(body).digest("hex");
    const pushed = await deviceApi(creds.token, "POST", `/v1/spaces/${project.id}/push`, {
      body: { changes: [{ key: "notes/m2.md", kind: "note", visibility: "private", base: null, hash, body }] },
    });
    assert.equal(pushed.status, 200, JSON.stringify(pushed.json));

    await page.goto(`${base()}/settings/data`);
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

    await page.goto(`${base()}/projects/${project.id}`);
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Delete project" }).click();
    const confirmButton = page.getByRole("dialog").getByRole("button", { name: "Delete project" });
    assert.equal(await confirmButton.isDisabled(), true, "delete needs the typed name");
    await page.getByLabel(/Type e2e-renamed to confirm/).fill("e2e-renamed");
    await confirmButton.click();
    await page.getByRole("heading", { name: "Projects", level: 1 }).waitFor();
    await page.getByRole("link", { name: /e2e-renamed/ }).waitFor({ state: "detached" });
    assert.ok(!(await dash(s.ctx1, "GET", "/v1/dash/projects")).json.projects.some((p) => p.id === project.id));
    assert.equal((await deviceApi(creds.token, "GET", `/v1/spaces/${project.id}/changes`)).status, 403, "the space is gone");
  });

  test("14. static assets served without the Worker carry the security headers", async () => {
    const html = await (await fetch(`${base()}/`)).text();
    const asset = /\/assets\/[^"]+\.js/.exec(html)?.[0];
    assert.ok(asset, "index.html references a hashed asset");
    for (const path of ["/", "/projects", "/settings", asset]) {
      const res = await fetch(base() + path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'.*frame-ancestors 'none'/, `${path} CSP`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${path} nosniff`);
      assert.equal(res.headers.get("x-frame-options"), "DENY", `${path} frame options`);
      assert.match(res.headers.get("strict-transport-security") ?? "", /max-age=\d+/, `${path} HSTS`);
      assert.equal(res.headers.get("referrer-policy"), "no-referrer", `${path} referrer policy`);
    }
  });

  test("9. account deletion: tokens die, projects vanish, the same GitHub user starts a fresh account", async () => {
    const one = await signIn(EMAIL1, undefined);
    assert.equal(one.account.created, false, "second sign-in finds the same account");
    const devD = await pair(s.D, one.page, "e2e-device-D");
    const d = await sync(s.D);
    const projects = (await dash(one.ctx, "GET", "/v1/dash/projects")).json.projects;
    assert.ok(projects.some((p) => p.id === d.project.serverProjectId));
    assert.ok(projects.some((p) => p.id === s.projectId));
    assert.equal((await deviceApi(devD.token, "GET", "/v1/me")).status, 200);

    await one.page.goto(`${base()}/settings/data`);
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
    assert.equal(again.account.created, true, "the same GitHub user gets a new account");
    assert.notEqual(again.account.id, one.account.id);
    assert.deepEqual((await dash(again.ctx, "GET", "/v1/dash/projects")).json.projects, []);
    assert.deepEqual((await dash(again.ctx, "GET", "/v1/dash/devices")).json.devices, []);
    // Account 2 is untouched by account 1's deletion.
    assert.equal((await deviceApi(s.devC.token, "GET", "/v1/me")).status, 200);
    await again.ctx.close();
    await one.ctx.close();
  });
});

const ALI_EMAIL = `ali-${rid}@e2e.test`;
const PAUL_EMAIL = `paul-${rid}@e2e.test`;
const SAM_EMAIL = `sam-${rid}@e2e.test`;
const TEAM_ORIGIN = `github.com/e2e/team-${rid}`;
const MOBILE = { width: 390, height: 844 };
const INVITE_LINK_RE = /http:\/\/localhost:\d+\/join\/mtl_inv_[A-Za-z0-9]{32}/;
const JOIN_TICKET_RE = /mtl_join_[A-Za-z0-9]{32}/;

/** Records of one project as one device sees them over the real device API. */
async function deviceChanges(token, projectId) {
  const r = await deviceApi(token, "GET", `/v1/spaces/${projectId}/changes?since=0`);
  return r;
}

/** Every file below `dir` as sorted POSIX-relative paths, or [] when it does not exist. */
function filesUnder(dir) {
  const out = [];
  const walk = (abs, rel) => {
    let entries = [];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(abs, e.name), next);
      else out.push(next);
    }
  };
  walk(dir, "");
  return out.sort();
}

/** The bytes of every synced-kind file in a bundle, for before/after comparison. */
function bundleBytes(h) {
  const out = {};
  for (const d of ["decisions", "attention", "notes"]) {
    for (const f of filesUnder(join(h.bundle, d))) out[`${d}/${f}`] = readFileSync(join(h.bundle, d, f), "latin1");
  }
  return out;
}

const overlayDir = (h, projectId, authorId) => join(h.home, ".cache", "mental", "pro", projectId, "peers", authorId);

/** axe at wcag2a/2aa: fails on serious or critical violations. */
async function axeCheck(page, what) {
  const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const serious = res.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""));
  assert.deepEqual(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), [], `${what}: axe`);
}
async function noOverflow(page, what) {
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(sw <= iw, `${what}: horizontal scroll (${sw} > ${iw})`);
}

/** Creates an invite for `email` through the dashboard API of a signed-in context. Returns `{ id, link, code }`. */
async function inviteVia(ctx, teamId, email, projectIds = [], role = "member") {
  const r = await dash(ctx, "POST", `/v1/dash/teams/${teamId}/invites`, { email, role, project_ids: projectIds });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const link = r.json.invite.link;
  return { id: r.json.invite.id, link, code: link.split("/join/")[1] };
}

describe("Mental Pro M3 end to end", { concurrency: false }, () => {
  test("15. team setup in the browser: display name, team, team project with origin, role controls", async () => {
    const ali = await signIn(ALI_EMAIL, undefined);
    s.ali = ali;
    const page = ali.page;
    await page.goto(`${base()}/settings`);
    await page.getByLabel("Display name").fill("Ali");
    await page.getByRole("button", { name: "Save name" }).click();
    await page.getByText("Name saved.").waitFor();
    assert.equal((await dash(ali.ctx, "GET", "/v1/dash/me")).json.account.display_name, "Ali");

    await page.goto(`${base()}/teams`);
    await page.getByRole("button", { name: "New team" }).click();
    await page.getByLabel("Team name").fill("E2E Team");
    await page.getByRole("button", { name: "Create team" }).click();
    await page.getByText("Created E2E Team.").waitFor();
    await page.getByRole("link", { name: "E2E Team" }).click();
    await page.getByRole("heading", { name: "E2E Team", level: 1 }).waitFor();
    s.teamId = /\/teams\/(team_[A-Za-z0-9]+)/.exec(page.url())[1];
    const teams = (await dash(ali.ctx, "GET", "/v1/dash/teams")).json.teams;
    assert.deepEqual(teams.map((t) => [t.id, t.name, t.role]), [[s.teamId, "E2E Team", "owner"]]);

    // The owner sees every admin tab.
    for (const name of ["Members", "Projects", "Settings"]) await page.getByRole("tab", { name }).waitFor();
    assert.equal(await page.getByRole("tab", { name: "Invites" }).count(), 0, "invites live on the Members tab now");
    await page.getByRole("tab", { name: "Projects" }).click();
    await page.getByLabel("Project name").fill("Team App");
    await page.getByLabel("Repository origin (optional)").fill(TEAM_ORIGIN);
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByText("Created Team App.").waitFor();
    await page.getByText(TEAM_ORIGIN, { exact: true }).waitFor();

    const detail = (await dash(ali.ctx, "GET", `/v1/dash/teams/${s.teamId}`)).json;
    assert.equal(detail.team.role, "owner");
    assert.equal(detail.team.pro.active, true);
    assert.equal(detail.team.pro.source, "owner", "the team holds Pro through its owner");
    assert.equal(detail.projects.length, 1);
    const project = detail.projects[0];
    assert.equal(project.name, "Team App");
    assert.deepEqual(project.origins, [TEAM_ORIGIN]);
    assert.equal(project.join_policy, "admin");
    assert.equal(project.my_role, "maintainer");
    assert.equal(project.can_manage, true);
    s.projectId = project.id;

    // Role controls: the invite form offers roles, and the project page offers join policy and admitting.
    await page.getByRole("tab", { name: "Members" }).click();
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    await page.getByLabel("Role on the team").selectOption("admin");
    await page.getByLabel("Role on the team").selectOption("member");
    await page.keyboard.press("Escape");
    await page.goto(`${base()}/projects/${s.projectId}/members`);
    await page.getByRole("heading", { name: "Team App", level: 1 }).waitFor();
    assert.ok(await page.getByRole("heading", { name: "Add someone from the team" }).isVisible());
    await page.getByRole("tab", { name: "Settings" }).click();
    assert.equal(await page.getByLabel("How team members join this project").inputValue(), "admin");

    s.AH = makeHome({ origin: `git@github.com:e2e/team-${rid}.git` });
    s.aliCreds = await pair(s.AH, page, "ali-laptop");
    s.aliAccount = s.aliCreds && (await dash(ali.ctx, "GET", "/v1/dash/me")).json.account.id;
  });

  test("16. invite someone with no account: mail and dashboard show the same link; Paul signs in, accepts, copies the join command", async () => {
    const ali = s.ali;
    await ali.page.goto(`${base()}/teams/${s.teamId}`);
    await ali.page.getByRole("button", { name: "Invite", exact: true }).click();
    await ali.page.getByLabel("Email address").fill(PAUL_EMAIL);
    await ali.page.getByLabel("Team App").check();
    await ali.page.getByRole("button", { name: "Create invite" }).click();
    await ali.page.getByText("This link is shown once.").waitFor();
    const shown = (await ali.page.locator(".copyblock code").first().textContent()).trim();
    assert.match(shown, INVITE_LINK_RE);

    const mails = await waitFor(async () => {
      const m = (await server.outbox(PAUL_EMAIL)).filter((x) => INVITE_LINK_RE.test(x.text));
      return m.length ? m : null;
    }, { what: "invite mail" });
    assert.equal(INVITE_LINK_RE.exec(mails[0].text)[0], shown, "the mail carries the link the dashboard showed");
    // The mail names neither the team nor the inviter (sender-chosen text); the join page shows them.
    assert.equal(mails[0].subject, "You've been invited to a team on Mental");
    assert.doesNotMatch(mails[0].text, /E2E Team/);
    // The code is stored hashed and the link appears once: a reload no longer shows it.
    await ali.page.reload();
    await ali.page.getByRole("list", { name: "Team members and invites" }).getByText(PAUL_EMAIL, { exact: true }).waitFor();
    assert.equal(await ali.page.getByText(shown).count(), 0, "the link is shown once");
    const list = (await dash(ali.ctx, "GET", `/v1/dash/teams/${s.teamId}/invites`)).json.invites;
    assert.equal(JSON.stringify(list).includes("mtl_inv_"), false, "no code in the invite list");
    assert.equal(list.find((i) => i.email === PAUL_EMAIL).status, "pending");
    s.paulInviteLink = shown;

    // Paul, in a fresh browser context.
    const ctx = await browser.newContext();
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base() });
    const page = await ctx.newPage();
    s.paul = { ctx, page };
    await page.goto(shown);
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    await page.getByText("E2E Team").first().waitFor();
    await page.getByText("Team App").first().waitFor();
    await page.getByText(`p***@e2e.test`).first().waitFor();
    assert.equal(await page.getByText(PAUL_EMAIL).count(), 0, "the full address is never shown");
    await continueWithGitHub(page, gitHubUser(PAUL_EMAIL).login);
    assert.equal(page.url(), shown, "GitHub sign-in returns to the invite");
    await page.getByRole("button", { name: "Accept invite" }).waitFor();
    assert.ok(await page.getByText(PAUL_EMAIL).first().isVisible(), "signed in as the invited address");
    await page.getByRole("button", { name: "Accept invite" }).click();
    await page.getByRole("heading", { name: "Connect your computer" }).waitFor();
    for (const name of ["I have Mental", "I don't have Mental yet", "Let my agent do it"]) await page.getByRole("tab", { name }).waitFor();
    await page.getByRole("tab", { name: "I don't have Mental yet" }).click();
    await page.getByRole("button", { name: "Copy npx command" }).click();
    await page.getByText("Copied").first().waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /^npx -y github:afaraha8403\/mental join mtl_join_[A-Za-z0-9]{32}$/);
    s.ticket = JOIN_TICKET_RE.exec(copied)[0];
    assert.ok(await page.getByText(s.ticket).first().isVisible(), "the ticket is on the page too");
    s.paulAccount = (await dash(ctx, "GET", "/v1/dash/me")).json.account.id;
    const detail = (await dash(s.ali.ctx, "GET", `/v1/dash/teams/${s.teamId}`)).json;
    assert.ok(detail.members.some((m) => m.account_id === s.paulAccount && m.status === "active" && m.role === "member"));
  });

  test("17. Paul runs the real `mental join <ticket> --yes` with no Mental installed; approves the code in his browser; the CLI binds and syncs", async () => {
    s.PH = makeHome({ origin: `git@github.com:e2e/team-${rid}.git` });
    assert.equal(existsSync(proCredentialsPath(s.PH.home)), false, "a clean home: no pro.json");
    const run = startMental(s.PH.home, s.PH.root, ["join", s.ticket, "--yes", "--json", "--name", "paul-laptop"], cliEnv());
    spawned.push(run.child);
    const code = await waitFor(() => USER_CODE_RE.exec(run.stderr())?.[1], { what: "user code from mental join" });
    assert.match(run.stderr(), /Joining Team App/);

    const page = s.paul.page;
    await page.goto(`${base()}/device`);
    const input = page.getByLabel("Code from your terminal");
    await input.click();
    await input.pressSequentially(code);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByText(/joining the project/).waitFor();
    assert.ok(await page.getByText("Team App", { exact: true }).first().isVisible(), "the target project is shown");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByRole("heading", { name: "Device approved" }).waitFor();

    const done = await run.done;
    assert.equal(done.status, 0, done.stderr);
    const out = JSON.parse(done.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.data.bound, true);
    assert.equal(out.data.paired, true);
    assert.equal(out.data.project.id, s.projectId);
    assert.equal(out.data.binding, s.PH.id);
    assert.ok(existsSync(proCredentialsPath(s.PH.home)), "the join paired this computer");
    s.paulCreds = loadProCredentials(s.PH.home);
    const bindings = JSON.parse(readFileSync(join(s.PH.home, ".mental", "bindings.json"), "utf8")).bindings.find((b) => b.id === s.PH.id);
    assert.equal(bindings.serverProjectId, s.projectId);
    assert.ok(bindings.teamLinkedAt, "the binding records when it was linked to the team project");
    // The ticket was spent by the grant: neither start nor redeem works again.
    const redeem = await deviceApi(s.paulCreds.token, "POST", "/v1/join/redeem", { body: { join_ticket: s.ticket } });
    assert.equal(redeem.status, 410);
    const replay = await deviceApi("", "POST", "/v1/join/start", { body: { join_ticket: s.ticket, name: "again", platform: "linux" } });
    assert.equal(replay.status, 410);
    assert.equal(replay.json.error.code, "gone");
    const devices = (await dash(s.paul.ctx, "GET", "/v1/dash/devices")).json.devices.map((d) => d.name);
    assert.deepEqual(devices, ["paul-laptop"]);
  });

  test("18. a forwarded invite shows email_mismatch to another account, and another account cannot approve Paul's join code", async () => {
    const sam = await signIn(SAM_EMAIL, undefined);
    s.sam = sam;
    // An invite addressed to someone else, opened by Sam.
    const eve = await inviteVia(s.ali.ctx, s.teamId, `eve-${rid}@e2e.test`, [s.projectId]);
    await sam.page.goto(eve.link);
    await sam.page.getByRole("button", { name: "Accept invite" }).click();
    await sam.page.getByRole("heading", { name: "This invite is for another address" }).waitFor();
    assert.ok(await sam.page.getByText("e***@e2e.test").first().isVisible());
    assert.ok(await sam.page.getByText(SAM_EMAIL).first().isVisible(), "says who Sam is signed in as");
    const summary = await fetch(`${base()}/v1/invites/${eve.code}`).then((r) => r.json());
    assert.equal(summary.invite.status, "pending", "the wrong account did not use the invite up");
    const direct = await dash(sam.ctx, "POST", `/v1/dash/invites/${eve.code}/accept`);
    assert.equal(direct.status, 403);
    assert.equal(direct.json.error.code, "email_mismatch");

    // A fresh ticket for Paul (a repeat accept hands out new tickets) and a code started from it.
    const again = await dash(s.paul.ctx, "POST", `/v1/dash/invites/${s.paulInviteLink.split("/join/")[1]}/accept`);
    assert.equal(again.status, 200, JSON.stringify(again.json));
    const fresh = again.json.projects[0].join_ticket;
    assert.notEqual(fresh, s.ticket);
    const started = await deviceApi("", "POST", "/v1/join/start", { body: { join_ticket: fresh, name: "forwarded", platform: "linux" } });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const userCode = started.json.user_code;

    await sam.page.goto(`${base()}/device`);
    const input = sam.page.getByLabel("Code from your terminal");
    await input.click();
    await input.pressSequentially(userCode);
    await sam.page.getByRole("button", { name: "Continue" }).click();
    await sam.page.getByRole("alert").waitFor();
    assert.equal(await sam.page.getByRole("button", { name: "Approve", exact: true }).count(), 0, "Sam gets no Approve button");
    assert.equal((await dash(sam.ctx, "GET", `/v1/dash/device?user_code=${userCode}`)).status, 403);
    for (const path of ["approve", "deny"]) {
      assert.equal((await dash(sam.ctx, "POST", `/v1/dash/device/${path}`, { user_code: userCode })).status, 403, path);
    }
    const seen = await dash(s.paul.ctx, "GET", `/v1/dash/device?user_code=${userCode}`);
    assert.equal(seen.json.request.status, "pending", "still pending after Sam's attempts");
    assert.equal(seen.json.request.project.name, "Team App");
    assert.equal((await dash(s.paul.ctx, "POST", "/v1/dash/device/deny", { user_code: userCode })).status, 200);
    // The unused ticket stays available to Paul's account but nobody else's device can redeem it.
    const samPair = await deviceApi(s.paulCreds.token, "POST", "/v1/join/redeem", { body: { join_ticket: fresh } });
    assert.equal(samPair.status, 200, "Paul's own device may still redeem his fresh ticket");
  });

  test("19. team sync: a team decision reaches Paul's overlay, a private note and pre-link history never reach the server's team view", async () => {
    // Ali writes history BEFORE linking: a hop and a decision.
    await journal(s.AH, "Ali hop before linking");
    const oldDecision = await cliJson(s.AH, ["decide", "--title", "Ali old decision", "--body", "Before linking.", "--tag", "t1", "--json"]);
    assert.equal(oldDecision.r.status, 0, oldDecision.r.stderr);
    const linked = await cliJson(s.AH, ["project", "link", "--json"]);
    assert.equal(linked.r.status, 0, linked.r.stderr + linked.r.stdout);
    assert.equal(linked.env.data.project.serverProjectId, s.projectId, "Ali's repo links to the team project by origin");
    const binding = JSON.parse(readFileSync(join(s.AH.home, ".mental", "bindings.json"), "utf8")).bindings.find((b) => b.id === s.AH.id);
    assert.ok(binding.teamLinkedAt, "linking a team project stamps the binding");

    // After linking: a team decision and a private note.
    const team = await cliJson(s.AH, ["decide", "--title", "Ali team decision", "--body", "Everyone should see this.", "--tag", "t1", "--json"]);
    assert.equal(team.r.status, 0, team.r.stderr);
    const privateNote = await cliJson(s.AH, ["note", "--title", "Ali private note", "--body", "Only for Ali.", "--tag", "t1", "--private", "--json"]);
    assert.equal(privateNote.r.status, 0, privateNote.r.stderr);
    const teamKey = team.env.data.path;
    const privateKey = privateNote.env.data.path;
    const oldKey = oldDecision.env.data.path;
    const aliSync = await sync(s.AH);
    assert.equal(aliSync.project.serverProjectId, s.projectId);

    // Paul's own work, then his sync.
    const paulDecision = await cliJson(s.PH, ["decide", "--title", "Paul team decision", "--body", "From Paul.", "--tag", "t1", "--json"]);
    assert.equal(paulDecision.r.status, 0, paulDecision.r.stderr);
    s.paulKey = paulDecision.env.data.path;
    const paulSync = await sync(s.PH);
    assert.ok(paulSync.peers.written >= 1, JSON.stringify(paulSync));

    const overlay = overlayDir(s.PH, s.projectId, s.aliAccount);
    assert.ok(filesUnder(overlay).includes(teamKey), `the team decision is in Paul's PeerOverlay: ${filesUnder(overlay)}`);
    assert.match(readFileSync(join(overlay, teamKey), "utf8"), /Ali team decision/);
    assert.equal(existsSync(join(s.PH.bundle, teamKey)), false, "and not in Paul's own OKF bundle");
    assert.deepEqual(filesUnder(overlay).filter((f) => f === privateKey || f === oldKey), [], "no private note or old decision in the overlay");

    // What the server shows Paul over the real device API.
    const seen = await deviceChanges(s.paulCreds.token, s.projectId);
    assert.equal(seen.status, 200);
    const keys = seen.json.changes.map((c) => `${c.author_id}|${c.key}`);
    assert.ok(keys.includes(`${s.aliAccount}|${teamKey}`));
    assert.equal(keys.includes(`${s.aliAccount}|${privateKey}`), false, "the private note is not in Paul's changes");
    assert.equal(keys.includes(`${s.aliAccount}|${oldKey}`), false, "pre-link history is not in Paul's changes");
    assert.equal(seen.json.changes.some((c) => c.author_id === s.aliAccount && /Ali hop before linking/.test(c.body ?? "")), false, "the hop Ali wrote before linking is private");
    assert.ok(seen.json.changes.every((c) => typeof c.author_id === "string" && c.author_id.startsWith("acc_")), "every record carries author_id");
    // Control: Ali sees his own private records, with the right visibility.
    const mine = await deviceChanges(s.aliCreds.token, s.projectId);
    const byKey = Object.fromEntries(mine.json.changes.filter((c) => c.author_id === s.aliAccount).map((c) => [c.key, c.visibility]));
    assert.equal(byKey[teamKey], "team");
    assert.equal(byKey[privateKey], "private");
    assert.equal(byKey[oldKey], "private", "an old record syncs, but privately");
    const oldHop = mine.json.changes.find((c) => c.kind === "hop" && /Ali hop before linking/.test(c.body ?? ""));
    assert.equal(oldHop?.visibility, "private");
    // Ali pulls Paul's decision into his own overlay.
    await sync(s.AH);
    assert.ok(filesUnder(overlayDir(s.AH, s.projectId, s.paulAccount)).includes(s.paulKey));
  });

  test("19b. a T3 thread link stays with Ali: Paul gets the entry without it, and loses the entry when Ali makes that day private", async () => {
    const t3 = join(s.AH.home, "t3");
    mkdirSync(join(t3, "userdata"), { recursive: true });
    writeFileSync(join(t3, "userdata", "environment-id"), "11111111-2222-3333-4444-555555555555\n");
    await journal(s.AH, "Ali hop in a thread", { T3CODE_HOME: t3, T3CODE_THREAD_ID: "ali-thread" });
    const dir = join(s.AH.bundle, "journal");
    const file = filesUnder(dir).map((f) => join(dir, f)).find((f) => /Ali hop in a thread/.test(readFileSync(f, "utf8")));
    const link = /^Ref: https:\/\/app\.t3\.codes\/threads\/.*ali-thread\n/m;
    assert.match(readFileSync(file, "utf8"), link, "Ali's own journal has the link");
    // An entry of the minute in which the project was linked counts as history, so this one gets a later time.
    writeFileSync(file, readFileSync(file, "utf8").replace(/^## \d\d:\d\d(?= — Ali hop in a thread)/m, "## 23:59"));
    const overlay = overlayDir(s.PH, s.projectId, s.aliAccount);
    const paulHas = async () => {
      await sync(s.AH);
      await sync(s.PH);
      return filesUnder(overlay).filter((f) => f.startsWith("journal/")).map((f) => readFileSync(join(overlay, f), "utf8")).join("\n");
    };

    const paul = await paulHas();
    assert.match(paul, /Ali hop in a thread[\s\S]*Resume: next after Ali hop in a thread/);
    assert.doesNotMatch(paul, /t3\.codes|ali-thread/);
    assert.doesNotMatch(JSON.stringify((await deviceChanges(s.paulCreds.token, s.projectId)).json), /t3\.codes|ali-thread/);
    assert.match(JSON.stringify((await deviceChanges(s.aliCreds.token, s.projectId)).json), /ali-thread/, "Ali's other computers still get it");

    // Paul holds it under another key than Ali does, and the withdrawal must still find it.
    writeFileSync(file, readFileSync(file, "utf8").replace("---\n", "---\nvisibility: private\n"));
    assert.doesNotMatch(await paulHas(), /Ali hop in a thread/);
  });

  test("20. removal: Ali removes Paul in the dashboard; Paul's next sync purges and unlinks, a further sync creates nothing, the audit log shows it", async () => {
    const page = s.ali.page;
    await page.goto(`${base()}/teams/${s.teamId}`);
    await page.getByRole("tab", { name: "Members" }).click();
    const handle = (await dash(s.ali.ctx, "GET", `/v1/dash/teams/${s.teamId}`)).json.members.find((m) => m.account_id === s.paulAccount).handle;
    await page.getByLabel(`Role for ${handle}`).waitFor();
    await page.getByRole("button", { name: `Remove ${handle}` }).first().click();
    await page.getByRole("button", { name: `Remove ${handle}`, exact: true }).last().click();
    await page.getByText(`Removed ${handle}.`).waitFor();

    const before = bundleBytes(s.PH);
    assert.ok(Object.keys(before).includes(s.paulKey));
    const overlay = overlayDir(s.PH, s.projectId, s.aliAccount);
    assert.ok(existsSync(overlay), "Paul has an overlay before the purge");
    const purged = await cliJson(s.PH, ["sync", "--json"]);
    assert.equal(purged.r.status, 0, purged.r.stderr + purged.r.stdout);
    assert.equal(purged.env.data.purged, true);
    assert.equal(existsSync(join(s.PH.home, ".cache", "mental", "pro", s.projectId)), false, "overlay and project cache are gone");
    assert.deepEqual(bundleBytes(s.PH), before, "Paul's own OKF records are untouched");
    const binding = JSON.parse(readFileSync(join(s.PH.home, ".mental", "bindings.json"), "utf8")).bindings.find((b) => b.id === s.PH.id);
    assert.equal(binding.serverProjectId, undefined, "unlinked");
    assert.equal(binding.purgedFrom, s.projectId);

    const projectsBefore = (await dash(s.paul.ctx, "GET", "/v1/dash/projects")).json.projects.length;
    const again = await cliJson(s.PH, ["sync", "--json"]);
    assert.equal(again.r.status, 2, again.r.stdout);
    assert.equal(again.env.error.code, "purged");
    assert.equal((await dash(s.paul.ctx, "GET", "/v1/dash/projects")).json.projects.length, projectsBefore, "no new project was created");
    assert.equal((await deviceApi(s.paulCreds.token, "GET", "/v1/projects")).json.projects.length, 0);
    const space = await deviceApi(s.paulCreds.token, "GET", `/v1/spaces/${s.projectId}/changes?since=0`);
    assert.equal(space.status, 403);
    assert.equal(space.json.error.purge, true);
    assert.equal((await deviceApi(s.paulCreds.token, "GET", `/v1/projects/${s.projectId}`)).json.error.purge, true);

    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("table").getByText("team.member.remove").waitFor();
    const entries = (await dash(s.ali.ctx, "GET", `/v1/dash/audit?team=${s.teamId}`)).json.entries;
    const removal = entries.find((e) => e.action === "team.member.remove");
    assert.equal(removal.target, `account:${s.paulAccount}`);
    assert.equal(removal.actor_account_id, s.aliAccount);
    assert.equal(entries.filter((e) => e.action === "team.member.remove").length, 1, "one audit row, not one per repeated sync");
  });

  test("21. request to join: a member asks, an admin approves, the member's device then gets 200", async () => {
    const sam = s.sam;
    const invite = await inviteVia(s.ali.ctx, s.teamId, SAM_EMAIL, []);
    await sam.page.goto(invite.link);
    await sam.page.getByRole("button", { name: "Accept invite" }).click();
    await sam.page.getByRole("heading", { name: "Connect your computer" }).waitFor().catch(() => {});
    await sam.page.getByText(/You joined/).waitFor();
    s.SH = makeHome({ origin: `git@github.com:e2e/team-${rid}.git` });
    s.samCreds = await pair(s.SH, sam.page, "sam-laptop");
    s.samAccount = (await dash(sam.ctx, "GET", "/v1/dash/me")).json.account.id;
    const noAccess = await deviceApi(s.samCreds.token, "GET", `/v1/projects/${s.projectId}`);
    assert.equal(noAccess.status, 403);
    assert.equal(noAccess.json.error.purge, undefined, "a stranger gets a plain 403");

    // Ali switches the project to "request".
    const aliPage = s.ali.page;
    await aliPage.goto(`${base()}/projects/${s.projectId}`);
    await aliPage.getByRole("tab", { name: "Settings" }).click();
    await aliPage.getByLabel("How team members join this project").selectOption("request");
    await aliPage.getByText("Team members can now ask to join.").waitFor();

    // Sam clicks Request.
    await sam.page.goto(`${base()}/projects/${s.projectId}/members`);
    await sam.page.getByRole("button", { name: "Request to join" }).click({ timeout: 8000 }).catch(async (e) => {
      throw new Error(`${e.message}\n--- page text ---\n${await sam.page.locator("body").innerText()}`);
    });
    await sam.page.getByText(/Request sent\./).waitFor();
    assert.equal((await deviceApi(s.samCreds.token, "GET", `/v1/projects/${s.projectId}`)).status, 403, "a pending request opens nothing");

    // Ali approves.
    await aliPage.goto(`${base()}/projects/${s.projectId}/members`);
    await aliPage.getByRole("heading", { name: "Requests to join" }).waitFor();
    await aliPage.getByRole("button", { name: /^Approve/ }).click();
    await aliPage.getByText(/Approved/).waitFor();
    const got = await deviceApi(s.samCreds.token, "GET", `/v1/projects/${s.projectId}`);
    assert.equal(got.status, 200, JSON.stringify(got.json));
    assert.ok(got.json.members.some((m) => m.account_id === s.samAccount && m.role === "member"));
    assert.equal((await deviceChanges(s.samCreds.token, s.projectId)).status, 200);
    const entries = (await dash(s.ali.ctx, "GET", `/v1/dash/audit?team=${s.teamId}`)).json.entries.map((e) => e.action);
    for (const a of ["project.join_policy", "project.member.request", "project.member.approve", "invite.accept"]) assert.ok(entries.includes(a), `audit has ${a}`);
  });

  test("22. accessibility smoke at 390 px on the team, invite, members and join pages", async () => {
    // Team pages as Ali.
    const ctx = await browser.newContext({ viewport: MOBILE, storageState: await s.ali.ctx.storageState() });
    const page = await ctx.newPage();
    await page.goto(`${base()}/teams`);
    await page.getByRole("heading", { name: "Teams", level: 1 }).waitFor();
    await noOverflow(page, "teams");
    await axeCheck(page, "teams");
    await page.getByRole("link", { name: "E2E Team" }).click();
    await page.getByRole("heading", { name: "E2E Team", level: 1 }).waitFor();
    for (const tab of ["Members", "Projects", "Settings"]) {
      await page.getByRole("tab", { name: tab }).click();
      await noOverflow(page, `team ${tab}`);
      await axeCheck(page, `team ${tab}`);
    }
    await page.goto(`${base()}/projects/${s.projectId}`);
    await page.getByRole("heading", { name: "Team App", level: 1 }).waitFor();
    for (const tab of ["Overview", "Members", "Settings"]) {
      await page.getByRole("tab", { name: tab }).click();
      await noOverflow(page, `project ${tab}`);
      await axeCheck(page, `project ${tab}`);
    }
    await page.goto(`${base()}/projects`);
    await page.getByRole("list", { name: "Projects" }).waitFor();
    await noOverflow(page, "projects list");
    await axeCheck(page, "projects list");
    for (const [section, path] of [["profile", "/settings"], ["security", "/settings/security"], ["plan", "/settings/plan"], ["data", "/settings/data"]]) {
      await page.goto(`${base()}${path}`);
      await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
      await noOverflow(page, `settings ${section}`);
      await axeCheck(page, `settings ${section}`);
    }
    // The old address still works and lands on Profile.
    await page.goto(`${base()}/account`);
    await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/settings");
    await ctx.close();

    // Join page: signed out summary, mismatch, and the connect page.
    const conn = `conn-${rid}@e2e.test`;
    const invite = await inviteVia(s.ali.ctx, s.teamId, conn, [s.projectId]);
    const out = await browser.newContext({ viewport: MOBILE });
    const outPage = await out.newPage();
    await outPage.goto(invite.link);
    await outPage.getByRole("link", { name: "Continue with GitHub" }).waitFor();
    await noOverflow(outPage, "join (signed out)");
    await axeCheck(outPage, "join (signed out)");
    await out.close();

    const mismatch = await browser.newContext({ viewport: MOBILE, storageState: await s.sam.ctx.storageState() });
    const mmPage = await mismatch.newPage();
    await mmPage.goto(invite.link);
    await mmPage.getByRole("button", { name: "Accept invite" }).click();
    await mmPage.getByRole("heading", { name: "This invite is for another address" }).waitFor();
    await noOverflow(mmPage, "join (mismatch)");
    await axeCheck(mmPage, "join (mismatch)");
    await mismatch.close();

    const acct = await signIn(conn, MOBILE);
    await acct.page.goto(invite.link);
    await acct.page.getByRole("button", { name: "Accept invite" }).waitFor();
    await noOverflow(acct.page, "join (signed in)");
    await axeCheck(acct.page, "join (signed in)");
    await acct.page.getByRole("button", { name: "Accept invite" }).click();
    await acct.page.getByRole("heading", { name: "Connect your computer" }).waitFor();
    for (const tab of ["I have Mental", "I don't have Mental yet", "Let my agent do it"]) {
      await acct.page.getByRole("tab", { name: tab }).click();
      await noOverflow(acct.page, `connect ${tab}`);
      await axeCheck(acct.page, `connect ${tab}`);
    }
    await acct.ctx.close();
  });

  test("23. team admin: Sam, promoted to admin, renames a team project, manages its origin from the device, and deletes it in the browser", async () => {
    const made = await dash(s.ali.ctx, "POST", `/v1/dash/teams/${s.teamId}/projects`, { name: "Disposable" });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    const id = made.json.project.id;
    const page = s.sam.page;
    const gate = await deviceApi(s.samCreds.token, "POST", `/v1/projects/${id}/origins`, { body: { origin: "github.com/e2e/nope" } });
    assert.equal(gate.status, 403, "a plain team member cannot manage origins");

    const promoted = await dash(s.ali.ctx, "POST", `/v1/dash/teams/${s.teamId}/members/${s.samAccount}/role`, { role: "admin" });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.json));

    await page.goto(`${base()}/teams/${s.teamId}`);
    await page.getByRole("tab", { name: "Projects" }).click();
    await page.getByRole("link", { name: "Disposable", exact: true }).click();
    await page.getByRole("heading", { name: "Disposable", level: 1 }).waitFor();
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByLabel("Project name").fill("Disposable Renamed");
    await page.getByRole("button", { name: "Save name" }).click();
    await page.getByText("Renamed to Disposable Renamed.").waitFor();
    const listed = (await dash(s.ali.ctx, "GET", `/v1/dash/teams/${s.teamId}`)).json.projects;
    assert.ok(listed.some((p) => p.id === id && p.name === "Disposable Renamed"));

    const origin = `github.com/e2e/disposable-${rid}`;
    assert.equal((await deviceApi(s.samCreds.token, "POST", `/v1/projects/${id}/origins`, { body: { origin } })).status, 200);
    assert.equal((await deviceApi(s.samCreds.token, "GET", `/v1/projects/${id}`)).status, 403, "the admin is not a project member, so the space view stays closed");
    const withOrigin = (await dash(s.ali.ctx, "GET", `/v1/dash/teams/${s.teamId}`)).json.projects.find((p) => p.id === id);
    assert.deepEqual(withOrigin.origins, [origin]);
    assert.equal((await deviceApi(s.samCreds.token, "DELETE", `/v1/projects/${id}/origins?origin=${encodeURIComponent(origin)}`)).status, 200);

    await page.getByRole("button", { name: "Delete project" }).click();
    const confirmButton = page.getByRole("dialog").getByRole("button", { name: "Delete project" });
    assert.equal(await confirmButton.isDisabled(), true, "delete needs the typed name");
    await page.getByLabel(/Type Disposable Renamed to confirm/).fill("Disposable Renamed");
    await confirmButton.click();
    await page.getByRole("heading", { name: "Projects", level: 1 }).waitFor();
    const after = (await dash(s.ali.ctx, "GET", `/v1/dash/teams/${s.teamId}`)).json.projects;
    assert.ok(!after.some((p) => p.id === id), "the project is gone");
    const actions = (await dash(s.ali.ctx, "GET", `/v1/dash/audit?team=${s.teamId}`)).json.entries.map((e) => e.action);
    for (const a of ["team.project.rename", "team.project.delete"]) assert.ok(actions.includes(a), `audit has ${a}`);
  });
});

// --- Identity build (plan Appendix F): no free Pro, grace, lineage, profiles, restore, presence ---

const uniq = (tag) => `${tag}-${rid}@e2e.test`;
const dayFormat = (page, ms) => page.evaluate((t) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(t)), ms);

/** The account-level Pro banner: its `data-pro` state and text. */
async function proBanner(page) {
  const banner = page.getByRole("complementary", { name: "Pro status" });
  await banner.waitFor();
  return { state: await banner.getAttribute("data-pro"), text: (await banner.textContent()).trim() };
}

/** Pairs `home` as a new device approved from `approver` with `mental login --approve`. Returns the new credentials. */
async function approveFrom(approver, home, name, extraArgs = []) {
  const run = startMental(home.home, home.root, ["login", "--no-open", "--json", "--name", name, ...extraArgs], cliEnv());
  spawned.push(run.child);
  const code = await waitFor(() => USER_CODE_RE.exec(run.stderr())?.[1], { what: `user code for ${name}` });
  const { r, env } = await cliJson(approver, ["login", "--approve", code, "--json"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(env.data.approved, true);
  const done = await run.done;
  assert.equal(done.status, 0, done.stderr);
  return loadProCredentials(home.home);
}

describe("Mental Pro identity end to end", { concurrency: false }, () => {
  test("24. no free Pro: 402 pro_required with the CLI message until an operator grants it; the banner flips", async () => {
    const email = uniq("nopro");
    const acct = await signIn(email, undefined, { pro: false });
    s.n24 = { ...acct, email };
    const me = (await dash(acct.ctx, "GET", "/v1/dash/me")).json;
    assert.deepEqual(me.entitlements, []);
    assert.deepEqual(me.pro, { active: false, source: null, ends_at: null, grace_until: null });
    await acct.page.goto(`${base()}/projects`);
    const before = await proBanner(acct.page);
    assert.equal(before.state, "none");
    assert.match(before.text, /Pro is not active on this account/);

    s.o24 = origin();
    s.P1 = makeHome({ origin: s.o24 });
    s.p1 = await pair(s.P1, acct.page, "e2e-p24-A");
    assert.equal((await deviceApi(s.p1.token, "GET", "/v1/me")).json.pro.active, false);
    await journal(s.P1, "hop before Pro");
    const { r, env } = await cliJson(s.P1, ["sync", "--json"]);
    assert.notEqual(r.status, 0, "sync refuses without Pro");
    assert.equal(env.ok, false);
    assert.equal(env.error.code, "pro_required");
    assert.match(`${env.error.message} ${env.error.hint ?? ""}`, /Pro is not active/);
    assert.match((await cli(s.P1, ["sync"])).stderr, /Pro is not active/, "the text output carries the same message");

    server.grantPro(email);
    const after = await sync(s.P1);
    assert.ok(after.pushed >= 1, "the next sync succeeds and pushes");
    s.p1prj = after.project.serverProjectId;
    await acct.page.reload();
    const flipped = await proBanner(acct.page);
    assert.equal(flipped.state, "active");
    assert.match(flipped.text, /Pro is active/);
  });

  test("25. grace: pull works and pushes pause with the date; after grace every sync is 402", async () => {
    const { email, ctx, page } = s.n24;
    s.P2 = makeHome({ origin: s.o24 });
    s.p2 = await approveFrom(s.P1, s.P2, "e2e-p25-B");
    await journal(s.P1, "pre-lapse hop");
    assert.ok((await sync(s.P1)).pushed >= 1);

    server.revokePro(email);
    const state = (await dash(ctx, "GET", "/v1/dash/me")).json.pro;
    assert.equal(state.active, false);
    assert.equal(state.source, "account");
    assert.ok(state.grace_until > Date.now() && state.grace_until - state.ends_at === 14 * 86_400_000, JSON.stringify(state));

    const pulled = await sync(s.P2);
    assert.ok(pulled.pulled >= 2, `B still pulls during grace: ${JSON.stringify(pulled)}`);
    assert.equal(pulled.paused, null, "nothing to push, nothing paused");
    await journal(s.P2, "hop written in grace");
    const paused = await sync(s.P2);
    assert.equal(paused.pushed, 0);
    assert.equal(paused.paused.reason, "pro_lapsed");
    assert.ok(paused.paused.count >= 1);
    assert.equal(paused.paused.graceUntil, state.grace_until);
    const text = (await cli(s.P2, ["sync"])).stdout;
    assert.match(text, new RegExp(`pushes paused: Pro ended; syncing is read-only until ${new Date(state.grace_until).toISOString().slice(0, 10)} UTC`));
    assert.match((await cli(s.P2, ["pro", "status"])).stdout, /pushes paused: Pro ended/, "pro status says it too");
    // The server never saw the paused hop, and the raw push is 402 pro_lapsed with the deadline.
    const changes = await deviceChanges(s.p2.token, s.p1prj);
    assert.equal(changes.status, 200);
    assert.equal(changes.json.changes.some((c) => /hop written in grace/.test(c.body ?? "")), false);
    const push = await deviceApi(s.p2.token, "POST", `/v1/spaces/${s.p1prj}/push`, { body: { changes: [] } });
    assert.equal(push.status, 402);
    assert.equal(push.json.error.code, "pro_lapsed");
    assert.equal(push.json.error.grace_until, state.grace_until);

    await page.goto(`${base()}/projects`);
    const banner = await proBanner(page);
    assert.equal(banner.state, "grace");
    assert.match(banner.text, new RegExp(`read-only until ${(await dayFormat(page, state.grace_until)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

    // Past grace: the grant ended 15 days ago.
    const ended = Date.now() - 15 * 86_400_000;
    server.d1(`UPDATE entitlements SET ends_at = ${ended}, starts_at = ${ended - 30 * 86_400_000} WHERE owner_type = 'account' AND owner_id = '${s.n24.account.id}'`);
    const gone = (await dash(ctx, "GET", "/v1/dash/me")).json.pro;
    assert.equal(gone.active, false);
    assert.equal(gone.grace_until, null);
    const dead = await cliJson(s.P2, ["sync", "--json"]);
    assert.notEqual(dead.r.status, 0);
    assert.equal(dead.env.error.code, "pro_required", "after grace even pulls are refused");
    assert.equal((await deviceChanges(s.p2.token, s.p1prj)).status, 402);
    assert.equal((await deviceChanges(s.p2.token, s.p1prj)).json.error.code, "pro_required");
    await page.reload();
    const none = await proBanner(page);
    assert.equal(none.state, "none");
    assert.equal((await dash(ctx, "GET", "/v1/dash/export")).status, 200, "export never needs Pro");
  });

  test("28. device lineage: device-to-device approval notifies; the Devices page shows who approved; revoking a parent with its child; revoke-all", async () => {
    const email = uniq("lin");
    const acct = await signIn(email, undefined);
    const { ctx, page } = acct;
    s.LA = makeHome({ origin: origin() });
    s.LB = makeHome({ origin: origin() });
    const a = await pair(s.LA, page, "e2e-lin-A");
    const b = await approveFrom(s.LA, s.LB, "e2e-lin-B");

    const devices = (await dash(ctx, "GET", "/v1/dash/devices")).json.devices;
    const A = devices.find((d) => d.name === "e2e-lin-A");
    const B = devices.find((d) => d.name === "e2e-lin-B");
    assert.equal(A.approved_by_device_id, null);
    assert.equal(A.approved_by_name, null);
    assert.equal(B.approved_by_device_id, A.id);
    assert.equal(B.approved_by_name, "e2e-lin-A");
    assert.deepEqual(A.children, [B.id]);

    const notice = (await dash(ctx, "GET", "/v1/dash/me")).json.notices.find((n) => n.kind === "device.approved_by_device");
    assert.ok(notice);
    assert.equal(notice.detail.device_name, "e2e-lin-B");
    assert.equal(notice.detail.approved_by_name, "e2e-lin-A");
    const mail = await waitFor(async () => (await server.outbox(email)).find((m) => /new device was approved/i.test(m.subject)), { what: "device approval mail" });
    assert.match(mail.text, /e2e-lin-A/);
    assert.match(mail.text, /e2e-lin-B/);
    assert.doesNotMatch(`${mail.text}${mail.html}`, /mtl_dev_/, "the mail never carries a token");

    await page.goto(`${base()}/devices`);
    const item = (name) => page.locator("li.item").filter({ has: page.getByRole("heading", { name, exact: true }) });
    await item("e2e-lin-B").getByText("Approved by e2e-lin-A").waitFor();
    await item("e2e-lin-A").getByText("Approved in browser").waitFor();
    const review = page.getByRole("link", { name: /Review it in Settings/ });
    await review.waitFor();
    assert.equal(await review.getAttribute("href"), "/settings/security#notices");

    // Revoke A and tick B.
    await item("e2e-lin-A").getByRole("button", { name: "Revoke e2e-lin-A" }).click();
    await page.getByLabel(/e2e-lin-B/).check();
    await page.getByRole("button", { name: "Yes, revoke" }).click();
    await item("e2e-lin-A").locator(".badge.danger").waitFor();
    await item("e2e-lin-B").locator(".badge.danger").waitFor();
    for (const [h, name] of [[s.LA, "A"], [s.LB, "B"]]) {
      const r = await cliJson(h, ["sync", "--json"]);
      assert.notEqual(r.r.status, 0, `${name} must fail`);
      assert.equal(r.env.error.code, "unauthorized", `${name} gets 401: ${r.r.stdout}`);
    }
    assert.equal((await deviceApi(a.token, "GET", "/v1/me")).status, 401);
    assert.equal((await deviceApi(b.token, "GET", "/v1/me")).status, 401);

    // Revoke-all from the dashboard: two fresh devices, one of them approved by the other.
    s.LC = makeHome({ origin: origin() });
    s.LD = makeHome({ origin: origin() });
    const c = await pair(s.LC, page, "e2e-lin-C");
    const d = await approveFrom(s.LC, s.LD, "e2e-lin-D");
    assert.equal((await deviceApi(c.token, "GET", "/v1/me")).status, 200);
    await page.goto(`${base()}/devices`);
    await page.getByRole("button", { name: "Revoke all devices" }).click();
    await page.getByLabel("Type REVOKE ALL to confirm").fill("REVOKE ALL");
    await page.getByRole("button", { name: "Revoke all devices" }).last().click();
    await page.getByText("All devices were revoked.").waitFor();
    for (const t of [c.token, d.token]) assert.equal((await deviceApi(t, "GET", "/v1/me")).status, 401);
    for (const h of [s.LC, s.LD]) assert.equal((await cliJson(h, ["sync", "--json"])).env.error.code, "unauthorized");
    const live = (await dash(ctx, "GET", "/v1/dash/devices")).json.devices.filter((x) => !x.revoked_at);
    assert.deepEqual(live, [], "no live device is left");
    const me = (await dash(ctx, "GET", "/v1/dash/me")).json;
    assert.equal(me.account.id, acct.account.id, "browser sessions are not affected");
    const all = me.notices.find((n) => n.kind === "device.revoked_all");
    assert.ok(all, JSON.stringify(me.notices));
    assert.equal(all.detail.via, "dashboard");
    assert.equal(all.detail.count, 2);
  });

  test("29. profiles: one machine, two accounts, two repos pinned to different profiles; each repo syncs only to its own account", async () => {
    const personal = await signIn(uniq("pers"), undefined);
    const work = await signIn(uniq("work"), undefined);
    const oA = origin();
    const oB = origin();
    const A = makeHome({ origin: oA, name: "repo-a" });
    const repoB = initRepo(A.home, { origin: oB, name: "repo-b" });
    const idB = resolveOrCreateBinding({ gitRoot: repoB.root, origin: oB, home: A.home }).id;
    const B = { home: A.home, root: repoB.root, id: idB, bundle: projectSliceDir(A.home, idB) };
    const norm = (o) => o.replace(/^git@/, "").replace(":", "/").replace(/\.git$/, "");

    for (const [profile, acct] of [["personal", personal], ["work", work]]) {
      const { run, code } = await startLogin(A, `e2e-${profile}-laptop`, ["--profile", profile]);
      await approveInBrowser(acct.page, code, `e2e-${profile}-laptop`);
      const done = await run.done;
      assert.equal(done.status, 0, done.stderr);
      assert.equal(JSON.parse(done.stdout).data.profile, profile);
    }
    const list = (await cliJson(A, ["profile", "list", "--json"])).env.data.profiles;
    assert.deepEqual(list.map((p) => p.name).sort(), ["personal", "work"]);
    assert.doesNotMatch(JSON.stringify(list), /mtl_dev_/, "tokens are never listed");
    const stored = JSON.parse(readFileSync(proCredentialsPath(A.home), "utf8"));
    assert.equal(stored.version, 2);
    assert.notEqual(stored.profiles.personal.token, stored.profiles.work.token);
    assert.notEqual(stored.profiles.personal.accountId, stored.profiles.work.accountId);

    for (const [h, profile] of [[A, "personal"], [B, "work"]]) {
      const l = await cliJson(h, ["project", "link", "--create", "--profile", profile, "--json"]);
      assert.equal(l.r.status, 0, l.r.stderr + l.r.stdout);
    }
    await journal(A, "personal repo hop");
    await journal(B, "work repo hop");
    const sa = await sync(A);
    const sb = await sync(B);
    assert.equal(sa.profile, "personal");
    assert.equal(sb.profile, "work");
    assert.ok(sa.pushed >= 1 && sb.pushed >= 1);
    const pinned = JSON.parse(readFileSync(join(A.home, ".mental", "bindings.json"), "utf8")).bindings;
    assert.equal(pinned.find((b) => b.id === A.id).proProfile, "personal");
    assert.equal(pinned.find((b) => b.id === B.id).proProfile, "work");

    // Each account holds exactly its own repo's project.
    const origins = async (acct) => (await dash(acct.ctx, "GET", "/v1/dash/projects")).json.projects.flatMap((p) => p.origins);
    assert.deepEqual(await origins(personal), [norm(oA)]);
    assert.deepEqual(await origins(work), [norm(oB)]);
    const pa = sa.project.serverProjectId;
    const pb = sb.project.serverProjectId;
    assert.notEqual(pa, pb);
    const tp = stored.profiles.personal.token;
    const tw = stored.profiles.work.token;
    assert.equal((await deviceChanges(tp, pa)).status, 200);
    assert.equal((await deviceChanges(tw, pb)).status, 200);
    assert.equal((await deviceChanges(tp, pb)).status, 403, "the personal token has no access to the work project");
    assert.equal((await deviceChanges(tw, pa)).status, 403, "the work token has no access to the personal project");
    assert.ok((await deviceChanges(tp, pa)).json.changes.some((c) => /personal repo hop/.test(c.body ?? "")));
    assert.equal((await deviceChanges(tw, pb)).json.changes.some((c) => /personal repo hop/.test(c.body ?? "")), false);

    // A pinned profile that disappears is an error, never a silent fall back to the other account.
    assert.equal((await cliJson(A, ["logout", "--profile", "personal", "--json"])).r.status, 0);
    const missing = await cliJson(A, ["sync", "--json"]);
    assert.notEqual(missing.r.status, 0);
    assert.equal(missing.env.error.code, "profile_missing");
    assert.equal((await origins(work)).length, 1, "the work account got nothing from repo A");
  });

  test("30. restore safety: a restored old backup holds the deleted file, the server keeps the tombstone, --accept-deletes settles it, B never gets it back", async () => {
    const acct = await signIn(uniq("rst"), undefined);
    const o = origin();
    s.RA = makeHome({ origin: o });
    s.RB = makeHome({ origin: o });
    await pair(s.RA, acct.page, "e2e-rst-A");
    const tokenB = (await approveFrom(s.RA, s.RB, "e2e-rst-B")).token;

    const decided = await cliJson(s.RA, ["decide", "--title", "Use sqlite", "--body", "Because it is simpler.", "--tag", "t1", "--json"]);
    assert.equal(decided.r.status, 0, decided.r.stderr);
    const path = decided.env.data.path;
    const first = await sync(s.RA);
    const prj = first.project.serverProjectId;
    await sync(s.RB);
    assert.ok(existsSync(join(s.RB.bundle, path)), "B received the decision");
    const backup = tempDir("mental-e2e-backup-");
    const bk = await cliJson(s.RA, ["backup", "--out", backup, "--json"]);
    assert.equal(bk.r.status, 0, bk.r.stderr + bk.r.stdout);

    rmSync(join(s.RB.bundle, path));
    const del = await sync(s.RB);
    assert.equal(del.records.deletedRemote, 1);
    const tombstone = async () => {
      const keyed = (await deviceChanges(tokenB, prj)).json.changes.filter((c) => c.key === path);
      return keyed.at(-1);
    };
    assert.equal((await tombstone()).deleted, true, "the server holds the delete");

    // A's machine is replaced: a fresh home restores the OLD backup, then logs in again.
    const home = tempHome("mental-e2e-restored-");
    const repo = initRepo(home, { origin: o });
    s.RA2 = { home, root: repo.root, id: s.RA.id, bundle: projectSliceDir(home, s.RA.id) };
    const rs = await cliJson(s.RA2, ["restore", "--from", backup, "--json"]);
    assert.equal(rs.r.status, 0, rs.r.stderr + rs.r.stdout);
    assert.ok(existsSync(join(s.RA2.bundle, path)), "the restore put the old file back");
    await pair(s.RA2, acct.page, "e2e-rst-A2");

    const held = await sync(s.RA2);
    assert.equal(held.reconcile, true);
    assert.deepEqual(held.heldRecords, [{ path, kinds: ["restored_deleted"] }]);
    assert.equal(held.records.pushed, 0, "nothing is re-created on the server");
    assert.ok(existsSync(join(s.RA2.bundle, path)), "the held file stays untouched");
    assert.equal((await tombstone()).deleted, true, "the server still has the tombstone");
    assert.match((await cli(s.RA2, ["sync"])).stdout, /restored_deleted/);
    const gone = await sync(s.RB);
    assert.equal(gone.pulled, 0, "B never receives the resurrected record");
    assert.equal(existsSync(join(s.RB.bundle, path)), false);

    const acc = await cliJson(s.RA2, ["sync", "--json", "--accept-deletes"]);
    assert.equal(acc.r.status, 0, acc.r.stderr + acc.r.stdout);
    const settled = acc.env.data;
    assert.deepEqual(settled.heldRecords, []);
    assert.equal(existsSync(join(s.RA2.bundle, path)), false, "the file left the project");
    assert.ok(existsSync(join(s.RA2.bundle, "conflicts", "deleted", path)), "and is kept under conflicts/deleted/");
    assert.equal((await tombstone()).deleted, true);
    const next = await sync(s.RA2);
    assert.equal(next.reconcile, false, "reconcile mode ended");
    assert.equal(next.records.pushed, 0);
    assert.equal((await sync(s.RB)).pulled, 0);
    assert.equal(existsSync(join(s.RB.bundle, path)), false);
  });

  test("31. per-device presence: two devices of one account publish two presence keys; a teammate sees one person with both branches", async () => {
    const owner = await signIn(uniq("ola"), undefined);
    await dash(owner.ctx, "POST", "/v1/dash/account/name", { display_name: "Ola" });
    const created = await dash(owner.ctx, "POST", "/v1/dash/teams", { name: "Presence Team" });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const teamId = created.json.team.id;
    const o = origin();
    const projectOrigin = o.replace(/^git@/, "").replace(":", "/").replace(/\.git$/, "");
    const proj = await dash(owner.ctx, "POST", `/v1/dash/teams/${teamId}/projects`, { name: "Presence App", origin: projectOrigin });
    assert.equal(proj.status, 200, JSON.stringify(proj.json));
    const projectId = proj.json.project.id;

    const tess = await signIn(uniq("tess"), undefined, { pro: false });
    await dash(tess.ctx, "POST", "/v1/dash/account/name", { display_name: "Tess" });
    const invite = await inviteVia(owner.ctx, teamId, tess.account.email, [projectId]);
    const accepted = await dash(tess.ctx, "POST", `/v1/dash/invites/${invite.code}/accept`);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    const tessAccount = (await dash(tess.ctx, "GET", "/v1/dash/me")).json.account.id;
    const ownerAccount = (await dash(owner.ctx, "GET", "/v1/dash/me")).json.account.id;
    const admit = await dash(owner.ctx, "POST", `/v1/dash/projects/${projectId}/members`, { account_id: tessAccount, role: "member" });
    assert.equal(admit.status, 200, JSON.stringify(admit.json));

    s.OA = makeHome({ origin: o });
    s.OB = makeHome({ origin: o });
    s.TE = makeHome({ origin: o });
    await pair(s.OA, owner.page, "e2e-ola-1");
    const ob = await approveFrom(s.OA, s.OB, "e2e-ola-2");
    const te = await pair(s.TE, tess.page, "e2e-tess-1");
    for (const h of [s.OA, s.OB, s.TE]) {
      const link = await cliJson(h, ["project", "link", "--json"]);
      assert.equal(link.r.status, 0, link.r.stderr + link.r.stdout);
      assert.equal(link.env.data.project.serverProjectId, projectId);
    }
    git(s.OB.root, ["checkout", "-b", "feature-b"], s.OB.home);
    writeFileSync(join(s.OA.root, "a.ts"), "x\n");
    writeFileSync(join(s.OB.root, "b.ts"), "x\n");
    const publish = async (h, task, file) => {
      const f = await cliJson(h, ["focus", task, "--path", file, "--json"]);
      assert.equal(f.r.status, 0, f.r.stderr + f.r.stdout);
      const r = await cli(h, ["sync", "--background", "--json"]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
    };
    await publish(s.OA, "Alpha work", "a.ts");
    await sleep(40);
    await publish(s.OB, "Beta work", "b.ts");

    const live = (await deviceChanges(te.token, projectId)).json.changes.filter((c) => c.kind === "presence" && c.author_id === ownerAccount && !c.deleted);
    assert.equal(live.length, 2, `two presence records: ${JSON.stringify(live.map((c) => c.key))}`);
    for (const c of live) assert.match(c.key, /^presence\/dev_[A-Za-z0-9]+$/);
    assert.equal(new Set(live.map((c) => c.key)).size, 2);
    assert.deepEqual(live.map((c) => c.key).sort(), [`presence/${(await loadProCredentials(s.OA.home)).deviceId}`, `presence/${ob.deviceId}`].sort());

    await sync(s.TE);
    const shown = (await cliJson(s.TE, ["team", "show", "--json"])).env.data;
    const rows = shown.peers.filter((p) => p.handle.toLowerCase() === "ola");
    assert.equal(rows.length, 1, "one entry per person");
    assert.equal(rows[0].devices.length, 2);
    assert.deepEqual(rows[0].devices.map((d) => d.branch).sort(), ["feature-b", "main"]);
    assert.equal(rows[0].focus.text, "Beta work", "the newest focus wins");
    assert.deepEqual([...rows[0].paths].sort(), ["a.ts", "b.ts"]);
    const text = (await cli(s.TE, ["team", "show"])).stdout;
    assert.match(text, /device [^ ]+ — .*branch feature-b/);
    assert.match(text, /device [^ ]+ — .*branch main/);
  });
});

describe("Mental Pro onboarding end to end", { concurrency: false }, () => {
  test("34. a new account without Pro: start page checklist, Request access, operator grant, Pro active, own device is a calm line", async () => {
    const email = uniq("onboard");
    const acct = await signIn(email, undefined, { pro: false });
    const page = acct.page;

    // The first sign-in ends on the repositories with the checklist, not on an empty Devices page.
    await page.getByRole("heading", { name: "Repositories", level: 1 }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    await page.getByRole("heading", { name: "Get started", level: 2 }).waitFor();
    await page.getByText("0 of 3 steps done.").waitFor();
    assert.equal(await page.getByRole("heading", { level: 3 }).count(), 3);
    assert.equal(await page.getByText("npm i -g github:afaraha8403/mental").count(), 1);
    assert.equal(await page.getByRole("button", { name: "Request access" }).count(), 1, "one button");
    assert.equal((await proBanner(page)).state, "none");

    // Request access, and the answer survives a reload because the server holds it.
    await page.getByRole("button", { name: "Request access" }).click();
    await page.getByRole("button", { name: "Access requested" }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Access requested" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Access requested" }).isDisabled(), true);
    const open = server.d1("SELECT r.message, r.closed_at FROM pro_access_requests r JOIN account_emails e ON e.account_id = r.account_id WHERE e.email_norm = '" + email + "'");
    assert.deepEqual(open, [{ message: null, closed_at: null }], "one open request");

    // A second click is impossible, and the API returns the same request.
    const again = await dash(acct.ctx, "POST", "/v1/pro/access-request", {});
    assert.equal(again.status, 200);
    assert.equal(server.d1("SELECT COUNT(*) AS n FROM pro_access_requests")[0].n >= 1, true);
    const mine = server.d1("SELECT COUNT(*) AS n FROM pro_access_requests r JOIN account_emails e ON e.account_id = r.account_id WHERE e.email_norm = '" + email + "'");
    assert.equal(mine[0].n, 1, "still one row for the account");

    // The operator grants Pro: the request closes and the page shows Pro active.
    server.grantPro(email);
    const closed = server.d1("SELECT r.closed_at FROM pro_access_requests r JOIN account_emails e ON e.account_id = r.account_id WHERE e.email_norm = '" + email + "'");
    assert.ok(closed[0].closed_at > 0, "grant closed the request");
    await page.reload();
    await page.getByText("Pro is active").waitFor();
    assert.equal((await proBanner(page)).state, "active");
    assert.equal(await page.getByRole("button", { name: /access/i }).count(), 0);

    // Connect a computer through /device: the next step shows, the checklist ticks, and the notice is a calm line.
    const h = makeHome({ origin: origin() });
    const { run, code } = await startLogin(h, "e2e-onboard-laptop");
    await page.goto(`${base()}/device`);
    await page.getByText("Step 2 of 3: Connect this computer").waitFor();
    const input = page.getByLabel("Code from your terminal");
    await input.click();
    await input.pressSequentially(code);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByRole("heading", { name: "Device approved" }).waitFor();
    assert.equal(await page.getByText("mental sync", { exact: true }).count(), 1);
    assert.equal((await run.done).status, 0);
    await page.getByRole("link", { name: "Go to Repositories" }).click();
    await page.getByText("2 of 3 steps done.").waitFor();
    await page.getByText("New computer e2e-onboard-laptop connected from this browser.").waitFor();
    assert.equal(await page.getByText("A security notice needs your attention.").count(), 0, "no red alarm for your own approval");

    // A second browser session of the same account still gets the alarm for that same notice.
    const { ctx: other, page: otherPage } = await signIn(email, undefined);
    await otherPage.getByText("A security notice needs your attention.").waitFor();
    assert.equal(await otherPage.getByText(/New computer e2e-onboard-laptop/).count(), 0);
    await other.close();

    // The first sync puts the repository on the start page, and its page lists the notes.
    await cliJson(h, ["decide", "--title", "Use <b>sqlite</b>", "--body", "Simple.", "--tag", "t1", "--json"]);
    await journal(h, "First hop");
    await sync(h);
    const gh = server.github.fake;
    const { login } = (await dash(acct.ctx, "GET", "/v1/dash/me")).json.github;
    const name = (await dash(acct.ctx, "GET", "/v1/dash/projects")).json.projects[0].origins[0].replace("github.com/", "");
    await page.reload();
    await page.getByRole("link", { name: new RegExp(`^${name}.*App not installed`) }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Get started" }).count(), 0, "the checklist is done");
    gh.addRepo({ owner: "e2e", name: name.split("/")[1] });
    gh.setPermission(name, login, "write");
    gh.install("e2e");
    await waitFor(async () => {
      await page.getByRole("button", { name: "Refresh" }).click();
      return (await page.getByText("App not installed").count()) === 0;
    }, { timeout: 20_000, what: "the app to show as installed" });
    await page.getByRole("link", { name: new RegExp(`^${name}`) }).click();
    await page.getByRole("heading", { name, level: 1 }).waitFor();
    const notes = page.getByRole("list", { name: "Notes" });
    await notes.getByText("Use <b>sqlite</b>", { exact: true }).waitFor();
    await notes.getByText(/First hop/).waitFor();
    await acct.ctx.close();
    rmSync(h.home, { recursive: true, force: true });
  });
});

describe("Mental Pro move to a team end to end", { concurrency: false }, () => {
  test("35. a repo synced alone moves to a new team in the browser, keeps syncing, and a teammate invited from the project Members tab joins it", async () => {
    const ali = await signIn(uniq("mover"), undefined);
    const page = ali.page;
    const H = makeHome({ origin: `git@github.com:e2e/moved-${rid}.git` });
    s.mover = H;
    await pair(H, page, "mover-laptop");
    await journal(H, "Before the move");
    await sync(H);
    const mine = (await dash(ali.ctx, "GET", "/v1/dash/projects")).json.projects;
    assert.equal(mine.length, 1, "the first sync created one personal project");
    const project = mine[0];
    assert.equal(project.team, null);
    const teamResp = await dash(ali.ctx, "POST", "/v1/dash/teams", { name: "Mover Team" });
    assert.equal(teamResp.status, 200, JSON.stringify(teamResp.json));

    // Alone: the Members tab says so and offers the move.
    await page.goto(`${base()}/projects/${project.id}`);
    await page.getByRole("tab", { name: "Members" }).click();
    await page.getByText("Only you").first().waitFor();
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("tabpanel", { name: "Settings" }).getByRole("button", { name: "Move to a team" }).click();
    await page.getByRole("dialog").getByLabel("Team", { exact: true }).selectOption({ label: "Mover Team" });
    await page.getByRole("button", { name: "Move project" }).click();
    await page.getByText(/now belongs to Mover Team/).waitFor();
    const moved = (await dash(ali.ctx, "GET", `/v1/dash/projects/${project.id}`)).json;
    assert.equal(moved.project.team.name, "Mover Team");
    assert.equal(moved.project.id, project.id, "same project id");
    assert.deepEqual(moved.members.filter((m) => m.status === "active").map((m) => m.role), ["maintainer"]);

    // The computer that was already syncing keeps syncing, and still holds its history.
    await journal(H, "After the move");
    const after = await sync(H);
    assert.equal(after.pushed >= 0, true);
    assert.ok(titles(H).includes("Before the move"), "local history is untouched");

    // Invite a teammate from the project Members tab.
    const mateEmail = uniq("mate");
    await page.getByRole("tab", { name: "Members" }).click();
    await page.getByRole("button", { name: "Invite by email" }).click();
    await page.getByLabel("Email address").fill(mateEmail);
    await page.getByRole("button", { name: "Create invite" }).click();
    await page.getByText("This link is shown once.").waitFor();
    const link = (await page.locator(".copyblock code").first().textContent()).trim();
    assert.match(link, INVITE_LINK_RE);
    await page.getByRole("button", { name: "Done" }).click();

    const mate = await signIn(mateEmail, undefined);
    await mate.page.goto(link);
    await mate.page.getByRole("button", { name: "Accept invite" }).click();
    await mate.page.getByRole("heading", { name: "Connect your computer" }).waitFor();

    // Both people see the project with two members.
    for (const who of [ali, mate]) {
      const detail = (await dash(who.ctx, "GET", `/v1/dash/projects/${project.id}`)).json;
      assert.equal(detail.members.filter((m) => m.status === "active").length, 2);
    }
    await mate.page.goto(`${base()}/projects`);
    const row = mate.page.getByRole("link", { name: /Mover Team/ });
    await row.waitFor();
    assert.match(await row.innerText(), /2 members/);
    await page.goto(`${base()}/projects/${project.id}/members`);
    await page.getByRole("list", { name: "Project members and invites" }).getByRole("listitem").nth(1).waitFor();
    await mate.ctx.close();
    await ali.ctx.close();
  });
});

/** Fails when any GitHub token the fake issued appears in `text`. */
function assertNoGitHubToken(text, where) {
  for (const t of server.github.fake.tokens()) assert.ok(!text.includes(t), `a GitHub token leaked into ${where}`);
}

describe("Mental Pro GitHub sign-in end to end", { concurrency: false }, () => {
  test("36. a new person signs in with GitHub from /device, approves mental login, syncs, and no GitHub token leaves the Worker", async () => {
    const email = uniq("ghnew");
    const gh = server.github.fake.addUser({ login: `octo-${rid}`, email });
    const H = makeHome({ origin: `git@github.com:e2e/gh-${rid}.git` });
    s.ghNew = H;
    const { run, code } = await startLogin(H, "gh-laptop");

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${base()}/device`);
    await page.getByText("Sign in first, then approve your device.").waitFor();
    await continueWithGitHub(page, gh.login);
    assert.equal(new URL(page.url()).pathname, "/device", "GitHub sign-in returns to /device");
    const me = (await dash(ctx, "GET", "/v1/dash/me")).json;
    assert.deepEqual(me.github, { login: gh.login });
    assert.equal(me.account.emails[0].email, email, "the verified primary GitHub email becomes the account email");
    server.grantPro(email);

    await approveInBrowser(page, code, "gh-laptop");
    const done = await run.done;
    assert.equal(done.status, 0, done.stderr);
    await journal(H, "Signed in through GitHub");
    await sync(H);
    assert.equal((await dash(ctx, "GET", "/v1/dash/projects")).json.projects.length, 1, "the sync created the project");

    // The tokens stay encrypted in D1 and never reach the browser, the CLI or the logs.
    assert.ok(server.github.fake.tokens().length >= 2, "the fake issued an access and a refresh token");
    assertNoGitHubToken(JSON.stringify(server.d1("SELECT * FROM connections")), "D1");
    assertNoGitHubToken(JSON.stringify(await ctx.cookies()), "browser cookies");
    assertNoGitHubToken(JSON.stringify(me), "/v1/dash/me");
    assertNoGitHubToken(readFileSync(proCredentialsPath(H.home), "utf8"), "CLI credentials");
    assertNoGitHubToken(server.log(), "the Worker log");
    await ctx.close();
  });

  test("37. GitHub edge cases: cancel, callback replay, a fresh browser, a renamed GitHub user, and an email that another account had", async () => {
    // Cancel on GitHub: nothing changes, and the page says so.
    const ctx1 = await browser.newContext();
    const p1 = await ctx1.newPage();
    await p1.goto(`${base()}/`);
    await continueWithGitHub(p1, null);
    await p1.getByRole("heading", { name: "GitHub sign-in cancelled" }).waitFor();
    assert.equal((await dash(ctx1, "GET", "/v1/dash/me")).status, 401);

    // A real sign-in, then the same callback URL again: the state works once.
    const gh = server.github.fake.addUser({ login: `rename-${rid}`, email: uniq("ghrename") });
    await p1.goto(`${base()}/`);
    const callback = await continueWithGitHub(p1, gh.login);
    const first = (await dash(ctx1, "GET", "/v1/dash/me")).json;
    assert.deepEqual(first.github, { login: gh.login });
    await p1.goto(callback);
    await p1.getByRole("heading", { name: "This sign-in expired" }).waitFor();

    // The callback opened in a fresh browser, with no state cookie, is refused too.
    const ctx2 = await browser.newContext();
    const p2 = await ctx2.newPage();
    await p2.goto(callback);
    await p2.getByRole("heading", { name: "This sign-in expired" }).waitFor();
    assert.equal((await dash(ctx2, "GET", "/v1/dash/me")).status, 401);

    // A renamed GitHub user signs in to the same account, and the new login is stored.
    server.github.fake.renameUser(gh.id, `renamed-${rid}`);
    await p2.goto(`${base()}/`);
    await continueWithGitHub(p2, `renamed-${rid}`);
    const renamed = (await dash(ctx2, "GET", "/v1/dash/me")).json;
    assert.equal(renamed.account.id, first.account.id, "same account after the rename");
    assert.deepEqual(renamed.github, { login: `renamed-${rid}` });

    // A GitHub user whose email another account had gets the address, never that account.
    const owner = await signIn(uniq("ghowner"), undefined, { pro: false });
    const taken = server.github.fake.addUser({ login: `taken-${rid}`, email: owner.account.email });
    const ctx3 = await browser.newContext();
    const p3 = await ctx3.newPage();
    await p3.goto(`${base()}/`);
    await continueWithGitHub(p3, taken.login);
    const takenMe = (await dash(ctx3, "GET", "/v1/dash/me")).json;
    assert.notEqual(takenMe.account.id, owner.account.id);
    assert.deepEqual(takenMe.account.emails.map((e) => e.email), [owner.account.email]);
    const ownerMe = (await dash(owner.ctx, "GET", "/v1/dash/me")).json;
    assert.equal(ownerMe.github.login, gitHubUser(owner.account.email).login, "the owner keeps the account");
    assert.deepEqual(ownerMe.account.emails, []);
    await owner.page.goto(`${base()}/`);
    await owner.page.getByText(`@${ownerMe.github.login}`).first().waitFor();
    for (const c of [ctx1, ctx2, ctx3, owner.ctx]) await c.close();
  });
});

describe("Mental Pro team sync end to end", { concurrency: false }, () => {
  const org = `org-${rid}`;
  const name = `${org}/app`;
  /** One person with a browser and a computer that has the repository. */
  async function person(tag, level) {
    const email = uniq(tag);
    const { login } = gitHubUser(email);
    server.github.fake.setPermission(name, login, level);
    const { ctx, page, account } = await signIn(email, undefined, { pro: false });
    const h = makeHome({ origin: `git@github.com:${name}.git` });
    const p = { ctx, page, account, login, h };
    s[`team-${tag}`] = h;
    return p;
  }
  const write = async (p, kind, title, ...extra) => {
    const { r, env } = await cliJson(p.h, [kind, "--title", title, "--body", `Body of ${title}.`, "--tag", "e2e", ...extra, "--json"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return env.data.path;
  };
  /** Whether the computer of a person holds a teammate's note with this text. */
  const finds = (p, text) => {
    const cache = join(p.h.home, ".cache", "mental", "pro");
    return filesUnder(cache).some((f) => f.includes("/peers/") && readFileSync(join(cache, f), "utf8").includes(text));
  };
  const tab = (p) => p.page.getByRole("tabpanel");
  const click = (p, button) => p.page.getByRole("button", { name: button, exact: true }).click();

  test("38. two people of one repository: turn on, join, share, pick older notes, remove, let back, leave and take back", async () => {
    server.github.fake.addRepo({ owner: org, name: "app" });
    server.github.fake.install(org);
    const ali = await person("tsali", "admin");
    const paul = await person("tspaul", "write");
    s.tsAli = ali;
    s.tsPaul = paul;

    // The plan of the repository pays for both, also for their own sync.
    await ali.page.goto(`${base()}/`);
    await ali.page.getByRole("link", { name: new RegExp(name) }).click();
    await ali.page.getByRole("tab", { name: "Team" }).click();
    await tab(ali).getByText(/needs a plan for this repository/).waitFor();
    server.grantRepo(name);
    for (const p of [ali, paul]) {
      await pair(p.h, p.page, `${p.login}-laptop`);
      await write(p, "decide", `Old decision of ${p.login}`);
      await sync(p.h);
    }

    // `mental team join` leads to the page. Ali turns it on and joins.
    const lead = await cliJson(ali.h, ["team", "join", "--no-open", "--json"]);
    assert.equal(lead.r.status, 0, lead.r.stderr);
    await ali.page.goto(lead.env.data.url.includes("/team") ? lead.env.data.url : ali.page.url().replace(/\/device.*/, "/"));
    if (!lead.env.data.url.includes("/team")) {
      await ali.page.getByRole("link", { name: new RegExp(name) }).click();
      await ali.page.getByRole("tab", { name: "Team" }).click();
    }
    await click(ali, "Turn on team sync");
    await tab(ali).getByText(/Nobody has joined yet/).waitFor();
    await axeCheck(ali.page, "team tab before joining");
    await click(ali, "Join team sync");
    await tab(ali).getByText(/You joined/).first().waitFor();

    // Paul hears about it from his own sync, and joins from the address that the CLI gives.
    await sync(paul.h);
    const url = (await cliJson(paul.h, ["team", "join", "--no-open", "--json"])).env.data.url;
    assert.match(new URL(url).pathname, /^\/repositories\/repo_\w+\/team$/);
    await paul.page.goto(url);
    await click(paul, "Join team sync");
    await tab(paul).getByText(/You joined/).first().waitFor();
    for (const p of [ali, paul]) await sync(p.h);

    // Only what is new is shared, and never what is private.
    const fresh = await write(ali, "decide", "Fresh decision of Ali");
    await write(ali, "note", "Secret thought of Ali", "--private");
    await journal(ali.h, "Hop of Ali after joining");
    await sync(ali.h);
    await waitFor(async () => (await sync(paul.h), finds(paul, "Fresh decision of Ali")), { what: "Ali's new decision at Paul's computer" });
    assert.equal(finds(paul, `Old decision of ${ali.login}`), false, "nothing from before joining");
    assert.equal(finds(paul, "Secret thought of Ali"), false, "nothing private");
    assert.equal(existsSync(join(paul.h.bundle, fresh)), false, "not in Paul's own notes");

    // The web shows the same to Paul, with the author.
    const id = new URL(url).pathname.split("/")[2];
    await paul.page.goto(`${base()}/repositories/${id}`);
    await click(paul, "Team");
    const list = paul.page.getByRole("list", { name: "Notes" });
    await list.getByText("Fresh decision of Ali").waitFor();
    assert.match(await list.innerText(), new RegExp(`${ali.login} · Decision`));
    assert.doesNotMatch(await list.innerText(), /Old decision|Secret thought/);

    // Ali picks the older decision on the page.
    await ali.page.goto(url);
    await click(ali, "Show my older notes");
    const older = ali.page.getByRole("list", { name: "Older notes" });
    await older.getByText(`Old decision of ${ali.login}`).waitFor();
    assert.doesNotMatch(await older.innerText(), /Secret thought|Fresh decision/);
    await ali.page.getByRole("checkbox", { name: new RegExp(`Old decision of ${ali.login}`) }).check();
    await axeCheck(ali.page, "team tab with older notes");
    await click(ali, "Share 1 note with the team");
    await tab(ali).getByText("1 note is shared with the team now.").waitFor();
    await waitFor(async () => (await sync(paul.h), finds(paul, `Old decision of ${ali.login}`)), { what: "the older decision at Paul's computer" });

    // Ali removes Paul and keeps his notes. Paul's computer loses the notes of Ali and keeps his own.
    await write(paul, "decide", "Decision of Paul");
    await sync(paul.h);
    await waitFor(async () => (await sync(ali.h), finds(ali, "Decision of Paul")), { what: "Paul's decision at Ali's computer" });
    const own = bundleBytes(paul.h);
    await click(ali, `Remove ${paul.login}`);
    await ali.page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
    await tab(ali).getByText(`${paul.login} is removed from this team sync.`).waitFor();
    await sync(paul.h);
    assert.equal(finds(paul, "Fresh decision of Ali"), false, "Ali's notes left Paul's computer");
    assert.deepEqual(bundleBytes(paul.h), own, "Paul's own notes are untouched");
    await paul.page.goto(url);
    await paul.page.getByRole("heading", { name: "An admin removed you" }).waitFor();
    await sync(ali.h);
    assert.equal(finds(ali, "Decision of Paul"), true, "Paul's notes stay with the team");

    // Let back is not a join. Paul joins again, then leaves and takes his notes back.
    await click(ali, `Let ${paul.login} join again`);
    await tab(ali).getByText(`${paul.login} can join again.`).waitFor();
    await paul.page.reload();
    await click(paul, "Join team sync");
    await tab(paul).getByText(/You joined/).first().waitFor();
    await sync(paul.h);
    assert.equal(finds(paul, "Fresh decision of Ali"), true);
    await click(paul, "Leave team sync");
    await paul.page.getByRole("radio", { name: /Take them back/ }).check();
    await axeCheck(paul.page, "leave dialog");
    await paul.page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
    await tab(paul).getByText(/your notes are removed from the team/).waitFor();
    await sync(ali.h);
    assert.equal(finds(ali, "Decision of Paul"), false, "Paul took his notes back");

    // On a phone nothing is wider than the screen.
    for (const p of [ali, paul]) {
      await p.page.setViewportSize({ width: 390, height: 844 });
      await p.page.goto(url);
      await tab(p).getByRole("heading").first().waitFor();
      await noOverflow(p.page, `team tab of ${p.login}`);
      await p.ctx.close();
    }
  });
});
