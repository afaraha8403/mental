/**
 * Per-task duration math for Mental Track. Pure functions: no database, no clock.
 *
 * Raw activity events are the source of truth. Active, agent-busy and wall
 * seconds are always recomputed from them, so a new idle threshold never
 * needs a migration.
 */

/** Default idle gap in seconds. A longer gap between two events pauses active time. */
export const DEFAULT_IDLE_SECONDS = 300;

/**
 * Activity sources that host hooks write. Only these make active time measurable.
 * `heartbeat` and `manual` come from agent CLI calls, which are too sparse to measure active time.
 */
export const HOOK_SOURCES = new Set(["prompt", "tool", "subagent_start", "subagent_end", "stop"]);

/** Every activity source the `activity` table accepts. */
export const ACTIVITY_SOURCES = new Set([...HOOK_SOURCES, "heartbeat", "manual"]);

/**
 * Format seconds as `HH:MM:SS`. Hours do not wrap at 24.
 * @param {number | null | undefined} seconds
 * @returns {string | null} null when seconds is null or undefined
 */
export function formatHms(seconds) {
  if (seconds == null) return null;
  const n = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = n % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Total length of the union of segments, in milliseconds. Overlaps count once.
 * @param {Array<[number, number]>} segments
 */
function unionMs(segments) {
  const sorted = segments.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let curStart = null;
  let curEnd = null;
  for (const [a, b] of sorted) {
    if (curEnd == null || a > curEnd) {
      if (curEnd != null) total += curEnd - curStart;
      curStart = a;
      curEnd = b;
    } else if (b > curEnd) {
      curEnd = b;
    }
  }
  if (curEnd != null) total += curEnd - curStart;
  return total;
}

/**
 * Spans where the agent was busy, clipped to start at `startedMs`.
 * - An event with `span_start_ms` is its own span (a tool or subagent run with a known duration).
 * - `prompt` opens a turn and the next `stop` closes it. A turn with no `stop` (lost event,
 *   interrupt) ends at its last event before the next `prompt`, so a lost stop cannot inflate time.
 * - `subagent_start` and `subagent_end` pair by `agent_id`. A subagent with no end ends at its last event.
 * @param {ActivityEvent[]} events sorted by ts_ms, all at or after startedMs
 * @param {number} startedMs
 * @returns {Array<[number, number]>}
 */
function busySpans(events, startedMs) {
  /** @type {Array<[number, number]>} */
  const spans = [];
  for (const e of events) {
    if (Number.isFinite(e.span_start_ms) && e.span_start_ms < e.ts_ms) {
      spans.push([Math.max(e.span_start_ms, startedMs), e.ts_ms]);
    }
  }

  let turnStart = null;
  let turnLast = null;
  for (const e of events) {
    if (e.agent_id) continue;
    if (e.source === "prompt") {
      if (turnStart != null && turnLast > turnStart) spans.push([turnStart, turnLast]);
      turnStart = e.ts_ms;
      turnLast = e.ts_ms;
    } else if (turnStart != null && e.source === "stop") {
      spans.push([turnStart, e.ts_ms]);
      turnStart = null;
    } else if (turnStart != null) {
      turnLast = e.ts_ms;
    }
  }
  if (turnStart != null && turnLast > turnStart) spans.push([turnStart, turnLast]);

  /** @type {Map<string, { start: number, last: number }>} */
  const open = new Map();
  for (const e of events) {
    if (!e.agent_id) continue;
    if (e.source === "subagent_start") {
      open.set(e.agent_id, { start: e.ts_ms, last: e.ts_ms });
      continue;
    }
    const run = open.get(e.agent_id);
    if (!run) continue;
    if (e.source === "subagent_end") {
      spans.push([run.start, e.ts_ms]);
      open.delete(e.agent_id);
    } else {
      run.last = e.ts_ms;
    }
  }
  for (const run of open.values()) {
    if (run.last > run.start) spans.push([run.start, run.last]);
  }
  return spans;
}

/**
 * @typedef {object} ActivityEvent
 * @property {number} ts_ms Event time, UTC epoch milliseconds.
 * @property {string} source One of ACTIVITY_SOURCES.
 * @property {number | null} [span_start_ms] Start of a run that ended at ts_ms (tool or subagent duration).
 * @property {string | null} [agent_id] Subagent id; null or absent on the main thread.
 */

/**
 * @typedef {object} DurationResult
 * @property {boolean} measured True when at least one hook event exists, so active time is known.
 * @property {number | null} active_seconds Null when not measured.
 * @property {number | null} agent_busy_seconds Null when not measured.
 * @property {number} wall_seconds Task start to its effective end.
 * @property {number} first_active_ms
 * @property {number} last_active_ms Effective end: the last activity, or the close time when the close counts.
 */

/**
 * Compute active, agent-busy and wall time for one task interval.
 *
 * Active time is the union of busy spans and of every gap between consecutive
 * events that is at most `idleSeconds` long. A longer gap adds nothing, and the
 * last event gets no tail credit. Wall time runs from the start to the effective end.
 *
 * The close counts as activity when it falls within one idle gap of the last
 * activity. With no hook events (nothing measured), a `trusted` close also
 * counts: an agent or person ran stop on a clock that was not stale.
 * A stale close counts only within one idle gap. Pass `close: null` for an
 * automatic close (another command closed a leftover): it never extends the task.
 *
 * @param {{
 *   startedMs: number,
 *   events?: ActivityEvent[],
 *   idleSeconds?: number,
 *   close?: { ms: number, trusted: boolean } | null,
 * }} input
 * @returns {DurationResult}
 * @example
 * computeDurations({ startedMs: 0, events: [{ ts_ms: 60_000, source: "tool" }] })
 * // → { measured: true, active_seconds: 60, wall_seconds: 60, ... }
 */
export function computeDurations({ startedMs, events = [], idleSeconds = DEFAULT_IDLE_SECONDS, close = null }) {
  const idleMs = Math.max(0, Number(idleSeconds) || 0) * 1000;
  const sorted = events
    .filter((e) => Number.isFinite(e?.ts_ms) && e.ts_ms >= startedMs)
    .sort((a, b) => a.ts_ms - b.ts_ms);
  const measured = sorted.some((e) => HOOK_SOURCES.has(e.source));
  const spans = busySpans(sorted, startedMs);

  const points = [startedMs, ...sorted.map((e) => e.ts_ms), ...spans.map(([a]) => a)].sort((a, b) => a - b);
  /** @type {Array<[number, number]>} */
  const gaps = [];
  for (let i = 1; i < points.length; i++) {
    if (points[i] - points[i - 1] <= idleMs) gaps.push([points[i - 1], points[i]]);
  }

  const lastActive = points[points.length - 1];
  let endMs = lastActive;
  if (close && Number.isFinite(close.ms) && close.ms > lastActive) {
    // Stored ISO strings carry whole seconds, so allow under one second of rounding.
    const near = close.ms - lastActive < idleMs + 1000;
    if (near) {
      gaps.push([lastActive, close.ms]);
      endMs = close.ms;
    } else if (!measured && close.trusted) {
      endMs = close.ms;
    }
  }

  const firstActive = sorted.length ? Math.min(sorted[0].ts_ms, ...spans.map(([a]) => a)) : startedMs;
  return {
    measured,
    active_seconds: measured ? Math.floor(unionMs([...gaps, ...spans]) / 1000) : null,
    agent_busy_seconds: measured ? Math.floor(unionMs(spans) / 1000) : null,
    wall_seconds: Math.floor((endMs - startedMs) / 1000),
    first_active_ms: firstActive,
    last_active_ms: endMs,
  };
}
