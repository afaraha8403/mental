import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadBindings, resolveOrCreateBinding } from "../bin/lib/bindings.mjs";
import { listProProfiles, loadProCredentials, loadProSnapshot, proCredentialsPath, saveProCredentials } from "../bin/lib/pro.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { initRepo } from "./helpers.mjs";
import { NO_BG, envelope, loginHome, makeHome, mentalAsync } from "./pro-helpers.mjs";

const GUARD = pathToFileURL(fileURLToPath(new URL("./fixtures/no-sockets.mjs", import.meta.url))).href;
const ACC_P = "acc_personal0000000000";
const ACC_W = "acc_work000000000000000";
const ORIGIN_A = "git@github.com:me/repo-a.git";
const ORIGIN_B = "git@github.com:acme/repo-b.git";
const norm = (o) => o.replace(/^git@/, "").replace(":", "/").replace(/\.git$/, "");

/** Writes one profile for `home` against a fake server, as `mental login --profile` would. */
function loginProfile(home, fake, profile, accountId) {
  fake.state.proAccounts.add(accountId);
  const d = fake.issueDevice(accountId, `${profile} device`);
  saveProCredentials(home, { server: fake.url, deviceId: d.device_id, token: d.token }, { profile });
  return d;
}

/** One home, two repos with different origins, and a helper to run the CLI in either. */
function twoRepos() {
  const h = makeHome({ origin: ORIGIN_A, name: "repo-a" });
  const repoB = initRepo(h.home, { origin: ORIGIN_B, name: "repo-b" });
  const bound = resolveOrCreateBinding({ gitRoot: repoB.root, origin: ORIGIN_B, home: h.home });
  const run = (root, args, env = {}) => mentalAsync(h.home, root, [...args, "--json"], { ...NO_BG, ...env });
  return {
    home: h.home, rootA: h.root, idA: h.id, rootB: repoB.root, idB: bound.id,
    a: (args, env) => run(h.root, args, env),
    b: (args, env) => run(repoB.root, args, env),
  };
}

/** Every Authorization header a fake server saw, de-duplicated. */
const tokensSeen = (fake) => new Set(fake.state.log.map((r) => r.headers.authorization).filter(Boolean));

test("a version 1 pro.json migrates to profile default, atomically, keeping mode 0600 and the token", async () => {
  const fake = await startFakeProServer();
  try {
    const h = makeHome();
    const d = fake.issueDevice("acc_default00000000000");
    const v1 = { server: fake.url, deviceId: d.device_id, token: d.token };
    const file = proCredentialsPath(h.home);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(v1, null, 2)}\n`, { mode: 0o600 });

    const r = await mentalAsync(h.home, h.root, ["profile", "list", "--json"], NO_BG);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(envelope(r).data.profiles.map((p) => [p.name, p.default]), [["default", true]]);
    assert.doesNotMatch(r.stdout, /mtl_dev_/, "the token is never printed");

    const migrated = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(migrated.version, 2);
    assert.equal(migrated.default, "default");
    assert.deepEqual(migrated.profiles.default, v1);
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(dirname(file)).filter((n) => n.endsWith(".tmp") || n === "pro.lock"), [], "no temp or lock file is left behind");

    const sync = await mentalAsync(h.home, h.root, ["sync", "--json"], NO_BG);
    assert.equal(sync.status, 0, sync.stderr + sync.stdout);
    assert.equal(envelope(sync).data.profile, "default");
    assert.equal(loadBindings(h.home).bindings[0].proProfile, "default", "the first sync pins the default profile");
  } finally {
    await fake.close();
  }
});

test("two profiles on two servers: each repo only ever talks to its pinned profile's server with its token", async () => {
  const fakeP = await startFakeProServer();
  const fakeW = await startFakeProServer();
  try {
    const t = twoRepos();
    const dP = loginProfile(t.home, fakeP, "personal", ACC_P);
    const dW = loginProfile(t.home, fakeW, "work", ACC_W);
    assert.deepEqual(listProProfiles(t.home).map((p) => p.name), ["personal", "work"], "the first login is the default");

    // A decoy on the personal server shares repo B's origin: a link by origin must not see it.
    fakeP.state.projects.set("prj_decoy000000000000000", { id: "prj_decoy000000000000000", name: "decoy", kind: "repo", ownerType: "account", ownerId: ACC_P, origins: [norm(ORIGIN_B)] });
    const workPrj = "prj_work0000000000000000";
    fakeW.state.projects.set(workPrj, { id: workPrj, name: "work project", kind: "repo", ownerType: "account", ownerId: ACC_W, origins: [norm(ORIGIN_B)] });

    const linked = await t.b(["project", "link", "--profile", "work"]);
    assert.equal(linked.status, 0, linked.stderr + linked.stdout);
    assert.equal(envelope(linked).data.project.serverProjectId, workPrj, "the work profile's project, not the decoy");
    assert.equal(fakeP.state.log.length, 0, "link by origin queried only the selected profile's server");
    assert.equal(loadBindings(t.home).bindings.find((b) => b.id === t.idB).proProfile, "work");

    // Repo A is unpinned: its first sync uses the default (personal) and pins it.
    const syncA = await t.a(["sync"]);
    assert.equal(syncA.status, 0, syncA.stderr + syncA.stdout);
    assert.equal(loadBindings(t.home).bindings.find((b) => b.id === t.idA).proProfile, "personal");

    // Switching the default must not move a pinned repo.
    assert.equal((await t.a(["profile", "use", "work"])).status, 0);
    const wBefore = fakeW.state.log.length;
    for (const args of [["sync"], ["sync", "--background"]]) {
      const r = await t.a(args);
      assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    }
    assert.equal(fakeW.state.log.length, wBefore, "repo A never reached the work server after the default changed");

    const pBefore = fakeP.state.log.length;
    for (const args of [["sync"], ["sync", "--background"]]) {
      const r = await t.b(args);
      assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    }
    assert.equal(fakeP.state.log.length, pBefore, "repo B never reached the personal server");
    assert.equal((await t.b(["focus", "ship it"])).status, 0);

    assert.deepEqual([...tokensSeen(fakeP)], [`Bearer ${dP.token}`]);
    assert.deepEqual([...tokensSeen(fakeW)], [`Bearer ${dW.token}`]);
    assert.ok(fakeW.requests("GET", "/v1/spaces").length > 0 && fakeP.requests("GET", "/v1/spaces").length > 0);
  } finally {
    await fakeP.close();
    await fakeW.close();
  }
});

test("a pinned profile that is missing fails with profile_missing and never falls back to another profile", async () => {
  const fakeP = await startFakeProServer();
  const fakeW = await startFakeProServer();
  try {
    const t = twoRepos();
    loginProfile(t.home, fakeP, "personal", ACC_P);
    loginProfile(t.home, fakeW, "work", ACC_W);
    assert.equal((await t.b(["project", "link", "--profile", "work", "--create"])).status, 0);
    assert.equal((await t.b(["sync"])).status, 0);

    const out = await t.b(["logout", "--profile", "work"]);
    assert.equal(out.status, 0, out.stderr);
    const pBefore = fakeP.state.log.length;
    const wBefore = fakeW.state.log.length;

    const sync = await t.b(["sync"]);
    assert.equal(sync.status, 1);
    assert.equal(envelope(sync).error.code, "profile_missing");
    assert.match(envelope(sync).error.hint, /mental login --profile work/);
    const bg = await t.b(["sync", "--background"]);
    assert.equal(bg.status, 0, "a background run never fails its caller");
    const status = await t.b(["pro", "status"]);
    assert.equal(envelope(status).error.code, "profile_missing");
    const link = await t.b(["project", "link"]);
    assert.equal(envelope(link).error.code, "profile_missing");
    assert.equal(fakeP.state.log.length, pBefore, "no request fell back to the personal profile");
    assert.equal(fakeW.state.log.length, wBefore);
    assert.equal(loadBindings(t.home).bindings.find((b) => b.id === t.idB).proProfile, "work", "the pin stays");

    // The still-logged-in repo is unaffected.
    assert.equal((await t.a(["sync"])).status, 0);
  } finally {
    await fakeP.close();
    await fakeW.close();
  }
});

test("logout --profile removes only that profile and revokes only that device", async () => {
  const fakeP = await startFakeProServer();
  const fakeW = await startFakeProServer();
  try {
    const t = twoRepos();
    loginProfile(t.home, fakeP, "personal", ACC_P);
    loginProfile(t.home, fakeW, "work", ACC_W);
    const r = await t.a(["logout", "--profile", "work"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(envelope(r).data, { loggedOut: true, revoked: true, all: false, profile: "work" });
    assert.deepEqual(listProProfiles(t.home).map((p) => [p.name, p.default]), [["personal", true]]);
    assert.ok(loadProCredentials(t.home, "personal"));
    assert.equal(loadProCredentials(t.home, "work"), null);
    assert.equal([...fakeW.state.devices.values()].every((d) => d.revokedAt), true);
    assert.equal(fakeP.state.log.length, 0, "the other profile's server heard nothing");

    const again = await t.a(["logout", "--profile", "work"]);
    assert.equal(envelope(again).data.loggedOut, false);
  } finally {
    await fakeP.close();
    await fakeW.close();
  }
});

test("logout --all revokes every device of the account on the server, then removes the profile", async () => {
  const fake = await startFakeProServer();
  try {
    const h = makeHome();
    loginProfile(h.home, fake, "work", ACC_W);
    fake.issueDevice(ACC_W, "second work laptop");
    fake.issueDevice(ACC_P, "someone else");
    const r = await mentalAsync(h.home, h.root, ["logout", "--all", "--json"], NO_BG);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(envelope(r).data, { loggedOut: true, revoked: true, all: true, profile: "work" });
    assert.equal(fake.requests("POST", "/v1/devices/revoke-all").length, 1);
    assert.equal(fake.requests("DELETE", "/v1/device").length, 0, "--all does not also revoke one device");
    const byAccount = [...fake.state.devices.values()].map((d) => [d.accountId, Boolean(d.revokedAt)]);
    assert.deepEqual(byAccount.sort(), [[ACC_P, false], [ACC_W, true], [ACC_W, true]].sort());
    assert.equal(existsSync(proCredentialsPath(h.home)), false, "the last profile removes the file");
  } finally {
    await fake.close();
  }
});

test("logout --all keeps the profile and exits 1 when the server cannot be reached", async () => {
  const fake = await startFakeProServer();
  const h = makeHome();
  loginProfile(h.home, fake, "work", ACC_W);
  await fake.close();
  const r = await mentalAsync(h.home, h.root, ["logout", "--all", "--json"], NO_BG);
  assert.equal(r.status, 1);
  assert.equal(envelope(r).error.code, "network");
  assert.ok(loadProCredentials(h.home, "work"), "the profile is kept so --all can be retried");
});

test("profile rename moves the default and every pin; use, list and bad names behave", async () => {
  const fakeP = await startFakeProServer();
  const fakeW = await startFakeProServer();
  try {
    const t = twoRepos();
    loginProfile(t.home, fakeP, "personal", ACC_P);
    loginProfile(t.home, fakeW, "work", ACC_W);
    assert.equal((await t.a(["sync"])).status, 0);
    assert.equal((await t.b(["project", "link", "--profile", "work", "--create"])).status, 0);

    const list = envelope(await t.a(["profile", "list"])).data.profiles;
    assert.deepEqual(list.map((p) => [p.name, p.default, p.pinned]), [["personal", true, 1], ["work", false, 1]]);

    const r = await t.a(["profile", "rename", "personal", "home"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(envelope(r).data.pinsUpdated, 1);
    const pins = Object.fromEntries(loadBindings(t.home).bindings.map((b) => [b.id, b.proProfile]));
    assert.deepEqual(pins, { [t.idA]: "home", [t.idB]: "work" });
    assert.deepEqual(listProProfiles(t.home).map((p) => [p.name, p.default]), [["home", true], ["work", false]]);
    assert.equal((await t.a(["sync"])).status, 0, "a renamed profile keeps syncing the repo pinned to it");

    for (const args of [["profile", "rename", "home", "work"], ["profile", "rename", "nope", "x"], ["profile", "use", "nope"]]) {
      const bad = await t.a(args);
      assert.equal(bad.status, 1, args.join(" "));
    }
    assert.equal(envelope(await t.a(["profile", "rename", "home", "Bad Name"])).error.code, "usage");
    assert.equal((await t.a(["login", "--profile", "UPPER", "--token", "x"])).status, 2);
    assert.equal((await t.a(["profile", "use", "work"])).status, 0);
    assert.equal(listProProfiles(t.home).find((p) => p.default).name, "work");
  } finally {
    await fakeP.close();
    await fakeW.close();
  }
});

test("mental login --profile adds a profile with its own server and keeps the other one", async () => {
  const fakeP = await startFakeProServer();
  const fakeW = await startFakeProServer();
  try {
    const h = makeHome();
    loginProfile(h.home, fakeP, "personal", ACC_P);
    const tok = fakeW.issueDevice(ACC_W);
    fakeW.state.proAccounts.add(ACC_W);
    const r2 = await mentalAsync(h.home, h.root, ["login", "--profile", "work", "--token", tok.token, "--json"], { MENTAL_PRO_SERVER: fakeW.url, ...NO_BG });
    assert.equal(r2.status, 0, r2.stderr + r2.stdout);
    assert.equal(envelope(r2).data.profile, "work");
    assert.equal(loadProCredentials(h.home, "work").server, fakeW.url);
    assert.equal(loadProCredentials(h.home, "work").accountId, ACC_W);
    assert.equal(loadProCredentials(h.home, "personal").server, fakeP.url, "the other profile is untouched");
    assert.equal(listProProfiles(h.home).find((p) => p.default).name, "personal");
    assert.equal(fakeP.state.log.length, 0);
  } finally {
    await fakeP.close();
    await fakeW.close();
  }
});

test("grace: pulls still work, pushes are paused (exit 0, data.paused), then pro_required after grace", async () => {
  const fake = await startFakeProServer();
  try {
    const acc = "acc_default00000000000";
    const a = makeHome();
    const b = makeHome();
    loginHome(a.home, fake, acc);
    loginHome(b.home, fake, acc);
    const run = (h, args) => mentalAsync(h.home, h.root, args, { MENTAL_PRO_SERVER: fake.url, ...NO_BG });
    const hop = async (h, title) => {
      const r = await run(h, ["journal", "--json", "--title", title, "--body", `Notes for ${title}.`, "--resume", "next"]);
      assert.equal(r.status, 0, r.stderr);
    };
    await hop(a, "before lapse");
    assert.equal((await run(a, ["sync", "--json"])).status, 0);
    await hop(b, "from device b");
    assert.equal((await run(b, ["sync", "--json"])).status, 0);

    fake.state.proAccounts.clear();
    const graceUntil = Date.now() + 5 * 86_400_000;
    fake.state.graceAccounts.set(acc, graceUntil);
    await hop(a, "written during grace");
    const records = fake.recordCount([...fake.state.projects.keys()][0]);

    const r = await run(a, ["sync", "--json"]);
    assert.equal(r.status, 0, "pull-only progress is a success: exit 0");
    const d = envelope(r).data;
    assert.ok(d.pulled >= 1, "the pull still ran");
    assert.equal(d.pushed, 0);
    assert.equal(d.paused.reason, "pro_lapsed");
    assert.equal(d.paused.graceUntil, graceUntil);
    assert.ok(d.paused.count >= 1);
    assert.equal(fake.recordCount([...fake.state.projects.keys()][0]), records, "nothing was pushed");
    assert.match((await run(a, ["sync"])).stdout, /pushes paused: Pro ended; syncing is read-only until \d{4}-\d\d-\d\d UTC; pulls still work/);

    const st = envelope(await run(a, ["pro", "status", "--json"])).data;
    assert.equal(st.proState.active, false);
    assert.equal(st.proState.graceUntil, graceUntil);
    assert.equal(st.lastSync.paused.reason, "pro_lapsed");

    fake.state.graceAccounts.set(acc, Date.now() - 1000);
    const over = await run(a, ["sync", "--json"]);
    assert.equal(over.status, 1);
    assert.equal(envelope(over).error.code, "pro_required");
    assert.match(envelope(over).error.message, /Pro is not active for this project's owner/);
  } finally {
    await fake.close();
  }
});

test("pro status shows the cached Pro state and profile without opening a socket", async () => {
  const fake = await startFakeProServer();
  try {
    const h = makeHome();
    loginProfile(h.home, fake, "work", ACC_W);
    const login = await mentalAsync(h.home, h.root, ["login", "--profile", "work", "--no-open", "--token", loadProCredentials(h.home, "work").token, "--json"], { MENTAL_PRO_SERVER: fake.url, ...NO_BG });
    assert.equal(login.status, 0, login.stderr);
    assert.equal(loadProSnapshot(h.home, "work").active, true, "login caches the state it just read");

    const log = join(h.home, "sockets.log");
    const env = { NODE_OPTIONS: `--import ${GUARD}`, MENTAL_SOCKET_LOG: log, ...NO_BG };
    fake.state.log.length = 0;
    const r = await mentalAsync(h.home, h.root, ["pro", "status", "--json"], env);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const d = envelope(r).data;
    assert.equal(d.profile, "work");
    assert.equal(d.proState.active, true);
    const human = await mentalAsync(h.home, h.root, ["pro", "status"], env);
    assert.match(human.stdout, /profile work/);
    assert.match(human.stdout, /Pro: active \(as of \d{4}-\d\d-\d\d\)/);
    assert.equal(existsSync(log) ? readFileSync(log, "utf8") : "", "", "no socket was opened");
    assert.equal(fake.state.log.length, 0);
  } finally {
    await fake.close();
  }
});

test("join redeems with --profile, else the repo's pinned profile; a missing pinned profile is profile_missing", async () => {
  const fakeP = await startFakeProServer();
  const fakeW = await startFakeProServer();
  try {
    const PAUL = "acc_paul0000000000000";
    const h = makeHome();
    loginProfile(h.home, fakeP, "personal", ACC_P);
    const dW = loginProfile(h.home, fakeW, "work", PAUL);
    const pid = fakeW.createTeamProject({ name: "Team", origins: ["github.com/afaraha8403/mental"], ownerAccountId: PAUL, ownerHandle: "paul" });
    const run = (args) => mentalAsync(h.home, h.root, [...args, "--json"], NO_BG);

    const first = await run(["join", fakeW.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes", "--profile", "work"]);
    assert.equal(first.status, 0, first.stderr + first.stdout);
    assert.equal(fakeP.state.log.length, 0, "the default profile's server was never contacted");
    assert.equal(loadBindings(h.home).bindings.find((b) => b.id === h.id).proProfile, "work");
    assert.deepEqual([...tokensSeen(fakeW)], [`Bearer ${dW.token}`]);

    // No flag: the repo is pinned to work, so work redeems even though personal is the default.
    const second = await run(["join", fakeW.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes"]);
    assert.equal(second.status, 0, second.stderr + second.stdout);
    assert.equal(fakeP.state.log.length, 0);

    assert.equal((await run(["logout", "--profile", "work"])).status, 0);
    const wBefore = fakeW.state.log.length;
    const third = await run(["join", fakeW.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes"]);
    assert.equal(third.status, 1);
    assert.equal(envelope(third).error.code, "profile_missing");
    assert.equal(fakeP.state.log.length, 0, "no fallback to the default profile");
    assert.equal(fakeW.state.log.length, wBefore);
  } finally {
    await fakeP.close();
    await fakeW.close();
  }
});
