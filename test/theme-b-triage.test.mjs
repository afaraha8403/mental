import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, initRepo, mental, tempHome } from "./helpers.mjs";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";

function parseOk(r, label = "mental") {
  assert.equal(r.status, 0, `${label}: ${r.stderr || r.stdout}`);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true, `${label}: ${JSON.stringify(body.error || body)}`);
  return body;
}

test("B1 & B2: triage proposes closures for finished work without auto-closing, and spares follow-ups and unrelated file edits", () => {
  const home = tempHome("mental-b1-triage-");
  const repo = initRepo(home);
  mkdirSync(join(repo.root, "src", "legacy"), { recursive: true });
  mkdirSync(join(repo.root, "src", "config"), { recursive: true });
  mkdirSync(join(repo.root, "src", "fx"), { recursive: true });
  mkdirSync(join(repo.root, "src", "worker"), { recursive: true });
  writeFileSync(join(repo.root, "src", "legacy", "soap.js"), "export const SOAP = true;\n");
  writeFileSync(join(repo.root, "src", "config", "pagination.js"), "export const DEFAULT_PAGE_SIZE = 25;\n");
  writeFileSync(join(repo.root, "src", "fx", "rounding.js"), "export const roundFx = (n) => Math.round(n);\n");
  writeFileSync(join(repo.root, "src", "worker", "retry.js"), "export const RETRY_LIMIT = 4;\n");
  git(repo.root, ["add", "."], home);
  git(repo.root, ["commit", "-m", "initial codebase"], home);

  // 1. Clearly finished: cleanup item whose legacy file will be deleted
  const doneCleanup = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Remove legacy SOAP module",
      "--kind",
      "verify",
      "--tag",
      "cleanup",
      "--depends-on",
      "file:src/legacy/soap.js",
      "--body",
      "Delete src/legacy/soap.js once callers finish migrating.",
      "--json",
    ]),
    "doneCleanup",
  );

  // 2. Clearly finished: config value updated to requested target
  const doneSetting = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Bump pagination default page size",
      "--kind",
      "verify",
      "--tag",
      "config",
      "--depends-on",
      "file:src/config/pagination.js",
      "--body",
      "Update DEFAULT_PAGE_SIZE from 25 to 50 in src/config/pagination.js.",
      "--json",
    ]),
    "doneSetting",
  );

  // 3. Clearly finished: later commit confirms implementation
  const doneCommit = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Add healthcheck endpoint for batch worker",
      "--kind",
      "verify",
      "--tag",
      "worker",
      "--body",
      "Expose /healthz on the batch worker process.",
      "--json",
    ]),
    "doneCommit",
  );

  // 4. Follow-up to a merged PR — MUST NOT be proposed for closure or auto-closed!
  const followup = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Follow-up after PR #214: add latency charts for batch retries",
      "--kind",
      "thread",
      "--tag",
      "followup,metrics",
      "--ref",
      "https://github.com/acme/app/pull/214",
      "--body",
      "PR #214 merged the retry queue; follow up next sprint with Grafana latency panels.",
      "--json",
    ]),
    "followup",
  );

  // 5. Still open: its file will get an unrelated commit touching logging, NOT solving rounding!
  const stillOpen = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Verify JPY zero-decimal refund rounding edge cases",
      "--kind",
      "concern",
      "--tag",
      "fx,refunds",
      "--depends-on",
      "file:src/fx/rounding.js",
      "--body",
      "Confirm JPY refunds reconcile without off-by-one cent drift.",
      "--json",
    ]),
    "stillOpen",
  );

  // Now perform real repo commits
  rmSync(join(repo.root, "src", "legacy", "soap.js"));
  writeFileSync(join(repo.root, "src", "config", "pagination.js"), "export const DEFAULT_PAGE_SIZE = 50;\n");
  writeFileSync(join(repo.root, "src", "worker", "health.js"), "export const healthz = () => 'ok';\n");
  writeFileSync(join(repo.root, "src", "fx", "rounding.js"), "// debug comment\nexport const roundFx = (n) => Math.round(n);\n");
  git(repo.root, ["add", "-A"], home);
  git(repo.root, ["commit", "-m", "feat: add healthcheck endpoint for batch worker, bump pagination, remove legacy soap (#214)"], home);

  const triaged = parseOk(mental(home, repo.root, ["triage", "--json"]), "triage");
  const proposedPaths = new Set((triaged.data.proposals || []).map((p) => p.path));

  assert.ok(proposedPaths.has(doneCleanup.data.path), `expected cleanup proposal: ${JSON.stringify(triaged.data.proposals)}`);
  assert.ok(proposedPaths.has(doneSetting.data.path), `expected setting proposal: ${JSON.stringify(triaged.data.proposals)}`);
  assert.ok(proposedPaths.has(doneCommit.data.path), `expected commit proposal: ${JSON.stringify(triaged.data.proposals)}`);
  assert.equal(proposedPaths.has(followup.data.path), false, "merged-PR follow-up must NOT be proposed for closure");
  assert.equal(proposedPaths.has(stillOpen.data.path), false, "unrelated edit to file must NOT propose closure of still-open item");

  // Triage MUST NEVER auto-close any item
  for (const p of [doneCleanup.data.path, doneSetting.data.path, doneCommit.data.path, followup.data.path, stillOpen.data.path]) {
    const shown = parseOk(mental(home, repo.root, ["show", p, "--json"]), `show ${p}`);
    assert.equal(shown.data.frontmatter.status, "open", `${p} must stay open until approved`);
  }

  // `mental list --type Attention` also surfaces closureProposal on finished items without closing them
  const listed = parseOk(mental(home, repo.root, ["list", "--type", "Attention", "--status", "open", "--json"]), "list");
  const cleanupRow = listed.data.items.find((i) => i.path === doneCleanup.data.path);
  assert.ok(cleanupRow?.closureProposal, `expected closureProposal on list row: ${JSON.stringify(cleanupRow)}`);
});

test("B3: triage plan integrates with mental apply to resolve approved items and suppress rejected ones", () => {
  const home = tempHome("mental-b3-apply-");
  const repo = initRepo(home);
  mkdirSync(join(repo.root, "src", "old"), { recursive: true });
  writeFileSync(join(repo.root, "src", "old", "v1.js"), "export const v = 1;\n");
  writeFileSync(join(repo.root, "src", "old", "v2.js"), "export const v = 2;\n");
  git(repo.root, ["add", "."], home);
  git(repo.root, ["commit", "-m", "add old files"], home);

  const a1 = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Delete src/old/v1.js after migration",
      "--kind",
      "verify",
      "--tag",
      "cleanup",
      "--depends-on",
      "file:src/old/v1.js",
      "--json",
    ]),
    "a1",
  );
  const a2 = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Delete src/old/v2.js after migration",
      "--kind",
      "verify",
      "--tag",
      "cleanup",
      "--depends-on",
      "file:src/old/v2.js",
      "--json",
    ]),
    "a2",
  );
  rmSync(join(repo.root, "src", "old", "v1.js"));
  rmSync(join(repo.root, "src", "old", "v2.js"));
  git(repo.root, ["add", "-A"], home);
  git(repo.root, ["commit", "-m", "remove old v1 and v2"], home);

  const triaged = parseOk(mental(home, repo.root, ["triage", "--json"]), "triage");
  assert.ok(triaged.data.plan && Array.isArray(triaged.data.plan.items));
  const plan = triaged.data.plan;
  for (const item of plan.items) {
    if (item.path === a1.data.path) item.approved = true;
    if (item.path === a2.data.path) item.rejected = true;
  }
  const planFile = join(home, "triage-plan.json");
  writeFileSync(planFile, JSON.stringify(plan, null, 2));

  const applied = parseOk(mental(home, repo.root, ["apply", planFile, "--json"]), "apply triage");
  assert.equal(applied.data.applied.length, 1);
  assert.equal(applied.data.rejected, 1);

  assert.equal(parseOk(mental(home, repo.root, ["show", a1.data.path, "--json"])).data.frontmatter.status, "resolved");
  assert.equal(parseOk(mental(home, repo.root, ["show", a2.data.path, "--json"])).data.frontmatter.status, "open");

  // Re-running triage must not re-offer the rejected item in plan.items
  const second = parseOk(mental(home, repo.root, ["triage", "--json"]), "triage 2");
  assert.equal(second.data.plan.items.some((i) => i.path === a2.data.path), false);
});

test("B4: priority heartbeat surfaces fresh items over 60d-old backlog and reindex --idle warms caches safely", () => {
  const home = tempHome("mental-b4-priority-idle-");
  const repo = initRepo(home);
  const seeded = parseOk(mental(home, repo.root, ["journal", "--title", "Seed", "--resume", "Ship triage — open loops: none", "--json"]), "seed");
  const root = seeded.data.root;

  // 20 old stale verify items (60+ days old)
  for (let i = 0; i < 20; i++) {
    const abs = join(root, `attention/2026-03-${String((i % 25) + 1).padStart(2, "0")}-old-verify-${i}.md`);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(
      abs,
      stringifyFrontmatter(
        { type: "Attention", title: `Old stale check ${i}`, status: "open", kind: "verify", timestamp: "2026-03-10T10:00:00Z", tags: ["old"] },
        `# Old stale check ${i}\n\nStale item.\n`,
      ),
    );
  }

  // 2 fresh items created today (concern + verify)
  const freshConcern = parseOk(
    mental(home, repo.root, ["attention", "--title", "Fresh production concern today", "--kind", "concern", "--tag", "prod", "--json"]),
    "fresh concern",
  );
  const freshVerify = parseOk(
    mental(home, repo.root, ["attention", "--title", "Fresh release check today", "--kind", "verify", "--tag", "release", "--json"]),
    "fresh verify",
  );

  const idle = parseOk(mental(home, repo.root, ["reindex", "--idle", "--json"]), "reindex --idle");
  assert.equal(idle.data.idle, true);
  assert.equal(idle.data.indexed.ok, true);

  const docIdle = parseOk(mental(home, repo.root, ["doctor", "--idle", "--json"]), "doctor --idle");
  assert.equal(docIdle.data.idle, true);
  assert.equal(docIdle.data.indexed.ok, true);

  const hbRes = mental(home, repo.root, ["heartbeat", "--json"]);
  assert.equal(hbRes.status, 0);
  assert.ok(Buffer.byteLength(hbRes.stdout) <= 4096, `heartbeat must stay <= 4 KB, got ${Buffer.byteLength(hbRes.stdout)} B`);
  const hb = JSON.parse(hbRes.stdout).data;
  const shownPaths = hb.attention.map((a) => a.path);
  assert.equal(shownPaths[0], freshVerify.data.path, "fresh verify item must rank first");
  assert.ok(shownPaths.includes(freshConcern.data.path), "fresh concern must appear ahead of 60d-old stale verify items");
  assert.ok(hb.triage && hb.triage.aged30 >= 20, `expected heartbeat triage summary with aged30 >= 20: ${JSON.stringify(hb.triage)}`);
});

test("B5: triageWithJev calls jev.decide in one batch and skips visibility: private items", async () => {
  const { triageWithJev } = await import("../bin/lib/triage.mjs");
  const home = tempHome("mental-b5-jev-");
  const repo = initRepo(home);
  const seeded = parseOk(mental(home, repo.root, ["journal", "--title", "Seed", "--resume", "Test jev — open loops: none", "--json"]), "seed");
  const root = seeded.data.root;

  const pubRel = "attention/2026-02-01-public-aged.md";
  const privRel = "attention/2026-02-02-private-aged.md";
  writeFileSync(
    join(root, pubRel),
    stringifyFrontmatter(
      { type: "Attention", title: "Old public task", status: "open", timestamp: "2026-02-01T10:00:00Z" },
      "# Old public task\n\nPublic aged item.\n",
    ),
  );
  writeFileSync(
    join(root, privRel),
    stringifyFrontmatter(
      { type: "Attention", title: "Private client secret note", status: "open", visibility: "private", timestamp: "2026-02-02T10:00:00Z" },
      "# Private client secret note\n\nNever transmit this text.\n",
    ),
  );

  let decideCalls = 0;
  let capturedState = null;
  const fakeJev = {
    clean: (s) => s,
    decide: async (state, questions) => {
      decideCalls += 1;
      capturedState = state;
      const answers = {};
      for (const k of Object.keys(questions)) {
        answers[k] = { type: "choice", choice: "done", confidence: 0.85, probabilities: { done: 0.85, defer: 0.1, keep: 0.05 } };
      }
      return { ok: true, answers };
    },
  };

  const out = await triageWithJev({
    jev: fakeJev,
    staleItems: [
      { path: pubRel, title: "Old public task", ageDays: 90 },
      { path: privRel, title: "Private client secret note", ageDays: 89 },
    ],
    root,
    gitRoot: repo.root,
  });

  assert.equal(decideCalls, 1, "must batch into one jev.decide call");
  assert.equal(Object.keys(capturedState.items).length, 1, "must exclude visibility: private record");
  assert.equal(JSON.stringify(capturedState).includes("Never transmit"), false, "private text must never enter state");
  assert.equal(out.length, 1);
  assert.equal(out[0].path, pubRel);
  assert.equal(out[0].reason, "jev-likely-done");
  assert.equal(out[0].suggestedOp, "resolve");
});

test("B6: triage resists false positives (uncreated files, partial paths, URLs, Revert commits, follow-up deliverables)", () => {
  const home = tempHome("mental-b6-fp-");
  const repo = initRepo(home);
  mkdirSync(join(repo.root, "src", "lib"), { recursive: true });
  writeFileSync(join(repo.root, "src", "lib", "pay.js"), "export const pay = 1;\n");
  git(repo.root, ["add", "."], home);
  git(repo.root, ["commit", "-m", "initial"], home);

  // 1. Not-yet-created file + cleanup verb
  const uncreated = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Write src/parser.js, then remove the old regex",
      "--kind",
      "verify",
      "--tag",
      "parser",
      "--json",
    ]),
    "uncreated",
  );
  // 2. Partial path (lib/pay.js vs real src/lib/pay.js)
  const partialPath = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Remove deprecated helper from lib/pay.js",
      "--kind",
      "verify",
      "--tag",
      "cleanup",
      "--json",
    ]),
    "partialPath",
  );
  // 3. URL with file-like path + cleanup verb
  const urlItem = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Remove stale link to example.com/docs/retry.html",
      "--kind",
      "verify",
      "--tag",
      "docs",
      "--json",
    ]),
    "urlItem",
  );
  // 4. Follow-up item that mentions a deliverable file created later
  const followupDeliverable = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Follow-up after PR #12: add src/metrics/chart.js dashboard",
      "--kind",
      "thread",
      "--tag",
      "followup",
      "--json",
    ]),
    "followupDeliverable",
  );
  // 5. Item whose only matching later commit is a Revert
  const revertedItem = parseOk(
    mental(home, repo.root, [
      "attention",
      "--title",
      "Fix payment webhook retry backoff",
      "--kind",
      "verify",
      "--tag",
      "webhook",
      "--json",
    ]),
    "revertedItem",
  );

  // Commit adds src/metrics/chart.js and a Revert commit mentioning payment webhook retry backoff
  mkdirSync(join(repo.root, "src", "metrics"), { recursive: true });
  writeFileSync(join(repo.root, "src", "metrics", "chart.js"), "export const chart = 1;\n");
  git(repo.root, ["add", "."], home);
  git(repo.root, ["commit", "-m", "Revert \"fix: payment webhook retry backoff\""], home);

  const triaged = parseOk(mental(home, repo.root, ["triage", "--json"]), "triage");
  const proposed = new Set(triaged.data.proposals.map((p) => p.path));
  for (const [label, item] of [
    ["uncreated", uncreated],
    ["partialPath", partialPath],
    ["urlItem", urlItem],
    ["followupDeliverable", followupDeliverable],
    ["revertedItem", revertedItem],
  ]) {
    assert.equal(proposed.has(item.data.path), false, `${label} must NOT be proposed for closure`);
  }
});

test("B7: cross-project list --project does not check current repo files; core.abbrev=10 & resolve invalidate triage cache", () => {
  const home = tempHome("mental-b7-iso-cache-");
  const repoA = initRepo(home, { name: "repo-a", origin: "git@github.com:acme/repo-a.git" });
  const repoB = initRepo(home, { name: "repo-b", origin: "git@github.com:acme/repo-b.git" });

  // Repo B has src/b.js and a cleanup item referencing it (still exists in Repo B!)
  mkdirSync(join(repoB.root, "src"), { recursive: true });
  writeFileSync(join(repoB.root, "src", "b.js"), "export const b = 1;\n");
  git(repoB.root, ["add", "."], home);
  git(repoB.root, ["commit", "-m", "add b.js"], home);
  const bAtt = parseOk(
    mental(home, repoB.root, [
      "attention",
      "--title",
      "Remove src/b.js when migrated",
      "--kind",
      "verify",
      "--tag",
      "cleanup",
      "--depends-on",
      "file:src/b.js",
      "--json",
    ]),
    "bAtt",
  );
  const bWhere = parseOk(mental(home, repoB.root, ["where", "--json"]), "bWhere");

  // From Repo A (which has no src/b.js), list --project B must NOT flag Repo B's item
  parseOk(mental(home, repoA.root, ["where", "--json"]), "aWhere");
  const crossList = parseOk(
    mental(home, repoA.root, ["list", "--project", bWhere.data.id, "--type", "Attention", "--json"]),
    "crossList",
  );
  const row = crossList.data.items.find((i) => i.path === bAtt.data.path);
  assert.ok(row, "Repo B attention item should be listed");
  assert.equal(row.closureProposal, undefined, "cross-project list must not evaluate Repo B files against Repo A");

  // Test core.abbrev=10 + cache invalidation upon resolving item in Repo B
  git(repoB.root, ["config", "core.abbrev", "10"], home);
  rmSync(join(repoB.root, "src", "b.js"));
  git(repoB.root, ["add", "-A"], home);
  git(repoB.root, ["commit", "-m", "remove src/b.js"], home);

  parseOk(mental(home, repoB.root, ["triage", "--json"]), "triage B");
  const hbBefore = parseOk(mental(home, repoB.root, ["heartbeat", "--json"]), "hb before resolve");
  assert.equal(hbBefore.data.triage?.likelyDone, 1, "heartbeat should read likelyDone under core.abbrev=10");

  // Resolving the item immediately invalidates likelyDone on the very next heartbeat
  parseOk(mental(home, repoB.root, ["attention", "--path", bAtt.data.path, "--status", "resolved", "--json"]), "resolve bAtt");
  const hbAfter = parseOk(mental(home, repoB.root, ["heartbeat", "--json"]), "hb after resolve");
  assert.equal(hbAfter.data.triage?.likelyDone, undefined, "likelyDone must clear immediately after resolving item");
});

test("B8: journal-hop timestamps honor local timezone outside UTC (Asia/Tokyo and America/Los_Angeles)", () => {
  const home = tempHome("mental-b8-tz-");
  const repo = initRepo(home);
  const seeded = parseOk(mental(home, repo.root, ["journal", "--title", "Seed", "--resume", "TZ test — open loops: none", "--json"]), "seed");
  const root = seeded.data.root;

  // Journal hop written at 10:00 local time on 2026-12-10
  writeFileSync(
    join(root, "journal/2026-12-10.md"),
    stringifyFrontmatter(
      { type: "Journal", title: "2026-12-10", timestamp: "2026-12-10T01:00:00Z" },
      "## 10:00 — Finished migrating billing webhook retries\nCompleted migrating billing webhook retries and verified tests.\nResume: Done — open loops: none\n",
    ),
  );
  // Item created at 10:30 Tokyo time (01:30Z) — AFTER the 10:00 Tokyo hop!
  // Under the old UTC bug, 10:00Z > 01:30Z falsely matched the earlier hop.
  const attPath = "attention/2026-12-10-billing-webhook-retries.md";
  writeFileSync(
    join(root, attPath),
    stringifyFrontmatter(
      { type: "Attention", title: "Migrate billing webhook retries", status: "open", kind: "verify", timestamp: "2026-12-10T01:30:00Z" },
      "# Migrate billing webhook retries\n\nStill pending.\n",
    ),
  );

  // In Asia/Tokyo (UTC+9): 10:00 local = 01:00Z < 01:30Z -> hop is BEFORE item -> MUST NOT propose closure
  const tokyo = parseOk(mental(home, repo.root, ["triage", "--json"], { TZ: "Asia/Tokyo" }), "triage Tokyo");
  assert.equal(
    tokyo.data.proposals.some((p) => p.path === attPath),
    false,
    "earlier Tokyo journal hop must not propose closing a later item",
  );

  // Now create an item at 09:30 Los Angeles time (17:30Z) — BEFORE the 10:00 LA hop (18:00Z)!
  // Under the old UTC bug, 10:00Z < 17:30Z missed the later hop.
  const attLaPath = "attention/2026-12-10-la-billing-webhook-retries.md";
  writeFileSync(
    join(root, attLaPath),
    stringifyFrontmatter(
      { type: "Attention", title: "Migrate billing webhook retries", status: "open", kind: "verify", timestamp: "2026-12-10T17:30:00Z" },
      "# Migrate billing webhook retries\n\nCreated before 10:00 LA hop.\n",
    ),
  );
  const la = parseOk(mental(home, repo.root, ["triage", "--json"], { TZ: "America/Los_Angeles" }), "triage LA");
  assert.equal(
    la.data.proposals.some((p) => p.path === attLaPath),
    true,
    "later Los Angeles journal hop must propose closing an earlier item",
  );
});
