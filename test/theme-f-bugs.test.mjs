import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";
import { indexPath } from "../bin/lib/index.mjs";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { redactForModel, redactText } from "../bin/lib/redact.mjs";

function parseOk(r, label = "mental") {
  assert.equal(r.status, 0, `${label}: ${r.stderr || r.stdout}`);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true, `${label}: ${JSON.stringify(body.error || body)}`);
  return body;
}

test("F1: mental note accepts --via and stores it in frontmatter; invalid --via fails usage", () => {
  const home = tempHome("mental-f1-note-via-");
  const repo = initRepo(home);

  const written = parseOk(
    mental(home, repo.root, [
      "note",
      "--title",
      "Cache invalidation rule",
      "--tag",
      "cache",
      "--body",
      "Evict keys on schema bump.",
      "--via",
      "claude-code",
      "--json",
    ]),
    "note --via claude-code",
  );
  const where = parseOk(mental(home, repo.root, ["where", "--json"]), "where");
  const text = readFileSync(join(where.data.root, written.data.path), "utf8");
  assert.match(text, /^via:\s*claude-code$/m);

  const bad = mental(home, repo.root, [
    "note",
    "--title",
    "Bad via note",
    "--tag",
    "cache",
    "--via",
    "11111111-2222-4333-8444-555555555555",
    "--json",
  ]);
  assert.notEqual(bad.status, 0);
  const err = JSON.parse(bad.stdout);
  assert.equal(err.ok, false);
  assert.equal(err.error.code, "usage");
});

test("F2: redactText redacts password=value and API_KEY=value without over-redacting slugs, paths, or placeholders", () => {
  const cases = [
    ["password=value", /password=\[REDACTED:/, "value"],
    ["API_KEY=value", /API_KEY=\[REDACTED:/, "value"],
    ["password=hunter2secret", /password=\[REDACTED:/, "hunter2secret"],
    ["API_KEY=my_secret_12345", /API_KEY=\[REDACTED:/, "my_secret_12345"],
    ["OPENAI_API_KEY=abc123_secret99", /OPENAI_API_KEY=\[REDACTED:/, "abc123_secret99"],
    ["DB_PASSWORD=\"my secret pass\"", /DB_PASSWORD=\[REDACTED:/, "my secret pass"],
    ["DB_PASS=pg_secret_99", /DB_PASS=\[REDACTED:/, "pg_secret_99"],
    ["AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", /AWS_SECRET_ACCESS_KEY=\[REDACTED:/, "wJalrXUtnFEMI"],
    ["password=12345678", /password=\[REDACTED:/, "12345678"],
    ["SECRET_KEY=s3cr3tvalue", /SECRET_KEY=\[REDACTED:/, "s3cr3tvalue"],
    ["token=abc123def456", /token=\[REDACTED:/, "abc123def456"],
    ["ACCESS_TOKEN=tok_987654321", /ACCESS_TOKEN=\[REDACTED:/, "tok_987654321"],
  ];
  for (const [input, pattern, leaked] of cases) {
    const r = redactText(input);
    assert.match(r.text, pattern, `expected redaction for: ${input} -> ${r.text}`);
    assert.ok(!r.text.includes(leaked), `secret still present in: ${r.text}`);
    assert.ok(r.kinds.length > 0, `expected kinds for: ${input}`);
  }

  // Must NOT over-redact (#87, placeholders, config knobs, paths, SHAs, UUIDs)
  const keep = [
    "heartbeat-only-no-standing-tui-decision",
    "docs/guides/setup.md",
    "password=<your-password>",
    "API_KEY=${API_KEY}",
    "API_KEY=$API_KEY",
    "API_KEY=process.env.API_KEY",
    "token=true",
    "password=false",
    "password=none",
    "password=null",
    "password=required",
    "password=changeme",
    "password=***",
    "token_budget=4096",
    "password_min_length=12",
    "api_key_header=X-API-Key",
    "password_file=/etc/shadow",
    "token_path=src/auth/token.js",
    "if (token==null) return;",
    "if (password===oldPass) return;",
    "const token = getToken();",
    "const secret = config.secret;",
    "api_key = env[\"API_KEY\"]",
    "token=claude-code",
    "password=bcrypt",
  ];
  for (const input of keep) {
    const r = redactText(input);
    assert.equal(r.text, input, `over-redacted: ${input} -> ${r.text}`);
    assert.deepEqual(r.kinds, [], `unexpected kinds for: ${input}`);
  }

  // Model redaction also strips the key=value secret
  assert.doesNotMatch(redactForModel("export API_KEY=my_secret_12345"), /my_secret_12345/);
  assert.equal(redactForModel("heartbeat-only-no-standing-tui-decision"), "heartbeat-only-no-standing-tui-decision");
});

test("F3: corrupt sqlite index is detected by doctor and rebuilt automatically by reindex, search, and doctor --fix", () => {
  const home = tempHome("mental-f3-corrupt-sqlite-");
  const repo = initRepo(home);
  const env = gitEnv(home);

  parseOk(
    mental(home, repo.root, ["note", "--title", "Recoverable cache fact", "--tag", "sqlite", "--body", "Unique needle zephyrcache.", "--json"]),
    "seed note",
  );
  const where = parseOk(mental(home, repo.root, ["where", "--json"]), "where");
  const dbFile = indexPath(home, where.data.id, env);

  // Corrupt the sqlite index file with non-database garbage
  writeFileSync(dbFile, "NOT A SQLITE DATABASE AT ALL - CORRUPT GARBAGE BYTES");

  // 1. doctor (without --fix) should flag the corrupt index
  const docBefore = JSON.parse(mental(home, repo.root, ["doctor", "--json"]).stdout);
  const idxCheckBefore = docBefore.data.checks.find((c) => c.id === "index");
  assert.ok(idxCheckBefore, "doctor has index check");
  assert.equal(idxCheckBefore.ok, false, `expected doctor to flag corrupt index, got: ${JSON.stringify(idxCheckBefore)}`);

  // 2. reindex should automatically delete and rebuild the corrupt sqlite cache
  const re = parseOk(mental(home, repo.root, ["reindex", "--json"]), "reindex corrupt db");
  assert.equal(re.data.indexed.ok, true);
  assert.equal(re.data.indexed.backend, "sqlite");
  assert.ok(re.data.indexed.concepts >= 1);
  assert.equal(re.data.indexed.rebuilt, true);

  // Search works via sqlite after rebuild
  const sr1 = parseOk(mental(home, repo.root, ["search", "zephyrcache", "--json"]), "search after reindex");
  assert.equal(sr1.data.backend, "sqlite");
  assert.equal(sr1.data.hits.length, 1);

  // 3. Corrupt again -> doctor --fix must rebuild it cleanly
  writeFileSync(dbFile, "CORRUPT AGAIN 1234567890");
  const docFix = JSON.parse(mental(home, repo.root, ["doctor", "--fix", "--json"]).stdout);
  const idxCheckAfter = docFix.data.checks.find((c) => c.id === "index");
  assert.equal(idxCheckAfter.ok, true, `expected doctor --fix to repair index, got: ${JSON.stringify(idxCheckAfter)}`);
  assert.ok(docFix.data.fix.applied.includes("index"), `expected fix.applied to include index: ${JSON.stringify(docFix.data.fix)}`);

  const sr2 = parseOk(mental(home, repo.root, ["search", "zephyrcache", "--json"]), "search after doctor --fix");
  assert.equal(sr2.data.backend, "sqlite");
  assert.equal(sr2.data.hits.length, 1);
});

test("F4: why filters noisy untracked tool-folder links from old records while keeping real file anchors", () => {
  const home = tempHome("mental-f4-why-noise-");
  const repo = initRepo(home);
  mkdirSync(join(repo.root, "src"), { recursive: true });
  mkdirSync(join(repo.root, ".tool-cache"), { recursive: true });
  mkdirSync(join(repo.root, "scratch-tool"), { recursive: true });
  writeFileSync(join(repo.root, "src", "checkout.js"), "export function charge() {}\n");
  git(repo.root, ["add", "src/checkout.js"], home);
  git(repo.root, ["commit", "-m", "add checkout"], home);
  const sha = git(repo.root, ["rev-parse", "HEAD"], home).stdout.trim();

  // Untracked tool folders left in the worktree
  writeFileSync(join(repo.root, ".tool-cache", "session.json"), '{"id":1}\n');
  writeFileSync(join(repo.root, "scratch-tool", "state.log"), "junk\n");

  const seed = parseOk(
    mental(home, repo.root, [
      "decide",
      "--title",
      "Charge idempotency key",
      "--body",
      "Checkout requires an idempotency key.",
      "--tag",
      "payments",
      "--about",
      "src/checkout.js",
      "--json",
    ]),
    "real decision",
  );
  const where = parseOk(mental(home, repo.root, ["where", "--json"]), "where");
  const storeRoot = where.data.root;

  // Simulate 50 old records written before the path fix: all polluted with the same untracked tool folders
  for (let i = 0; i < 50; i++) {
    const rel = `decisions/2026-01-${String((i % 28) + 1).padStart(2, "0")}-old-noise-${i}.md`;
    const abs = join(storeRoot, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(
      abs,
      stringifyFrontmatter(
        {
          type: "Decision",
          title: `Unrelated old decision ${i}`,
          status: "decided",
          timestamp: "2026-01-10T10:00:00Z",
          tags: ["misc"],
          head: sha,
          paths: [".tool-cache/session.json", "scratch-tool/", `src/other-${i % 5}.js`],
        },
        `# Unrelated old decision ${i}\n\nNothing to do with tool cache or checkout.\n`,
      ),
    );
  }

  // Querying the polluted dot-folder or arbitrary untracked folder must NOT return 50 unrelated records
  const whyDot = parseOk(mental(home, repo.root, ["why", ".tool-cache/session.json", "--json"]), "why dot tool");
  assert.ok(whyDot.data.hits.length <= 2, `expected <= 2 wrong hits for .tool-cache, got ${whyDot.data.hits.length}`);
  assert.ok((whyDot.data.filtered ?? 0) >= 48, `expected filtered noise count, got ${JSON.stringify(whyDot.data)}`);

  const whyCustom = parseOk(mental(home, repo.root, ["why", "scratch-tool/state.log", "--json"]), "why custom untracked tool");
  assert.ok(whyCustom.data.hits.length <= 2, `expected <= 2 wrong hits for scratch-tool, got ${whyCustom.data.hits.length}`);

  // Querying the real tracked file still returns the real decision
  const whyReal = parseOk(mental(home, repo.root, ["why", "src/checkout.js", "--json"]), "why real checkout");
  assert.ok(whyReal.data.hits.some((h) => h.path === seed.data.path), "real anchored decision must still be returned");

  // New writes must not capture dot-tool folders even when touched seconds ago
  const fresh = parseOk(
    mental(home, repo.root, ["note", "--title", "Fresh note after tool write", "--tag", "ops", "--body", "No tool noise.", "--json"]),
    "fresh note",
  );
  const freshMd = readFileSync(join(storeRoot, fresh.data.path), "utf8");
  assert.doesNotMatch(freshMd, /\.tool-cache/, "gitAnchor must not capture dot-tool folders");
});
