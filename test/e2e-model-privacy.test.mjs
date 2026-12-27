/**
 * What leaves the computer when a decision model is on: the real CLI talks to a local server that records every request.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setDecideConfig } from "../bin/lib/config.mjs";
import { CLI, gitEnv, initRepo, tempHome } from "./helpers.mjs";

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
