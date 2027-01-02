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
