/**
 * Whole user flows through the real CLI process: where records live, how they move, and how they come back.
 * Every flow ends by reading the records back with the CLI, because that is what a user would lose.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { CLI, git, gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";

const RESUME = "Continue in src/pay.ts — open loops: none";

function ok(r) {
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const json = JSON.parse(r.stdout);
  assert.equal(json.ok, true, r.stdout);
  return json.data;
}

function err(r) {
  assert.notEqual(r.status, 0, r.stdout);
  return JSON.parse(r.stdout).error;
}

function repoWithIgnore(home, opts) {
  const repo = initRepo(home, opts);
  mental(home, repo.root, ["doctor", "--fix-ignore", "--json"]);
  return repo;
}

const run = (home, root) => (...args) => mental(home, root, [...args, "--json"]);
const slice = (home, id) => join(home, ".mental", "projects", id);
/** Titles of the records, without the journal days. */
const titles = (m) => ok(m("list", "--all")).items.filter((x) => x.type !== "Journal").map((x) => x.title);

/** A note file with a chosen time, so a test controls which copy is newer. */
function putNote(root, name, body, timestamp) {
  const file = join(root, "notes", `${name}.md`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, stringifyFrontmatter({ type: "Note", title: name, tags: ["demo"], timestamp, status: "active" }, `# ${name}\n\n${body}\n`));
  return file;
}

test("moving to a local store after a plain `mental local` keeps every record before the home copy goes", () => {
  const home = tempHome();
  const { root } = repoWithIgnore(home);
  const m = run(home, root);
  ok(m("decide", "--title", "Use SQLite", "--status", "decided", "--tag", "demo", "--body", "Because."));
  const { id } = ok(m("where"));
  ok(m("journal", "--title", "Before", "--resume", RESUME));
  ok(m("local"));
  ok(m("note", "--title", "Written in the local store", "--tag", "demo"));

  const moved = ok(m("local", "--move", "--delete-home"));

  assert.equal(moved.purged, slice(home, id));
  assert.equal(existsSync(slice(home, id)), false);
  const seen = titles(m);
  assert.ok(seen.includes("Use SQLite"), seen.join());
  assert.ok(seen.includes("Written in the local store"), seen.join());
  assert.match(readFileSync(join(root, ".mental", "journal", readdirSync(join(root, ".mental", "journal"))[0]), "utf8"), /Before/);
});

test("the home copy stays when a record there differs from the local one, and neither version is overwritten", () => {
  const home = tempHome();
  const { root } = repoWithIgnore(home);
  const m = run(home, root);
  ok(m("note", "--title", "seed", "--tag", "demo"));
  const { id } = ok(m("where"));
  ok(m("local"));
  const homeFile = putNote(slice(home, id), "shared", "home version", "2026-10-02T00:00:00.000Z");
  const localFile = putNote(join(root, ".mental"), "shared", "local version", "2026-10-01T00:00:00.000Z");

  const moved = ok(m("local", "--move", "--delete-home"));

  assert.equal(moved.purged, null);
  assert.deepEqual(moved.differs, ["notes/shared.md"]);
  assert.match(readFileSync(homeFile, "utf8"), /home version/);
  assert.match(readFileSync(localFile, "utf8"), /local version/);
  assert.ok(existsSync(join(root, ".mental", "notes", "seed.md")), "the records without a conflict still arrive");
  const text = mental(home, root, ["local", "--move", "--delete-home", "--plain"]);
  assert.match(text.stdout, /kept .*notes\/shared\.md/s);
});

test("hours that did not reach the local store keep the home copy", () => {
  const home = tempHome();
  const { root } = repoWithIgnore(home);
  const m = run(home, root);
  ok(m("note", "--title", "seed", "--tag", "demo"));
  const { id } = ok(m("where"));
  ok(m("option", "track", "on"));
  ok(m("track", "start", "--title-internal", "At home"));
  ok(m("local"));
  ok(m("track", "start", "--title-internal", "In the local store"));

  const moved = ok(m("local", "--move", "--delete-home"));

  assert.equal(moved.purged, null);
  assert.deepEqual(moved.differs, ["time.sqlite"]);
  assert.ok(existsSync(join(slice(home, id), "time.sqlite")));
});

test("a fork can follow the advice of its own error: split starts an empty project, --copy brings the records", () => {
  for (const copy of [false, true]) {
    const home = tempHome();
    const up = initRepo(home, { origin: "git@github.com:acme/shop.git", name: "shop" });
    ok(run(home, up.root)("note", "--title", "From upstream", "--tag", "demo"));
    const upstreamId = ok(run(home, up.root)("where")).id;
    const fork = initRepo(home, { origin: "git@github.com:ada/shop.git", name: "fork" });
    git(fork.root, ["remote", "add", "upstream", "git@github.com:acme/shop.git"], home);
    const m = run(home, fork.root);
    assert.equal(err(m("status")).code, "fork");

    const split = ok(m("split", ...(copy ? ["--copy"] : [])));

    assert.notEqual(split.id, upstreamId);
    assert.equal(split.fromId, upstreamId);
    assert.equal(ok(m("where")).id, split.id);
    ok(m("note", "--title", "From the fork", "--tag", "demo"));
    assert.deepEqual(titles(m).sort(), copy ? ["From the fork", "From upstream"] : ["From the fork"]);
    assert.deepEqual(titles(run(home, up.root)), ["From upstream"], "the original project is untouched");
  }
});

test("a backup holds the records of a local store, and a new computer reads them", () => {
  const home = tempHome();
  const { root } = repoWithIgnore(home);
  const m = run(home, root);
  ok(m("note", "--title", "Old home record", "--tag", "demo"));
  ok(m("local"));
  ok(m("decide", "--title", "Kept only in the local store", "--status", "decided", "--tag", "demo", "--body", "Because."));
  ok(m("journal", "--title", "Local hop", "--resume", RESUME));
  const out = join(home, "backup");
  ok(m("backup", "--out", out));

  const next = tempHome();
  const clone = initRepo(next);
  const n = run(next, clone.root);
  ok(n("restore", "--from", out));

  const seen = titles(n);
  assert.ok(seen.includes("Kept only in the local store"), seen.join());
  assert.ok(seen.includes("Old home record"), seen.join());
  assert.equal(ok(n("heartbeat")).handoff.resume, RESUME);
});

test("restore writes into the local store that the project uses", () => {
  const home = tempHome();
  const { root } = repoWithIgnore(home);
  const m = run(home, root);
  ok(m("local"));
  const { path } = ok(m("note", "--title", "Lost and found", "--tag", "demo"));
  const out = join(home, "backup");
  ok(m("backup", "--out", out));
  rmSync(join(root, ".mental", path));
  assert.deepEqual(titles(m), []);

  const preview = ok(m("restore", "--from", out, "--dry-run"));
  assert.equal(preview.slices[0].wrote, 1);
  assert.deepEqual(titles(m), []);
  ok(m("restore", "--from", out));

  assert.deepEqual(titles(m), ["Lost and found"]);
});

test("a hand-over from a local store reaches the teammate's local store", () => {
  const ada = tempHome();
  const a = repoWithIgnore(ada);
  const m = run(ada, a.root);
  ok(m("local"));
  ok(m("decide", "--title", "Ship on Friday", "--status", "decided", "--tag", "demo", "--body", "Because."));
  const out = join(ada, "pack");
  const handed = ok(m("handoff", "--title", "Over to Ben", "--resume", RESUME, "--share", out));
  assert.ok(handed.share.files >= 2, JSON.stringify(handed.share));

  const ben = tempHome();
  const b = repoWithIgnore(ben);
  const n = run(ben, b.root);
  ok(n("local"));
  ok(n("note", "--title", "Ben's own", "--tag", "demo"));
  ok(n("import", out));

  const seen = titles(n);
  assert.ok(seen.includes("Ship on Friday"), seen.join());
  assert.ok(seen.includes("Ben's own"), seen.join());
});

test("--no-journal leaves the latest entry out of the whole pack, also out of HANDOFF.md", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const m = run(home, root);
  ok(m("decide", "--title", "Public decision", "--status", "open", "--tag", "demo", "--body", "Because."));
  const out = join(home, "pack");
  ok(m("handoff", "--title", "PRIVATE_OUTCOME", "--resume", "PRIVATE_RESUME — open loops: none", "--share", out, "--no-journal"));

  const cover = readFileSync(join(out, "HANDOFF.md"), "utf8");
  assert.match(cover, /Public decision/);
  assert.doesNotMatch(cover, /PRIVATE_/);
});

test("a refused hand-over writes no journal entry, so a second try does not write it twice", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const m = run(home, root);
  ok(m("note", "--title", "seed", "--tag", "demo"));

  assert.equal(err(m("handoff", "--title", "Once", "--resume", RESUME, "--share", join(root, "inside"))).code, "usage");
  const { root: bundle } = ok(m("where"));
  assert.equal(existsSync(join(bundle, "journal")) ? readdirSync(join(bundle, "journal")).filter((f) => f.endsWith(".md")).length : 0, 0);
});

test("a slow reader on a pipe gets the whole JSON answer", async () => {
  const home = tempHome();
  const { root } = initRepo(home);
  ok(run(home, root)("note", "--title", "seed", "--tag", "demo"));
  const { root: bundle } = ok(run(home, root)("where"));
  putNote(bundle, "long", "x".repeat(1_500_000), "2026-10-01T00:00:00.000Z");
  const child = spawn(process.execPath, [CLI, "show", "notes/long.md", "--json"], { cwd: root, env: gitEnv(home), stdio: ["ignore", "pipe", "inherit"] });
  const closed = new Promise((r) => child.on("close", r));
  let text = "";
  child.stdout.on("data", (d) => (text += d));
  child.stdout.pause();
  await new Promise((r) => setTimeout(r, 1500));
  child.stdout.resume();
  const code = await closed;
  assert.equal(code, 0);
  assert.ok(text.length > 1_500_000, `${text.length} characters arrived`);
  assert.equal(JSON.parse(text).ok, true);
});

test("--plain prints no emoji on writes and reads", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const plain = (...args) => {
    const r = mental(home, root, [...args, "--plain"]);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /\p{Extended_Pictographic}/u, args[0]);
    return r.stdout;
  };
  assert.match(plain("note", "--title", "N", "--tag", "demo"), /^\[note\] /);
  plain("decide", "--title", "D", "--status", "open", "--tag", "demo", "--body", "Because.");
  plain("attention", "--title", "A", "--kind", "verify", "--tag", "demo");
  plain("journal", "--title", "J", "--resume", RESUME);
  plain("park", "--title", "P", "--resume", RESUME);
  plain("handoff", "--title", "H", "--resume", RESUME);
  plain("show", "notes/n.md");
});
