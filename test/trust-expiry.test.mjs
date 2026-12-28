import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mental, initRepo, tempHome } from "./helpers.mjs";
import { claimHash, isPastDate, parseUntil } from "../bin/lib/trust.mjs";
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
const expire = (d, day = "2020-01-31") => {
  const abs = join(d.root, d.path);
  writeFileSync(abs, readFileSync(abs, "utf8").replace("status:", `until: ${day}\nstatus:`));
};

test("a person's confirmation shows on the record until its text changes", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const n = note(home, root, "Dev server port");
  const before = front(n).timestamp;
  assert.equal(ok(home, root, ["show", n.path]).trust, undefined);

  const c = ok(home, root, ["confirm", n.path, "--by", "Sam"]);
  assert.equal(c.trust, "confirmed");
  assert.equal(front(n).confirmed_by, "Sam");
  assert.equal(front(n).timestamp, before, "a confirmation is not an edit");
  assert.equal(ok(home, root, ["show", n.path]).trust, "confirmed");
  assert.equal(ok(home, root, ["search", "server port"]).hits[0].trust, "confirmed");
  assert.equal(ok(home, root, ["list", "--type", "Note"]).items[0].trust, "confirmed");

  const abs = join(n.root, n.path);
  writeFileSync(abs, readFileSync(abs, "utf8").replace("4100", "4200"));
  assert.equal(ok(home, root, ["show", n.path]).trust, "changed");
  assert.match(mental(home, root, ["search", "server port"]).stdout, /edited since a person confirmed it/);

  assert.equal(ok(home, root, ["confirm", n.path]).trust, "confirmed");
  assert.equal(front(n).confirmed_by, undefined, "a new confirmation does not keep the earlier name");
  ok(home, root, ["confirm", n.path, "--undo"]);
  assert.equal(ok(home, root, ["show", n.path]).trust, undefined);
  assert.deepEqual(Object.keys(front(n)).filter((k) => k.startsWith("confirmed")), []);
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
  assert.equal(front(n).until, undefined);
  assert.equal(front(d).until, "2099-01-01");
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
  assert.deepEqual(parseUntil("2026-06-15", now), { ok: true, until: "2026-06-15" });
  assert.deepEqual(parseUntil("none", now), { ok: true, until: null });
  for (const bad of ["2026-06-14", "2026-02-30", "soon", "2026-6-1", true]) assert.equal(parseUntil(bad, now).ok, false, String(bad));
  assert.equal(isPastDate("2026-06-15", now), false, "the day itself still counts");
  assert.equal(isPastDate("2026-06-14", now), true);
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(run(home, root, ["note", "--title", "X", "--body", "y", "--tag", "dev", "--until", "2020-01-01"]).error.message, "--until 2020-01-01 is already over; use `mental obsolete` for a record that no longer applies");
  assert.equal(front(note(home, root, "Freeze", "--until", "2099-01-31")).until, "2099-01-31");
});

test("the confirmation hash ignores the related list and layout, not words", () => {
  const base = claimHash("T", "# T\n\nOne fact.\n");
  assert.equal(claimHash("T", "# T\r\n\r\nOne fact.\r\n\r\n## Related\r\n\r\n- supersedes: [Old](./old.md)\r\n"), base);
  assert.notEqual(claimHash("T", "# T\n\nOne other fact.\n"), base);
  assert.notEqual(claimHash("T", "# T\n\nOne fact.\n\n## Related\n\n- [a](./a.md)\n\n## More\n\nNew claim.\n"), base);
});
