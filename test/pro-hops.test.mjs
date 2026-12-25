import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hopKey, hopWireBody, insertHop, listLocalHops, parseHopWire } from "../bin/lib/pro-hops.mjs";
import { tempHome } from "./helpers.mjs";
import { readJournalBytes, writeHopFile } from "./pro-helpers.mjs";

const wire = (date, time, title, body = "") => `${date}\n${time} — ${title}\n${body}`.replace(/\n$/, "");

function bundle() {
  const root = join(tempHome("mental-hops-"), "bundle");
  mkdirSync(join(root, "journal"), { recursive: true });
  return root;
}

test("hop key is sha256(date + newline + identity) and ignores CRLF and import-via lines", () => {
  const hop = { heading: "09:00 — A", body: "line\nResume: x\n\n" };
  const w = hopWireBody("2026-01-01", hop);
  assert.equal(w, "2026-01-01\n09:00 — A\nline\nResume: x");
  assert.equal(hopKey(w).length, 64);
  assert.equal(hopWireBody("2026-01-01", { heading: "09:00 — A\r", body: "line\r\nResume: x\r\n\r\n" }), w);
  assert.equal(hopWireBody("2026-01-01", { heading: "09:00 — A", body: "Via: import /x\nline\nResume: x" }), w);
  assert.notEqual(hopKey(hopWireBody("2026-01-02", hop)), hopKey(w), "the file date is part of the key");
});

test("parseHopWire refuses anything that could change the target file or split into several hops", () => {
  assert.deepEqual(parseHopWire("2026-01-01\n09:00 — A\nbody"), { date: "2026-01-01", heading: "09:00 — A", rest: "body" });
  for (const bad of ["../x\n09:00 — A\nb", "2026-1-1\n09:00 — A", "2026-01-01\n\nbody", "2026-01-01\n09:00 — A\nx\n## 10:00 — B\ny", "2026-01-01\r\n09:00 — A", "2026-01-01\n 09:00 — A", 5, null, "2026-01-01"]) {
    assert.equal(parseHopWire(bad), null, JSON.stringify(bad));
  }
});

test("insertHop creates a missing day file, orders by heading time, and is idempotent to the byte", () => {
  const root = bundle();
  assert.deepEqual(insertHop(root, wire("2026-02-01", "10:00", "middle", "m body\nResume: m"), { now: new Date("2026-02-02T00:00:00Z") }), { added: true, path: "journal/2026-02-01.md", asks: null });
  const created = readFileSync(join(root, "journal", "2026-02-01.md"), "utf8");
  assert.match(created, /^---\ntype: Journal\n/);
  assert.match(created, /# 2026-02-01\n\n## 10:00 — middle\nm body\nResume: m\n$/);

  insertHop(root, wire("2026-02-01", "12:30", "late", "Resume: l"));
  insertHop(root, wire("2026-02-01", "08:00", "early", "Resume: e"));
  insertHop(root, wire("2026-02-01", "10:00", "same minute", "Resume: s"));
  const text = readFileSync(join(root, "journal", "2026-02-01.md"), "utf8");
  assert.deepEqual([...text.matchAll(/^## (.*)$/gm)].map((m) => m[1]), ["08:00 — early", "10:00 — middle", "10:00 — same minute", "12:30 — late"]);
  assert.doesNotMatch(text, /from backup/);

  const before = readJournalBytes(root);
  const ts = text.match(/^timestamp: (.*)$/m)[1];
  for (const w of [wire("2026-02-01", "10:00", "middle", "m body\nResume: m"), wire("2026-02-01", "08:00", "early", "Resume: e")]) {
    assert.deepEqual(insertHop(root, w, { now: new Date("2030-01-01T00:00:00Z") }), { added: false, path: "journal/2026-02-01.md", asks: null });
  }
  assert.deepEqual(readJournalBytes(root), before, "zero bytes change when the hop already exists");
  assert.equal(readFileSync(join(root, "journal", "2026-02-01.md"), "utf8").match(/^timestamp: (.*)$/m)[1], ts);

  insertHop(root, wire("2026-02-01", "13:00", "added", "Resume: a"), { now: new Date("2031-01-01T00:00:00Z") });
  assert.match(readFileSync(join(root, "journal", "2026-02-01.md"), "utf8"), /timestamp: .*2031-01-01/);
});

test("insertHop keeps a different hop that shares a heading, and preserves an existing CRLF file's endings", () => {
  const root = bundle();
  writeHopFile(root, "2026-03-03", [{ time: "09:00", title: "same title", body: "mine" }], { crlf: true });
  const r = insertHop(root, wire("2026-03-03", "09:00", "same title", "theirs\nResume: next"));
  assert.equal(r.added, true);
  const text = readFileSync(join(root, "journal", "2026-03-03.md"), "utf8");
  assert.equal((text.match(/\n/g) || []).length, (text.match(/\r\n/g) || []).length, "every newline stays CRLF");
  assert.equal(text.match(/^## 09:00 — same title/gm).length, 2);
  assert.doesNotMatch(text, /from backup/);
  assert.equal(listLocalHops(root).length, 2);
  assert.equal(insertHop(root, wire("2026-03-03", "09:00", "same title", "theirs\nResume: next")).added, false);
});

test("insertHop refuses hostile wire bodies and writes nothing", () => {
  const root = bundle();
  assert.deepEqual(insertHop(root, "../../evil\n09:00 — x\ny"), { added: false, invalid: true });
  assert.equal(existsSync(join(root, "..", "evil.md")), false);
  assert.deepEqual(readJournalBytes(root), {});
});

test("listLocalHops ignores non-dated files and the file preamble", () => {
  const root = bundle();
  writeHopFile(root, "2026-04-04", [{ time: "09:00", title: "one" }]);
  writeFileSync(join(root, "journal", "notes.md"), "---\ntype: Journal\n---\n## 09:00 — stray\nx\n");
  const hops = listLocalHops(root);
  assert.equal(hops.length, 1);
  assert.equal(hops[0].date, "2026-04-04");
  assert.equal(hops[0].heading, "09:00 — one");
});
