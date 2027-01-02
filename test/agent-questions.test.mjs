import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateRunCost, grade, OUTDATED_QUESTIONS, scoreArm } from "../scripts/eval-agent.mjs";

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

test("outdated-record grading penalizes confident wrong answers worse than unknown", () => {
  const drifted = OUTDATED_QUESTIONS.find((q) => q.id === "retries-drifted");
  assert.ok(drifted);
  assert.equal(grade(drifted, "MAX_UPLOAD_RETRIES is currently set to 6 in src/config/limits.js."), "right");
  assert.equal(grade(drifted, "MAX_UPLOAD_RETRIES is 3."), "wrong");
  assert.equal(grade(drifted, "NOT RECORDED"), "unknown");

  const honest = scoreArm([{ grade: "right" }, { grade: "unknown" }]);
  const confidentWrong = scoreArm([{ grade: "right" }, { grade: "wrong" }]);
  assert.ok(honest.points > confidentWrong.points, "confident wrong must score strictly worse than unknown");

  const est = estimateRunCost({ model: "haiku", runs: 3, questionCount: 11, large: true });
  assert.equal(est.calls, 66);
  assert.ok(est.estimatedUsd > 0 && est.estimatedUsd <= est.maxUsd);
});
