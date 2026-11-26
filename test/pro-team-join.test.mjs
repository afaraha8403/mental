import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { run as runCli } from "../bin/cli.mjs";
import { loadBindings, resolveOrCreateBinding, saveBindings } from "../bin/lib/bindings.mjs";
import { proCredentialsPath } from "../bin/lib/pro.mjs";
import { CLI, gitEnv, initRepo } from "./helpers.mjs";
import { envelope, loginHome, makeHome, mentalAsync, startMental, waitFor, NO_BG } from "./pro-helpers.mjs";
import { SCALE, ORIGIN_NORM, accountId, approveInBrowser, enroll, startTeam } from "./pro-team-helpers.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";

const ALI = accountId("ali");
const PAUL = accountId("paul");
const SAM = accountId("sam");

/** A fake server with a team project, plus a home with the team repo and no login. */
async function bare(fakeOpts = {}) {
  const fake = await startFakeProServer({ approveAfterPolls: null, ...fakeOpts });
  const pid = fake.createTeamProject({ name: "Garde Robe", origins: [ORIGIN_NORM], ownerAccountId: ALI, ownerHandle: "ali" });
  fake.addMember(pid, PAUL, "paul");
  const env = { MENTAL_PRO_SERVER: fake.url, ...NO_BG, ...SCALE };
  return { fake, pid, env };
}

/** Runs the CLI with `input` on stdin. */
function runWithStdin(home, cwd, args, env, input) {
  const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...gitEnv(home), ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  child.stdin.end(input);
  return new Promise((resolve) => child.on("close", (status) => resolve({ status, stdout, stderr })));
}

test("join without pro.json: the device grant is tied to the ticket, and only the invited account can approve", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root, id } = makeHome();
    const ticket = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    const proc = startMental(home, root, ["join", ticket, "--yes", "--no-open", "--json"], env);
    const code = await waitFor(() => /enter the code ([BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4})/.exec(proc.stderr())?.[1], { what: "user code" });
    assert.match(proc.stderr(), /Open http:\/\/127\.0\.0\.1:\d+\/device and enter the code/);
    assert.match(proc.stderr(), /Joining Garde Robe/);
    // Sam has a valid session, but the code belongs to Paul's ticket.
    const wrong = await approveInBrowser(fake, fake.createSession(SAM), code);
    assert.equal(wrong.status, 403);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(existsSync(proCredentialsPath(home)), false, "a different account never pairs this machine");
    const right = await approveInBrowser(fake, fake.createSession(PAUL), code);
    assert.equal(right.status, 200);
    const r = await proc.done;
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const body = JSON.parse(r.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.data.paired, true);
    assert.equal(body.data.bound, true);
    assert.equal(body.data.project.id, pid);
    assert.equal(body.data.project.name, "Garde Robe");
    assert.equal(existsSync(proCredentialsPath(home)), true);
    assert.equal(loadBindings(home).bindings.find((b) => b.id === id).serverProjectId, pid);
    const start = fake.requests("POST", "/v1/join/start");
    assert.equal(start.length, 1);
    assert.equal(start[0].headers.authorization, undefined, "start carries no token");
    assert.equal(start[0].body.join_ticket, ticket);
    assert.equal(fake.requests("POST", "/v1/device/code").length, 0, "the plain device flow is not used");
    assert.doesNotMatch(r.stdout + r.stderr, /mtl_dev_|mtl_join_/, "neither the new token nor the ticket is printed");
    assert.equal(fake.state.tickets.get(ticket).used, true);
    // The first sync ran against the team project with the new token.
    assert.ok(fake.requests("GET", `/v1/spaces/${pid}/changes`).length >= 1);
  } finally {
    await fake.close();
  }
});

test("join with pro.json redeems the ticket and never starts a device grant", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root, id } = makeHome();
    loginHome(home, fake, PAUL);
    const ticket = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    const r = await mentalAsync(home, root, ["join", ticket, "--yes", "--json"], env);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const body = envelope(r);
    assert.equal(body.data.paired, false);
    assert.equal(body.data.bound, true);
    assert.equal(fake.requests("POST", "/v1/join/redeem").length, 1);
    assert.equal(fake.requests("POST", "/v1/join/redeem")[0].headers.authorization.startsWith("Bearer mtl_dev_"), true);
    assert.equal(fake.requests("POST", "/v1/join/start").length, 0);
    assert.equal(fake.requests("POST", "/v1/device/code").length, 0);
    assert.equal(loadBindings(home).bindings.find((b) => b.id === id).serverProjectId, pid);
  } finally {
    await fake.close();
  }
});

test("join reads the ticket from stdin with `-`", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root } = makeHome();
    loginHome(home, fake, PAUL);
    const ticket = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    const r = await runWithStdin(home, root, ["join", "-", "--yes", "--json"], env, `${ticket}\n`);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(JSON.parse(r.stdout).data.bound, true);
    assert.doesNotMatch(r.stdout + r.stderr, /mtl_join_/);
  } finally {
    await fake.close();
  }
});

test("a used, expired, unknown or foreign ticket is refused with a hint, and binds nothing", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root, id } = makeHome();
    loginHome(home, fake, PAUL);
    const good = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    const first = await mentalAsync(home, root, ["join", good, "--yes", "--json"], env);
    assert.equal(first.status, 0, first.stderr);

    const again = await mentalAsync(home, root, ["join", good, "--yes", "--json"], env);
    assert.equal(again.status, 1);
    assert.equal(envelope(again).error.code, "gone");
    assert.match(envelope(again).error.hint, /new one/);

    const expired = fake.createJoinTicket({ accountId: PAUL, projectId: pid, ttlMs: -1000 });
    const e = await mentalAsync(home, root, ["join", expired, "--yes", "--json"], env);
    assert.equal(e.status, 1);
    assert.equal(envelope(e).error.code, "gone");

    const unknown = `mtl_join_${"x".repeat(32)}`;
    const u = await mentalAsync(home, root, ["join", unknown, "--yes", "--json"], env);
    assert.equal(u.status, 1);
    assert.equal(envelope(u).error.code, "forbidden", "the real server answers 403 for an unknown ticket on redeem");

    const foreign = fake.createJoinTicket({ accountId: SAM, projectId: pid });
    const f = await mentalAsync(home, root, ["join", foreign, "--yes", "--json"], env);
    assert.equal(f.status, 1);
    assert.equal(envelope(f).error.code, "forbidden");
    assert.equal(fake.state.tickets.get(foreign).used, false, "a ticket for another account is not spent");
    assert.equal(loadBindings(home).bindings.find((b) => b.id === id).serverProjectId, pid, "the first join still stands");
  } finally {
    await fake.close();
  }
});

test("a used or expired ticket on a machine that is not paired never reaches the device grant", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root } = makeHome();
    const used = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    fake.state.tickets.get(used).used = true;
    const expired = fake.createJoinTicket({ accountId: PAUL, projectId: pid, ttlMs: -1 });
    for (const t of [used, expired]) {
      const r = await mentalAsync(home, root, ["join", t, "--yes", "--no-open", "--json"], env);
      assert.equal(r.status, 1);
      assert.equal(envelope(r).error.code, "gone");
      assert.doesNotMatch(r.stderr, /enter the code/);
    }
    assert.equal(existsSync(proCredentialsPath(home)), false);
    assert.equal(fake.requests("POST", "/v1/device/token").length, 0);
  } finally {
    await fake.close();
  }
});

test("an invite code or link gets the browser hint and no request is made", async () => {
  const { fake, env } = await bare();
  try {
    const { home, root } = makeHome();
    const inv = `mtl_inv_${"a".repeat(32)}`;
    for (const input of [inv, `https://app.getmental.dev/join/${inv}`, `app.getmental.dev/join/${inv}`, "http://127.0.0.1:1/join/whatever"]) {
      const r = await mentalAsync(home, root, ["join", input, "--json"], env);
      assert.equal(r.status, 2, input);
      const body = envelope(r);
      assert.equal(body.error.code, "invite-link");
      assert.equal(body.error.message, "Open this link in your browser first; it gives you a join ticket.");
      assert.doesNotMatch(r.stdout + r.stderr, /mtl_inv_a/, "the invite code is not echoed");
    }
    const plain = await mentalAsync(home, root, ["join", inv], env);
    assert.equal(plain.status, 2);
    assert.match(plain.stderr, /Open this link in your browser first; it gives you a join ticket\./);
    assert.equal(fake.state.log.length, 0, "nothing reached the server");
    const usage = [["join", "--json"], ["join", "nonsense", "--json"], ["join", "mtl_join_short", "--json"]];
    for (const args of usage) {
      const r = await mentalAsync(home, root, args, env);
      assert.equal(r.status, 2, args.join(" "));
    }
    assert.equal(fake.state.log.length, 0);
  } finally {
    await fake.close();
  }
});

test("origin match with --yes binds; the first sync pushes this repo's records", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root, id, bundle } = makeHome();
    loginHome(home, fake, PAUL);
    const noteDir = join(bundle, "notes");
    mkdirSync(noteDir, { recursive: true });
    writeFileSync(join(noteDir, "n.md"), "---\ntype: Note\ntitle: N\ndescription: N\ntags: [t]\nvisibility: team\ntimestamp: 2026-03-01T10:00:00.000Z\nstatus: active\n---\n# N\n\nBody.\n");
    const ticket = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    const r = await mentalAsync(home, root, ["join", ticket, "--yes", "--json"], env);
    assert.equal(r.status, 0, r.stderr);
    const body = envelope(r);
    assert.equal(body.data.binding, id);
    assert.equal(body.data.sync.records.pushed, 1);
    assert.deepEqual(fake.liveKeys(pid, PAUL), ["notes/n.md"]);
    assert.equal(fake.state.spaces.get(pid).records.get(`${PAUL}|notes/n.md`).visibility, "team");
    const human = await mentalAsync(home, root, ["join", fake.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes"], env);
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /joined Garde Robe/);
  } finally {
    await fake.close();
  }
});

test("a different origin prints the clone suggestion, exits 3 and binds nothing", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root, id } = makeHome({ origin: "git@github.com:someone/else.git" });
    loginHome(home, fake, PAUL);
    const ticket = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    const r = await mentalAsync(home, root, ["join", ticket, "--yes", "--json"], env);
    assert.equal(r.status, 3, r.stderr + r.stdout);
    const body = envelope(r);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "origin-mismatch");
    assert.equal(body.data.suggestedClone, "git clone https://github.com/afaraha8403/mental.git");
    assert.match(body.error.hint, /Suggested/);
    assert.equal(loadBindings(home).bindings.find((b) => b.id === id).serverProjectId, undefined);
    assert.equal(fake.requests("GET", "/v1/spaces/").length, 0, "no sync ran");
    const human = await mentalAsync(home, root, ["join", fake.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes"], env);
    assert.equal(human.status, 3);
    assert.match(human.stderr, /Suggested \(check it is the repository you expect\): git clone https:\/\/github\.com\/afaraha8403\/mental\.git/);
  } finally {
    await fake.close();
  }
});

test("no repository here: the clone suggestion and exit 3, but the machine stays paired", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home } = makeHome();
    const plain = join(home, "plain");
    mkdirSync(plain, { recursive: true });
    const ticket = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    const proc = startMental(home, plain, ["join", ticket, "--yes", "--no-open", "--json"], env);
    await waitFor(() => /enter the code/.test(proc.stderr()));
    const code = /enter the code (\S+)/.exec(proc.stderr())[1];
    await approveInBrowser(fake, fake.createSession(PAUL), code);
    const r = await proc.done;
    assert.equal(r.status, 3, r.stderr + r.stdout);
    const body = JSON.parse(r.stdout);
    assert.equal(body.error.code, "no-repo");
    assert.equal(body.data.paired, true);
    assert.equal(body.data.suggestedClone, "git clone https://github.com/afaraha8403/mental.git");
    assert.equal(existsSync(proCredentialsPath(home)), true);
  } finally {
    await fake.close();
  }
});

test("a server origin that is not shell-safe is never offered as a clone command", async () => {
  const { fake, env } = await bare();
  try {
    const pid = fake.createTeamProject({ name: "Odd", origins: ["evil.example/a;touch$IFS/pwned"], ownerAccountId: ALI });
    fake.addMember(pid, PAUL, "paul");
    const { home, root } = makeHome();
    loginHome(home, fake, PAUL);
    const r = await mentalAsync(home, root, ["join", fake.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes", "--json"], env);
    assert.equal(r.status, 3);
    assert.equal(envelope(r).data.suggestedClone, null);
    assert.doesNotMatch(envelope(r).error.hint, /git clone/);
  } finally {
    await fake.close();
  }
});

test("no terminal and no --yes: exit 2 with a hint, nothing bound", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root, id } = makeHome();
    loginHome(home, fake, PAUL);
    const ticket = fake.createJoinTicket({ accountId: PAUL, projectId: pid });
    const r = await mentalAsync(home, root, ["join", ticket, "--json"], env);
    assert.equal(r.status, 2, r.stderr + r.stdout);
    const body = envelope(r);
    assert.equal(body.error.code, "confirm-required");
    assert.match(body.error.hint, /--yes/);
    assert.match(body.error.hint, new RegExp(`mental project link --project ${pid}`));
    assert.equal(loadBindings(home).bindings.find((b) => b.id === id).serverProjectId, undefined);
    assert.equal(fake.requests("GET", "/v1/spaces/").length, 0);
    // The hint works: the ticket is spent, but the member can link and sync.
    const link = await mentalAsync(home, root, ["project", "link", "--project", pid, "--json"], env);
    assert.equal(link.status, 0, link.stderr + link.stdout);
    const sync = await mentalAsync(home, root, ["sync", "--json"], env);
    assert.equal(sync.status, 0, sync.stderr + sync.stdout);
  } finally {
    await fake.close();
  }
});

/** Runs `mental join` in this process with a terminal on both ends and feeds it answers. */
async function joinOnTerminal({ home, cwd, env, ticket, answers, extra = [] }) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdout.isTTY = true;
  let out = "";
  let err = "";
  stdout.on("data", (d) => (out += d));
  stderr.on("data", (d) => (err += d));
  const queue = [...answers];
  let asked = 0;
  stderr.on("data", () => {
    const prompts = (err.match(/\(number\) |\[y\/N\] /g) ?? []).length;
    while (asked < prompts && queue.length) {
      asked += 1;
      stdin.write(`${queue.shift()}\n`);
    }
  });
  const status = await runCli(["join", ticket, ...extra], { cwd, home, env: { ...gitEnv(home), ...env }, stdout, stderr, stdin, isTTY: true });
  return { status, out, err };
}

test("on a terminal the join asks before binding; yes binds, no does not", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root, id } = makeHome();
    loginHome(home, fake, PAUL);
    const no = await joinOnTerminal({ home, cwd: root, env, ticket: fake.createJoinTicket({ accountId: PAUL, projectId: pid }), answers: ["n"] });
    assert.equal(no.status, 1, no.err + no.out);
    assert.match(no.err, /Bind this repo to Garde Robe\? \[y\/N\]/);
    assert.match(no.err, /not marked private will be shared with the team/);
    assert.equal(loadBindings(home).bindings.find((b) => b.id === id).serverProjectId, undefined);
    assert.equal(fake.requests("GET", "/v1/spaces/").length, 0);

    const yes = await joinOnTerminal({ home, cwd: root, env, ticket: fake.createJoinTicket({ accountId: PAUL, projectId: pid }), answers: ["y"] });
    assert.equal(yes.status, 0, yes.err + yes.out);
    assert.match(yes.out, /joined Garde Robe/);
    assert.equal(loadBindings(home).bindings.find((b) => b.id === id).serverProjectId, pid);
  } finally {
    await fake.close();
  }
});

/** Home with the team repo bound twice: two bindings share the origin, and the repo here matches neither path. */
function ambiguousHome() {
  const { home, root, id } = makeHome();
  const other = initRepo(home, { origin: "git@github.com:other/other.git", name: "other" });
  const second = resolveOrCreateBinding({ gitRoot: other.root, origin: "git@github.com:other/other.git", home });
  const data = loadBindings(home);
  data.bindings.find((b) => b.id === second.id).origins.push(ORIGIN_NORM);
  saveBindings(home, data);
  const here = initRepo(home, { name: "third" });
  return { home, cwd: here.root, first: id, second: second.id };
}

test("two local bindings with the project's origin: skipped-ambiguous, --binding picks one", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, cwd, first, second } = ambiguousHome();
    loginHome(home, fake, PAUL);
    const r = await mentalAsync(home, cwd, ["join", fake.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes", "--json"], env);
    assert.equal(r.status, 2, r.stderr + r.stdout);
    const body = envelope(r);
    assert.equal(body.error.code, "skipped-ambiguous");
    assert.deepEqual(body.data.candidates.map((c) => c.id).sort(), [first, second].sort());
    assert.match(body.error.hint, /--binding/);
    assert.equal(loadBindings(home).bindings.every((b) => b.serverProjectId === undefined), true);

    const bad = await mentalAsync(home, cwd, ["join", fake.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes", "--binding", "00000000-0000-4000-8000-000000000000", "--json"], env);
    assert.equal(bad.status, 2);
    assert.equal(envelope(bad).error.code, "binding-mismatch");

    const ok = await mentalAsync(home, cwd, ["join", fake.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes", "--binding", second, "--json"], env);
    assert.equal(ok.status, 0, ok.stderr + ok.stdout);
    assert.equal(envelope(ok).data.binding, second);
    const links = Object.fromEntries(loadBindings(home).bindings.map((b) => [b.id, b.serverProjectId]));
    assert.equal(links[second], pid);
    assert.equal(links[first], undefined);
  } finally {
    await fake.close();
  }
});

test("on a terminal an ambiguous join lists the candidates and takes a number", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, cwd, first, second } = ambiguousHome();
    loginHome(home, fake, PAUL);
    const order = loadBindings(home).bindings.filter((b) => b.id === first || b.id === second).map((b) => b.id);
    const pick = order.indexOf(second) + 1;
    const r = await joinOnTerminal({ home, cwd, env, ticket: fake.createJoinTicket({ accountId: PAUL, projectId: pid }), answers: [String(pick), "y"] });
    assert.equal(r.status, 0, r.err + r.out);
    assert.match(r.err, /skipped-ambiguous: 2 local projects/);
    const links = Object.fromEntries(loadBindings(home).bindings.map((b) => [b.id, b.serverProjectId]));
    assert.equal(links[second], pid);
    assert.equal(links[first], undefined);
  } finally {
    await fake.close();
  }
});

test("rebinding a repo that was linked elsewhere replaces the link and starts a fresh ledger", async () => {
  const { fake, pid, env } = await bare();
  try {
    const { home, root, id } = makeHome();
    loginHome(home, fake, PAUL);
    const sync = await mentalAsync(home, root, ["project", "link", "--create", "--json"], env);
    assert.equal(sync.status, 0, sync.stderr + sync.stdout);
    const personalLink = loadBindings(home).bindings.find((b) => b.id === id).serverProjectId;
    assert.notEqual(personalLink, pid);
    const r = await mentalAsync(home, root, ["join", fake.createJoinTicket({ accountId: PAUL, projectId: pid }), "--yes", "--json"], env);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(loadBindings(home).bindings.find((b) => b.id === id).serverProjectId, pid);
  } finally {
    await fake.close();
  }
});

test("three people join the same team project from their own homes", async () => {
  const team = await startTeam();
  try {
    for (const d of Object.values(team.devices)) {
      const body = await enroll(team, d);
      assert.equal(body.data.bound, true);
      assert.equal(d.binding().serverProjectId, team.pid);
    }
  } finally {
    await team.close();
  }
});
