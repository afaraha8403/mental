import { test } from "node:test";
import assert from "node:assert/strict";
import { mental, initRepo, tempHome, gitEnv } from "./helpers.mjs";
import { runTool } from "../bin/lib/mcp.mjs";

function setup() {
  const home = tempHome();
  const { root, cwd } = initRepo(home);
  const run = (...args) => mental(home, root, args, { MENTAL_NO_HINTS: "1" });
  const data = (...args) => {
    const r = run(...args, "--json");
    assert.equal(r.status, 0, r.stderr || r.stdout);
    return JSON.parse(r.stdout).data;
  };
  return { home, root, cwd, run, data };
}

test("search says when no record has every word and lists the ones with some of them", () => {
  const { data, run } = setup();
  const note = data("note", "--title", "The parcel carrier limits calls", "--body", "Twenty a minute.", "--tag", "shipping");
  data("decide", "--title", "Minute script for mails", "--body", "Runs each minute.", "--tag", "email");

  const exact = data("search", "carrier calls");
  assert.equal(exact.partial, undefined);
  assert.equal(exact.op, "and");

  const loose = data("search", "how many carrier calls per second are limited");
  assert.equal(loose.partial, true);
  assert.equal(loose.op, "or");
  assert.equal(loose.hits[0].path, note.path);
  assert.equal(loose.hits[0].score, undefined, "the internal score stays internal");
  assert.match(run("search", "how many carrier calls per second").stdout, /^no record has every word; 1 with some of them/m);

  assert.equal(data("search", "carrier zeppelin", "--any").partial, undefined, "--any already asked for this");
  const none = data("search", "zeppelin airship");
  assert.equal(none.hits.length, 0);
  assert.equal(none.partial, undefined);
  assert.equal(data("search", "the of and").hits.length, 0, "question words alone match nothing");
});

test("a second try keeps the filters, stays short and pages", () => {
  const { data } = setup();
  for (let i = 0; i < 14; i++) data("note", "--title", `Queue fact ${i} alpha${i}`, "--body", "x", "--tag", "queue");
  const only = data("decide", "--title", "Queue choice", "--body", "x", "--tag", "queue");
  const first = data("search", "queue zeppelin");
  assert.equal(first.returned, 10);
  assert.equal(first.total, 15);
  assert.equal(first.nextOffset, 10);
  const rest = data("search", "queue zeppelin", "--offset", "10");
  assert.equal(rest.returned, 5);
  assert.equal(new Set([...first.hits, ...rest.hits].map((h) => h.path)).size, 15);
  assert.equal(data("search", "queue zeppelin", "--all").returned, 15);
  assert.deepEqual(data("search", "queue zeppelin", "--type", "Decision").hits.map((h) => h.path), [only.path]);
  const across = data("search", "queue zeppelin", "--all-projects", "--type", "Decision");
  assert.equal(across.partial, true);
  assert.equal(across.hits[0].path, only.path);
});

test("a new record that repeats an existing title says so, and is still written", () => {
  const { data, run } = setup();
  const first = data("decide", "--title", "Require idempotency keys on checkout", "--body", "x", "--tag", "payments");
  assert.equal(first.similar, undefined);
  const second = data("decide", "--title", "Checkout requires an idempotency key", "--body", "x", "--tag", "payments");
  assert.deepEqual(second.similar.map((s) => s.path), [first.path]);
  assert.ok(second.path && second.path !== first.path, "the write is not blocked");
  assert.match(
    run("note", "--title", "Idempotency keys for checkout", "--body", "x", "--tag", "payments").stdout,
    /similar to existing[\s\S]*Require idempotency keys on checkout/,
  );
});

test("updates, other kinds and unrelated titles get no duplicate hint", () => {
  const { data } = setup();
  const d = data("decide", "--title", "Require idempotency keys on checkout", "--body", "x", "--tag", "payments");
  assert.equal(data("decide", "--title", "Require idempotency keys on checkout", "--status", "decided").similar, undefined, "same title");
  assert.equal(data("decide", "--path", d.path, "--title", "Require idempotency keys at checkout").similar, undefined, "known file");
  assert.equal(data("attention", "--title", "Check idempotency keys on checkout", "--kind", "verify", "--tag", "payments").similar, undefined, "a follow-up");
  assert.equal(data("journal", "--title", "Idempotency keys on checkout", "--resume", "next").similar, undefined, "history");
  assert.equal(data("decide", "--title", "Checkout page shows the total", "--body", "x", "--tag", "ui").similar, undefined, "one shared word");
  data("obsolete", d.path);
  assert.equal(data("decide", "--title", "Idempotency keys on every checkout", "--body", "x", "--tag", "payments").similar, undefined, "retired record");
});

test("MCP writes carry the same hint", () => {
  const { home, root } = setup();
  const ctx = { cwd: root, home, env: gitEnv(home), dir: null };
  const call = (title) => runTool("attention", { title, kind: "thread", tag: "ops" }, ctx);
  call("Ask Marta about gift card expiry");
  const second = call("Ask Marta whether gift cards expire");
  assert.equal(second.body.data.similar?.length, 1, JSON.stringify(second.body));
});
