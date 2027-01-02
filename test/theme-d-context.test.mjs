import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { initRepo, mental, tempHome } from "./helpers.mjs";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { BEGIN, END } from "../bin/lib/pkg.mjs";

function parseOk(r, label = "mental") {
  assert.equal(r.status, 0, `${label}: ${r.stderr || r.stdout}`);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true, `${label}: ${JSON.stringify(body.error || body)}`);
  return body;
}

function seedBigStore(home, repo) {
  const init = parseOk(mental(home, repo.root, ["journal", "--title", "Seed", "--resume", "Continue work — open loops: none", "--json"]), "seed");
  const root = init.data.root;
  for (let i = 0; i < 450; i++) {
    const rel = `attention/2026-06-${String((i % 28) + 1).padStart(2, "0")}-open-item-${String(i).padStart(4, "0")}.md`;
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(
      abs,
      stringifyFrontmatter(
        {
          type: "Attention",
          title: `Check deployment verification step ${i} for subsystem alpha-${i % 12}`,
          status: i % 6 === 0 ? "later" : "open",
          kind: i % 3 === 0 ? "verify" : "concern",
          from: "Alice",
          timestamp: "2026-06-15T10:00:00Z",
          tags: ["verify", "ops"],
        },
        `# Check deployment verification step ${i}\n\nLong detailed verification body explaining all preconditions, rollback checks, and metrics thresholds for item ${i}.\n`,
      ),
    );
  }
  for (let i = 0; i < 40; i++) {
    const rel = `decisions/2026-06-${String((i % 28) + 1).padStart(2, "0")}-dec-${i}.md`;
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(
      abs,
      stringifyFrontmatter(
        {
          type: "Decision",
          title: `Architecture guardrail decision ${i} on queue semantics`,
          status: i < 20 ? "decided" : "open",
          timestamp: "2026-06-15T10:00:00Z",
          tags: ["arch"],
        },
        `# Architecture guardrail decision ${i}\n\nDetailed decision body for item ${i}.\n`,
      ),
    );
  }
  // Make the repo dirty with 40 untracked files so git.porcelain would bloat uncompacted heartbeat
  for (let i = 0; i < 40; i++) {
    writeFileSync(join(repo.root, `dirty-workfile-${String(i).padStart(2, "0")}.txt`), `line ${i}\n`);
  }
  return root;
}

test("D1: status --json stays <= 30 KB by default on 450 open attention items, and --full returns all", () => {
  const home = tempHome("mental-d1-status-");
  const repo = initRepo(home);
  seedBigStore(home, repo);

  const compactRes = mental(home, repo.root, ["status", "--json"]);
  assert.equal(compactRes.status, 0, compactRes.stderr || compactRes.stdout);
  const compactBytes = Buffer.byteLength(compactRes.stdout);
  assert.ok(compactBytes <= 30 * 1024, `status --json was ${compactBytes} B (must be <= 30720 B)`);
  const compact = JSON.parse(compactRes.stdout);
  assert.equal(compact.ok, true);
  assert.equal(compact.data.attentionCount, 450);
  assert.equal(compact.data.truncated, true);
  assert.ok(compact.data.attention.length <= 25);

  const fullRes = mental(home, repo.root, ["status", "--full", "--json"]);
  assert.equal(fullRes.status, 0, fullRes.stderr || fullRes.stdout);
  const full = JSON.parse(fullRes.stdout);
  assert.equal(full.ok, true);
  assert.equal(full.data.attention.length, 450);
  assert.equal(full.data.truncated, false);
});

test("D2: heartbeat --json stays <= 4 KB and park --json stays <= 1.5 KB by default; --full returns full payload", () => {
  const home = tempHome("mental-d2-hb-park-");
  const repo = initRepo(home);
  seedBigStore(home, repo);

  const hbRes = mental(home, repo.root, ["heartbeat", "--json"]);
  assert.equal(hbRes.status, 0, hbRes.stderr || hbRes.stdout);
  const hbBytes = Buffer.byteLength(hbRes.stdout);
  assert.ok(hbBytes <= 4096, `heartbeat --json was ${hbBytes} B (must be <= 4096 B)`);
  const hb = JSON.parse(hbRes.stdout);
  assert.equal(hb.ok, true);
  assert.equal(hb.data.attentionCount, 450);
  assert.equal(hb.data.git.dirty, true);
  assert.equal(hb.data.git.porcelain, undefined, "compact heartbeat omits raw git.porcelain");

  const hbFullRes = mental(home, repo.root, ["heartbeat", "--full", "--json"]);
  const hbFull = JSON.parse(hbFullRes.stdout);
  assert.equal(hbFull.ok, true);
  assert.equal(typeof hbFull.data.git.porcelain, "string");

  const parkRes = mental(home, repo.root, ["park", "--resume", "Resume compact test — open loops: none", "--json"]);
  assert.equal(parkRes.status, 0, parkRes.stderr || parkRes.stdout);
  const parkBytes = Buffer.byteLength(parkRes.stdout);
  assert.ok(parkBytes <= 1536, `park --json was ${parkBytes} B (must be <= 1536 B)`);
  const park = JSON.parse(parkRes.stdout);
  assert.equal(park.ok, true);
  assert.match(park.data.heartbeat.handoff.resume, /Resume compact test/);

  const parkFullRes = mental(home, repo.root, ["park", "--resume", "Resume full test — open loops: none", "--full", "--json"]);
  const parkFull = JSON.parse(parkFullRes.stdout);
  assert.equal(parkFull.ok, true);
  assert.ok(Array.isArray(parkFull.data.heartbeat.attention));
});

test("D3: Claude Code rule loads once (<= 2.5 KB) in rules/mental.md and safely strips legacy CLAUDE.md block without touching user text", () => {
  const home = tempHome("mental-d3-rule-");
  const repo = initRepo(home);
  const claudeDir = join(home, ".claude");
  mkdirSync(claudeDir, { recursive: true });
  const claudeMd = join(claudeDir, "CLAUDE.md");
  const userHeader = "# My Global Rules\nAlways use strict TypeScript.\n";
  const userFooter = "\n## Personal Notes\nNever edit production configs.\n";
  writeFileSync(claudeMd, `${userHeader}\n${BEGIN}\nLegacy Mental rule copy that used to double-load.\n${END}${userFooter}`);

  const inst = parseOk(mental(home, repo.root, ["install", "--json"]), "install migrate");
  const ruleFile = join(claudeDir, "rules", "mental.md");
  assert.equal(existsSync(ruleFile), true);
  const ruleText = readFileSync(ruleFile, "utf8");
  const ruleBytes = Buffer.byteLength(ruleText);
  assert.ok(ruleBytes <= 2560, `rules/mental.md is ${ruleBytes} B (must be <= 2560 B)`);
  assert.match(ruleText, /Continuity is Mental CLI/);
  assert.match(ruleText, /--via claude-code/);

  // Legacy Mental block stripped from CLAUDE.md, user text preserved untouched
  const afterClaudeMd = readFileSync(claudeMd, "utf8");
  assert.doesNotMatch(afterClaudeMd, /BEGIN mental/);
  assert.doesNotMatch(afterClaudeMd, /Legacy Mental rule copy/);
  assert.ok(afterClaudeMd.includes("Always use strict TypeScript."), "user header preserved");
  assert.ok(afterClaudeMd.includes("Never edit production configs."), "user footer preserved");
  assert.ok(inst.data.removed.includes(claudeMd), "install reports migrated CLAUDE.md block removal");

  // Doctor is clean after migration
  const doc = JSON.parse(mental(home, repo.root, ["doctor", "--json"]).stdout);
  assert.equal(doc.data.checks.some((c) => c.id === "rule-claude-dup" && !c.ok), false);
});
