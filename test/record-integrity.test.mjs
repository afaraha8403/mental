import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { mental, initRepo, tempHome, git, gitEnv } from "./helpers.mjs";
import { listBacklinks } from "../bin/lib/index.mjs";
import { applyLinks } from "../bin/lib/jev-assist.mjs";
import { applyTag } from "../bin/lib/retag.mjs";
import { parseFrontmatter } from "../bin/lib/okf.mjs";
import { recordPath } from "../assets/dashboard/markdown.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function ok(r) {
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout).data;
}

function put(root, rel, text, ageMs = 0) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  if (ageMs) {
    const at = new Date(Date.now() - ageMs);
    utimesSync(abs, at, at);
  }
  return abs;
}

const decide = (home, root, title, ...extra) =>
  ok(mental(home, root, ["decide", "--json", "--title", title, "--body", "Because.", "--tag", "api", ...extra]));

const pathsOf = (d) => parseFrontmatter(readFileSync(join(d.root, d.path), "utf8")).data.paths ?? [];

test("a record is tied to the changed files, not to untracked folders that were already lying around", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  for (let i = 0; i < 60; i++) put(root, `a-tool-${String(i).padStart(2, "0")}/readme.txt`, "x", 3 * DAY_MS);
  put(root, "src/app.js", "export const a = 1;\n");
  git(root, ["add", "src/app.js"], home);
  git(root, ["commit", "-m", "app"], home);
  put(root, "src/app.js", "export const a = 2;\n");
  put(root, "src/fresh.js", "export const b = 1;\n");

  const d = decide(home, root, "Bump the constant");
  assert.deepEqual(pathsOf(d), ["src/app.js", "src/fresh.js"]);
  assert.equal(ok(mental(home, root, ["why", "src/app.js", "--json"])).hits.length, 1);
  assert.equal(ok(mental(home, root, ["why", "a-tool-07", "--json"])).hits.length, 0);
});

test("many untracked files from one install cannot push the changed files out", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  put(root, "zz/last.js", "1\n");
  git(root, ["add", "zz/last.js"], home);
  git(root, ["commit", "-m", "last"], home);
  put(root, "zz/last.js", "2\n");
  for (let i = 0; i < 60; i++) put(root, `a-tool-${i}/readme.txt`, "x");
  const paths = pathsOf(decide(home, root, "Edit the last file"));
  assert.equal(paths[0], "zz/last.js");
  assert.ok(paths.length <= 11, `untracked entries are capped: ${paths.length}`);
});

test("an untracked folder counts when a file deep inside it is fresh", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  put(root, "feature/old.js", "1", 3 * DAY_MS);
  put(root, "feature/deep/er/new.js", "1");
  const at = new Date(Date.now() - 3 * DAY_MS);
  for (const dir of ["feature/deep/er", "feature/deep", "feature"]) utimesSync(join(root, dir), at, at);
  assert.deepEqual(pathsOf(decide(home, root, "New feature folder")), ["feature/"]);
});

test("file names with spaces, accents and renames keep their real names", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  put(root, "old name.md", "long enough text to be seen as a rename\n");
  git(root, ["add", "-A"], home);
  git(root, ["commit", "-m", "names"], home);
  git(root, ["mv", "old name.md", "new name.md"], home);
  put(root, "café.md", "x\n");
  assert.deepEqual(pathsOf(decide(home, root, "Rename the page")), ["new name.md", "café.md"]);
});

test("--about names the files a record explains and replaces the guess", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  put(root, "README.md", "# changed\n");
  const d = decide(home, root, "Payment rule", "--about", "src/pay.js", "--about", "docs");
  assert.deepEqual(pathsOf(d), ["src/pay.js", "docs"]);
  const hit = ok(mental(home, root, ["why", "docs/payments.md", "--json"])).hits;
  assert.equal(hit[0].title, "Payment rule");
  const bad = mental(home, root, ["decide", "--json", "--title", "Outside", "--body", "x", "--tag", "api", "--about", "../other"]);
  assert.notEqual(bad.status, 0);
  assert.match(JSON.parse(bad.stdout).error.message, /--about/);

  const j = ok(mental(home, root, ["journal", "--json", "--title", "Hop", "--resume", "next", "--about", "src/hop.js"]));
  assert.match(readFileSync(join(j.root, j.path.split("#")[0]), "utf8"), /^Paths: src\/hop\.js$/m);
});

const linkTargets = (text) => [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);

test("links that Mental writes open from the file they are in", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const note = ok(mental(home, root, ["note", "--json", "--title", "Old store", "--body", "Use files.", "--tag", "db"]));
  const next = decide(home, root, "New store");
  ok(mental(home, root, ["supersede", note.path, "--by", next.path, "--json"]));
  const text = readFileSync(join(next.root, next.path), "utf8");
  const targets = linkTargets(text);
  assert.deepEqual(targets, [`../${note.path}`]);
  for (const t of targets) assert.ok(existsSync(join(next.root, posix.join(posix.dirname(next.path), t))));
  assert.deepEqual(
    ok(mental(home, root, ["show", note.path, "--json"])).backlinks.map((b) => b.path),
    [next.path],
  );
});

test("a link already there in any accepted spelling is not added again", () => {
  const home = tempHome();
  const abs = join(home, "n.md");
  const link = { path: "notes/b.md", title: "B" };
  for (const spelling of ["notes/b.md", "/notes/b.md", "../notes/b.md"]) {
    writeFileSync(abs, `---\ntitle: N\n---\n\nSee [B](${spelling}).\n`);
    assert.equal(applyLinks(abs, "decisions/n.md", [link]), 0, spelling);
  }
  writeFileSync(abs, "---\ntitle: N\n---\n\nBody.\n");
  assert.equal(applyLinks(abs, "notes/n.md", [link]), 1);
  assert.match(readFileSync(abs, "utf8"), /\(\.\/b\.md\)/);
});

test("a plain file name links to the record next to it", () => {
  const home = tempHome();
  const bundle = join(home, "b");
  put(bundle, "notes/a.md", "---\ntype: Note\ntitle: A\n---\n\nSee [B](b.md).\n");
  put(bundle, "notes/b.md", "---\ntype: Note\ntitle: B\n---\n\nText.\n");
  assert.deepEqual(listBacklinks({ root: bundle, path: "notes/b.md" }).map((h) => h.path), ["notes/a.md"]);
});

test("the dashboard opens a relative link from the record that holds it", () => {
  assert.equal(recordPath("decisions/a.md", "../notes/b.md"), "notes/b.md");
  assert.equal(recordPath("decisions/a.md", "./c.md#why"), "decisions/c.md");
  assert.equal(recordPath("decisions/a.md", "c.md"), "decisions/c.md");
  assert.equal(recordPath("decisions/a.md", "notes/b.md"), "notes/b.md");
  assert.equal(recordPath("journal/2026-01-01.md", "/notes/b.md"), "notes/b.md");
});

test("doctor --fix repairs links that older versions wrote, and nothing else", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const note = ok(mental(home, root, ["note", "--json", "--title", "Fact", "--body", "Text.", "--tag", "db"]));
  const d = decide(home, root, "Choice");
  const abs = join(d.root, d.path);
  const old = readFileSync(abs, "utf8");
  const body = `\n- [Fact](${note.path})\n- [gone](notes/gone.md)\n- [web](https://example.com/notes/x.md)\n- [sub](${note.path}#part)\n`;
  writeFileSync(abs, old + body);
  const day = put(d.root, "journal/2026-01-01.md", `---\ntype: Journal\n---\n\n## 10:00 — Hop\n\n[Fact](${note.path})\n`);
  const journalBefore = readFileSync(day, "utf8");

  const warned = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout).data;
  const check = warned.checks.find((c) => c.id === "links");
  assert.equal(check?.level, "warn", JSON.stringify(check));
  ok(mental(home, root, ["doctor", "--fix", "--json"]));
  const after = readFileSync(abs, "utf8");
  assert.equal(after, old + body.replace(`(${note.path})`, `(../${note.path})`).replace(`(${note.path}#part)`, `(../${note.path}#part)`));
  assert.equal(readFileSync(day, "utf8"), journalBefore, "journals are history");
  const again = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout).data;
  assert.notEqual(again.checks.find((c) => c.id === "links")?.level, "warn");
});

test("search finds a record by its tag alone, in the index and in the file scan", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const d = ok(mental(home, root, ["decide", "--json", "--title", "Keep one queue", "--body", "Simple.", "--tag", "zebrafish"]));
  const hits = ok(mental(home, root, ["search", "zebrafish", "--json"])).hits;
  assert.deepEqual(hits.map((h) => h.path), [d.path]);
  assert.equal(ok(mental(home, root, ["search", "zebrafish queue", "--json"])).hits.length, 1);
  const scanned = ok(mental(home, root, ["search", "zebrafish", "--json", "--dir", d.root])).hits;
  assert.deepEqual(scanned.map((h) => h.path), [d.path]);
  assert.ok(!hits[0].snippet.includes("undefined"));
});

test("an edit of a record replaces the file in one step, so a reader never sees half of it", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const note = ok(mental(home, root, ["note", "--json", "--title", "Old", "--body", "Use files.", "--tag", "db"]));
  const next = decide(home, root, "New");
  // A hard link keeps the old bytes only when the writer replaces the file and does not write into it.
  const keep = (rel) => {
    const copy = join(home, `${rel.replace(/\W/g, "-")}.keep`);
    linkSync(join(note.root, rel), copy);
    return { copy, before: readFileSync(copy, "utf8") };
  };
  const a = keep(note.path);
  const b = keep(next.path);
  ok(mental(home, root, ["supersede", note.path, "--by", next.path, "--json"]));
  assert.equal(readFileSync(a.copy, "utf8"), a.before, "status edit");
  assert.equal(readFileSync(b.copy, "utf8"), b.before, "link edit");

  const plain = join(home, "t.md");
  writeFileSync(plain, "---\ntitle: T\n---\n\nBody\n");
  linkSync(plain, `${plain}.keep`);
  assert.equal(applyTag(plain, "db"), true);
  assert.doesNotMatch(readFileSync(`${plain}.keep`, "utf8"), /tags/, "tag edit");
});
