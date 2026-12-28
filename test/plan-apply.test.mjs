import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mental, initRepo, tempHome } from "./helpers.mjs";
import { parseFrontmatter } from "../bin/lib/okf.mjs";

const run = (home, root, args) => {
  const r = mental(home, root, [...args, "--json"]);
  return { status: r.status, ...JSON.parse(r.stdout) };
};
const ok = (home, root, args) => {
  const r = run(home, root, args);
  assert.equal(r.status, 0, JSON.stringify(r.error));
  return r.data;
};
const read = (d, path = d.path) => readFileSync(join(d.root, path), "utf8");
const note = (home, root, title, body, tag = "cache") => ok(home, root, ["note", "--title", title, "--body", body, "--tag", tag]);
const untag = (d) => writeFileSync(join(d.root, d.path), read(d).replace(/^tags:.*\n/m, ""));
/** Plays the agent: edits the printed plan and applies it. */
const judge = (home, root, data, edit, ...flags) => {
  const file = join(home, "plan.json");
  for (const i of data.plan.items) edit(i);
  writeFileSync(file, JSON.stringify({ ok: true, data }));
  return ok(home, root, ["apply", file, ...flags]);
};

test("without a key the agent tags the files that have no topic", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  note(home, root, "Cache warm start", "Load it first.");
  note(home, root, "Cache sizing", "Two gigabytes.");
  const a = note(home, root, "Cache eviction order", "Oldest first.");
  const b = note(home, root, "Payment retries", "Three times.");
  const c = note(home, root, "Odd one", "No topic.");
  for (const d of [a, b, c]) untag(d);

  const { plan } = ok(home, root, ["retag"]);
  const guess = Object.fromEntries(plan.items.map((i) => [i.path, i.tag]));
  assert.deepEqual(guess, { [a.path]: "cache", [b.path]: "", [c.path]: "" });
  assert.ok(plan.choices.tag.includes("cache"));
  assert.match(plan.files[b.path].excerpt, /Three times/);
  assert.ok(plan.items.every((i) => i.approved === false));
  assert.equal(judge(home, root, { plan }, () => {}).applied.length, 0, "nothing is written without an approval");
  assert.doesNotMatch(read(a), /^tags:/m);

  const r = judge(home, root, { plan }, (i) => {
    if (i.path === a.path) i.approved = true;
    if (i.path === b.path) Object.assign(i, { approved: true, tag: "payments" });
    if (i.path === c.path) i.rejected = true;
  });
  assert.deepEqual([r.applied.length, r.skipped.length, r.rejected, r.undecided], [2, 0, 1, 0]);
  assert.match(read(a), /^tags: \[cache\]$/m);
  assert.match(read(b), /^tags: \[payments\]$/m);
  assert.deepEqual(ok(home, root, ["retag"]).plan.items, [], "a rejected item does not come back");
});

test("without a key the agent links related records, each pair once", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const a = note(home, root, "Checkout retries use an idempotency key", "Retry with the same key.", "checkout");
  const b = note(home, root, "Checkout idempotency key lives in Redis", "Keys expire after a day.", "checkout");
  const { plan } = ok(home, root, ["relink"]);
  assert.equal(plan.items.length, 1);
  assert.match(plan.items[0].why, /checkout/);
  assert.equal(ok(home, root, ["relink", "--plan", a.path]).plan.items[0].to, b.path);

  const r = judge(home, root, { plan }, (i) => Object.assign(i, { approved: true, relation: "depends_on" }));
  assert.equal(r.applied.length, 1);
  const { path, to } = plan.items[0];
  assert.match(read(a, path), /- depends_on: \[/);
  assert.equal(ok(home, root, ["show", to]).backlinks[0].path, path);
  assert.deepEqual(ok(home, root, ["relink"]).plan.items, []);
});

test("without a key the agent turns meeting notes into records", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  note(home, root, "One fact", "Text.");
  writeFileSync(join(root, "m.txt"), "Sam: Thanks everybody for joining today.\nSam: We go with Postgres for the ledger. Tom must rotate the sandbox key ghp_abcdefghijklmnopqrstuvwxyz0123456789 by Friday.\n");
  const { plan } = ok(home, root, ["extract", "m.txt"]);
  assert.equal(plan.items.length, 3);
  assert.doesNotMatch(JSON.stringify(plan), /ghp_abc/);
  const r = judge(
    home,
    root,
    { plan },
    (i) => {
      if (/Postgres/.test(i.body)) Object.assign(i, { approved: true, type: "decision", title: "Postgres for the ledger", tag: "db" });
      if (/rotate/.test(i.body)) Object.assign(i, { approved: true, type: "attention", kind: "thread", title: "Rotate the sandbox key", tag: "ops" });
    },
    "--via",
    "codex",
  );
  assert.equal(r.applied.length, 2);
  const decision = r.applied.find((a) => a.path.startsWith("decisions/"));
  assert.deepEqual(
    (({ status, via, tags }) => ({ status, via, tags }))(parseFrontmatter(read(r, decision.path)).data),
    { status: "open", via: "codex", tags: ["db"] },
  );
  assert.equal(ok(home, root, ["extract", "m.txt"]).plan.items.length, 1, "used sentences are not offered again");
});

test("apply refuses what it cannot trust and still writes the rest", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const [a, b, c] = ["One fact", "Two fact", "Three fact"].map((t) => note(home, root, t, "Text."));
  for (const d of [a, b, c]) untag(d);
  const { plan } = ok(home, root, ["retag"]);
  writeFileSync(join(a.root, a.path), read(a).replace("Text.", "Other text."));
  for (const i of plan.items) Object.assign(i, { approved: true, tag: "facts" });
  plan.items.find((i) => i.path === c.path).tag = "Not a slug!";
  plan.items.push(
    { op: "tag", path: "../../bindings.json", tag: "facts", approved: true },
    { op: "record", type: "attention", title: "No kind", body: "x", tag: "facts", approved: true },
    { op: "erase", approved: true },
  );
  const r = judge(home, root, { plan }, () => {});
  assert.deepEqual(r.applied.map((x) => x.path), [b.path]);
  const why = r.skipped.map((s) => s.reason);
  assert.match(why.find((w) => w.startsWith(a.path)), /changed since the plan was made/);
  assert.ok(why.some((w) => /not one of the files/.test(w)));
  assert.ok(why.some((w) => /slug/.test(w)));
  assert.ok(why.some((w) => /`kind`/.test(w)));
  assert.ok(why.some((w) => /unknown op: erase/.test(w)));
});

test("apply checks the plan before it writes anything", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const d = note(home, root, "One fact", "Text.");
  untag(d);
  const { plan } = ok(home, root, ["retag"]);
  plan.items[0].approved = true;
  plan.items[0].tag = "facts";
  const file = join(home, "p.json");
  const tryPlan = (text) => {
    writeFileSync(file, text);
    return run(home, root, ["apply", file]).error;
  };
  assert.match(tryPlan("{").message, /not valid JSON/);
  assert.match(tryPlan("{}").message, /no plan/);
  assert.match(tryPlan(JSON.stringify({ ...plan, version: 9 })).message, /version 9/);
  assert.match(tryPlan(JSON.stringify({ ...plan, bundle: "elsewhere" })).message, /another project/);
  assert.match(tryPlan(JSON.stringify({ ...plan, items: [null] })).message, /object/);
  assert.doesNotMatch(read(d), /^tags:/m);
  assert.equal(run(home, root, ["apply"]).error.code, "usage");
});

test("a plan is only a list: making one writes nothing", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const d = note(home, root, "One fact", "Text.");
  untag(d);
  const before = read(d);
  for (const cmd of [["retag"], ["relink"]]) ok(home, root, cmd);
  assert.equal(read(d), before);
  assert.deepEqual(readdirSync(join(d.root, "notes")), [d.path.replace("notes/", "")]);
  assert.match(mental(home, root, ["retag"]).stdout, /1 to judge.*mental apply plan\.json/s);
});

test("an item marked approved and rejected is left alone", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const d = note(home, root, "One fact", "Text.");
  untag(d);
  const r = judge(home, root, ok(home, root, ["retag"]), (i) => Object.assign(i, { approved: true, rejected: true, tag: "facts" }));
  assert.equal(r.applied.length, 0);
  assert.match(r.skipped[0].reason, /approved and rejected/);
  assert.equal(ok(home, root, ["retag"]).plan.items.length, 1, "it is offered again");
});

test("apply reads a plan that Windows PowerShell saved", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const file = join(home, "p.json");
  const save = { "UTF-8 with a mark": (s) => `\uFEFF${s}`, "UTF-16": (s) => Buffer.from(`\uFEFF${s}`, "utf16le") };
  for (const [name, encode] of Object.entries(save)) {
    const d = note(home, root, `Fäct in ${name}`, "Text.");
    untag(d);
    const data = ok(home, root, ["retag"]);
    for (const i of data.plan.items) Object.assign(i, { approved: true, tag: "facts" });
    writeFileSync(file, encode(JSON.stringify({ ok: true, data })));
    assert.deepEqual(ok(home, root, ["apply", file]).applied.map((a) => a.path), [d.path], name);
  }
});

test("apply waits for another one, then says so in plain words and writes nothing", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const d = note(home, root, "One fact", "Text.");
  untag(d);
  const data = ok(home, root, ["retag"]);
  for (const i of data.plan.items) Object.assign(i, { approved: true, tag: "facts" });
  const file = join(home, "p.json");
  writeFileSync(file, JSON.stringify({ ok: true, data }));
  writeFileSync(join(d.root, ".apply.lock"), "1");
  const r = mental(home, root, ["apply", file]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Try again/);
  assert.doesNotMatch(r.stderr, /at applyPlan/);
  assert.doesNotMatch(read(d), /^tags:/m);
});
