/**
 * What leaves the computer when a decision model is on: the real CLI talks to a local server that records every request.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setDecideConfig } from "../bin/lib/config.mjs";
import { CLI, gitEnv, initRepo, linkDir, symlinkSkip, tempHome } from "./helpers.mjs";

const AWS = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
const ENV_VALUE = "correct-horse-battery";
/** @type {string[]} */
const sent = [];
let server;
let url;

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      sent.push(body);
      const answers = Object.fromEntries(
        Object.entries(JSON.parse(body).questions ?? {}).map(([id, q]) => {
          if (q.type === "score") return [id, { score: 1, confidence: 0.9 }];
          return [id, q.type === "choice" ? { choice: Object.keys(q.criteria)[0], confidence: 0.9 } : { noul: 0.9 }];
        }),
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ answers }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}/v1/systemone`;
});
after(() => server.close());
beforeEach(() => sent.splice(0));

function homeWithModel(personal = true) {
  const home = tempHome();
  setDecideConfig(home, { set: { provider: "typesafe", field: "key", value: "test-key" } });
  setDecideConfig(home, { set: { provider: "typesafe", field: "url", value: url } });
  setDecideConfig(home, { personal });
  return home;
}

function run(home, cwd) {
  return (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, ...args, "--json"], { cwd, env: gitEnv(home) });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("close", () => resolve(JSON.parse(out)));
    });
}

test("no command sends a key, a token or a .env value to the decision model", async () => {
  const home = homeWithModel();
  const { root } = initRepo(home);
  writeFileSync(join(root, ".env"), `DB_PASSWORD=${ENV_VALUE}\n`);
  const m = run(home, root);
  const secretBody = `The deploy user has ${AWS} and the database has ${ENV_VALUE}.`;
  await m("note", "--title", "Deploy user for the database", "--tag", "ops", "--body", "Short.");
  // Text that was on disk before Mental could redact it.
  const where = (await m("where")).data.root;
  mkdirSync(join(where, "notes"), { recursive: true });
  writeFileSync(join(where, "notes", "old.md"), `---\ntype: Note\ntitle: "Deploy keys of the database"\ndescription: "${AWS}"\ntags: [ops]\ntimestamp: "2026-10-01T00:00:00Z"\nstatus: active\n---\n\n${secretBody}\n`);
  sent.splice(0);

  const write = await m("note", "--title", `Deploy user database ${AWS}`, "--tag", "ops", "--body", secretBody);
  assert.ok(write.data.similar?.length, "the similar check ran");
  await m("relink", "notes/old.md");
  await m("search", "databse", "deploi");
  await m("show", "notes/old.md");
  await m("brief");

  assert.ok(sent.length >= 4, `only ${sent.length} requests`);
  for (const body of sent) {
    assert.ok(!body.includes(AWS), body.slice(0, 400));
    assert.ok(!body.includes(ENV_VALUE), body.slice(0, 400));
  }
});

test("with `personal off`, no command sends a personal note; project notes still go", async () => {
  const home = homeWithModel(false);
  const outside = join(home, "elsewhere");
  mkdirSync(outside, { recursive: true });
  const m = run(home, outside);
  await m("note", "--title", "Doctor appointment on Monday", "--tag", "health", "--body", "Bring the results.");
  await m("note", "--title", "Doctor letter for insurance", "--tag", "health", "--body", "Send the results.");

  await m("search", "appointmant");
  const relink = await m("relink");
  assert.equal(relink.error.code, "personal-slice");
  assert.deepEqual(sent, []);

  const { root } = initRepo(home);
  const p = run(home, root);
  await p("note", "--title", "Connection pool sizing", "--tag", "database", "--body", "Ten.");
  await p("search", "poolng");
  assert.ok(sent.length > 0, "a project search still asks the model");
});

test("a .env value stays here when the project is named from another folder, is a tag, has a comment behind it, or is cut", async () => {
  const home = homeWithModel();
  const { root } = initRepo(home, { name: "shop" });
  const m = run(home, root);
  const values = ["strawberry-horse", "orchardfruit", "cut-value-at-the-edge"];
  await m("note", "--title", "Database pool", "--tag", "orchardfruit", "--body", "The password is strawberry-horse.");
  await m("note", "--title", "Database size", "--tag", "orchardfruit", "--body", "Ten.");
  const store = (await m("where")).data.root;
  writeFileSync(join(store, "notes", "untagged.md"), `---\ntype: Note\ntitle: Database owner\ntimestamp: "2026-10-01T00:00:00Z"\nstatus: active\n---\n\nNobody.\n`);
  writeFileSync(join(root, ".env"), `PASS=strawberry-horse # local\nTAG=orchardfruit\nCUT='cut-value-at-the-edge' # quoted\n`);
  const outside = join(home, "elsewhere");
  mkdirSync(outside, { recursive: true });
  sent.splice(0);

  await run(home, outside)("search", "database", "--rank", "--project", "shop");
  await run(home, outside)("search", "databse", "--project", "shop");
  await run(home, outside)("search", "database", "--rank", "--dir", store);
  await m("retag");
  await m("journal", "--title", "We decided on a pool", "--resume", "Next.", "--body", `${"x".repeat(580)} cut-value-at-the-edge`);
  const text = join(outside, "talk.txt");
  writeFileSync(text, `${"y".repeat(285)} cut-value-at-the-edge`);
  await m("extract", text);

  assert.ok(sent.length >= 5, `only ${sent.length} requests`);
  for (const body of sent) {
    for (const v of values) assert.ok(!body.includes(v) && !body.includes(v.slice(0, 9)), body.slice(0, 600));
  }
});

test("with `personal off`, naming the personal store by its folder does not send it either", async () => {
  const home = homeWithModel(false);
  const outside = join(home, "elsewhere");
  mkdirSync(outside, { recursive: true });
  const m = run(home, outside);
  await m("note", "--title", "Doctor appointment on Monday", "--tag", "health", "--body", "Bring the results.");
  const personal = join(home, ".mental");
  for (const args of [["search", "appointmant"], ["relink"], ["retag"], ["brief"], ["show", "notes/doctor-appointment-on-monday.md"]]) await m(...args, "--dir", personal);
  assert.deepEqual(sent, []);
});

test("a .env value stays here when another project gets the note, when a snippet is cut, and with a comment right behind it", async () => {
  const home = homeWithModel();
  const { root } = initRepo(home, { name: "shop" });
  const { root: other } = initRepo(home, { name: "blog", origin: "git@github.com:acme/blog.git" });
  const m = run(home, root);
  const [long, short] = ["orchardfruit-horse-battery-staple", "strawberry-horse"];
  await m("note", "--title", "Database size", "--tag", "db", "--body", "Ten.");
  for (let n = 20; n <= 32; n++) await m("note", "--title", `Sample ${n}`, "--tag", "db", "--body", `database ${"word ".repeat(n)}${long}`);
  writeFileSync(join(root, ".env"), `PASS=${long}\nPASS2=${short}#comment\nKEY="first line\nsecond-line-secret"\n`);
  sent.splice(0);

  const write = await run(home, other)("note", "--project", "shop", "--title", "Database owner", "--tag", "db", "--body", `password is ${long}`);
  assert.ok(write.data.similar, "the similar check reads the project that gets the note");
  await m("note", "--title", "Database pool", "--tag", "db", "--body", `password is ${short} and second-line-secret`);
  await m("search", "database", "--rank");
  await m("brief");

  assert.ok(sent.length >= 4, `only ${sent.length} requests`);
  for (const body of sent) for (const v of ["orchard", "strawberry", "second-line"]) assert.ok(!body.includes(v), body.slice(0, 900));
});

test("a .env value stays here when the local store is a link, and when its name comes twice in the file", { skip: symlinkSkip }, async () => {
  const home = homeWithModel();
  const { root } = initRepo(home, { name: "shop" });
  const { root: other } = initRepo(home, { name: "blog", origin: "git@github.com:acme/blog.git" });
  const [m, at] = [run(home, root), run(home, other)];
  await m("doctor", "--fix-ignore");
  await m("local");
  for (const n of ["size", "pool"]) await m("note", "--title", `Database ${n}`, "--tag", "db", "--body", "database text");
  renameSync(join(root, ".mental"), join(home, "elsewhere"));
  linkDir(join(home, "elsewhere"), join(root, ".mental"));
  const values = ["apricot-orchard-rose", "orchardfruit-horse", "banana-orange"];
  writeFileSync(join(root, ".env"), `KEY=${values[0]}\nPASS=${values[1]}#hi\nPASS=${values[2]}\n`);
  sent.splice(0);

  await at("note", "--project", "shop", "--title", "Database owner", "--tag", "db", "--body", `database ${values.join(" ")}`);
  await at("search", "database", "--project", "shop", "--rank");

  assert.ok(sent.length >= 2, `only ${sent.length} requests`);
  for (const body of sent) for (const v of values) assert.ok(!body.includes(v), body.slice(0, 900));
});
