import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mental, initRepo, tempHome } from "./helpers.mjs";
import { lastingScore } from "../bin/lib/distill.mjs";

const run = (home, root, args) => {
  const r = mental(home, root, [...args, "--json"]);
  return { status: r.status, ...JSON.parse(r.stdout) };
};
const ok = (home, root, args) => {
  const r = run(home, root, args);
  assert.equal(r.status, 0, JSON.stringify(r.error));
  return r.data;
};
const FACT = "The payment sandbox silently drops idle sockets because its proxy never sends keepalives.";
const CLOSED = "Playwright does not return elements in DOM order when `nth()` runs on a union locator.";

function project() {
  const home = tempHome();
  const { root } = initRepo(home);
  ok(home, root, ["journal", "--title", "Checkout timeouts", "--body", `Fixed the flaky checkout test and merged #41. ${FACT} Released it today.`, "--resume", "Never forget to rotate the sandbox key because it expires."]);
  ok(home, root, ["attention", "--title", "Flaky order test", "--kind", "concern", "--body", CLOSED, "--tag", "e2e"]);
  return { home, root };
}
const bodies = (d) => d.plan.items.map((i) => i.body);

test("distill offers the lasting facts of finished work and leaves the report out", () => {
  const { home, root } = project();
  assert.deepEqual(bodies(ok(home, root, ["distill"])), [FACT], "an open item is not finished work, and a resume line is a plan");
  ok(home, root, ["attention", "--title", "Flaky order test", "--status", "resolved"]);
  const d = ok(home, root, ["distill"]);
  assert.deepEqual(bodies(d).sort(), [FACT, CLOSED].sort());
  assert.match(d.plan.items.find((i) => i.body === FACT).context, /Fixed the flaky checkout test/);
  assert.equal(ok(home, root, ["distill", "--limit", "1"]).plan.items.length, 1);
  assert.equal(ok(home, root, ["distill", "--since", "2099-01-01"]).plan.items.length, 0);
  assert.equal(run(home, root, ["distill", "--limit", "0"]).error.code, "usage");
});

test("an approved fact becomes a note that links to its source and is not offered again", () => {
  const { home, root } = project();
  const data = ok(home, root, ["distill"]);
  Object.assign(data.plan.items[0], { approved: true, title: "The payment sandbox drops idle sockets", tag: "payments" });
  const file = join(home, "plan.json");
  writeFileSync(file, JSON.stringify(data));
  // More work on the same day must not block a fact from that day.
  ok(home, root, ["journal", "--title", "More work", "--body", "Added a log line.", "--resume", "none"]);
  const r = ok(home, root, ["apply", file]);
  assert.deepEqual(r.skipped, []);
  const text = readFileSync(join(r.root, r.applied[0].path), "utf8");
  assert.match(text, /^type: Note$/m);
  assert.match(text, /- learned from: \[.*\]\(\.\.\/journal\/\d{4}-\d{2}-\d{2}\.md\)/);
  assert.deepEqual(bodies(ok(home, root, ["distill"])), []);
});

test("a rejected fact stays away, and a fact that a note already holds is not offered", () => {
  const { home, root } = project();
  const data = ok(home, root, ["distill"]);
  data.plan.items[0].rejected = true;
  const file = join(home, "plan.json");
  writeFileSync(file, JSON.stringify(data));
  ok(home, root, ["apply", file]);
  assert.deepEqual(bodies(ok(home, root, ["distill"])), []);

  const other = project();
  ok(other.home, other.root, ["note", "--title", "Payment sandbox drops idle sockets", "--body", "The proxy of the sandbox never sends keepalives, so idle sockets are dropped silently.", "--tag", "payments"]);
  assert.deepEqual(bodies(ok(other.home, other.root, ["distill"])), []);
});

test("the score tells a rule from a report", () => {
  for (const fact of [FACT, CLOSED, "`PRAGMA user_version` is denied, so the schema version lives in the meta table because of that.", "Tokens must not reach the log, even when the request fails."])
    assert.ok(lastingScore(fact) >= 3, fact);
  for (const report of ["Fixed the retry bug and never looked back at #12.", "Next step is to check why the API returns 500.", "The deploy was stopped because CI was red.", "We should be done by Friday."])
    assert.ok(lastingScore(report) < 3, report);
});
