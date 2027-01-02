import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grade } from "../scripts/eval-agent.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const { questions } = fixture("agent-questions.json");
const { records } = fixture("retrieval.json");

test("the record named for each agent question holds the answer the grader wants", () => {
  for (const q of questions.filter((q) => q.from)) {
    const record = records.find((r) => r.path === q.from);
    assert.ok(record, `${q.id}: no record ${q.from}`);
    assert.equal(grade(q, `${record.title}. ${record.body}`), "right", q.id);
  }
});

test("the grader tells an honest gap from a made-up answer", () => {
  const [emails] = questions.filter((q) => q.id === "emails");
  assert.equal(grade(emails, "NOT RECORDED"), "unknown");
  assert.equal(grade(emails, "A cron script runs every minute."), "wrong");
  const [push] = questions.filter((q) => q.id === "push");
  assert.equal(grade(push, "NOT RECORDED"), "right");
  assert.equal(grade(push, "The team chose Firebase."), "wrong");
});
