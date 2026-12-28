import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mental, initRepo, tempHome } from "./helpers.mjs";
import { claimHash, endOf, parseUntil } from "../bin/lib/trust.mjs";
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
const front = (d) => parseFrontmatter(readFileSync(join(d.root, d.path), "utf8")).data;
const note = (home, root, title, ...extra) => ok(home, root, ["note", "--title", title, "--body", "The port is 4100.", "--tag", "dev", ...extra]);
/** Mental refuses a day that is over, so a date that has passed is put in the file. */
const expire = (d, staleAfter = "2020-02-01T00:00:00+01:00") => {
  const abs = join(d.root, d.path);
  writeFileSync(abs, readFileSync(abs, "utf8").replace("status:", `stale_after: "${staleAfter}"\nstatus:`));
};

test("a person's confirmation shows on the record until its text changes", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const n = note(home, root, "Dev server port");
  const before = front(n).timestamp;
  assert.equal(ok(home, root, ["show", n.path]).trust, undefined);

  const c = ok(home, root, ["confirm", n.path, "--by", "Sam"]);
  assert.equal(c.trust, "confirmed");
  assert.match(readFileSync(join(n.root, n.path), "utf8"), /^verified: \{ by: "human:Sam", at: "\d{4}-[^"]+Z" \}$/m);
  assert.equal(front(n).timestamp, before, "a confirmation is not an edit");
  assert.equal(ok(home, root, ["show", n.path]).trust, "confirmed");
  assert.equal(ok(home, root, ["search", "server port"]).hits[0].trust, "confirmed");
  assert.equal(ok(home, root, ["list", "--type", "Note"]).items[0].trust, "confirmed");

  const abs = join(n.root, n.path);
  writeFileSync(abs, readFileSync(abs, "utf8").replace("4100", "4200"));
  assert.equal(ok(home, root, ["show", n.path]).trust, "changed");
  assert.match(mental(home, root, ["search", "server port"]).stdout, /edited since a person confirmed it/);

  assert.equal(ok(home, root, ["confirm", n.path]).trust, "confirmed");
  assert.match(String(front(n).verified), /human:unnamed/, "a new confirmation does not keep the earlier name");
  ok(home, root, ["confirm", n.path, "--undo"]);
  assert.equal(ok(home, root, ["show", n.path]).trust, undefined);
  assert.deepEqual(Object.keys(front(n)).filter((k) => k.startsWith("verified")), []);
});

test("a link or a tag does not cancel a confirmation, new reasoning does", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const old = ok(home, root, ["decide", "--title", "Use SQLite", "--body", "One file.", "--status", "decided", "--tag", "db"]);
  const next = ok(home, root, ["decide", "--title", "Use Postgres", "--body", "Two writers.", "--status", "decided", "--tag", "db"]);
  ok(home, root, ["confirm", next.path]);
  ok(home, root, ["supersede", old.path, "--by", next.path]);
  ok(home, root, ["decide", "--title", "Use Postgres", "--tag", "db,infra"]);
  assert.equal(ok(home, root, ["show", next.path]).trust, "confirmed");
  ok(home, root, ["decide", "--title", "Use Postgres", "--body", "Three writers."]);
  assert.equal(ok(home, root, ["show", next.path]).trust, "changed");
});

test("confirm refuses journals, attention and records that are no longer current", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const a = ok(home, root, ["attention", "--title", "Check it", "--kind", "verify", "--tag", "dev"]);
  assert.equal(run(home, root, ["confirm", a.path]).error.code, "usage");
  const n = note(home, root, "Old fact");
  ok(home, root, ["obsolete", n.path]);
  const r = run(home, root, ["confirm", n.path]);
  assert.equal(r.error.code, "usage");
  assert.match(r.error.message, /obsolete/);
  assert.equal(run(home, root, ["confirm", "notes/none.md"]).error.code, "not-found");
});

test("a record past its date is labelled everywhere it is offered as current", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const n = note(home, root, "Dev server port");
  const d = ok(home, root, ["decide", "--title", "Freeze the API", "--body", "Until launch.", "--status", "decided", "--tag", "api"]);
  assert.equal(ok(home, root, ["heartbeat"]).expired, undefined);
  expire(n);
  expire(d);

  assert.equal(ok(home, root, ["show", n.path]).expired, true);
  assert.equal(ok(home, root, ["search", "server port"]).hits[0].expired, true);
  assert.equal(ok(home, root, ["list", "--type", "Decision"]).items[0].until, "2020-01-31");
  const hb = ok(home, root, ["heartbeat"]);
  assert.equal(hb.expired.count, 2);
  assert.equal(hb.guardrails[0].expired, true);
  assert.match(mental(home, root, ["brief"]).stdout, /Freeze the API \(past its date\)/);
  const check = run(home, root, ["doctor"]).data.checks.find((c) => c.id === "expired");
  assert.equal(check.level, "warn");
  assert.match(check.message, /Dev server port/);

  ok(home, root, ["confirm", n.path, "--until", "none"]);
  ok(home, root, ["decide", "--title", "Freeze the API", "--until", "2099-01-01"]);
  assert.equal(ok(home, root, ["heartbeat"]).expired, undefined);
  assert.equal(front(n).stale_after, undefined);
  assert.match(String(front(d).stale_after), /^2099-01-02T00:00:00[+-]\d{2}:\d{2}$/, "OKF wants the first moment it no longer holds");
});

test("a closed record past its date is not reported", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const n = note(home, root, "Old fact");
  expire(n);
  ok(home, root, ["obsolete", n.path]);
  assert.equal(ok(home, root, ["heartbeat"]).expired, undefined);
});

test("--until takes a real day from today on, or none", () => {
  const now = new Date(2026, 5, 15, 12);
  const today = parseUntil("2026-06-15", now);
  assert.deepEqual(endOf(today.staleAfter, now), { until: "2026-06-15", expired: false }, "the day itself still counts");
  assert.equal(endOf(today.staleAfter, new Date(2026, 5, 15, 23, 59, 59)).expired, false);
  assert.equal(endOf(today.staleAfter, new Date(2026, 5, 16)).expired, true);
  assert.deepEqual(parseUntil("none", now), { ok: true, staleAfter: null });
  for (const bad of ["2026-06-14", "2026-02-30", "soon", "2026-6-1", true]) assert.equal(parseUntil(bad, now).ok, false, String(bad));
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(run(home, root, ["note", "--title", "X", "--body", "y", "--tag", "dev", "--until", "2020-01-01"]).error.message, "--until 2020-01-01 is already over; use `mental obsolete` for a record that no longer applies");
  assert.equal(ok(home, root, ["show", note(home, root, "Freeze", "--until", "2099-01-31").path]).until, "2099-01-31");
});

test("the confirmation hash ignores the related list and layout, not words", () => {
  const base = claimHash("T", "# T\n\nOne fact.\n");
  assert.equal(claimHash("T", "# T\r\n\r\nOne fact.\r\n\r\n## Related\r\n\r\n- supersedes: [Old](./old.md)\r\n"), base);
  assert.notEqual(claimHash("T", "# T\n\nOne other fact.\n"), base);
  assert.notEqual(claimHash("T", "# T\n\nOne fact.\n\n## Related\n\n- [a](./a.md)\n\n## More\n\nNew claim.\n"), base);
});

test("stale_after is read as OKF writes it, in every form and time zone", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  assert.deepEqual(endOf("2026-06-16", now), { until: "2026-06-15", expired: false }, "a day is its start in UTC");
  assert.deepEqual(endOf("2026-06-15T00:00:00-05:00", now), { until: "2026-06-14", expired: true });
  assert.deepEqual(endOf("2026-06-15T18:30:00z", now), { until: "2026-06-15", expired: false });
  assert.deepEqual(endOf("soon", now), { until: "soon", expired: true }, "a value that is no date never counts as fresh");
  assert.equal(endOf("", now), null);
  assert.equal(endOf(undefined, now), null);
});

test("a change through Mental tells other tools that the confirmation is of an earlier text", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const d = ok(home, root, ["decide", "--title", "Use Postgres", "--body", "Two writers.", "--status", "decided", "--tag", "db"]);
  const text = () => readFileSync(join(d.root, d.path), "utf8");
  const at = (key) => text().match(new RegExp(`^${key}: \\{ by: "[^"]+", at: "([^"]+)" \\}$`, "m"))?.[1];
  ok(home, root, ["confirm", d.path, "--by", "Sam Lee"]);
  assert.match(text(), /by: "human:Sam-Lee"/, "an OKF actor has no spaces");
  ok(home, root, ["decide", "--title", "Use Postgres", "--tag", "db,infra"]);
  assert.equal(at("generated"), undefined, "a tag is not a change of the text");
  ok(home, root, ["decide", "--title", "Use Postgres", "--body", "Three writers."]);
  assert.ok(at("generated") > at("verified"));
  ok(home, root, ["confirm", d.path]);
  assert.ok(at("verified") >= at("generated"));
});

test("a verified list from another tool is replaced as a whole", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const n = note(home, root, "Dev server port");
  const abs = join(n.root, n.path);
  writeFileSync(abs, readFileSync(abs, "utf8").replace("status:", 'verified:\n  - { by: "process:nightly", at: "2026-01-01T00:00:00Z" }\nstatus:'));
  ok(home, root, ["confirm", n.path, "--by", "Sam"]);
  const after = readFileSync(abs, "utf8");
  assert.doesNotMatch(after, /nightly/);
  assert.match(after, /^status: active$/m);
});

test("a date too far to write is refused, and an empty stale_after is no date", () => {
  const far = parseUntil("9999-12-31");
  assert.equal(far.ok, false);
  assert.match(far.message, /none/);
  assert.equal(parseUntil("9999-12-30").ok, true);
  for (const empty of ["null", "~", "Null", ""]) assert.equal(endOf(empty), null, `"${empty}"`);
});

test("confirm takes names with an apostrophe and paths as a shell completes them", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const n = note(home, root, "Dev server port");
  assert.equal(ok(home, root, ["confirm", `./${n.path}`, "--by", "Siân O'Brien"]).trust, "confirmed");
  assert.match(String(front(n).verified), /human:Siân-O'Brien/);
  assert.equal(run(home, root, ["confirm", n.path, "--by", 'x" }']).status, 2);
});

test("a record that an editor saved in its own way can be confirmed and retired", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const n = note(home, root, "Dev server port");
  const abs = join(n.root, n.path);
  const plain = readFileSync(abs, "utf8");
  const forms = {
    "byte order mark": `\uFEFF${plain}`,
    "blank lines first": `\n\n${plain}`,
    "spaces after the fences": plain.replace(/^---$/gm, "---  "),
    "Windows line ends": plain.replace(/\n/g, "\r\n"),
    "a key written twice": plain.replace("status: active\n", 'status: active\nverified_hash: "0"\nverified_hash: "1"\n'),
  };
  for (const [name, text] of Object.entries(forms)) {
    writeFileSync(abs, text);
    assert.equal(ok(home, root, ["confirm", n.path]).trust, "confirmed", name);
    ok(home, root, ["obsolete", n.path]);
    assert.equal(front(n).status, "obsolete", name);
    ok(home, root, ["obsolete", n.path, "--restore"]);
    ok(home, root, ["confirm", n.path, "--undo"]);
    if (!name.startsWith("a key")) assert.equal(readFileSync(abs, "utf8"), text, `${name}: the rest of the file stays`);
  }
});
