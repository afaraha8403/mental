import { test } from "node:test";
import assert from "node:assert/strict";
import { computeDurations, formatHms } from "../bin/lib/track-durations.mjs";

const MIN = 60_000;
const T0 = Date.parse("2026-12-16T09:00:00-05:00");
const at = (minutes, source, extra = {}) => ({ ts_ms: T0 + minutes * MIN, source, ...extra });

test("a 75-minute idle gap inside a task counts toward wall, and toward human active only as one idle gap of reading", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(1, "prompt"), at(3, "tool"), at(4, "stop"), at(85, "prompt"), at(88, "stop")],
    close: { ms: T0 + 89 * MIN, trusted: true },
  });
  assert.equal(d.measured, true);
  // The gap ends in your prompt, so it earns the 5-minute cap, not 81 minutes.
  assert.equal(d.active_seconds, (1 + 3 + 5 + 3 + 1) * 60);
  assert.equal(d.wall_seconds, 89 * 60);
  assert.equal(d.agent_busy_seconds, (3 + 3) * 60);
});

test("a task left open overnight ends at its last activity, not at the next-morning close", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(0, "prompt"), at(2, "tool"), at(4, "stop"), at(6, "prompt"), at(9, "stop")],
    close: { ms: T0 + 16 * 60 * MIN, trusted: true },
  });
  assert.equal(d.wall_seconds, 9 * 60);
  assert.equal(d.active_seconds, 9 * 60);
  assert.equal(d.last_active_ms, T0 + 9 * MIN);
});

test("an overlapping subagent span adds no double-counted busy time", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [
      at(0, "prompt"),
      at(5, "subagent_start", { agent_id: "a1" }),
      at(12, "tool", { agent_id: "a1", span_start_ms: T0 + 11 * MIN }),
      at(20, "subagent_end", { agent_id: "a1" }),
      at(30, "stop"),
    ],
  });
  assert.equal(d.agent_busy_seconds, 30 * 60);
  assert.equal(d.active_seconds, 0, "one prompt and a 30-minute unattended run is not human time");
});

test("a long agent turn with no events in between is busy but not human active", () => {
  const d = computeDurations({ startedMs: T0, events: [at(0, "prompt"), at(40, "stop")] });
  assert.equal(d.agent_busy_seconds, 40 * 60);
  assert.equal(d.active_seconds, 0);
  assert.equal(d.wall_seconds, 40 * 60);
});

test("a turn with a lost stop ends at its last event, so the next prompt cannot inflate it", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(0, "prompt"), at(8, "tool"), at(120, "prompt"), at(125, "stop")],
  });
  assert.equal(d.agent_busy_seconds, (8 + 5) * 60);
  assert.equal(d.active_seconds, (5 + 5) * 60, "the prompt at 120 earns one idle gap of reading, then its 5-minute turn");
  assert.equal(d.wall_seconds, 125 * 60);
});

test("a tool span that began before the clock started is clipped to the start", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(2, "tool", { span_start_ms: T0 - 10 * MIN })],
  });
  assert.equal(d.agent_busy_seconds, 2 * 60);
  assert.equal(d.first_active_ms, T0);
  assert.equal(d.active_seconds, 0, "a tool call is agent activity, not a person at the keyboard");
});

test("without hook events active is unknown and a trusted close sets the wall", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(10, "heartbeat")],
    close: { ms: T0 + 40 * MIN, trusted: true },
  });
  assert.equal(d.measured, false);
  assert.equal(d.active_seconds, null);
  assert.equal(d.human_active_seconds, null);
  assert.equal(d.agent_busy_seconds, null);
  assert.equal(d.wall_seconds, 40 * 60);
});

test("an untrusted (stale or automatic) close never extends the wall", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(10, "heartbeat")],
    close: { ms: T0 + 40 * MIN, trusted: false },
  });
  assert.equal(d.wall_seconds, 10 * 60);
});

test("a close within one idle gap counts as activity; the idle threshold is configurable", () => {
  const events = [at(0, "prompt"), at(4, "stop")];
  const close = { ms: T0 + 10 * MIN, trusted: true };
  const strict = computeDurations({ startedMs: T0, events, close, idleSeconds: 300 });
  assert.equal(strict.active_seconds, 4 * 60);
  assert.equal(strict.wall_seconds, 4 * 60);
  const loose = computeDurations({ startedMs: T0, events, close, idleSeconds: 600 });
  assert.equal(loose.active_seconds, 10 * 60);
  assert.equal(loose.wall_seconds, 10 * 60);
});

test("a close exactly one idle gap after the last activity counts despite sub-second rounding", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(0, "prompt"), at(4, "stop")],
    close: { ms: T0 + 9 * MIN + 400, trusted: true },
  });
  assert.equal(d.wall_seconds, 9 * 60);
  assert.equal(d.active_seconds, 9 * 60);
});

test("durations keep exact seconds", () => {
  const d = computeDurations({ startedMs: T0, events: [{ ts_ms: T0 + 61_999, source: "prompt" }] });
  assert.equal(d.active_seconds, 61);
  assert.equal(formatHms(d.active_seconds), "00:01:01");
  assert.equal(formatHms(90061), "25:01:01");
  assert.equal(formatHms(null), null);
});

test("one prompt then a 45-minute unattended agent and subagent run: wall and busy are 45 minutes, human time is small", () => {
  const events = [
    at(0, "prompt"),
    at(1, "subagent_start", { agent_id: "s1" }),
    at(2, "subagent_start", { agent_id: "s2" }),
    at(10, "tool", { agent_id: "s1" }),
    at(25, "tool"),
    at(40, "tool", { agent_id: "s2" }),
    at(44, "subagent_end", { agent_id: "s1" }),
    at(45, "subagent_end", { agent_id: "s2" }),
    at(45, "stop"),
  ];
  const d = computeDurations({ startedMs: T0, events });
  assert.equal(d.wall_seconds, 45 * 60);
  assert.equal(d.agent_busy_seconds, 45 * 60);
  assert.ok(d.active_seconds < 5 * 60, `human active ${d.active_seconds}s must stay far below 2700s`);
  assert.notEqual(d.active_seconds, 45 * 60);
  assert.equal(d.human_active_seconds, d.active_seconds, "human_active_seconds is the same number under its explicit name");

  // Parking right after the run is the person returning: it counts, and only that window.
  const parked = computeDurations({ startedMs: T0, events, close: { ms: T0 + 47 * MIN, trusted: true } });
  assert.equal(parked.agent_busy_seconds, 45 * 60);
  assert.equal(parked.active_seconds, 2 * 60);
});

test("an interactive session, a prompt every 2 to 3 minutes, is human active for its whole span", () => {
  const events = [];
  const gaps = [2, 3, 2.5, 3, 2, 2.5, 3, 2, 2.5, 3, 2, 3];
  let t = 0;
  for (const gap of gaps) {
    events.push(at(t, "prompt"), at(t + 0.5, "tool"), at(t + 1, "subagent_start", { agent_id: `a${t}` }));
    events.push(at(t + 1.5, "subagent_end", { agent_id: `a${t}` }), at(t + 1.75, "stop"));
    t += gap;
  }
  events.push(at(t, "prompt"), at(t + 1, "stop"));
  const d = computeDurations({ startedMs: T0, events });
  assert.equal(d.wall_seconds, (t + 1) * 60);
  assert.equal(d.active_seconds, d.wall_seconds, "no gap in a back-and-forth session is idle");
  assert.ok(d.agent_busy_seconds < d.active_seconds, "the agent was busy for only part of it");
});

test("a steady stream of tool calls does not turn unattended time into human time", () => {
  const events = [at(0, "prompt")];
  for (let m = 2; m <= 20; m += 2) events.push(at(m, "tool"));
  events.push(at(21, "stop"));
  const d = computeDurations({ startedMs: T0, events });
  assert.equal(d.agent_busy_seconds, 21 * 60);
  assert.equal(d.active_seconds, 0);
});

test("reading a long run's result and prompting again within one idle gap counts only that window", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(0, "prompt"), at(40, "stop"), at(43, "prompt"), at(44, "stop")],
  });
  assert.equal(d.agent_busy_seconds, 41 * 60);
  assert.equal(d.active_seconds, (3 + 1) * 60);
});

test("the idle threshold applies to the human gap: prompts 8 minutes apart count in full only when it is 10 minutes", () => {
  const events = [at(0, "prompt"), at(8, "prompt"), at(16, "prompt")];
  assert.equal(computeDurations({ startedMs: T0, events, idleSeconds: 300 }).active_seconds, (5 + 5) * 60);
  assert.equal(computeDurations({ startedMs: T0, events, idleSeconds: 600 }).active_seconds, 16 * 60);
});

test("a stop tagged with a subagent id is not the person returning", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(0, "prompt"), at(30, "stop", { agent_id: "a1" }), at(32, "prompt")],
  });
  // The 32-minute gap ends in your prompt, so it earns the 5-minute cap. Were that stop a human
  // anchor, the 30-minute wait would earn 0 and only the 2 minutes after it would count.
  assert.equal(d.active_seconds, 5 * 60);
});

test("task notifications are the agent, not you: background work finishing every 3 minutes adds no human time", () => {
  const events = [at(0, "prompt"), at(1, "stop")];
  for (let m = 4; m <= 43; m += 3) events.push(at(m, "notify"), at(m + 1, "stop"));
  const d = computeDurations({ startedMs: T0, events, close: { ms: T0 + 45 * MIN, trusted: true } });
  assert.equal(d.active_seconds, 60, "only the real prompt and its reply");
  assert.equal(d.agent_busy_seconds, (1 + 14) * 60, "the prompt's turn plus 14 notification turns, each still busy");
  assert.equal(d.wall_seconds, 45 * 60);
});

test("a real prompt after a notification turn still bridges from your last real reply", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(0, "prompt"), at(1, "stop"), at(3, "notify"), at(4, "stop"), at(5, "prompt"), at(6, "stop")],
    close: { ms: T0 + 6 * MIN, trusted: true },
  });
  assert.equal(d.active_seconds, 6 * 60);
});

test("a long read-then-type gap earns up to the idle threshold; a long wait on the agent earns nothing", () => {
  const d = computeDurations({
    startedMs: T0,
    // 2 min turn you watched, 18 min reading before your next prompt, then a 30-minute unattended run.
    events: [at(0, "prompt"), at(2, "stop"), at(20, "prompt"), at(50, "stop")],
    close: null,
  });
  assert.equal(d.active_seconds, (2 + 5) * 60);
});
