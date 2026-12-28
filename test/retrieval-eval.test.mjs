import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitEnv, tempHome } from "./helpers.mjs";
import { cmdSearch } from "../bin/commands/search.mjs";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";

const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/retrieval.json", import.meta.url), "utf8"));

/** Writes the invented project to disk and returns a search over it, as an agent runs it. */
function openFixture() {
  const home = tempHome();
  const bundle = join(home, "bundle");
  for (const { path, body, ...head } of FIXTURE.records) {
    const abs = join(bundle, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, stringifyFrontmatter(head, head.type === "Journal" ? `${body}\n` : `# ${head.title}\n\n${body}\n`));
  }
  const env = { ...gitEnv(home), MENTAL_NO_HINTS: "1" };
  return (q, flags = {}) => {
    let out = "";
    const code = cmdSearch({ rest: [q], flags, json: true, home, env, cwd: home, dir: bundle }, { stdout: { write: (s) => ((out += s), true) } });
    assert.equal(code, 0, out);
    return JSON.parse(out).data;
  };
}

test("a question in plain words finds the record that answers it", () => {
  const search = openFixture();
  const answerable = FIXTURE.questions.filter((c) => c.want.length);
  const missed = { first: [], five: [] };
  for (const { q, want } of answerable) {
    const at = search(q).hits.findIndex((h) => want.includes(h.path));
    if (at !== 0) missed.first.push(q);
    if (at < 0 || at > 4) missed.five.push(q);
  }
  const share = (n) => 1 - n / answerable.length;
  // Measured 1.0 and 1.0 when this was written. The floors leave room for a trade, not for a slide.
  assert.ok(share(missed.first.length) >= 0.9, `best answer not first for: ${missed.first.join(" | ")}`);
  assert.ok(share(missed.five.length) >= 0.96, `answer not in the first five for: ${missed.five.join(" | ")}`);
});

test("a question about something else gets no confident answer", () => {
  const search = openFixture();
  for (const { q } of FIXTURE.questions.filter((c) => !c.want.length)) {
    const r = search(q);
    assert.ok(r.hits.length === 0 || r.partial === true, q);
    assert.ok(r.hits.length <= 1, `${q}: ${r.hits.map((h) => h.path).join(", ")}`);
  }
});

test("a replaced decision never ranks above the current one", () => {
  const paths = openFixture()("how are order confirmation emails sent").hits.map((h) => h.path);
  const old = paths.indexOf("decisions/2026-02-10-cron-for-emails.md");
  assert.ok(old > paths.indexOf("decisions/2026-05-02-emails-from-the-queue.md"));
});
