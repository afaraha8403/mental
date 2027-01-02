import { test } from "node:test";
import { openTimeDb, timeDbPath } from "../bin/lib/time.mjs";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { run } from "../bin/cli.mjs";
import { usage } from "../bin/lib/args.mjs";
import { DASHBOARD_PORT, isLaunchableUrl, listenDashboard } from "../bin/lib/dashboard.mjs";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { watermarkPath } from "../bin/lib/watermark.mjs";
import { gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";

const pkg = createRequire(import.meta.url)("../package.json");

function writeConcept(bundle, rel, data, body) {
  const abs = join(bundle, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, stringifyFrontmatter(data, body));
}

function occupyPort(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (err) => {
      // Something else (e.g. a live dashboard) already holds the port; that is just as busy.
      if (err && err.code === "EADDRINUSE") resolve({ close: (cb) => cb && cb() });
      else reject(err);
    });
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

test("TTY no-args heartbeat still exits without starting dashboard", async () => {
  const home = tempHome();
  const { root } = initRepo(home);
  mental(home, root, ["journal", "--json", "--title", "Heartbeat handoff", "--resume", "Read the heartbeat next"]);
  let buf = "";
  const code = await run([], {
    cwd: root,
    home,
    env: gitEnv(home),
    stdout: {
      isTTY: true,
      write(chunk) {
        buf += chunk;
        return true;
      },
    },
    isTTY: true,
  });
  assert.equal(code, 0);
  assert.match(buf, /Heartbeat handoff|Read the heartbeat next/);
  assert.doesNotMatch(buf, /Interactive dashboard/);
  assert.doesNotMatch(buf, /127\.0\.0\.1:3847/);
});

test("usage does not mention a standing dashboard", () => {
  assert.doesNotMatch(usage(), /standing dashboard/i);
  assert.match(usage(), /localhost explorer/i);
});

test("listenDashboard binds 127.0.0.1 and serves where", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    port: 0,
    fallbackOnBusy: false,
    open: false,
  });
  t.after(() => dash.close());
  assert.equal(dash.server.address().address, "127.0.0.1");
  const res = await fetch(`${dash.url}api/where`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.data.mode, "home");
});

test("listenDashboard also serves IPv6 loopback when the stack exists", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    port: 0,
    fallbackOnBusy: false,
    open: false,
  });
  t.after(() => dash.close());
  let res;
  try {
    res = await fetch(`http://[::1]:${dash.port}/api/where`, {
      headers: { Host: `[::1]:${dash.port}` },
    });
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : "";
    const cause = err && typeof err === "object" && "cause" in err ? err.cause : null;
    const nested = cause && typeof cause === "object" && "code" in cause ? cause.code : "";
    if (code === "EADDRNOTAVAIL" || nested === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT" || nested === "EAFNOSUPPORT") {
      return;
    }
    throw err;
  }
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test("default port 3847 falls back when busy; explicit --port does not", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  // A dev dashboard already on the default port blocks it just as well.
  const blocker = await occupyPort(DASHBOARD_PORT).catch((err) => {
    if (err && err.code === "EADDRINUSE") return null;
    throw err;
  });
  t.after(() => new Promise((resolve) => (blocker ? blocker.close(resolve) : resolve())));
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    open: false,
  });
  t.after(() => dash.close());
  assert.equal(dash.fallback, true);
  assert.notEqual(dash.port, DASHBOARD_PORT);

  await assert.rejects(
    () =>
      listenDashboard({
        cwd: root,
        home,
        env: gitEnv(home),
        port: DASHBOARD_PORT,
        fallbackOnBusy: false,
        open: false,
      }),
    (err) => err && err.code === "EADDRINUSE",
  );
});

test("dashboard glance does not mint bindings.json", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    port: 0,
    open: false,
  });
  t.after(() => dash.close());
  await fetch(`${dash.url}api/heartbeat`);
  await fetch(`${dash.url}api/list`);
  await fetch(`${dash.url}api/projects`);
  assert.equal(existsSync(join(home, ".mental", "bindings.json")), false);
});

test("package has no runtime dependencies and ships assets", () => {
  assert.equal(pkg.dependencies, undefined);
  assert.ok(pkg.files.includes("assets"));
});

test("/api/projects does not write a pulse watermark", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const seeded = mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]);
  assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);
  const id = JSON.parse(seeded.stdout).data.id;
  const env = gitEnv(home);
  const wm = watermarkPath(home, id, env);
  assert.equal(existsSync(wm), false);
  const dash = await listenDashboard({ cwd: root, home, env, port: 0, open: false });
  t.after(() => dash.close());
  const res = await fetch(`${dash.url}api/projects`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(existsSync(wm), false);
});

test("POST is 405 and foreign Host is 403", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    port: 0,
    open: false,
  });
  t.after(() => dash.close());
  const post = await fetch(`${dash.url}api/journal`, { method: "POST" });
  assert.equal(post.status, 405);
  const forbidden = await new Promise((resolve, reject) => {
    const req = request(
      { hostname: "127.0.0.1", port: dash.port, path: "/api/where", headers: { Host: "evil.test" } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(forbidden, 403);
});

test("list pages past 50 and show returns exact file text", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const seeded = mental(home, root, ["journal", "--json", "--title", "Seed list", "--resume", "Continue"]);
  assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);
  const bundle = JSON.parse(seeded.stdout).data.root;
  for (let i = 0; i < 51; i++) {
    writeConcept(
      bundle,
      `notes/pad-${String(i).padStart(2, "0")}.md`,
      { type: "Note", title: `Pad ${i}`, status: "active", tags: [] },
      `body of pad ${i}\n`,
    );
  }
  writeConcept(
    bundle,
    "notes/linked.md",
    { type: "Note", title: "Linked", status: "active", tags: [] },
    "See [Pad 0](notes/pad-00.md).\n",
  );
  const idx = mental(home, root, ["reindex", "--json"]);
  assert.equal(idx.status, 0, idx.stderr || idx.stdout);
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    port: 0,
    open: false,
  });
  t.after(() => dash.close());
  const page2 = await fetch(`${dash.url}api/list?type=Note&offset=50&limit=50`);
  const listed = await page2.json();
  assert.equal(page2.status, 200);
  assert.ok(listed.data.total >= 51);
  assert.ok(listed.data.items.length >= 1);
  const shown = await fetch(`${dash.url}api/show?path=notes/pad-00.md`);
  const peek = await shown.json();
  assert.equal(shown.status, 200);
  assert.match(peek.data.text, /body of pad 0/);
  const raw = readFileSync(join(bundle, "notes/pad-00.md"), "utf8");
  assert.equal(peek.data.text, raw);
  const target = await fetch(`${dash.url}api/show?path=notes/pad-00.md`);
  const targetBody = await target.json();
  assert.ok(targetBody.data.backlinks.some((b) => b.path === "notes/linked.md"));
  const graphed = await fetch(`${dash.url}api/graph`);
  const graph = await graphed.json();
  assert.equal(graphed.status, 200);
  assert.ok(graph.data.nodes.some((n) => n.path === "notes/linked.md"));
  assert.ok(graph.data.edges.some((e) => e.from === "notes/linked.md" && e.to === "notes/pad-00.md"));
});

test("track glance is 404 when tracking is off", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]);
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    port: 0,
    open: false,
  });
  t.after(() => dash.close());
  const res = await fetch(`${dash.url}api/track/glance`);
  assert.equal(res.status, 404);
  const html = await fetch(dash.url);
  assert.equal(html.status, 200);
  const page = await html.text();
  assert.match(page, /<title>Mental<\/title>/);
  assert.match(page, /id="view-today"/);
  assert.match(page, /id="inspector"/);
  assert.match(page, /id="palette"/);
  assert.match(page, /id="view-map"/);
  assert.match(page, /id="map-wrap"/);
  const vendor = await fetch(`${dash.url}vendor/mind-map.js`);
  assert.equal(vendor.status, 200);
  assert.match(vendor.headers.get("content-type") || "", /javascript/);
  const bundle = await vendor.text();
  assert.match(bundle, /D3\.js 7\.9\.0/);
  assert.match(bundle, /export \{ _d3 as d3 \}/);
  assert.match(page, /favicon\.png/);
  const icon = await fetch(`${dash.url}favicon.png`);
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get("content-type") || "", /image\/png/);
  const bytes = Buffer.from(await icon.arrayBuffer());
  assert.equal(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.match(page, /href="\/favicon\.svg"/);
  const vector = await fetch(`${dash.url}favicon.svg`);
  assert.equal(vector.status, 200);
  assert.match(vector.headers.get("content-type") || "", /image\/svg\+xml/);
  assert.match(await vector.text(), /<svg[^>]*viewBox="0 0 64 64"/);
});

test("session timeline lists the hop written during that sit-down", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const seeded = mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]);
  assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);
  const enabled = mental(home, root, ["option", "track", "on", "--json"]);
  assert.equal(enabled.status, 0, enabled.stderr || enabled.stdout);
  const started = mental(home, root, ["track", "start", "--json", "--via", "cli", "--title-internal", "Sit down"]);
  assert.equal(started.status, 0, started.stderr || started.stdout);
  const sessionId = JSON.parse(started.stdout).data.id;
  const hopped = mental(home, root, ["journal", "--json", "--title", "During sit", "--resume", "Next"]);
  assert.equal(hopped.status, 0, hopped.stderr || hopped.stdout);
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    port: 0,
    open: false,
  });
  t.after(() => dash.close());
  const listed = await fetch(`${dash.url}api/sessions`);
  const sessions = await listed.json();
  assert.equal(listed.status, 200);
  assert.ok(sessions.data.sessions.some((row) => row.id === sessionId));
  const detail = await fetch(`${dash.url}api/sessions?session=${sessionId}`);
  const timeline = await detail.json();
  assert.equal(detail.status, 200);
  assert.ok(timeline.data.events.some((event) => event.type === "Journal" && event.title === "During sit"));
});

test("session timeline keeps the closing hop of a stale clock whose wall ends at its last activity", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]).status, 0);
  assert.equal(mental(home, root, ["option", "track", "on", "--json"]).status, 0);
  const started = mental(home, root, ["track", "start", "--json", "--via", "cli", "--title-internal", "Forgot"]);
  assert.equal(started.status, 0, started.stderr || started.stdout);
  const sessionId = JSON.parse(started.stdout).data.id;
  const slice = JSON.parse(mental(home, root, ["where", "--json"]).stdout).data.root;
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db
    .prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 4 * 3600 * 1000).toISOString(), new Date(Date.now() - 3 * 3600 * 1000).toISOString(), sessionId);
  opened.db.close();
  const closing = mental(home, root, ["journal", "--json", "--title", "Closing hop", "--resume", "Next"]);
  assert.equal(closing.status, 0, closing.stderr || closing.stdout);
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  t.after(() => dash.close());
  const detail = await fetch(`${dash.url}api/sessions?session=${sessionId}`);
  const timeline = await detail.json();
  assert.equal(detail.status, 200);
  assert.ok(Date.parse(timeline.data.session.stopped) < Date.now() - 2 * 3600 * 1000, "wall ends at the last activity");
  assert.ok(
    timeline.data.events.some((event) => event.type === "Journal" && event.title === "Closing hop"),
    JSON.stringify(timeline.data.events.map((e) => e.title)),
  );
});

test("activity lists journal hops newest first and caps days", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const first = mental(home, root, ["journal", "--json", "--title", "First hop", "--resume", "Do first"]);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const second = mental(home, root, ["journal", "--json", "--title", "Second hop", "--resume", "Do second"]);
  assert.equal(second.status, 0, second.stderr || second.stdout);
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  t.after(() => dash.close());
  const res = await fetch(`${dash.url}api/activity?days=9999`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.data.days, 90);
  assert.equal(body.data.truncated, false);
  const titles = body.data.hops.map((hop) => hop.title);
  assert.ok(titles.indexOf("Second hop") >= 0);
  assert.ok(titles.indexOf("Second hop") < titles.indexOf("First hop"));
  const hop = body.data.hops.find((row) => row.title === "Second hop");
  assert.equal(hop.resume, "Do second");
  assert.match(hop.path, /^journal\/\d{4}-\d{2}-\d{2}\.md#/);
  const fallback = await (await fetch(`${dash.url}api/activity?days=nope`)).json();
  assert.equal(fallback.data.days, 14);
});

test("projects carry lastTouched and outcome", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const seeded = mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]);
  assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);
  const id = JSON.parse(seeded.stdout).data.id;
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  t.after(() => dash.close());
  const res = await fetch(`${dash.url}api/projects`);
  const body = await res.json();
  assert.equal(res.status, 200);
  const rows = Array.isArray(body.data) ? body.data : body.data.projects;
  const row = rows.find((p) => p.id === id) || rows[0];
  assert.ok(row);
  assert.equal(typeof row.outcome, "string");
  assert.ok(row.lastTouched === null || !Number.isNaN(Date.parse(row.lastTouched)));
});

test("dashboard --help lists the command", async () => {
  const home = tempHome();
  let buf = "";
  const code = await run(["dashboard", "--help"], {
    cwd: home,
    home,
    env: gitEnv(home),
    stdout: {
      write(chunk) {
        buf += chunk;
        return true;
      },
    },
    isTTY: false,
  });
  assert.equal(code, 0);
  assert.match(buf, /mental dashboard/);
  assert.doesNotMatch(buf, /standing dashboard/i);
});

test("CSP lets loopback pages and editor webviews frame the dashboard", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  t.after(() => dash.close());
  for (const path of ["", "api/where"]) {
    const res = await fetch(`${dash.url}${path}`);
    const csp = res.headers.get("content-security-policy") || "";
    const ancestors = csp.match(/frame-ancestors ([^;]+)/)?.[1] || "";
    assert.doesNotMatch(ancestors, /'none'/);
    assert.match(ancestors, /'self'/);
    assert.match(ancestors, /http:\/\/127\.0\.0\.1:\*/);
    assert.match(ancestors, /http:\/\/localhost:\*/);
    assert.match(ancestors, /vscode-webview:/);
    assert.doesNotMatch(ancestors, /https?:\/\/\*|(^|\s)\*(\s|$)/, "no wildcard framers");
    assert.match(csp, /script-src 'self';/);
  }
});

test("heartbeat by id reads git from a checkout that exists on this machine", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const seeded = mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]);
  assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);
  const id = JSON.parse(seeded.stdout).data.id;
  // Bindings sync between machines; put another PC's checkout first, as on a real synced home.
  const file = join(home, ".mental", "bindings.json");
  const bindings = JSON.parse(readFileSync(file, "utf8"));
  const binding = bindings.bindings.find((b) => b.id === id);
  binding.paths = [join(home, "elsewhere", "other-pc", "repo"), ...binding.paths];
  writeFileSync(file, JSON.stringify(bindings, null, 2));
  // cwd outside every checkout, as when a launcher starts the server from home.
  const dash = await listenDashboard({ cwd: home, home, env: gitEnv(home), port: 0, open: false });
  t.after(() => dash.close());
  const body = await (await fetch(`${dash.url}api/heartbeat?id=${id}`)).json();
  assert.equal(body.ok, true, JSON.stringify(body));
  assert.equal(resolve(body.data.gitRoot), resolve(root));
  assert.ok(body.data.git.branch, "branch comes from the real checkout");
  assert.ok(body.data.git.recent.length > 0);
});

test("boot returns projects and the opened project's heartbeat in one response", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const seeded = mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Pick up the boot test"]);
  const id = JSON.parse(seeded.stdout).data.id;
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  t.after(() => dash.close());
  const body = await (await fetch(`${dash.url}api/boot`)).json();
  assert.equal(body.ok, true);
  assert.equal(body.data.activeId, id);
  assert.equal(body.data.id, id);
  assert.ok(body.data.projects.some((p) => p.id === id));
  assert.equal(body.data.heartbeat.handoff.resume, "Pick up the boot test");
  const unknown = await (await fetch(`${dash.url}api/boot?id=not-a-project`)).json();
  assert.equal(unknown.data.id, id, "unknown id falls back to the folder's project");
});

test("list sees a file written after the first request (memo invalidates)", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]);
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  t.after(() => dash.close());
  const before = (await (await fetch(`${dash.url}api/list?type=Decision`)).json()).data.total;
  const made = mental(home, root, ["decide", "--json", "--title", "Fresh decision", "--body", "Why it matters.", "--tag", "memo"]);
  assert.equal(made.status, 0, made.stderr || made.stdout);
  await new Promise((r) => setTimeout(r, 2100));
  const after = (await (await fetch(`${dash.url}api/list?type=Decision`)).json()).data.total;
  assert.equal(after, before + 1);
});

test("dashboard advertises itself in ~/.mental/dashboard.json and removes it on close", async () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  const file = join(home, ".mental", "dashboard.json");
  assert.equal(dash.portFile, file);
  const info = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(info.port, dash.port);
  assert.equal(info.pid, process.pid);
  assert.equal(info.url, dash.url);
  assert.ok(!Number.isNaN(Date.parse(info.startedAt)));
  await dash.close();
  assert.equal(existsSync(file), false);
});

test("closing a dashboard leaves a newer dashboard's port file alone", async () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  const file = join(home, ".mental", "dashboard.json");
  writeFileSync(file, JSON.stringify({ port: 1, pid: process.pid + 1, url: "http://127.0.0.1:1/", startedAt: new Date().toISOString() }));
  await dash.close();
  assert.equal(existsSync(file), true);
});

test("idle exit fires after the configured quiet period", async () => {
  const home = tempHome();
  const { root } = initRepo(home);
  let fired = false;
  const dash = await listenDashboard({
    cwd: root,
    home,
    env: gitEnv(home),
    port: 0,
    open: false,
    idleExitMs: 150,
    onIdle: () => {
      fired = true;
    },
  });
  try {
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(fired, true);
  } finally {
    await dash.close();
  }
});

test("openBrowser only launches plain loopback URLs", () => {
  assert.equal(isLaunchableUrl("http://127.0.0.1:3847/"), true);
  assert.equal(isLaunchableUrl("http://127.0.0.1:3847/?embed=1#/today?p=7927a458-75f3"), true);
  assert.equal(isLaunchableUrl("http://localhost:4000/#/map"), true);
  assert.equal(isLaunchableUrl("http://127.0.0.1:3847/&calc"), false);
  assert.equal(isLaunchableUrl("http://127.0.0.1:3847/%COMSPEC%"), false);
  assert.equal(isLaunchableUrl("https://example.com/"), false);
  assert.equal(isLaunchableUrl("http://127.0.0.1:3847/\"x"), false);
});

test("panel helper stops the dashboard its port file names, and only that one", async () => {
  const { spawn, spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const { CLI } = await import("./helpers.mjs");
  const home = tempHome();
  const env = { ...gitEnv(home), HOME: home, USERPROFILE: home };
  const dash = fileURLToPath(new URL("../claude-mod/dash.mjs", import.meta.url));
  const server = spawn(process.execPath, [CLI, "dashboard", "--port", "0", "--no-open"], { env, stdio: "ignore", windowsHide: true });
  const portFile = join(home, ".mental", "dashboard.json");
  for (let i = 0; i < 50 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
  try {
    const { url } = JSON.parse(readFileSync(portFile, "utf8"));
    const run = (verb) => JSON.parse(spawnSync(process.execPath, [dash, verb], { env, encoding: "utf8", windowsHide: true }).stdout);
    assert.deepEqual(run("probe"), { serving: true, url });
    assert.deepEqual(run("stop"), { stopped: true, url });
    await new Promise((r) => server.once("exit", r));
    assert.equal(existsSync(portFile), false, "the port file goes with the server");
    assert.equal(run("stop").stopped, false, "nothing left to stop");
  } finally {
    server.kill();
  }
});

test("the dashboard says when a record is past its date or was confirmed", async (t) => {
  const home = tempHome();
  const { root } = initRepo(home);
  const made = JSON.parse(mental(home, root, ["note", "--title", "Freeze", "--body", "No changes.", "--tag", "api", "--json"]).stdout).data;
  mental(home, root, ["confirm", made.path, "--by", "Sam"]);
  const abs = join(made.root, made.path);
  writeFileSync(abs, readFileSync(abs, "utf8").replace("status:", 'stale_after: "2020-02-01T00:00:00Z"\nstatus:'));
  const dash = await listenDashboard({ cwd: root, home, env: gitEnv(home), port: 0, open: false });
  t.after(() => dash.close());
  const get = async (path) => (await (await fetch(`${dash.url}${path}`)).json()).data;
  const says = ({ until, expired, trust }) => ({ until, expired, trust });
  const expected = { until: "2020-01-31", expired: true, trust: "confirmed" };
  assert.deepEqual(says(await get(`api/show?path=${made.path}`)), expected);
  assert.deepEqual(says((await get("api/list?type=Note")).items[0]), expected);
});
