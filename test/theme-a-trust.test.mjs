import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, initRepo, mental, tempHome } from "./helpers.mjs";

function parseOk(r, label = "mental") {
  assert.equal(r.status, 0, `${label}: ${r.stderr || r.stdout}`);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true, `${label}: ${JSON.stringify(body.error || body)}`);
  return body;
}

test("A1: writing a decision that says it replaces an older one proposes supersede at write time without auto-mutating", () => {
  const home = tempHome("mental-a1-supersede-write-");
  const repo = initRepo(home);

  const oldDec = parseOk(
    mental(home, repo.root, [
      "decide",
      "--title",
      "Send order emails from a 5-minute cron script",
      "--status",
      "decided",
      "--tag",
      "email",
      "--body",
      "Run scripts/send-emails.sh every 5 minutes via cron.",
      "--json",
    ]),
    "old decision",
  );

  const newDec = parseOk(
    mental(home, repo.root, [
      "decide",
      "--title",
      "Send order emails from the Redis worker queue",
      "--status",
      "decided",
      "--tag",
      "email",
      "--body",
      "Replaces sending order emails from a 5-minute cron script. Queue workers guarantee retries without duplicate sends.",
      "--json",
    ]),
    "new decision",
  );

  assert.ok(Array.isArray(newDec.data.proposeSupersede), `expected proposeSupersede: ${JSON.stringify(newDec.data)}`);
  assert.ok(
    newDec.data.proposeSupersede.some((p) => p.path === oldDec.data.path),
    `expected ${oldDec.data.path} in proposeSupersede: ${JSON.stringify(newDec.data.proposeSupersede)}`,
  );
  // Must propose, NEVER auto-mutate the older decision!
  const oldShown = parseOk(mental(home, repo.root, ["show", oldDec.data.path, "--json"]), "show old");
  assert.equal(oldShown.data.frontmatter.status, "decided");
});

test("A2: search, show, and doctor flag unlinked superseded decisions and demote them below current ones", () => {
  const home = tempHome("mental-a2-unlinked-");
  const repo = initRepo(home);

  const oldDec = parseOk(
    mental(home, repo.root, [
      "decide",
      "--title",
      "Store admin sessions in Redis hash keys",
      "--status",
      "decided",
      "--tag",
      "auth",
      "--body",
      "Stateful session cookies backed by Redis hash keys.",
      "--json",
    ]),
    "old decision",
  );

  const newDec = parseOk(
    mental(home, repo.root, [
      "decide",
      "--title",
      "Use stateless signed admin sessions instead of Redis hash keys",
      "--status",
      "decided",
      "--tag",
      "auth",
      "--body",
      "Supersedes storing admin sessions in Redis hash keys so Redis restarts never sign staff out.",
      "--json",
    ]),
    "new decision",
  );

  const sr = parseOk(mental(home, repo.root, ["search", "admin sessions Redis", "--json"]), "search");
  const oldHit = sr.data.hits.find((h) => h.path === oldDec.data.path);
  const newHit = sr.data.hits.find((h) => h.path === newDec.data.path);
  assert.ok(oldHit && newHit, `both hits expected: ${JSON.stringify(sr.data.hits.map((h) => h.path))}`);
  assert.ok(oldHit.possibleSupersession, `expected possibleSupersession on old hit: ${JSON.stringify(oldHit)}`);
  assert.equal(oldHit.possibleSupersession.by, newDec.data.path);
  assert.ok(
    sr.data.hits.indexOf(newHit) < sr.data.hits.indexOf(oldHit),
    "current decision must rank above possibly superseded decision",
  );

  const shown = parseOk(mental(home, repo.root, ["show", oldDec.data.path, "--json"]), "show old");
  assert.equal(shown.data.possibleSupersession?.by, newDec.data.path);

  const doc = JSON.parse(mental(home, repo.root, ["doctor", "--json"]).stdout);
  const check = doc.data.checks.find((c) => c.id === "unlinked-supersede");
  assert.ok(check && !check.ok, `expected doctor unlinked-supersede warn: ${JSON.stringify(doc.data.checks)}`);
});

test("A3: --depends-on tracks file/setting/commit evidence and flags missing files and live setting drift", () => {
  const home = tempHome("mental-a3-evidence-");
  const repo = initRepo(home);
  mkdirSync(join(repo.root, "src", "config"), { recursive: true });
  mkdirSync(join(repo.root, "src", "legacy"), { recursive: true });
  writeFileSync(join(repo.root, "src", "config", "limits.js"), "export const MAX_RETRIES = 3;\n");
  writeFileSync(join(repo.root, "src", "legacy", "soap.js"), "export const SOAP_TIMEOUT = 45000;\n");
  git(repo.root, ["add", "."], home);
  git(repo.root, ["commit", "-m", "add config and legacy soap"], home);

  const settingDec = parseOk(
    mental(home, repo.root, [
      "decide",
      "--title",
      "Keep worker MAX_RETRIES at 3",
      "--status",
      "decided",
      "--tag",
      "worker",
      "--depends-on",
      "file:src/config/limits.js",
      "--body",
      "src/config/limits.js sets MAX_RETRIES = 3 so failing jobs move to DLQ promptly.",
      "--json",
    ]),
    "setting decision",
  );
  const missingDec = parseOk(
    mental(home, repo.root, [
      "decide",
      "--title",
      "Keep SOAP timeout at 45s",
      "--status",
      "decided",
      "--tag",
      "legacy",
      "--depends-on",
      "file:src/legacy/soap.js",
      "--body",
      "src/legacy/soap.js waits 45000 ms for slow partner responses.",
      "--json",
    ]),
    "missing decision",
  );

  // Clean before drift: zero evidenceWarnings
  const cleanShow = parseOk(mental(home, repo.root, ["show", settingDec.data.path, "--json"]), "clean show");
  assert.equal(cleanShow.data.evidenceWarnings, undefined);

  // Now mutate the live codebase: change MAX_RETRIES to 6 and delete soap.js
  writeFileSync(join(repo.root, "src", "config", "limits.js"), "export const MAX_RETRIES = 6;\n");
  rmSync(join(repo.root, "src", "legacy", "soap.js"));
  git(repo.root, ["add", "-A"], home);
  git(repo.root, ["commit", "-m", "raise MAX_RETRIES to 6 and delete legacy soap"], home);

  const driftedShow = parseOk(mental(home, repo.root, ["show", settingDec.data.path, "--json"]), "drifted show");
  assert.ok(Array.isArray(driftedShow.data.evidenceWarnings) && driftedShow.data.evidenceWarnings.length >= 1, JSON.stringify(driftedShow.data));
  assert.ok(
    driftedShow.data.evidenceWarnings.some((w) => w.kind === "setting-changed" && w.symbol === "MAX_RETRIES"),
    `expected setting-changed warning: ${JSON.stringify(driftedShow.data.evidenceWarnings)}`,
  );

  const srMissing = parseOk(mental(home, repo.root, ["search", "SOAP timeout", "--json"]), "search missing");
  const hitMissing = srMissing.data.hits.find((h) => h.path === missingDec.data.path);
  assert.ok(
    hitMissing?.evidenceWarnings?.some((w) => w.kind === "file-missing"),
    `expected file-missing warning on search hit: ${JSON.stringify(hitMissing)}`,
  );

  // Invalid --depends-on is rejected at boundary
  const bad = mental(home, repo.root, [
    "decide",
    "--title",
    "Bad dep",
    "--body",
    "test",
    "--tag",
    "test",
    "--depends-on",
    "file:../../etc/passwd",
    "--json",
  ]);
  assert.notEqual(bad.status, 0);
  assert.equal(JSON.parse(bad.stdout).error.code, "usage");
});

test("A4: ageDays and lastChecked state are served on search, show, and list", () => {
  const home = tempHome("mental-a4-age-checked-");
  const repo = initRepo(home);

  const dec = parseOk(
    mental(home, repo.root, [
      "decide",
      "--title",
      "Use PostgreSQL for billing ledger",
      "--status",
      "decided",
      "--tag",
      "db",
      "--body",
      "ACID transactions across journal entries.",
      "--json",
    ]),
    "decide",
  );

  const beforeShow = parseOk(mental(home, repo.root, ["show", dec.data.path, "--json"]), "show before confirm");
  assert.equal(typeof beforeShow.data.ageDays, "number");
  assert.equal(beforeShow.data.lastChecked, "never");

  const beforeSearch = parseOk(mental(home, repo.root, ["search", "PostgreSQL billing", "--json"]), "search before confirm");
  assert.equal(typeof beforeSearch.data.hits[0].ageDays, "number");
  assert.equal(beforeSearch.data.hits[0].lastChecked, "never");

  const beforeList = parseOk(mental(home, repo.root, ["list", "--type", "Decision", "--json"]), "list before confirm");
  assert.equal(typeof beforeList.data.items[0].ageDays, "number");
  assert.equal(beforeList.data.items[0].lastChecked, "never");

  // After confirmation, lastChecked carries the verified date
  parseOk(mental(home, repo.root, ["confirm", dec.data.path, "--by", "Ali", "--json"]), "confirm");
  const afterShow = parseOk(mental(home, repo.root, ["show", dec.data.path, "--json"]), "show after confirm");
  assert.match(String(afterShow.data.lastChecked), /^\d{4}-\d{2}-\d{2}$/);
});

test("A5: opt-in remote PR/issue check sends only owner/repo and number, never record text, and stays off by default", async () => {
  const { checkRemoteDependencies, parseDependsOn } = await import("../bin/lib/evidence.mjs");
  assert.deepEqual(parseDependsOn("https://github.com/acme/widget/pull/42", null), { ok: true, dep: "pr:acme/widget#42" });
  assert.deepEqual(parseDependsOn("issue:acme/widget#17", null), { ok: true, dep: "issue:acme/widget#17" });
  assert.equal(parseDependsOn("commit:not-a-sha", null).ok, false);

  /** @type {string[]} */
  const urls = [];
  const fakeFetch = async (url) => {
    urls.push(String(url));
    if (String(url).includes("/pulls/42")) {
      return { ok: true, json: async () => ({ state: "closed", merged: true }) };
    }
    return { ok: true, json: async () => ({ state: "closed" }) };
  };
  const warnings = await checkRemoteDependencies(["pr:acme/widget#42", "issue:acme/widget#17"], { fetchFn: fakeFetch });
  assert.deepEqual(urls, [
    "https://api.github.com/repos/acme/widget/pulls/42",
    "https://api.github.com/repos/acme/widget/issues/17",
  ]);
  assert.ok(warnings.some((w) => w.kind === "pr-merged" && w.remote === true));
  assert.ok(warnings.some((w) => w.kind === "issue-closed" && w.remote === true));

  // doctor without --check-remote stays local and lists evidence-check as inactive in network status
  const home = tempHome("mental-a5-remote-");
  const repo = initRepo(home);
  const doc = JSON.parse(mental(home, repo.root, ["doctor", "--json"]).stdout);
  const netRow = doc.data.network.find((r) => r.id === "evidence-check");
  assert.ok(netRow && netRow.network === true && netRow.active === false);
});

test("A6: evidence checks ignore commented settings, resolve subfolder --depends-on, enforce PR # boundaries, and isolate --project", async () => {
  const { parseDependsOn, checkRemoteDependencies } = await import("../bin/lib/evidence.mjs");
  const home = tempHome("mental-a6-review-");
  const repoA = initRepo(home, { name: "repo-a" });
  const repoB = initRepo(home, { name: "repo-b" });

  // Subfolder --depends-on file:x.js resolves to file:sub/x.js
  mkdirSync(join(repoA.root, "sub"), { recursive: true });
  writeFileSync(join(repoA.root, "sub", "limits.js"), "// TODO: MAX_RETRIES = 6\nexport const MAX_RETRIES = 3;\n");
  git(repoA.root, ["add", "."], home);
  git(repoA.root, ["commit", "-m", "Merge pull request #123 from acme/feat"], home);

  const subDec = parseOk(
    mental(home, join(repoA.root, "sub"), [
      "decide",
      "--title",
      "Keep MAX_RETRIES at 3",
      "--status",
      "decided",
      "--tag",
      "limits",
      "--depends-on",
      "file:limits.js",
      "--depends-on",
      "pr:12",
      "--body",
      "sub/limits.js defines MAX_RETRIES = 3.",
      "--json",
    ]),
    "sub decide",
  );
  const shown = parseOk(mental(home, repoA.root, ["show", subDec.data.path, "--json"]), "show sub");
  assert.deepEqual(shown.data.frontmatter.depends_on, ["file:sub/limits.js", "pr:12"]);
  // Commented `// TODO: MAX_RETRIES = 6` must NOT trigger setting-changed, and PR #123 must NOT match pr:12!
  assert.equal(shown.data.evidenceWarnings, undefined, `unexpected warnings: ${JSON.stringify(shown.data.evidenceWarnings)}`);

  // On POSIX, Windows drive-letter paths are rejected
  if (process.platform !== "win32") {
    assert.equal(parseDependsOn("file:C:\\Users\\bob\\secret.txt", repoA.root).ok, false);
  }

  // Cross-project search (--project repo-b from repo-a) must NOT check repo-b's files against repo-a's disk
  mkdirSync(join(repoB.root, "src"), { recursive: true });
  writeFileSync(join(repoB.root, "src", "only-in-b.js"), "export const B = 1;\n");
  git(repoB.root, ["add", "."], home);
  git(repoB.root, ["commit", "-m", "add b file"], home);
  const bDec = parseOk(
    mental(home, repoB.root, [
      "decide",
      "--title",
      "Repo B config contract",
      "--status",
      "decided",
      "--tag",
      "repo-b",
      "--depends-on",
      "file:src/only-in-b.js",
      "--body",
      "src/only-in-b.js holds B.",
      "--json",
    ]),
    "repo B decide",
  );
  const crossSearch = parseOk(mental(home, repoA.root, ["search", "Repo B config", "--project", bDec.data.id, "--json"]), "cross search");
  const crossHit = crossSearch.data.hits.find((h) => h.path === bDec.data.path);
  assert.ok(crossHit);
  assert.equal(crossHit.evidenceWarnings, undefined, "cross-project search must not check another project's files against cwd repo");

  // Non-github.com hosts like mygithub.com must not be sent to api.github.com
  const nonGh = initRepo(home, { name: "non-gh", origin: "https://mygithub.com/acme/private.git" });
  let called = 0;
  await checkRemoteDependencies(["pr:5"], {
    gitRoot: nonGh.root,
    fetchFn: async () => {
      called += 1;
      return { ok: true, json: async () => ({ state: "closed" }) };
    },
  });
  assert.equal(called, 0, "mygithub.com remote must never query api.github.com");
});
