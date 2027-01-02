import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";
import { PKG_ROOT } from "../bin/lib/pkg.mjs";

const CLI = join(PKG_ROOT, "bin", "cli.mjs");

function parseOk(r, label = "mental") {
  assert.equal(r.status, 0, `${label}: ${r.stderr || r.stdout}`);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true, `${label}: ${JSON.stringify(body.error || body)}`);
  return body;
}

function mentalAsync(home, cwd, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...gitEnv(home), MENTAL_SKIP_UPDATE_CHECK: "1", MENTAL_AUTO_SETUP: "off", MENTAL_NO_HINTS: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => resolve({ status: status ?? 1, stdout, stderr }));
  });
}

test("E1: parallel git worktrees on separate branches keep both resume points visible in heartbeat without overwriting each other", () => {
  const home = tempHome("mental-e1-worktrees-");
  const mainRepo = initRepo(home, { name: "multi-wt", origin: "https://github.com/acme/multi-wt.git" });
  const wtA = join(home, "wt-billing");
  const wtB = join(home, "wt-auth");

  assert.equal(git(mainRepo.root, ["worktree", "add", "-b", "feat/billing", wtA], home).status, 0);
  assert.equal(git(mainRepo.root, ["worktree", "add", "-b", "fix/auth", wtB], home).status, 0);

  // Session A parks on feat/billing
  parseOk(
    mental(home, wtA, [
      "park",
      "--title",
      "Billing retry queue",
      "--resume",
      "Finish billing retry tests in src/billing.test.js — open loops: none",
      "--via",
      "claude-code",
      "--json",
    ]),
    "park A",
  );

  // Session B writes later on fix/auth (previously this hid Session A's resume!)
  parseOk(
    mental(home, wtB, [
      "handoff",
      "--title",
      "Auth refresh rotation",
      "--resume",
      "Verify OAuth refresh rotation edge cases — open loops: none",
      "--via",
      "cursor",
      "--json",
    ]),
    "handoff B",
  );

  // Heartbeat from worktree A must show BOTH sessions and mark feat/billing as current
  const hbA = parseOk(mental(home, wtA, ["heartbeat", "--json"]), "heartbeat A");
  assert.ok(Array.isArray(hbA.data.sessions) && hbA.data.sessions.length >= 2, `expected >= 2 sessions: ${JSON.stringify(hbA.data.sessions)}`);
  const billingSess = hbA.data.sessions.find((s) => s.branch === "feat/billing");
  const authSess = hbA.data.sessions.find((s) => s.branch === "fix/auth");
  assert.ok(billingSess, `missing feat/billing session: ${JSON.stringify(hbA.data.sessions)}`);
  assert.ok(authSess, `missing fix/auth session: ${JSON.stringify(hbA.data.sessions)}`);
  assert.match(billingSess.resume, /Finish billing retry tests/);
  assert.match(authSess.resume, /Verify OAuth refresh rotation/);
  assert.equal(billingSess.current, true, "caller's own branch/worktree must be marked current: true");
  assert.equal(hbA.data.sessions[0].branch, "feat/billing", "caller's own branch/worktree should sort first");

  // Privacy check: Worktree metadata must never store absolute machine/home paths
  const where = parseOk(mental(home, wtA, ["where", "--json"]), "where");
  const journalText = readFileSync(join(where.data.root, hbA.data.handoff.file), "utf8");
  assert.doesNotMatch(journalText, new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(journalText, /^Branch: feat\/billing$/m);
  assert.match(journalText, /^Worktree: wt-billing$/m);

  // Human formatter includes Sessions section
  const human = mental(home, wtA, ["heartbeat", "--plain"]);
  assert.equal(human.status, 0);
  assert.match(human.stdout, /Sessions/);
  assert.match(human.stdout, /feat\/billing/);
  assert.match(human.stdout, /fix\/auth/);
});

test("E2: distinct hosts (--via) writing on the same day and branch both appear in sessions, while linear single-session omits sessions", () => {
  const home = tempHome("mental-e2-via-");
  const repo = initRepo(home);

  parseOk(
    mental(home, repo.root, ["park", "--resume", "First linear resume — open loops: none", "--via", "claude-code", "--json"]),
    "park 1",
  );
  // Single session only -> no redundant `sessions` array
  const hbSingle = parseOk(mental(home, repo.root, ["heartbeat", "--json"]), "hb single");
  assert.equal(hbSingle.data.sessions, undefined, "single linear session should omit data.sessions");

  // Second agent host writes on the same day
  parseOk(
    mental(home, repo.root, ["park", "--resume", "Parallel cursor resume — open loops: none", "--via", "cursor", "--json"]),
    "park 2",
  );
  const hbDual = parseOk(mental(home, repo.root, ["heartbeat", "--json"]), "hb dual");
  assert.ok(Array.isArray(hbDual.data.sessions) && hbDual.data.sessions.length === 2, JSON.stringify(hbDual.data.sessions));
  assert.ok(hbDual.data.sessions.some((s) => s.via === "claude-code" && /First linear resume/.test(s.resume)));
  assert.ok(hbDual.data.sessions.some((s) => s.via === "cursor" && /Parallel cursor resume/.test(s.resume)));
});

test("E3: 36 parallel commands across branches lose zero writes and compact heartbeat with 3 sessions stays <= 4 KB", async () => {
  const home = tempHome("mental-e3-par36-");
  const repo = initRepo(home, { name: "par-sessions", origin: "https://github.com/acme/par-sessions.git" });
  const wt2 = join(home, "wt-two");
  const wt3 = join(home, "wt-three");
  assert.equal(git(repo.root, ["worktree", "add", "-b", "feat/two", wt2], home).status, 0);
  assert.equal(git(repo.root, ["worktree", "add", "-b", "feat/three", wt3], home).status, 0);

  // Seed binding + 3 parallel sessions
  parseOk(mental(home, repo.root, ["park", "--resume", "Main branch next step — open loops: none", "--via", "cli", "--json"]), "seed main");
  parseOk(mental(home, wt2, ["park", "--resume", "Feature two next step — open loops: none", "--via", "claude-code", "--json"]), "seed wt2");
  parseOk(mental(home, wt3, ["park", "--resume", "Feature three next step — open loops: none", "--via", "cursor", "--json"]), "seed wt3");

  // Run 36 parallel commands: 12 attention writes + 6 journal writes + 18 heartbeats across all 3 worktrees
  const tasks = [];
  for (let i = 0; i < 12; i++) {
    const cwd = i % 3 === 0 ? repo.root : i % 3 === 1 ? wt2 : wt3;
    tasks.push(mentalAsync(home, cwd, ["attention", "--title", `Parallel work item ${i}`, "--kind", "verify", "--tag", "par", "--json"]));
  }
  for (let i = 0; i < 6; i++) {
    const cwd = i % 3 === 0 ? repo.root : i % 3 === 1 ? wt2 : wt3;
    tasks.push(mentalAsync(home, cwd, ["journal", "--title", `Parallel hop ${i}`, "--resume", `Next after hop ${i} — open loops: none`, "--json"]));
  }
  for (let i = 0; i < 18; i++) {
    const cwd = i % 3 === 0 ? repo.root : i % 3 === 1 ? wt2 : wt3;
    tasks.push(mentalAsync(home, cwd, ["heartbeat", "--json"]));
  }
  const results = await Promise.all(tasks);
  const failed = results.filter((r) => r.status !== 0);
  assert.equal(failed.length, 0, `expected 0 failed commands, got ${failed.length}: ${failed[0]?.stderr || failed[0]?.stdout}`);

  const listed = parseOk(mental(home, repo.root, ["list", "--type", "Attention", "--all", "--json"]), "list");
  const titles = new Set(listed.data.items.map((x) => x.title));
  for (let i = 0; i < 12; i++) {
    assert.ok(titles.has(`Parallel work item ${i}`), `lost attention write ${i}`);
  }

  const hbRes = mental(home, repo.root, ["heartbeat", "--json"]);
  assert.equal(hbRes.status, 0);
  assert.ok(Buffer.byteLength(hbRes.stdout) <= 4096, `compact heartbeat with 3 sessions was ${Buffer.byteLength(hbRes.stdout)} B (must be <= 4096 B)`);
  const hb = JSON.parse(hbRes.stdout).data;
  assert.equal(hb.sessions.length, 3);
});

test("E4: older single-host hops on the same branch do not reappear as a third current session alongside same-day multi-host hops", async () => {
  const { stringifyFrontmatter } = await import("../bin/lib/okf.mjs");
  const home = tempHome("mental-e4-stale-session-");
  const repo = initRepo(home);

  // Today: two hosts write on main
  const first = parseOk(
    mental(home, repo.root, ["park", "--resume", "Cursor session today — open loops: none", "--via", "cursor", "--json"]),
    "cursor today",
  );
  parseOk(
    mental(home, repo.root, ["park", "--resume", "Claude session today — open loops: none", "--via", "claude-code", "--json"]),
    "claude today",
  );

  // Older day: one hop on main with a stale resume
  const where = parseOk(mental(home, repo.root, ["where", "--json"]), "where");
  const root = where.data.root;
  writeFileSync(
    join(root, "journal/2026-12-01.md"),
    stringifyFrontmatter(
      { type: "Journal", title: "2026-12-01", timestamp: "2026-12-01T10:00:00Z" },
      "## 10:00 — Old session\nVia: cli\nBranch: main\nResume: Stale December resume — open loops: none\n",
    ),
  );

  const hb = parseOk(mental(home, repo.root, ["heartbeat", "--json"]), "heartbeat");
  assert.equal(hb.data.sessions.length, 2, `older hop must not reappear as 3rd session: ${JSON.stringify(hb.data.sessions)}`);
  assert.equal(
    hb.data.sessions.some((s) => /Stale December resume/.test(s.resume)),
    false,
    "stale older hop must be suppressed by today's sessions on the same branch",
  );
});

test("E5: compact heartbeat trims long branch and worktree names in sessions to stay <= 4 KB", () => {
  const home = tempHome("mental-e5-long-branch-");
  const repo = initRepo(home, { name: "long-br", origin: "https://github.com/acme/long-br.git" });
  const longBranchA = "feature/very-long-ticket-identifier-for-payment-reconciliation-retry-backoff-pipeline-alpha";
  const longBranchB = "feature/very-long-ticket-identifier-for-payment-reconciliation-retry-backoff-pipeline-beta";
  const wtA = join(home, "worktree-long-reconciliation-alpha-checkout");
  const wtB = join(home, "worktree-long-reconciliation-beta-checkout");
  assert.equal(git(repo.root, ["worktree", "add", "-b", longBranchA, wtA], home).status, 0);
  assert.equal(git(repo.root, ["worktree", "add", "-b", longBranchB, wtB], home).status, 0);

  parseOk(mental(home, repo.root, ["park", "--resume", "Main branch long resume point with extra context details — open loops: none", "--via", "cli", "--json"]), "p0");
  parseOk(mental(home, wtA, ["park", "--resume", "Alpha branch long resume point with extra context details — open loops: none", "--via", "claude-code", "--json"]), "p1");
  parseOk(mental(home, wtB, ["park", "--resume", "Beta branch long resume point with extra context details — open loops: none", "--via", "cursor", "--json"]), "p2");

  const hbRes = mental(home, wtA, ["heartbeat", "--json"]);
  assert.equal(hbRes.status, 0);
  assert.ok(Buffer.byteLength(hbRes.stdout) <= 4096, `compact heartbeat with long branches was ${Buffer.byteLength(hbRes.stdout)} B`);
  const hb = JSON.parse(hbRes.stdout).data;
  assert.equal(hb.sessions.length, 3);
  assert.ok(hb.sessions.every((s) => s.key.length <= 36 && s.resume.length <= 64));
});
