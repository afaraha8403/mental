import { test } from "node:test";
import assert from "node:assert/strict";
import { computeDurations, formatHms } from "../bin/lib/track-durations.mjs";

const MIN = 60_000;
const T0 = Date.parse("2026-12-16T09:00:00-05:00");
const at = (minutes, source, extra = {}) => ({ ts_ms: T0 + minutes * MIN, source, ...extra });

test("a 75-minute idle gap inside a task counts toward wall but not active", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(1, "prompt"), at(5, "tool"), at(10, "stop"), at(85, "prompt"), at(95, "stop")],
    close: { ms: T0 + 96 * MIN, trusted: true },
  });
  assert.equal(d.measured, true);
  assert.equal(d.active_seconds, 21 * 60);
  assert.equal(d.wall_seconds, 96 * 60);
  assert.equal(d.agent_busy_seconds, 19 * 60);
});

test("a task left open overnight ends at its last activity, not at the next-morning close", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(0, "prompt"), at(30, "tool"), at(60, "stop")],
    close: { ms: T0 + 16 * 60 * MIN, trusted: true },
  });
  assert.equal(d.wall_seconds, 60 * 60);
  assert.equal(d.active_seconds, 60 * 60);
  assert.equal(d.last_active_ms, T0 + 60 * MIN);
});

test("an overlapping subagent span adds no double-counted time", () => {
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
  assert.equal(d.active_seconds, 30 * 60);
});

test("a long agent turn with no events in between is busy, so it stays active", () => {
  const d = computeDurations({ startedMs: T0, events: [at(0, "prompt"), at(40, "stop")] });
  assert.equal(d.active_seconds, 40 * 60);
  assert.equal(d.agent_busy_seconds, 40 * 60);
});

test("a turn with a lost stop ends at its last event, so the next prompt cannot inflate it", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(0, "prompt"), at(8, "tool"), at(120, "prompt"), at(125, "stop")],
  });
  assert.equal(d.agent_busy_seconds, (8 + 5) * 60);
  assert.equal(d.active_seconds, (8 + 5) * 60);
  assert.equal(d.wall_seconds, 125 * 60);
});

test("a tool span that began before the clock started is clipped to the start", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(2, "tool", { span_start_ms: T0 - 10 * MIN })],
  });
  assert.equal(d.active_seconds, 2 * 60);
  assert.equal(d.first_active_ms, T0);
});

test("without hook events active is unknown and a trusted close sets the wall", () => {
  const d = computeDurations({
    startedMs: T0,
    events: [at(10, "heartbeat")],
    close: { ms: T0 + 40 * MIN, trusted: true },
  });
  assert.equal(d.measured, false);
  assert.equal(d.active_seconds, null);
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
  const d = computeDurations({ startedMs: T0, events: [{ ts_ms: T0 + 61_999, source: "tool" }] });
  assert.equal(d.active_seconds, 61);
  assert.equal(formatHms(d.active_seconds), "00:01:01");
  assert.equal(formatHms(90061), "25:01:01");
  assert.equal(formatHms(null), null);
});
