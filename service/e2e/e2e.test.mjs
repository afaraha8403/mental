/**
 * End-to-end suite for Mental Pro: the real CLI, the real Worker (`wrangler dev`, local D1 and
 * Durable Objects) and the real dashboard in Chromium. Run with `npm run e2e`.
 *
 * Tests run in order and share state (accounts, devices, the project). Scenario numbers follow the
 * M1 verification list; isolation (10), protocol (11) and accessibility (12) run before account
 * deletion (9) because deletion destroys the data they need.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { loadProCredentials, proCredentialsPath } from "../../bin/lib/pro.mjs";
import { git, initRepo, tempDir, tempHome } from "../../test/helpers.mjs";
import { projectSliceDir, resolveOrCreateBinding } from "../../bin/lib/bindings.mjs";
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

/** The own projects of the signed-in person: `{ id, name, repository }`. */
async function ownProjects(ctx) {
  const { repositories } = (await dash(ctx, "GET", "/v1/dash/repositories")).json;
  return repositories.filter((r) => r.project).map((r) => ({ ...r.project, repository: r.name }));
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
  await page.getByRole("navigation", { name: "Main" }).waitFor();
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

/** Opens the list of revoked devices, which is folded. */
const showRevoked = (page) => page.locator("summary", { hasText: /\d+ revoked/ }).click();

/**
 * Opens one HTML mail in Chromium and checks the branded layout a person sees:
 * logo, heading, action button, and the fallback URL.
 */
async function assertBrandedMail(mail, { heading, action, href, contains = [] }) {
  assert.ok(mail.html, "mail has an HTML body");
  assert.doesNotMatch(`${mail.text}${mail.html}`, /mtl_dev_/, "the mail never carries a token");
  const page = await browser.newPage();
  try {
    await page.setContent(mail.html, { waitUntil: "domcontentloaded" });
    await page.getByRole("img", { name: "Mental" }).waitFor();
    // The mail heading is a table cell, not an h1, so mail clients keep the layout.
    await page.getByText(heading, { exact: true }).waitFor();
    const button = page.getByRole("link", { name: action, exact: true });
    await button.waitFor();
    assert.equal(await button.getAttribute("href"), href);
    await page.getByRole("link", { name: href, exact: true }).waitFor();
    // The inbox preheader is hidden and often repeats the same words, so match the visible body.
    for (const text of contains) await page.getByText(text).filter({ visible: true }).first().waitFor();
  } finally {
    await page.close();
  }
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

/** The link of a repository. Its card has the owner and the name on two lines, which a browser reads with a space between them. */
const named = (repository) => new RegExp(repository.replace("/", "/\\s?"));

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
    for (const [path, heading] of [["/", "Home"], ["/notes", "Notes"], ["/repositories", "Repositories"], ["/devices", "Devices"], ["/settings", "Settings"]]) {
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
    const approved = await waitFor(async () => (await server.outbox(EMAIL1)).find((m) => /new device was approved/i.test(m.subject)), { what: "browser device approval mail" });
    await assertBrandedMail(approved, {
      heading: "New device approved",
      action: "Open devices",
      href: `${base()}/devices`,
      contains: ["e2e-device-A"],
    });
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
    await showRevoked(page);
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
    await showRevoked(s.page1);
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
    assert.deepEqual(await ownProjects(two.ctx), []);
    const one = await ownProjects(s.ctx1);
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
      assert.match(env.error.hint, /npm i -g github:afaraha8403\/mental/);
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
    for (const [path, heading] of [["/", "Home"], ["/notes", "Notes"], ["/notes?view=board", "Notes"], ["/repositories", "Repositories"]]) {
      await page.goto(base() + path);
      await page.getByRole("heading", { name: heading, level: 1 }).waitFor();
      await page.getByText(/^Loading/).first().waitFor({ state: "detached" });
      await labelled(page, path);
      await noOverflow(page, path);
      await axe(page, path);
    }
    await page.getByRole("button", { name: /^Account/ }).click();
    await page.getByRole("button", { name: "Sign out" }).waitFor();
    await axe(page, "account menu");
    for (const section of ["", "/security", "/plan", "/data"]) {
      await page.goto(`${base()}/settings${section}`);
      await page.getByRole("tabpanel").getByRole("heading").first().waitFor();
      await labelled(page, `settings${section}`);
      await noOverflow(page, `settings${section}`);
      await axe(page, `settings${section}`);
    }
    await ctx.close();
  });

  test("13. a synced repository in the browser: export download, then delete of the synced notes", async () => {
    const page = s.page1;
    const h = makeHome({ origin: origin() });
    s.M2 = h;
    const creds = await pair(h, page, "e2e-device-M2");
    const { env } = await cliJson(h, ["decide", "--title", "Export me é", "--body", "Exported body.", "--tag", "t1", "--json"]);
    const { serverProjectId: id } = (await sync(h)).project;
    const project = (await ownProjects(s.ctx1)).find((p) => p.id === id);
    assert.ok(project, "the synced repository is in the list");

    await page.goto(`${base()}/settings/data`);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Export my data" }).click(),
    ]);
    assert.match(download.suggestedFilename(), /^mental-export-\d{4}-\d{2}-\d{2}\.json$/);
    const exported = JSON.parse(readFileSync(await download.path(), "utf8"));
    assert.equal(exported.account.emails[0].email, EMAIL1);
    const mine = exported.projects.find((p) => p.project.id === id);
    assert.equal(mine.project.name, project.name);
    assert.equal(mine.records.find((r) => r.key === env.data.path).body, readFileSync(join(h.bundle, env.data.path), "utf8"));

    await page.goto(`${base()}/repositories/${id}/settings`);
    await page.getByRole("button", { name: "Delete synced notes" }).click();
    const confirmButton = page.getByRole("dialog").getByRole("button", { name: "Delete synced notes" });
    assert.equal(await confirmButton.isDisabled(), true, "delete needs the typed name");
    await page.getByLabel(`Type ${project.name} to confirm`).fill(project.name);
    await confirmButton.click();
    await page.getByRole("heading", { name: "Repositories", level: 1 }).waitFor();
    assert.ok(!(await ownProjects(s.ctx1)).some((p) => p.id === id));
    assert.equal((await deviceApi(creds.token, "GET", `/v1/spaces/${id}/changes`)).status, 403, "the space is gone");
    assert.ok(existsSync(join(h.bundle, env.data.path)), "the notes on the computer stay");
  });

  test("14. static assets served without the Worker carry the security headers", async () => {
    const html = await (await fetch(`${base()}/`)).text();
    const asset = /\/assets\/[^"]+\.js/.exec(html)?.[0];
    assert.ok(asset, "index.html references a hashed asset");
    for (const path of ["/", "/devices", "/settings", asset]) {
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
    const projects = await ownProjects(one.ctx);
    assert.ok(projects.some((p) => p.id === d.project.serverProjectId));
    assert.ok(projects.some((p) => p.id === s.projectId));
    assert.equal((await deviceApi(devD.token, "GET", "/v1/me")).status, 200);

    await one.page.goto(`${base()}/settings/data`);
    await one.page.getByRole("button", { name: "Delete account" }).click();
    const del = one.page.getByRole("dialog").getByRole("button", { name: "Delete my account" });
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
    assert.deepEqual(await ownProjects(again.ctx), []);
    assert.deepEqual((await dash(again.ctx, "GET", "/v1/dash/devices")).json.devices, []);
    // Account 2 is untouched by account 1's deletion.
    assert.equal((await deviceApi(s.devC.token, "GET", "/v1/me")).status, 200);
    await again.ctx.close();
    await one.ctx.close();
  });
});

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
    await acct.page.goto(`${base()}/devices`);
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
    await acct.page.goto(`${base()}/devices`);
    await acct.page.getByRole("heading", { name: "Devices", level: 1 }).waitFor();
    assert.equal(await acct.page.getByRole("complementary", { name: "Pro status" }).count(), 0, "an active account sees no banner");
    await acct.page.goto(`${base()}/settings/plan`);
    await acct.page.getByText(/^Pro is active/).waitFor();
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

    await page.goto(`${base()}/devices`);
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
    const mail = await waitFor(async () => (await server.outbox(email)).find((m) => /new device was approved/i.test(m.subject) && m.text.includes("e2e-lin-B")), { what: "device approval mail" });
    assert.match(mail.text, /e2e-lin-A/);
    assert.match(mail.text, /e2e-lin-B/);
    await assertBrandedMail(mail, {
      heading: "New device approved",
      action: "Open devices",
      href: `${base()}/devices`,
      contains: ["e2e-lin-A", "e2e-lin-B"],
    });

    await page.goto(`${base()}/devices`);
    const item = (name) => page.locator("li.item").filter({ has: page.getByRole("heading", { name, exact: true }) });
    await item("e2e-lin-B").getByText("Linux · approved by e2e-lin-A").waitFor();
    await item("e2e-lin-A").getByText("Linux · approved in a browser").waitFor();
    const review = page.getByRole("link", { name: /Review it in Settings/ });
    await review.waitFor();
    assert.equal(await review.getAttribute("href"), "/settings/security#notices");

    // Revoke A and tick B.
    await item("e2e-lin-A").getByRole("button", { name: "Revoke e2e-lin-A" }).click();
    await page.getByLabel(/e2e-lin-B/).check();
    await page.getByRole("button", { name: "Yes, revoke" }).click();
    await showRevoked(page);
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
    const origins = async (acct) => (await ownProjects(acct.ctx)).map((p) => `github.com/${p.repository}`);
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
});

describe("Mental Pro onboarding end to end", { concurrency: false }, () => {
  test("34. a new account without Pro: start page checklist, Request access, operator grant, Pro active, own device is a calm line", async () => {
    const email = uniq("onboard");
    const acct = await signIn(email, undefined, { pro: false });
    const page = acct.page;

    // The first sign-in ends on the start page with the checklist, not on an empty Devices page.
    await page.getByRole("heading", { name: "Home", level: 1 }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    await page.getByRole("heading", { name: "Get started", level: 2 }).waitFor();
    await page.getByText("0 of 3 steps done.").waitFor();
    await page.getByRole("button", { name: "Copy prompt" }).waitFor();
    await page.getByRole("tab", { name: "By hand" }).click();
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
    const requestMail = await waitFor(async () => (await server.outbox(server.operatorEmail)).find((m) => m.subject === "Mental Pro access request" && m.text.includes(email)), { what: "operator access-request mail" });
    await assertBrandedMail(requestMail, {
      heading: "Pro access request",
      action: "Open the dashboard",
      href: `${base()}/`,
      contains: [email, "They sent no message."],
    });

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
    await page.getByRole("heading", { name: "Get started", level: 2 }).waitFor();
    assert.equal(await page.getByRole("complementary", { name: "Pro status" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: /access/i }).count(), 0);

    // Connect a computer through /device: the next step shows, the checklist ticks, and the notice is a calm line.
    const h = makeHome({ origin: origin() });
    const { run, code } = await startLogin(h, "e2e-onboard-laptop");
    await page.goto(`${base()}/device`);
    const input = page.getByLabel("Code from your terminal");
    await input.click();
    await input.pressSequentially(code);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByRole("heading", { name: "Device approved" }).waitFor();
    assert.equal(await page.getByText("mental sync", { exact: true }).count(), 1);
    assert.equal((await run.done).status, 0);
    await page.getByRole("link", { name: "Go to Home" }).click();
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
    writeFileSync(join(h.root, "favicon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>');
    git(h.root, ["add", "favicon.svg"], h.home);
    assert.equal((await sync(h)).icon, "favicon.svg");
    const gh = server.github.fake;
    const { login } = (await dash(acct.ctx, "GET", "/v1/dash/me")).json.github;
    const name = (await ownProjects(acct.ctx))[0].repository;
    await page.reload();
    await page.getByRole("region", { name: "Needs an answer" }).getByText("Use <b>sqlite</b>", { exact: true }).waitFor();
    await page.getByRole("region", { name: "What happened" }).getByText("First hop").first().waitFor();
    assert.equal(await page.getByRole("heading", { name: "Get started" }).count(), 0, "the checklist is done");
    await page.goto(`${base()}/repositories`);
    const row = page.getByRole("main").getByRole("link", { name: named(name) });
    await row.getByText("App not installed").waitFor();
    // The picture comes from the repository itself, and the browser can draw it.
    await waitFor(() => row.locator("img").first().evaluate((img) => /\/icon\?v=/.test(img.src) && img.naturalWidth > 0), { what: "the icon of the repository" });
    gh.addRepo({ owner: "e2e", name: name.split("/")[1] });
    gh.setPermission(name, login, "write");
    gh.install("e2e");
    await waitFor(async () => {
      await page.getByRole("button", { name: "Refresh" }).click();
      return (await page.getByText("App not installed").count()) === 0;
    }, { timeout: 20_000, what: "the app to show as installed" });
    await row.click();
    await page.getByRole("heading", { name, level: 1 }).waitFor();
    // The page of a repository starts with where the work stopped, and has every note in its own tab.
    await page.getByRole("region", { name: "Pick up here" }).getByText("First hop").first().waitFor();
    await page.getByRole("tab", { name: "Notes" }).click();
    await page.getByText("2 notes", { exact: true }).waitFor();
    await page.getByRole("link", { name: /Use <b>sqlite<\/b>/ }).click();
    await page.getByRole("article", { name: "Note" }).getByText("Simple.").waitFor();
    await page.getByRole("searchbox", { name: "Search notes" }).fill("hop");
    await page.getByText("1 of 2 notes").waitFor();
    await page.getByRole("link", { name: /First hop/ }).waitFor();
    // The palette finds a note from any page.
    await page.goto(`${base()}/devices`);
    await page.getByRole("heading", { name: "Devices", level: 1 }).waitFor();
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox", { name: "Search all notes" }).fill("sqlite");
    await page.getByRole("option", { name: /Use <b>sqlite<\/b>/ }).click();
    await page.getByRole("article", { name: "Note" }).getByText("Simple.").waitFor();
    await acct.ctx.close();
    rmSync(h.home, { recursive: true, force: true });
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
    assert.equal(me.github.login, gh.login);
    assert.equal(me.account.emails[0].email, email, "the verified primary GitHub email becomes the account email");
    server.grantPro(email);

    await approveInBrowser(page, code, "gh-laptop");
    const done = await run.done;
    assert.equal(done.status, 0, done.stderr);
    await journal(H, "Signed in through GitHub");
    await sync(H);
    assert.equal((await ownProjects(ctx)).length, 1, "the sync created the project");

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
    assert.equal(first.github.login, gh.login);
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
    assert.equal(renamed.github.login, `renamed-${rid}`);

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
    await owner.page.getByRole("button", { name: `Account: @${ownerMe.github.login}` }).waitFor();
    for (const c of [ctx1, ctx2, ctx3, owner.ctx]) await c.close();
  });
});

describe("Mental Pro team sync end to end", { concurrency: false }, () => {
  const org = `org-${rid}`;
  /** One person with a browser and a computer that has the repository `name`. */
  async function person(name, tag, level) {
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
    const name = `${org}/app`;
    server.github.fake.addRepo({ owner: org, name: "app" });
    server.github.fake.install(org);
    const ali = await person(name, "tsali", "admin");
    const paul = await person(name, "tspaul", "write");
    s.tsAli = ali;
    s.tsPaul = paul;

    // The plan of the repository pays for both, also for their own sync.
    await ali.page.goto(`${base()}/repositories`);
    await ali.page.getByRole("main").getByRole("link", { name: named(name) }).first().click();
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
    // The CLI does not know the page of the repository before somebody turned team sync on, so it opens the list.
    assert.equal(new URL(lead.env.data.url).pathname, "/repositories");
    await ali.page.goto(lead.env.data.url);
    await ali.page.getByRole("main").getByRole("link", { name: named(name) }).first().click();
    await ali.page.getByRole("tab", { name: "Team" }).click();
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
    await paul.page.goto(`${base()}/repositories/${id}/notes`);
    const line = paul.page.getByRole("link", { name: /Fresh decision of Ali/ });
    await line.waitFor();
    assert.match(await line.innerText(), new RegExp(ali.login));
    assert.doesNotMatch(await paul.page.getByRole("main").innerText(), new RegExp(`Old decision of ${ali.login}|Secret thought`));

    // Ali picks the older decision on the page.
    await ali.page.goto(url);
    await click(ali, "Show my older notes");
    const older = ali.page.getByRole("list", { name: "Older notes" });
    await older.getByText(`Old decision of ${ali.login}`, { exact: true }).waitFor();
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
      for (const part of ["", "/notes", "/plan", "/settings"]) {
        await p.page.goto(url.replace(/\/team$/, part));
        await p.page.getByRole("tabpanel").filter({ hasNotText: /Loading/, hasText: /\w/ }).waitFor();
        await noOverflow(p.page, `repository page${part} of ${p.login}`);
        await axeCheck(p.page, `repository page${part} of ${p.login}`);
      }
      await p.ctx.close();
    }
  });

  test("39. a teammate sees one person with the branch of each computer, and never a T3 thread link", async () => {
    const owner = `duo-${rid}`;
    const name = `${owner}/app`;
    server.github.fake.addRepo({ owner, name: "app" });
    server.github.fake.install(owner);
    const ola = await person(name, "tsola", "admin");
    const tess = await person(name, "tstess", "write");
    server.grantRepo(name);
    const second = makeHome({ origin: `git@github.com:${name}.git` });
    s["team-tsola2"] = second;
    await pair(ola.h, ola.page, "ola-1");
    await approveFrom(ola.h, second, "ola-2");
    await pair(tess.h, tess.page, "tess-1");
    const { id } = (await dash(ola.ctx, "GET", "/v1/dash/repositories")).json.repositories.find((r) => r.name === name);
    for (const [p, action] of [[ola, "on"], [ola, "join"], [tess, "join"]]) {
      const r = await dash(p.ctx, "POST", `/v1/dash/repositories/${id}/team/${action}`, {});
      assert.equal(r.status, 200, JSON.stringify(r.json));
    }
    for (const h of [ola.h, second, tess.h]) await sync(h);

    git(second.root, ["checkout", "-b", "feature-b"], second.home);
    for (const [h, task, file] of [[ola.h, "Alpha work", "a.ts"], [second, "Beta work", "b.ts"]]) {
      writeFileSync(join(h.root, file), "x\n");
      const focus = await cliJson(h, ["focus", task, "--path", file, "--json"]);
      assert.equal(focus.r.status, 0, focus.r.stderr + focus.r.stdout);
      // Only a background sync tells the team what you work on.
      const told = await cli(h, ["sync", "--background", "--json"]);
      assert.equal(told.status, 0, told.stderr + told.stdout);
      await sleep(40);
    }
    const peers = async () => (await sync(tess.h), (await cliJson(tess.h, ["team", "show", "--json"])).env.data.peers);
    const [row, ...others] = await waitFor(async () => {
      const all = await peers();
      return all[0]?.devices.length === 2 && all;
    }, { what: "both computers of Ola" });
    assert.deepEqual(others, [], "one entry per person");
    assert.equal(row.handle, ola.login);
    assert.deepEqual(row.devices.map((d) => d.branch).sort(), ["feature-b", "main"]);
    assert.equal(row.focus.text, "Beta work", "the newest focus wins");
    assert.deepEqual([...row.paths].sort(), ["a.ts", "b.ts"]);
    const text = (await cli(tess.h, ["team", "show"])).stdout;
    assert.match(text, /device [^ ]+ — .*branch feature-b/);
    assert.match(text, /device [^ ]+ — .*branch main/);

    // Ola's own journal keeps the link to the thread. Tess gets the entry without it, and loses the entry when it turns private.
    const t3 = join(ola.h.home, "t3");
    mkdirSync(join(t3, "userdata"), { recursive: true });
    writeFileSync(join(t3, "userdata", "environment-id"), "11111111-2222-3333-4444-555555555555\n");
    await journal(ola.h, "Hop in a thread", { T3CODE_HOME: t3, T3CODE_THREAD_ID: "ola-thread" });
    const dir = join(ola.h.bundle, "journal");
    const file = filesUnder(dir).map((f) => join(dir, f)).find((f) => /Hop in a thread/.test(readFileSync(f, "utf8")));
    assert.match(readFileSync(file, "utf8"), /ola-thread/);
    await sync(ola.h);
    await waitFor(async () => (await sync(tess.h), finds(tess, "Hop in a thread")), { what: "Ola's entry at Tess's computer" });
    for (const trace of ["t3.codes", "ola-thread"]) assert.equal(finds(tess, trace), false, `${trace} stays with Ola`);
    await sync(second);
    assert.match(Object.values(readJournalBytes(second.bundle)).join("\n"), /ola-thread/, "Ola's other computer has the link");
    writeFileSync(file, readFileSync(file, "utf8").replace("---\n", "---\nvisibility: private\n"));
    await sync(ola.h);
    await waitFor(async () => (await sync(tess.h), !finds(tess, "Hop in a thread")), { what: "the private entry to leave Tess's computer" });
    for (const p of [ola, tess]) await p.ctx.close();
  });

  test("40. an edit that stays here is never replaced by an older shared text, and an ended GitHub sign-in says what stops", async () => {
    const owner = `held-${rid}`;
    const name = `${owner}/app`;
    server.github.fake.addRepo({ owner, name: "app" });
    server.github.fake.install(owner);
    const ira = await person(name, "tsira", "admin");
    const uma = await person(name, "tsuma", "write");
    server.grantRepo(name);
    await pair(ira.h, ira.page, "ira-1");
    await pair(uma.h, uma.page, "uma-1");
    const key = await write(ira, "note", "Vendor facts");
    await sync(ira.h);
    const { id } = (await dash(ira.ctx, "GET", "/v1/dash/repositories")).json.repositories.find((r) => r.name === name);
    for (const [p, action] of [[ira, "on"], [ira, "join"], [uma, "join"]]) {
      const r = await dash(p.ctx, "POST", `/v1/dash/repositories/${id}/team/${action}`, {});
      assert.equal(r.status, 200, JSON.stringify(r.json));
    }
    for (const p of [ira, uma]) await sync(p.h);

    const file = join(ira.h.bundle, ...key.split("/"));
    const clean = readFileSync(file, "utf8");
    writeFileSync(file, `${clean}\ntoken: ghp_${"a".repeat(36)}\n`);
    const refused = await cliJson(ira.h, ["team", "share", key, "--json"]);
    assert.deepEqual(refused.env.data.refused, [{ name: key, reason: "not_sent" }], refused.r.stdout);
    await sync(uma.h);
    assert.equal(finds(uma, "Body of Vendor facts"), false, "the older text did not go to the team");
    writeFileSync(file, `${clean}\nCall them before noon.\n`);
    assert.deepEqual((await cliJson(ira.h, ["team", "share", key, "--json"])).env.data.shared, [key]);
    await waitFor(async () => (await sync(uma.h), finds(uma, "Call them before noon.")), { what: "the newest text at Uma's computer" });

    // Only the plan of the repository pays for Uma, so her sync stops when GitHub no longer knows her.
    server.d1(`UPDATE connections SET access_enc = NULL, refresh_enc = NULL WHERE account_id = '${uma.account.id}'`);
    await uma.page.goto(`${base()}/repositories`);
    await uma.page.getByRole("button", { name: "Refresh" }).click();
    await uma.page.getByText(/Until you sign in again, team sync and repositories that a repository plan pays for can stop/).waitFor();
    const { r, env } = await cliJson(uma.h, ["sync", "--json"]);
    assert.notEqual(r.status, 0);
    assert.equal(env.error.code, "pro_required");
    for (const p of [ira, uma]) await p.ctx.close();
  });

  test("41. a repository with its own folder: move, backup, loss and restore, and sync goes on without a duplicate or a lost note", async () => {
    const owner = `local-${rid}`;
    const name = `${owner}/app`;
    server.github.fake.addRepo({ owner, name: "app" });
    server.github.fake.install(owner);
    const noa = await person(name, "tsnoa", "admin");
    server.grantRepo(name);
    await pair(noa.h, noa.page, "noa-1");
    const old = await write(noa, "decide", "Written at home");
    await sync(noa.h);
    await cli(noa.h, ["doctor", "--fix-ignore", "--json"]);
    const moved = (await cliJson(noa.h, ["local", "--move", "--delete-home", "--json"])).env.data;
    assert.ok(moved.purged, JSON.stringify(moved));
    const store = join(noa.h.root, ".mental");
    const fresh = await write(noa, "note", "Written in the repository");
    assert.equal(existsSync(join(store, fresh)), true);
    assert.equal((await sync(noa.h)).records.deletedRemote, 0, "a move is not a delete");

    const out = join(noa.h.home, "backup");
    assert.equal((await cliJson(noa.h, ["backup", "--out", out, "--json"])).env.ok, true);
    for (const key of [old, fresh]) rmSync(join(store, key));
    assert.equal((await cliJson(noa.h, ["restore", "--from", out, "--json"])).env.data.slices[0].wrote, 2);
    const after = await sync(noa.h);
    assert.equal(after.records.deletedRemote, 0);
    assert.deepEqual(after.heldRecords, []);

    const second = makeHome({ origin: `git@github.com:${name}.git` });
    s["team-tsnoa2"] = second;
    await approveFrom(noa.h, second, "noa-2");
    await sync(second);
    for (const key of [old, fresh]) assert.equal(readFileSync(join(second.bundle, key), "utf8"), readFileSync(join(store, key), "utf8"), key);
    await noa.ctx.close();
  });

  test("43. a pasted address opens for a teammate with what they can see, and gives nobody a note that was not shared", async () => {
    const owner = `link-${rid}`;
    const name = `${owner}/app`;
    server.github.fake.addRepo({ owner, name: "app" });
    server.github.fake.install(owner);
    const kim = await person(name, "tskim", "admin");
    const lee = await person(name, "tslee", "write");
    server.grantRepo(name);
    await pair(kim.h, kim.page, "kim-laptop");
    await write(kim, "decide", "Before the team");
    await sync(kim.h);

    await kim.page.goto(`${base()}/repositories`);
    await kim.page.getByRole("main").getByRole("link", { name: named(name) }).first().click();
    await kim.page.getByRole("tab", { name: "Team" }).click();
    const repository = kim.page.url().replace(/\/team$/, "");
    assert.match(repository, /\/repositories\/repo_\w+$/, "the address names the repository, which is the same for everyone");
    await click(kim, "Turn on team sync");
    await tab(kim).getByText(/Nobody has joined yet/).waitFor();
    await click(kim, "Join team sync");
    await tab(kim).getByText(/You joined/).first().waitFor();
    await sync(kim.h);
    await write(kim, "decide", "For the team");
    await journal(kim.h, "Journal for the team");
    await sync(kim.h);

    // What Kim can send: the address of the board, of an open note, and the one that Copy link gives.
    const board = `${repository}/notes?view=board`;
    const reader = (page) => page.getByRole("article", { name: "Note" });
    const addressOf = async (title) => {
      await kim.page.getByRole("link", { name: new RegExp(title) }).click();
      await reader(kim.page).getByRole("heading", { name: title }).waitFor();
      return kim.page.url();
    };
    await kim.page.goto(`${repository}/notes`);
    const unshared = await addressOf("Before the team");
    const journalEntry = await addressOf("Journal for the team");
    const shared = await addressOf("For the team");
    await kim.ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base() });
    await reader(kim.page).getByRole("button", { name: "Copy link" }).click();
    const copied = await kim.page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /\/repositories\/repo_\w+\/notes\?note=own%3Aprj_/);

    /** Opens `url` in a browser that is not signed in, and signs in as `login`. */
    const paste = async (url, login) => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.goto(url);
      await continueWithGitHub(page, login);
      await page.getByRole("navigation", { name: "Main" }).waitFor();
      return { ctx, page };
    };
    const mate = await paste(board, lee.login);
    assert.equal(mate.page.url(), board, "sign-in returns to the same tab and view");
    await mate.page.getByText(/Until you join/).waitFor();

    await mate.page.goto(shared);
    await mate.page.getByRole("heading", { name: "Join the team sync first" }).waitFor();
    await axeCheck(mate.page, "a note link before joining");
    await reader(mate.page).getByRole("link", { name: "Join on the Team tab" }).click();
    await click(mate, "Join team sync");
    await tab(mate).getByText(/You joined/).first().waitFor();

    for (const [url, title] of [[shared, "For the team"], [copied, "For the team"], [journalEntry, "Journal for the team"]]) {
      await mate.page.goto(url);
      await reader(mate.page).getByRole("heading", { name: title }).waitFor();
      assert.match(new URL(mate.page.url()).searchParams.get("note"), /^team:repo_/, `${title}: the team copy`);
    }
    await mate.page.goto(unshared);
    await mate.page.getByRole("heading", { name: "You cannot open this note" }).waitFor();
    assert.doesNotMatch(await mate.page.getByRole("main").innerText(), /Before the team/);
    await axeCheck(mate.page, "a link to a note that was not shared");

    // A link that was sent before this has the id of the sender's own project.
    const project = /own%3A(prj_\w+)/.exec(copied)[1];
    await mate.page.goto(`${base()}/repositories/${project}/notes?view=board`);
    await mate.page.waitForURL(board);

    const email = uniq("tsnone");
    const stranger = await paste(shared, gitHubUser(email).login);
    await stranger.page.getByRole("heading", { name: "Repository not in your list" }).waitFor();
    assert.doesNotMatch(await stranger.page.getByRole("main").innerText(), /For the team/);
    for (const p of [kim, lee, mate, stranger]) await p.ctx.close();
  });
});

describe("Mental Pro mail end to end", { concurrency: false }, () => {
  test("42. a copied device token signs the device out and mails the branded cloned-device notice", async () => {
    const email = uniq("clone");
    const acct = await signIn(email, undefined);
    const home = makeHome({ origin: origin() });
    s.clone = home;
    const device = await pair(home, acct.page, "e2e-clone-laptop");
    const rotated = await deviceApi(device.token, "POST", "/v1/device/rotate", { body: {} });
    assert.equal(rotated.status, 200, JSON.stringify(rotated.json));
    assert.equal((await deviceApi(rotated.json.token, "GET", "/v1/me")).status, 200);
    server.d1(`UPDATE device_token_history SET retired_at = retired_at - ${30 * 60 * 1000 + 1000} WHERE device_id = '${device.deviceId}'`);
    const copy = await deviceApi(device.token, "GET", "/v1/me");
    assert.equal(copy.status, 401);
    assert.equal(copy.json.error.code, "device_cloned");
    const mail = await waitFor(async () => (await server.outbox(email)).find((m) => /copied/i.test(m.subject)), { what: "cloned-device mail" });
    await assertBrandedMail(mail, {
      heading: "Device signed out",
      action: "Open devices",
      href: `${base()}/devices`,
      contains: ["e2e-clone-laptop"],
    });
    const notice = (await dash(acct.ctx, "GET", "/v1/dash/me")).json.notices.find((n) => n.kind === "device.cloned");
    assert.ok(notice);
    assert.equal(notice.detail.device_name, "e2e-clone-laptop");
    await acct.ctx.close();
  });
});
