import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { spawnSync } from "node:child_process";
import { CLI, git, gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";
import {
  TIME_DB,
  TOOL_PING_DEBOUNCE_MS,
  assertExportOutPath,
  backupTimeDb,
  openTimeDb,
  recordHookActivity,
  timeDbPath,
} from "../bin/lib/time.mjs";
import { importLegacyBundle } from "../bin/lib/import-legacy.mjs";
import { copyOkfTree } from "../bin/lib/okf.mjs";

function parseOk(r, label) {
  assert.equal(r.status, 0, `${label}: ${r.stderr || r.stdout}`);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true, `${label}: ${JSON.stringify(body.error || body)}`);
  return body;
}

function parseErr(r, label) {
  assert.notEqual(r.status, 0, `${label} should fail: ${r.stdout}`);
  return JSON.parse(r.stdout);
}

function enableTrack(home, root) {
  parseOk(mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]), "seed");
  parseOk(mental(home, root, ["option", "track", "on", "--json"]), "option track on");
}

function ageLastSeen(root, id, iso) {
  const opened = openTimeDb(timeDbPath(root), { write: true });
  assert.equal(opened.ok, true, opened.error?.message);
  opened.db.prepare("UPDATE intervals SET last_seen_at = ? WHERE id = ?").run(iso, id);
  opened.db.close();
}

function getRow(root, id) {
  const opened = openTimeDb(timeDbPath(root), { write: false });
  const row = opened.db.prepare("SELECT * FROM intervals WHERE id = ?").get(id);
  opened.db.close();
  return row;
}

test("same-day start is ensure-running; title amends; one sit-down clock", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const a = parseOk(
    mental(home, root, ["track", "start", "--json", "--via", "cursor", "--title-internal", "Task A"]),
    "start A",
  );
  assert.equal(a.data.ensured, false);
  const b = parseOk(
    mental(home, root, ["track", "start", "--json", "--via", "claude-code", "--title-internal", "Task B"]),
    "start B",
  );
  assert.equal(b.data.ensured, true);
  assert.equal(a.data.id, b.data.id);
  assert.equal(b.data.title_internal, "Task B");
  assert.equal(b.data.started, a.data.started);
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const prior = getRow(slice, a.data.id);
  assert.equal(prior.status, "running");
  assert.equal(prior.via, "cursor");
  const glance = parseOk(mental(home, root, ["track", "--json"]), "glance");
  assert.equal(glance.data.running.length, 1);
  assert.equal(glance.data.running[0].id, a.data.id);
  const stopped = parseOk(mental(home, root, ["track", "stop", "--json"]), "stop focused");
  assert.equal(stopped.data.stopped.length, 1);
  assert.equal(stopped.data.stopped[0].id, b.data.id);
  const after = parseOk(mental(home, root, ["track", "--json"]), "glance empty");
  assert.equal(after.data.running.length, 0);
});

test("--new starts a second clock; ensure-running keeps both continuable", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const a = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Acme"]),
    "start Acme",
  );
  const b = parseOk(
    mental(home, root, [
      "track",
      "start",
      "--json",
      "--new",
      "--title-internal",
      "Internal",
      "--title-external",
      "Platform maintenance",
    ]),
    "start --new",
  );
  assert.equal(b.data.ensured, false);
  assert.notEqual(a.data.id, b.data.id);
  assert.notEqual(a.data.task_id, b.data.task_id);
  assert.equal(b.data.title_external, "Platform maintenance");
  const glance = parseOk(mental(home, root, ["track", "--json"]), "two clocks");
  assert.equal(glance.data.running.length, 2);
  assert.equal(glance.data.overlap.length, 0);
  const ping = parseOk(mental(home, root, ["track", "start", "--json", "--via", "claude-code"]), "ensure");
  assert.equal(ping.data.ensured, true);
  assert.equal(ping.data.id, b.data.id);
  const labeled = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-external", "Invoice line"]),
    "ensure external",
  );
  assert.equal(labeled.data.ensured, true);
  assert.equal(labeled.data.id, b.data.id);
  assert.equal(labeled.data.title_external, "Invoice line");
  const still = parseOk(mental(home, root, ["track", "--json"]), "still two");
  assert.equal(still.data.running.length, 2);
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  assert.equal(getRow(slice, a.data.id).status, "running");
  assert.equal(getRow(slice, b.data.id).status, "running");
});

test("extra running row on the same task is closed at its last activity, never at now", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const a = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Keep"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const extraId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const lastSeen = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db
    .prepare(
      `INSERT INTO intervals (
        id, type, status, title_internal, title_external, body_internal, body_external,
        project_name, started, stopped, last_seen_at, focused, against, via, timestamp,
        task_id, stale_stop, discarded, needs_user, needs_external
      ) VALUES (?, 'Time', 'running', 'Dup', '', '', '', '', ?, NULL, ?, 0, '', '', ?, ?, 0, 0, 0, 0)`,
    )
    .run(extraId, a.data.started, lastSeen, a.data.timestamp || lastSeen, a.data.task_id);
  opened.db.close();
  const ping = parseOk(mental(home, root, ["track", "start", "--json"]), "ensure extras");
  assert.equal(ping.data.ensured, true);
  assert.equal(ping.data.id, a.data.id);
  const extra = getRow(slice, extraId);
  assert.equal(extra.status, "stopped");
  // last_seen predates started here, so the last activity is the start itself.
  assert.equal(extra.stopped, a.data.started);
  assert.equal(extra.wall_seconds, 0);
  const glance = parseOk(mental(home, root, ["track", "--json"]), "one runner");
  assert.equal(glance.data.running.length, 1);
});

test("stop --billable records less than wall; --user is an alias; JSON has billable", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Invoice"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const startedAt = new Date(Date.now() - 90 * 60 * 1000).toISOString();
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db.prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?").run(
    startedAt,
    startedAt,
    started.data.id,
  );
  opened.db.close();
  const both = parseErr(
    mental(home, root, ["track", "stop", "--json", "--billable", "1:00", "--user", "0:30"]),
    "both flags",
  );
  assert.match(both.error.message, /not both/);
  const stopped = parseOk(
    mental(home, root, ["track", "stop", "--json", "--billable", "1:00"]),
    "stop billable",
  );
  assert.equal(stopped.data.stopped[0].billable, "1:00");
  assert.equal(stopped.data.stopped[0].user, "1:00");
  assert.ok((stopped.data.stopped[0].wall_minutes || 0) >= 89);
});

test("schema migration preserves legacy user hours as billable", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Legacy"]),
    "start",
  );
  parseOk(mental(home, root, ["track", "stop", "--json"]), "stop");
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db.exec("ALTER TABLE intervals DROP COLUMN billable");
  opened.db.exec("ALTER TABLE intervals DROP COLUMN billable_minutes");
  opened.db.prepare("UPDATE meta SET value = '1' WHERE key = 'schema'").run();
  opened.db.close();

  const migrated = openTimeDb(timeDbPath(slice), { write: true });
  const row = migrated.db
    .prepare('SELECT "user", user_minutes, billable, billable_minutes FROM intervals WHERE id = ?')
    .get(started.data.id);
  migrated.db.close();
  assert.equal(row.billable, row.user);
  assert.equal(row.billable_minutes, row.user_minutes);
});

test("start without --title-internal uses Session", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(mental(home, root, ["track", "start", "--json"]), "start default title");
  assert.equal(started.data.ensured, false);
  assert.equal(started.data.title_internal, "Session");
  assert.equal(started.data.project_name, basename(root));
});

test("missing customer copy surfaces a structured review; supplied copy does not", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Private wording"]), "start");
  const missing = parseOk(mental(home, root, ["track", "stop", "--json"]), "stop missing copy");
  assert.equal(missing.data.review.kind, "customer-copy");
  assert.equal(missing.data.review.interval_ids.length, 1);
  assert.equal(missing.data.review.questions.length, 1);
  assert.equal(missing.data.review.questions[0].id, "customer-copy-action");
  assert.equal(missing.data.review.questions[0].allow_multiple, false);
  assert.equal(missing.data.review.questions[0].options[0].id, "generate");
  assert.match(missing.data.review.questions[0].options[0].label, /\(Recommended\)$/);
  const blockedOut = join(home, "blocked-customer.csv");
  const blocked = parseErr(
    mental(home, root, ["track", "export", "--json", "--external", "--out", blockedOut]),
    "export missing copy",
  );
  assert.equal(blocked.error.code, "needs-customer-copy");
  assert.equal(blocked.error.review.kind, "customer-copy");
  assert.equal(existsSync(blockedOut), false);
  parseOk(
    mental(home, root, [
      "track",
      "amend",
      "--json",
      "--id",
      missing.data.stopped[0].id,
      "--title-external",
      "Authentication investigation",
      "--body-external",
      "Investigated authentication behavior and documented the resulting improvements.",
    ]),
    "amend generated copy",
  );

  parseOk(
    mental(home, root, [
      "track",
      "start",
      "--json",
      "--title-internal",
      "Private details",
      "--body-internal",
      "Internal implementation notes.",
      "--title-external",
      "Authentication improvements",
      "--body-external",
      "Improved login reliability and error handling.",
    ]),
    "start with copy",
  );
  const complete = parseOk(mental(home, root, ["track", "stop", "--json"]), "stop with copy");
  assert.equal(complete.data.review, undefined);
  assert.equal(complete.data.stopped[0].title_external, "Authentication improvements");
  assert.equal(complete.data.stopped[0].body_external, "Improved login reliability and error handling.");
});

test("heartbeat pings focused last_seen; glance is not a ping", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const a = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Focused"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const old = "2026-08-28T10:00:00-04:00";
  ageLastSeen(slice, a.data.id, old);
  parseOk(mental(home, root, ["heartbeat", "--json"]), "heartbeat");
  assert.notEqual(getRow(slice, a.data.id).last_seen_at, old, "focused heartbeat refreshes last_seen");
  ageLastSeen(slice, a.data.id, old);
  parseOk(mental(home, root, ["track", "--json"]), "glance");
  assert.equal(getRow(slice, a.data.id).last_seen_at, old, "glance is not a focus ping");
});

function todayYmd() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function ageInterval(slice, id, { startedAgoMs, lastSeenAgoMs }) {
  const startedAt = new Date(Date.now() - startedAgoMs).toISOString();
  const lastSeen = new Date(Date.now() - lastSeenAgoMs).toISOString();
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db
    .prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?")
    .run(startedAt, lastSeen, id);
  opened.db.close();
}

test("stale stop ends wall at the last activity and flags stale_stop; --accept-stale is a no-op on --json", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Forgot"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  ageInterval(slice, started.data.id, { startedAgoMs: 4 * 3600 * 1000, lastSeenAgoMs: 3 * 3600 * 1000 });
  const glance = parseOk(mental(home, root, ["track", "--json"]), "glance stale");
  const row = glance.data.running[0];
  assert.equal(row.stale, true);
  const accept = parseOk(
    mental(home, root, ["track", "stop", "--json", "--accept-stale"]),
    "accept-stale json",
  );
  assert.equal(accept.data.stopped[0].stale_stop, true);
  assert.equal(accept.data.stopped[0].wall_minutes, 60);
  assert.equal(accept.data.stopped[0].user, accept.data.stopped[0].wall);
});

test("report includes a running interval with live wall instead of a silent zero", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Open clock"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  ageInterval(slice, started.data.id, { startedAgoMs: 7 * 3600 * 1000, lastSeenAgoMs: 3 * 3600 * 1000 });
  // The clock started 7 hours ago, which is yesterday shortly after midnight;
  // the range starts on the start's day so the whole interval is in it.
  const p = (n) => String(n).padStart(2, "0");
  const s = new Date(Date.now() - 7 * 3600 * 1000 - 60_000);
  const since = `${s.getFullYear()}-${p(s.getMonth() + 1)}-${p(s.getDate())}`;
  const report = parseOk(
    mental(home, root, ["track", "report", "--json", "--since", since, "--until", todayYmd()]),
    "report running",
  );
  assert.equal(typeof report.data.wall_minutes, "number");
  assert.ok(report.data.wall_minutes >= 7 * 60 - 1);
  assert.equal(report.data.running, 1);
  assert.ok(report.data.running_minutes >= 7 * 60 - 1);
  assert.equal(report.data.rows.length, 1);
  assert.equal(report.data.rows[0].id, started.data.id);
  assert.equal(report.data.rows[0].status, "running");
  assert.equal(typeof report.data.rows[0].wall_minutes, "number");
  const all = parseOk(
    mental(home, root, ["track", "report", "--all", "--json", "--since", since, "--until", todayYmd()]),
    "report --all running",
  );
  assert.equal(all.data.chunks.length, 1);
  assert.equal(typeof all.data.chunks[0].report.wall_minutes, "number");
  assert.ok(all.data.chunks[0].report.wall_minutes >= 7 * 60 - 1);
  assert.equal(all.data.chunks[0].report.running, 1);
});

test("empty report always includes wall_minutes and running: 0", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const report = parseOk(mental(home, root, ["track", "report", "--json"]), "empty report");
  assert.equal(report.data.rows.length, 0);
  assert.equal(report.data.wall_minutes, 0);
  assert.equal(report.data.running, 0);
  assert.equal(report.data.running_minutes, 0);
});

test("doctor warns on a stale running interval with idle duration; fresh running stays info", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Still going"]),
    "start",
  );
  let doc = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  let hit = doc.data.checks.find((c) => c.id === "time-running");
  assert.ok(hit);
  assert.equal(hit.ok, true);
  assert.equal(hit.level, "info");
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  ageInterval(slice, started.data.id, { startedAgoMs: 7 * 3600 * 1000, lastSeenAgoMs: 3 * 3600 * 1000 + 50 * 60 * 1000 });
  doc = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  hit = doc.data.checks.find((c) => c.id === "time-running");
  assert.ok(hit);
  assert.equal(hit.ok, false);
  assert.equal(hit.level, "warn");
  assert.match(hit.message, /idle 3:\d{2}/);
  const timeProblems = doc.data.checks.filter((c) => c.id === "time-running" && !c.ok && c.level === "error");
  assert.equal(timeProblems.length, 0);
});

test("stop --billable suggested uses glance suggested_billable, not wall", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Agent idle"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  ageInterval(slice, started.data.id, { startedAgoMs: 7 * 3600 * 1000, lastSeenAgoMs: 1 * 3600 * 1000 });
  const glance = parseOk(mental(home, root, ["track", "--json"]), "glance");
  const suggested = glance.data.running[0].suggested_billable;
  const stopped = parseOk(
    mental(home, root, ["track", "stop", "--json", "--billable", "suggested"]),
    "stop suggested",
  );
  assert.equal(stopped.data.stopped[0].billable, suggested);
  assert.notEqual(stopped.data.stopped[0].billable, stopped.data.stopped[0].wall);
  assert.ok((stopped.data.stopped[0].wall_minutes || 0) >= 7 * 60 - 1);
  assert.ok((stopped.data.stopped[0].billable_minutes || 0) >= 6 * 60 - 1);
  assert.ok((stopped.data.stopped[0].billable_minutes || 0) <= 6 * 60 + 1);
});

test("false start discard is excluded from report", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "False start"]), "start");
  parseOk(mental(home, root, ["track", "discard", "--json"]), "discard");
  const report = parseOk(mental(home, root, ["track", "report", "--json"]), "report");
  assert.equal(report.data.rows.length, 0);
});

test("park stops the focused runner after ensure-running kept one clock", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Keep"]), "start A");
  const b = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Park me"]),
    "start B",
  );
  parseOk(mental(home, root, ["park", "--json", "--resume", "Continue after hop"]), "park");
  const glance = parseOk(mental(home, root, ["track", "--json"]), "glance");
  assert.equal(glance.data.running.length, 0);
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  assert.equal(getRow(slice, b.data.id).status, "stopped");
  assert.ok(getRow(slice, b.data.id).user);
});

test("stop --all from --json does not require --user when a runner is stale", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const a = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Stale one"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const startedAt = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
  const lastSeen = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db
    .prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?")
    .run(startedAt, lastSeen, a.data.id);
  opened.db.close();
  const all = parseOk(mental(home, root, ["track", "stop", "--all", "--json"]), "stop --all json");
  assert.equal(all.data.stopped.length, 1);
  assert.equal(all.data.stopped[0].user, all.data.stopped[0].wall);
});

test("heartbeat JSON has compact track; TTY heartbeat and pulse have no hours", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Secret title"]), "start");
  const hb = parseOk(mental(home, root, ["heartbeat", "--json"]), "hb json");
  assert.equal(hb.data.track.enabled, true);
  assert.equal(hb.data.track.unclocked, false);
  assert.equal(hb.data.track.runningCount, 1);
  assert.equal(typeof hb.data.track.running[0].id, "string");
  assert.equal(hb.data.track.running[0].title_internal, undefined);
  assert.equal(hb.data.track.running[0].wall, undefined);
  const tty = mental(home, root, ["heartbeat"]);
  assert.equal(tty.status, 0, tty.stderr || tty.stdout);
  assert.doesNotMatch(tty.stdout, /Secret title/);
  assert.doesNotMatch(tty.stdout, /\bwall\b/);
  const pulse = parseOk(mental(home, root, ["pulse", "--json"]), "pulse");
  assert.equal(pulse.data.projects[0].wall, undefined);
  assert.equal(pulse.data.projects[0].track, undefined);
  const pulseTty = mental(home, root, ["pulse"]);
  assert.doesNotMatch(pulseTty.stdout, /\bwall\b/);
  assert.doesNotMatch(pulseTty.stdout, /Secret title/);
});

test("heartbeat unclocked is true after a hop today with no interval", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const before = parseOk(mental(home, root, ["heartbeat", "--json"]), "hb before start");
  assert.equal(before.data.track.enabled, true);
  assert.equal(before.data.track.unclocked, true);
  parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Clocked"]), "start");
  const after = parseOk(mental(home, root, ["heartbeat", "--json"]), "hb after start");
  assert.equal(after.data.track.unclocked, false);
});

test("last_seen matching started is not never-started; stop still sets billable = wall", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "No later ping"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const startedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db
    .prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?")
    .run(startedAt, startedAt, started.data.id);
  opened.db.close();
  const stopped = parseOk(mental(home, root, ["track", "stop", "--json"]), "stop no ping");
  assert.equal(stopped.data.stopped[0].needs_user, false);
  assert.equal(stopped.data.stopped[0].user, stopped.data.stopped[0].wall);
  assert.ok((stopped.data.stopped[0].wall_minutes || 0) >= 4);
});

test("assertExportOutPath treats dest under git root as inside after canonicalize", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  const inside = assertExportOutPath("timesheet.csv", { cwd: root, gitRoot: root });
  assert.equal(inside.ok, false);
  assert.match(inside.error.message, /outside the git worktree/);
  const outside = assertExportOutPath(join(home, "invoice.csv"), { cwd: root, gitRoot: root });
  assert.equal(outside.ok, true);
});

test("export --external strips internal columns; --out inside repo is usage", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  parseOk(
    mental(home, root, [
      "track",
      "start",
      "--json",
      "--title-internal",
      "WIP ticket slang",
      "--project-name",
      "Acme",
    ]),
    "start",
  );
  parseOk(
    mental(home, root, [
      "track",
      "stop",
      "--json",
      "--title-external",
      "Auth callback",
      "--body-external",
      "Shipped login.",
    ]),
    "stop",
  );
  const inside = parseErr(
    mental(home, root, ["track", "export", "--json", "--external", "--out", "timesheet.csv"]),
    "export in repo",
  );
  assert.match(inside.error.message, /outside the git worktree/);
  const out = join(home, "invoice.csv");
  parseOk(
    mental(home, root, [
      "track",
      "export",
      "--json",
      "--external",
      "--project",
      "Acme",
      "--out",
      out,
    ]),
    "export ok",
  );
  const csv = readFileSync(out, "utf8");
  assert.match(csv, /title_external/);
  assert.doesNotMatch(csv, /title_internal/);
  assert.doesNotMatch(csv, /WIP ticket/);
  assert.match(csv, /Auth callback/);
  const header = csv.split("\n")[0];
  assert.match(header, /^date,/);
  assert.match(header, /billable/);
  assert.doesNotMatch(header, /(^|,)user(,|$)/);
  assert.doesNotMatch(csv, /stale_stop/);
  assert.doesNotMatch(csv, /against/);
});

test("doctor exit 3 if time.sqlite is git-tracked", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  writeFileSync(join(root, "time.sqlite"), "not-a-db\n");
  git(root, ["add", "time.sqlite"], home);
  git(root, ["commit", "-m", "accidentally track hours"], home);
  const doc = mental(home, root, ["doctor", "--json"]);
  assert.equal(doc.status, 3, doc.stdout);
  const body = JSON.parse(doc.stdout);
  const hit = body.data.checks.find((c) => c.id === "time-git");
  assert.ok(hit);
  assert.equal(hit.ok, false);
});

test("copyOkfTree uses sqlite backup not live cp; leftover ingest copies time.sqlite", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Migrating"]), "start");
  parseOk(
    mental(home, root, ["track", "stop", "--json", "--title-external", "Migration work"]),
    "stop",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  assert.equal(existsSync(join(slice, TIME_DB)), true);
  const dest = join(home, "copied-bundle");
  mkdirSync(dest, { recursive: true });
  const copied = copyOkfTree(slice, dest);
  assert.ok(copied.includes(TIME_DB));
  assert.equal(existsSync(join(dest, TIME_DB)), true);
  const again = copyOkfTree(slice, dest);
  assert.equal(again.includes(TIME_DB), false, "refuse overwrite dest hours");

  const leftover = join(root, ".mental");
  mkdirSync(leftover, { recursive: true });
  writeFileSync(
    join(leftover, "notes-only.md"),
    `---
type: Note
title: leftover note
timestamp: 2026-08-20T12:00:00Z
status: active
---
# leftover
`,
  );
  const ingestDest = join(home, "ingest-dest");
  mkdirSync(ingestDest, { recursive: true });
  backupTimeDb(join(slice, TIME_DB), join(leftover, TIME_DB));
  const imported = importLegacyBundle(leftover, ingestDest);
  assert.ok(imported.copied.includes(TIME_DB), JSON.stringify(imported));
  assert.equal(existsSync(join(ingestDest, TIME_DB)), true);
});

test("invalid h:mm is usage; user cannot exceed wall", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Bounds"]), "start");
  const bad = parseErr(mental(home, root, ["track", "stop", "--json", "--user", "1:60"]), "1:60");
  assert.equal(bad.error.code, "usage");
  const over = parseErr(mental(home, root, ["track", "stop", "--json", "--billable", "99:00"]), "over wall");
  assert.match(over.error.message, /billable must be <= wall/);
});

function shiftIsoDate(iso, dayDelta) {
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})(.*)$/);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + dayDelta);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}${m[4]}`;
}

test("new calendar day closes leftover at last_seen then starts a new interval", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const a = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Friday"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const startedY = shiftIsoDate(a.data.started, -1);
  const lastY = startedY;
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db
    .prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?")
    .run(startedY, lastY, a.data.id);
  opened.db.close();
  const b = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Monday"]),
    "start next day",
  );
  assert.equal(b.data.ensured, false);
  assert.notEqual(a.data.id, b.data.id);
  const old = getRow(slice, a.data.id);
  assert.equal(old.status, "stopped");
  assert.equal(old.stopped, lastY);
  assert.equal(old.user, old.wall);
  assert.equal(old.wall_minutes, 0);
  const glance = parseOk(mental(home, root, ["track", "--json"]), "glance");
  assert.equal(glance.data.running.length, 1);
  assert.equal(glance.data.running[0].id, b.data.id);
});

test("12h started cap closes at last_seen then starts a new interval", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const a = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Long day"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const startedAt = new Date(Date.now() - 13 * 3600 * 1000).toISOString();
  const lastSeen = new Date(Date.now() - 1 * 3600 * 1000).toISOString();
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db
    .prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?")
    .run(startedAt, lastSeen, a.data.id);
  opened.db.close();
  const b = parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Next"]), "start after cap");
  assert.equal(b.data.ensured, false);
  assert.notEqual(a.data.id, b.data.id);
  const old = getRow(slice, a.data.id);
  assert.equal(old.status, "stopped");
  assert.equal(old.stopped, lastSeen);
  assert.ok((old.wall_minutes || 0) >= 11 * 60);
  assert.ok((old.wall_minutes || 0) <= 13 * 60);
});

test("heartbeat does not ping a leftover from another day; TTY heartbeat does not start", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const beforeStart = parseOk(mental(home, root, ["track", "--json"]), "glance none");
  assert.equal(beforeStart.data.running.length, 0);
  const tty = mental(home, root, ["heartbeat"]);
  assert.equal(tty.status, 0, tty.stderr || tty.stdout);
  const stillNone = parseOk(mental(home, root, ["track", "--json"]), "glance after tty hb");
  assert.equal(stillNone.data.running.length, 0);

  const a = parseOk(
    mental(home, root, ["track", "start", "--json", "--title-internal", "Leftover"]),
    "start",
  );
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const startedY = shiftIsoDate(a.data.started, -1);
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db
    .prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?")
    .run(startedY, startedY, a.data.id);
  opened.db.close();
  parseOk(mental(home, root, ["heartbeat", "--json"]), "hb leftover");
  assert.equal(getRow(slice, a.data.id).last_seen_at, startedY);
});

test("track glance --json omits history and stays under the agent stdout cap", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  assert.equal(opened.ok, true, opened.error?.message);
  const lastMonth = "2026-08-01T12:00:00-04:00";
  const blob = "x".repeat(400);
  const insert = opened.db.prepare(
    `INSERT INTO intervals (
      id, type, status, title_internal, title_external, body_internal, body_external,
      project_name, started, stopped, last_seen_at, focused, against, via, timestamp,
      task_id, stale_stop, discarded, needs_user, needs_external
    ) VALUES (?, 'Time', 'stopped', ?, ?, ?, ?, 'Acme', ?, ?, ?, 0, '', '', ?, ?, 0, 0, 0, 0)`,
  );
  for (let i = 0; i < 50; i++) {
    const id = randomUUID();
    const taskId = randomUUID();
    insert.run(id, `History ${i}`, `Customer ${i}`, blob, blob, lastMonth, lastMonth, lastMonth, lastMonth, taskId);
  }
  opened.db.close();

  const glance = mental(home, root, ["track", "--json"]);
  assert.equal(glance.status, 0, glance.stderr || glance.stdout);
  JSON.parse(glance.stdout);
  assert.ok(Buffer.byteLength(glance.stdout, "utf8") < 16384, `glance bytes ${Buffer.byteLength(glance.stdout, "utf8")}`);
  const data = JSON.parse(glance.stdout).data;
  assert.equal("tasks" in data, false);
  assert.equal(data.taskCount, 50);
  assert.equal(data.intervalCount, 50);
  assert.equal(data.runningCount, 0);
  assert.equal(data.truncated, false);
  assert.ok(Array.isArray(data.running));
  assert.ok(Array.isArray(data.stoppedToday));
  assert.ok(Array.isArray(data.overlap));
  assert.doesNotMatch(glance.stdout, /"body_internal"/);

  const history = parseOk(mental(home, root, ["track", "--history", "--json"]), "history");
  assert.equal(history.data.tasks.length, 50);
  assert.equal("body_internal" in history.data.tasks[0].intervals[0], false);
  assert.equal("title_internal" in history.data.tasks[0].intervals[0], false);
  assert.equal(history.data.tasks[0].title_internal.startsWith("History"), true);
});

test("doctor warns time-unclocked when track is on and today has a hop but no clock", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  assert.equal(mental(home, root, ["install", "--json"]).status, 0);
  enableTrack(home, root);
  const doc = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  const hit = doc.data.checks.find((c) => c.id === "time-unclocked");
  assert.ok(hit, JSON.stringify(doc.data.checks.map((c) => c.id)));
  assert.equal(hit.ok, false);
  assert.equal(hit.level, "warn");
  assert.notEqual(doc.data.next?.command, "mental doctor --fix");
  parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Now"]), "start");
  const after = JSON.parse(mental(home, root, ["doctor", "--json"]).stdout);
  assert.equal(after.data.checks.some((c) => c.id === "time-unclocked"), false);
});

test("session-start hook never calls track start", () => {
  const hook = readFileSync(new URL("../hooks/session-start.sh", import.meta.url), "utf8");
  assert.doesNotMatch(hook, /track start/);
});

function addActivity(root, id, rows) {
  const opened = openTimeDb(timeDbPath(root), { write: true });
  assert.equal(opened.ok, true, opened.error?.message);
  const insert = opened.db.prepare(
    "INSERT INTO activity (interval_id, ts_ms, source, span_start_ms, agent_id) VALUES (?, ?, ?, ?, ?)",
  );
  for (const r of rows) insert.run(id, r.ts_ms, r.source, r.span_start_ms ?? null, r.agent_id ?? null);
  opened.db.close();
}

test("hook activity makes active time measured; billable defaults to wall; wall excludes the idle tail", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const row = measuredStop(home, root);
  assert.equal(row.billable, "1:35");
  assert.equal(row.wall, "1:35");
  assert.equal(row.precision, "second");
  assert.ok(Date.parse(row.closed_at) >= Date.parse(row.stopped));
});

test("option track-billable active bills the person's active time for that project only", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const set = parseOk(mental(home, root, ["option", "track-billable", "active", "--json"]), "billable active");
  assert.equal(set.data.action, "active");
  assert.equal(set.data.enabled, true);
  assert.equal(measuredStop(home, root).billable, "0:10");
  parseOk(mental(home, root, ["option", "track-billable", "wall", "--json"]), "billable wall");
  assert.equal(measuredStop(home, root).billable, "1:35");
  const bad = JSON.parse(mental(home, root, ["option", "track-billable", "on", "--json"]).stdout);
  assert.equal(bad.ok, false);
  assert.match(bad.error.message, /active\|wall/);
});

/**
 * Start a clock 110 minutes ago and add two measured turns, then stop it. The first turn is attended
 * (a 4-minute agent turn after a prompt); the second is a 10-minute run nobody sat through. Human
 * active time is 5 minutes, agent-busy time 14 and wall time 95.
 * @param {string} home
 * @param {string} root
 */
function measuredStop(home, root) {
  const started = parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Measured"]), "start");
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const t0 = Date.now() - 110 * 60 * 1000; // close lands 15 minutes after the last stop, past the idle gap
  const startedAt = new Date(t0).toISOString();
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  opened.db.prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?").run(startedAt, startedAt, started.data.id);
  opened.db.close();
  const min = 60 * 1000;
  addActivity(slice, started.data.id, [
    { ts_ms: t0 + 1 * min, source: "prompt" },
    { ts_ms: t0 + 5 * min, source: "stop" },
    { ts_ms: t0 + 85 * min, source: "prompt" },
    { ts_ms: t0 + 95 * min, source: "stop" },
  ]);
  const live = parseOk(mental(home, root, ["track", "--json"]), "glance live").data.running[0];
  assert.equal(live.wall_seconds, 95 * 60);
  // 5 minutes for the first turn, 5 for the 80-minute gap that ends in your prompt (capped at one
  // idle gap), and none for the 10-minute agent turn you did not stay for.
  assert.equal(live.active_seconds, 10 * 60);
  assert.equal(live.human_active_seconds, 10 * 60);
  assert.equal(live.human_active_hms, "00:10:00");
  const row = parseOk(mental(home, root, ["track", "stop", "--json"]), "stop").data.stopped[0];
  assert.equal(row.active_seconds, 10 * 60);
  assert.equal(row.human_active_seconds, 10 * 60);
  assert.equal(row.agent_busy_seconds, 14 * 60);
  assert.equal(row.wall_seconds, 95 * 60);
  assert.equal(row.wall_hms, "01:35:00");
  assert.equal(row.active_hms, "00:10:00");
  assert.equal(row.human_active_hms, "00:10:00");
  assert.equal(row.agent_busy_hms, "00:14:00");
  // Stored ISO strings carry whole seconds.
  assert.ok(Math.abs(Date.parse(row.stopped) - (t0 + 95 * min)) < 1000, row.stopped);
  return row;
}

test("schema 2 database migrates in place; old stopped rows report minute precision", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Old"]), "start");
  parseOk(mental(home, root, ["track", "stop", "--json"]), "stop");
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  for (const col of ["active_seconds", "wall_seconds", "agent_busy_seconds", "first_active_at", "last_active_at", "closed_at"]) {
    opened.db.exec(`ALTER TABLE intervals DROP COLUMN ${col}`);
  }
  opened.db.exec("DROP TABLE activity");
  opened.db.prepare("UPDATE meta SET value = '2' WHERE key = 'schema'").run();
  opened.db.prepare("UPDATE intervals SET wall = '1:30', wall_minutes = 90 WHERE id = ?").run(started.data.id);
  opened.db.close();

  const before = parseOk(mental(home, root, ["track", "report", "--json"]), "read-only report before migration");
  assert.equal(before.data.rows[0].wall_seconds, 5400);
  assert.equal(before.data.rows[0].precision, "minute");

  const reopened = openTimeDb(timeDbPath(slice), { write: true });
  const cols = new Set(reopened.db.prepare("PRAGMA table_info(intervals)").all().map((c) => c.name));
  const schema = reopened.db.prepare("SELECT value FROM meta WHERE key = 'schema'").get().value;
  const activity = reopened.db.prepare("SELECT name FROM sqlite_master WHERE name = 'activity'").get();
  reopened.db.close();
  assert.ok(cols.has("active_seconds") && cols.has("closed_at"));
  assert.equal(schema, "3");
  assert.ok(activity);
  const after = parseOk(mental(home, root, ["track", "report", "--json"]), "report after migration");
  assert.equal(after.data.rows[0].wall_seconds, 5400);
  assert.equal(after.data.rows[0].active_seconds, null);
  assert.equal(after.data.rows[0].precision, "minute");
});

test("heartbeat records a heartbeat activity row on the focused clock", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Beat"]), "start");
  parseOk(mental(home, root, ["heartbeat", "--json"]), "heartbeat");
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const opened = openTimeDb(timeDbPath(slice), { write: false });
  const rows = opened.db.prepare("SELECT source FROM activity WHERE interval_id = ?").all(started.data.id);
  opened.db.close();
  assert.ok(rows.some((r) => r.source === "heartbeat"), JSON.stringify(rows));
});

/**
 * Run `mental hooks activity` the way a host does: payload on stdin, and a working directory that is
 * NOT the project (Cursor runs user-level hooks from ~/.cursor), so the payload has to name it.
 * @param {string} home
 * @param {string} host
 * @param {string} source
 * @param {object} payload
 * @param {NodeJS.ProcessEnv} [extraEnv]
 */
function ping(home, host, source, payload, extraEnv = {}) {
  return spawnSync(process.execPath, [CLI, "hooks", "activity", host, source], {
    encoding: "utf8",
    cwd: home,
    env: { ...gitEnv(home), ...extraEnv },
    input: JSON.stringify(payload),
    timeout: 20000,
  });
}

function activityRows(slice, id) {
  const opened = openTimeDb(timeDbPath(slice), { write: false });
  const rows = opened.db
    .prepare("SELECT source, agent_id, ts_ms FROM activity WHERE interval_id = ? ORDER BY id")
    .all(id);
  opened.db.close();
  return rows;
}

/** A tracked project with one running clock, and where its time database lives. */
function runningClock() {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const started = parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Pinged"]), "start");
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  return { home, root, slice, id: started.data.id };
}

test("hook pings write activity rows on the focused clock, and Track then reads active time as measured", () => {
  const { home, root, slice, id } = runningClock();
  const before = parseOk(mental(home, root, ["track", "--json"]), "glance before").data.running[0];
  assert.equal(before.active_seconds, null, "no hook events yet, so nothing is measured");

  const claude = { cwd: root, session_id: "s1" };
  assert.equal(ping(home, "claude-code", "prompt", claude).status, 0);
  assert.equal(ping(home, "claude-code", "subagent_start", { ...claude, agent_id: "sub-1", agent_type: "Explore" }).status, 0);
  assert.equal(ping(home, "claude-code", "subagent_end", { ...claude, agent_id: "sub-1" }).status, 0);
  assert.equal(ping(home, "claude-code", "stop", claude).status, 0);

  const rows = activityRows(slice, id);
  assert.deepEqual(
    rows.map((r) => [r.source, r.agent_id]),
    [["prompt", null], ["subagent_start", "sub-1"], ["subagent_end", "sub-1"], ["stop", null]],
  );
  const after = parseOk(mental(home, root, ["track", "--json"]), "glance after").data.running[0];
  assert.equal(typeof after.active_seconds, "number");
  assert.equal(typeof after.human_active_seconds, "number");
  assert.equal(typeof after.agent_busy_seconds, "number");
  assert.match(after.human_active_hms, /^\d\d:\d\d:\d\d$/);
});

test("a hook ping refreshes last_seen so a long unattended run does not look stale", () => {
  const { home, slice, root, id } = runningClock();
  ageLastSeen(slice, id, new Date(Date.now() - 100 * 60 * 1000).toISOString());
  assert.equal(ping(home, "claude-code", "prompt", { cwd: root }).status, 0);
  assert.ok(Date.now() - Date.parse(getRow(slice, id).last_seen_at) < 60 * 1000);
});

test("tool pings are debounced; every other source is always recorded", () => {
  const { slice, id } = runningClock();
  const t0 = Date.now();
  const tool = (offsetMs) => recordHookActivity(slice, { source: "tool", now: new Date(t0 + offsetMs) });
  assert.equal(tool(0).recorded, true);
  assert.equal(tool(5_000).skipped, "debounced");
  assert.equal(tool(TOOL_PING_DEBOUNCE_MS - 1).skipped, "debounced");
  assert.equal(tool(TOOL_PING_DEBOUNCE_MS).recorded, true);
  // A prompt is never dropped, even right after a tool ping; a tool ping right after one is.
  assert.equal(recordHookActivity(slice, { source: "prompt", now: new Date(t0 + TOOL_PING_DEBOUNCE_MS + 1) }).recorded, true);
  assert.equal(tool(TOOL_PING_DEBOUNCE_MS + 2).skipped, "debounced");
  assert.deepEqual(activityRows(slice, id).map((r) => r.source), ["tool", "tool", "prompt"]);
});

test("a hook ping fails open: tracking off, no clock, a stopped clock and an unknown source all exit 0 and write nothing", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  parseOk(mental(home, root, ["journal", "--json", "--title", "Seed", "--resume", "Continue"]), "seed");
  const off = ping(home, "claude-code", "prompt", { cwd: root });
  assert.equal(off.status, 0);
  assert.equal(off.stdout, "");
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  assert.equal(existsSync(timeDbPath(slice)), false, "tracking off never creates time.sqlite");

  parseOk(mental(home, root, ["option", "track", "on", "--json"]), "track on");
  assert.equal(ping(home, "claude-code", "prompt", { cwd: root }).status, 0);
  assert.equal(existsSync(timeDbPath(slice)), false, "tracking on with no clock still creates nothing");

  const started = parseOk(mental(home, root, ["track", "start", "--json"]), "start");
  parseOk(mental(home, root, ["track", "stop", "--json"]), "stop");
  const stopped = activityRows(slice, started.data.id).length;
  assert.equal(ping(home, "claude-code", "prompt", { cwd: root }).status, 0);
  assert.equal(activityRows(slice, started.data.id).length, stopped, "a stopped clock is never reopened or extended");

  for (const bad of [["nobody", "prompt"], ["claude-code", "nonsense"]]) {
    const r = ping(home, ...bad, { cwd: root });
    assert.equal(r.status, 0, `${bad.join(" ")}: ${r.stderr}`);
    assert.equal(r.stdout, "");
  }
});

test("with Track on for no project, a hook ping stops before it resolves the project (no git process)", { skip: process.platform === "win32" }, () => {
  const home = tempHome();
  const { root } = initRepo(home);
  // A `git` that records every call, ahead of the real one.
  const stubs = join(home, "stub-bin");
  const marker = join(home, "git-was-called");
  mkdirSync(stubs, { recursive: true });
  writeFileSync(join(stubs, "git"), `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
  const withStub = { PATH: `${stubs}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}` };

  const off = ping(home, "claude-code", "prompt", { cwd: root }, withStub);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(existsSync(marker), false, "Track is on nowhere, so nothing needs the project");

  enableTrack(home, root);
  // A stored answer would make the git call unnecessary.
  rmSync(join(home, ".cache"), { recursive: true, force: true });
  ping(home, "claude-code", "prompt", { cwd: root }, withStub);
  assert.equal(existsSync(marker), true, "the stub works: once Track is on, the project is resolved with git");
});

test("a hook ping never revives a clock from another day", () => {
  const { home, root, slice, id } = runningClock();
  ageInterval(slice, id, { startedAgoMs: 30 * 3600 * 1000, lastSeenAgoMs: 30 * 3600 * 1000 });
  const before = activityRows(slice, id).length;
  assert.equal(ping(home, "claude-code", "prompt", { cwd: root }).status, 0);
  assert.equal(activityRows(slice, id).length, before);
});

test("a hook ping gives up fast when the database is locked and still exits 0", () => {
  const { home, root, slice, id } = runningClock();
  const holder = openTimeDb(timeDbPath(slice), { write: true });
  holder.db.exec("BEGIN IMMEDIATE");
  const started = Date.now();
  let result;
  try {
    result = ping(home, "claude-code", "prompt", { cwd: root });
  } finally {
    holder.db.exec("ROLLBACK");
    holder.db.close();
  }
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.ok(Date.now() - started < 8000, "a locked database must not hold the host for the full 5s write timeout and more");
  assert.equal(activityRows(slice, id).length, 0);
});

test("Cursor: the project comes from the payload, and an imported Claude hook inside Cursor stays silent", () => {
  const { home, root, slice, id } = runningClock();
  const cursorPayload = { hook_event_name: "beforeSubmitPrompt", cursor_version: "3.1.0", conversation_id: "c1", workspace_roots: [root] };
  const inCursor = { CURSOR_VERSION: "3.1.0", CURSOR_PROJECT_DIR: root };

  // Cursor's own entry: recorded, and it answers the host with `continue`.
  const native = ping(home, "cursor", "prompt", cursorPayload, inCursor);
  assert.equal(native.status, 0, native.stderr);
  assert.deepEqual(JSON.parse(native.stdout), { continue: true });
  assert.deepEqual(activityRows(slice, id).map((r) => r.source), ["prompt"]);

  // The same event arriving through Cursor's import of ~/.claude/settings.json must not count twice.
  const imported = ping(home, "claude-code", "prompt", cursorPayload, inCursor);
  assert.equal(imported.status, 0);
  assert.equal(imported.stdout, "");
  assert.deepEqual(activityRows(slice, id).map((r) => r.source), ["prompt"]);

  // Claude Code started from Cursor's terminal inherits the env but not the payload: it still records.
  const terminal = ping(home, "claude-code", "stop", { cwd: root, session_id: "s9" }, inCursor);
  assert.equal(terminal.status, 0);
  assert.deepEqual(activityRows(slice, id).map((r) => r.source), ["prompt", "stop"]);

  // Cursor's other events print nothing; Claude Code never prints (UserPromptSubmit stdout is model context).
  assert.equal(ping(home, "cursor", "stop", cursorPayload, inCursor).stdout, "");
  assert.equal(ping(home, "claude-code", "prompt", { cwd: root, session_id: "s9" }).stdout, "");
});

test("Cursor subagentStop records the subagent's whole run from duration_ms, and only a sane duration counts", () => {
  const { home, root, slice, id } = runningClock();
  const stopOf = (duration_ms, extra = {}) => ({
    hook_event_name: "subagentStop",
    workspace_roots: [root],
    subagent_type: "explore",
    status: "completed",
    duration_ms,
    ...extra,
  });
  const spans = () => {
    const opened = openTimeDb(timeDbPath(slice), { write: false });
    const rows = opened.db
      .prepare("SELECT source, ts_ms, span_start_ms FROM activity WHERE interval_id = ? ORDER BY id")
      .all(id);
    opened.db.close();
    return rows.map((r) => [r.source, r.span_start_ms == null ? null : Number(r.ts_ms) - Number(r.span_start_ms)]);
  };

  const sub = ping(home, "cursor", "subagent_end", stopOf(90_000));
  assert.equal(sub.status, 0, sub.stderr);
  assert.equal(sub.stdout, "", "subagentStop needs no answer");
  // Not a number, not positive, or longer than a day: the event still counts, but carries no span.
  for (const bad of ["90000", -5, 0, 2 * 86_400_000, null]) ping(home, "cursor", "subagent_end", stopOf(bad));
  // Only a subagent's end carries a span: a tool's duration is not stored.
  assert.equal(recordHookActivity(slice, { source: "tool", spanMs: 4000, debounceMs: 0 }).recorded, true);

  assert.deepEqual(spans(), [
    ["subagent_end", 90_000],
    ["subagent_end", null],
    ["subagent_end", null],
    ["subagent_end", null],
    ["subagent_end", null],
    ["subagent_end", null],
    ["tool", null],
  ]);
});

test("a Claude task notification arrives as a prompt but is stored as notify, not as you", () => {
  const { home, root, slice, id } = runningClock();
  const base = { cwd: root, session_id: "s1", hook_event_name: "UserPromptSubmit" };
  ping(home, "claude-code", "prompt", { ...base, prompt: "Fix the build" });
  ping(home, "claude-code", "prompt", { ...base, prompt: "<task-notification>\n<task-id>a83</task-id>\n<status>completed</status>" });
  // Cursor's postToolUse calls it `duration`; accept either name for a subagent's run length.
  ping(home, "cursor", "subagent_end", { workspace_roots: [root], duration: 30_000 });
  const opened = openTimeDb(timeDbPath(slice), { write: false });
  const rows = opened.db.prepare("SELECT source, ts_ms, span_start_ms FROM activity WHERE interval_id = ? ORDER BY id").all(id);
  opened.db.close();
  assert.deepEqual(rows.map((r) => r.source), ["prompt", "notify", "subagent_end"]);
  assert.equal(Number(rows[2].ts_ms) - Number(rows[2].span_start_ms), 30_000);
});

test("a prompt the host sent (a T3 agent message, or a Claude cron prompt found at stop) is stored as notify", () => {
  const { home, root, slice, id } = runningClock();
  const base = { cwd: root, session_id: "s1", hook_event_name: "UserPromptSubmit" };
  const t3 = '[T3 Code: the agent in T3 thread "64fbd9dc-2236-47b3-83c1-fba26774269c" sent this message, not the user.]\n\nReview this.';
  ping(home, "claude-code", "prompt", { ...base, prompt: t3 });

  // Claude Code writes the prompt to the transcript only after UserPromptSubmit, so the stop reads it.
  // Only the entry that opens a turn has `promptSource`; a skill body after it is `isMeta` without one.
  const transcript = join(home, "transcript.jsonl");
  const turn = (promptSource, content, isMeta = false) => {
    const at = new Date().toISOString();
    ping(home, "claude-code", "prompt", { ...base, prompt: content });
    const opening = { type: "user", isSidechain: false, promptSource, isMeta, timestamp: at, message: { role: "user", content } };
    const skill = { type: "user", isSidechain: false, isMeta: true, timestamp: at, message: { role: "user", content: "Base directory for this skill: /x" } };
    const answer = { type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "text", text: "ok" }] } };
    writeFileSync(transcript, [opening, skill, answer].map((e) => JSON.stringify(e)).join("\n") + "\n", { flag: "a" });
    ping(home, "claude-code", "stop", { cwd: root, session_id: "s1", hook_event_name: "Stop", transcript_path: transcript });
  };
  turn("system", "Reply with the single word cron-fired.", true);
  turn("typed", "Fix the build");
  turn("sdk", "Ship it");

  assert.deepEqual(activityRows(slice, id).map((r) => r.source), [
    "notify",
    "notify", "stop",
    "prompt", "stop",
    "prompt", "stop",
  ]);
  // A missing or unreadable transcript changes nothing.
  ping(home, "claude-code", "prompt", { ...base, prompt: "Again" });
  ping(home, "claude-code", "stop", { cwd: root, session_id: "s1", transcript_path: join(home, "missing.jsonl") });
  assert.deepEqual(activityRows(slice, id).slice(-2).map((r) => r.source), ["prompt", "stop"]);
});

test("Copilot and Antigravity payloads: the project, a camelCase subagent id, and Antigravity's empty JSON answer", () => {
  const { home, root, slice, id } = runningClock();
  const copilot = { sessionId: "s1", timestamp: Date.now(), cwd: root };
  assert.equal(ping(home, "copilot", "subagent_start", { ...copilot, agentId: "c-7", parentAgentId: "s1" }).stdout, "");
  // Antigravity's `cwd` is the agent's working directory; without it, the workspace comes from `workspacePaths`.
  // A subagent runs in its own conversation under the root one, and its Stop fires before the main Stop.
  const agyStop = { workspacePaths: [root], hookEventName: "Stop", terminationReason: "NO_TOOL_CALL" };
  ping(home, "antigravity", "stop", { ...agyStop, conversationId: "sub-1", rootConversationId: "a1" });
  const agy = ping(home, "antigravity", "stop", { ...agyStop, conversationId: "a1", rootConversationId: "a1" });
  assert.equal(agy.status, 0, agy.stderr);
  assert.equal(agy.stdout.trim(), "{}");
  assert.deepEqual(
    activityRows(slice, id).map((r) => [r.source, r.agent_id]),
    [["subagent_start", "c-7"], ["stop", "sub-1"], ["stop", null]],
  );
});

test(
  "the generated OpenCode plugin maps a real event stream to prompt, subagent, stop and notify pings",
  { skip: process.platform === "win32" && "the stub `mental` is a shell script" },
  async () => {
    const { home, root, slice, id } = runningClock();
    // A stand-in `mental` on the plugin's command line that runs this checkout against the test HOME.
    const stub = join(home, "mental-stub");
    const env = gitEnv(home);
    const exports = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]
      .map((k) => `export ${k}='${env[k]}'`)
      .join("\n");
    writeFileSync(stub, `#!/bin/sh\n${exports}\nexec '${process.execPath}' '${CLI}' "$@"\n`);
    chmodSync(stub, 0o755);
    const template = readFileSync(join(import.meta.dirname, "..", "hooks", "opencode-mental-track.js"), "utf8");
    const pluginFile = join(home, "mental-track.mjs");
    writeFileSync(pluginFile, template.replace("__MENTAL_COMMAND__", stub));
    const plugin = (await import(pathToFileURL(pluginFile).href)).default;

    // The order OpenCode 2.6.6 emitted in a live run: a prompt, a background subagent in a child
    // session, the parent's turn ending first, then a synthetic background result re-running it.
    const at = { location: { directory: root } };
    const events = [
      { type: "session.inbox.enqueued", ...at, data: { sessionID: "root", item: { type: "user" } } },
      { type: "session.execution.started", data: { sessionID: "root" } },
      { type: "session.created", ...at, data: { sessionID: "kid", parentID: "root" } },
      { type: "session.inbox.enqueued", ...at, data: { sessionID: "kid", item: { type: "user" } } },
      { type: "session.execution.started", data: { sessionID: "kid" } },
      { type: "session.execution.succeeded", data: { sessionID: "root" } },
      { type: "session.execution.succeeded", data: { sessionID: "kid" } },
      { type: "session.inbox.enqueued", ...at, data: { sessionID: "root", item: { type: "synthetic" } } },
      { type: "session.execution.started", data: { sessionID: "root" } },
      { type: "session.execution.succeeded", data: { sessionID: "root" } },
    ];
    const ctx = {
      location: { directory: root },
      event: {
        async *subscribe() {
          for (const e of events) yield e;
        },
      },
    };
    const cleanup = await plugin.setup(ctx);
    const expected = [["notify", null], ["prompt", null], ["stop", null], ["stop", null], ["subagent_end", "kid"], ["subagent_start", "kid"]];
    // The pings run as detached processes, so wait for all of them; their order is not fixed.
    const sorted = () => activityRows(slice, id).map((r) => [r.source, r.agent_id]).sort((a, b) => String(a).localeCompare(String(b)));
    for (let i = 0; i < 150 && sorted().length < expected.length; i++) await new Promise((r) => setTimeout(r, 100));
    cleanup?.();
    assert.deepEqual(sorted(), expected);
  },
);

test("one prompt then a 45-minute unattended run: stop reports 45 minutes wall and busy, and almost no human time", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  const run = (basis) => {
    parseOk(mental(home, root, ["option", "track-billable", basis, "--json"]), `billable ${basis}`);
    const started = parseOk(mental(home, root, ["track", "start", "--json", "--new", "--title-internal", `Unattended ${basis}`]), "start");
    const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
    // The close lands 15 minutes after the stop, past one idle gap, so wall is exactly the 45-minute run.
    const t0 = Date.now() - 60 * 60 * 1000;
    const opened = openTimeDb(timeDbPath(slice), { write: true });
    const iso = new Date(t0).toISOString();
    opened.db.prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?").run(iso, iso, started.data.id);
    opened.db.close();
    const min = 60 * 1000;
    addActivity(slice, started.data.id, [
      { ts_ms: t0, source: "prompt" },
      { ts_ms: t0 + 1 * min, source: "subagent_start", agent_id: "a1" },
      { ts_ms: t0 + 2 * min, source: "subagent_start", agent_id: "a2" },
      { ts_ms: t0 + 20 * min, source: "tool", agent_id: "a1" },
      { ts_ms: t0 + 40 * min, source: "tool" },
      { ts_ms: t0 + 44 * min, source: "subagent_end", agent_id: "a1" },
      { ts_ms: t0 + 45 * min, source: "subagent_end", agent_id: "a2" },
      { ts_ms: t0 + 45 * min, source: "stop" },
    ]);
    return parseOk(mental(home, root, ["track", "stop", "--json"]), "stop").data.stopped[0];
  };

  const wall = run("wall");
  assert.equal(wall.wall_seconds, 45 * 60);
  assert.equal(wall.agent_busy_seconds, 45 * 60);
  assert.ok(wall.human_active_seconds < 5 * 60, `human ${wall.human_active_seconds}s`);
  assert.notEqual(wall.human_active_seconds, 45 * 60);
  assert.equal(wall.billable, "0:45", "wall is still the default billable");

  const active = run("active");
  assert.equal(active.wall_seconds, 45 * 60);
  assert.equal(active.agent_busy_seconds, 45 * 60);
  assert.equal(active.human_active_seconds, active.active_seconds);
  assert.ok(active.billable_minutes < 5, `active billing must not bill the unattended run, got ${active.billable}`);
});

test("an interactive session, prompts every 2 to 3 minutes, bills its whole span as human active time", () => {
  const home = tempHome();
  const { root } = initRepo(home);
  enableTrack(home, root);
  parseOk(mental(home, root, ["option", "track-billable", "active", "--json"]), "billable active");
  const started = parseOk(mental(home, root, ["track", "start", "--json", "--title-internal", "Pairing"]), "start");
  const slice = parseOk(mental(home, root, ["where", "--json"]), "where").data.root;
  const t0 = Date.now() - 40 * 60 * 1000;
  const opened = openTimeDb(timeDbPath(slice), { write: true });
  const iso = new Date(t0).toISOString();
  opened.db.prepare("UPDATE intervals SET started = ?, last_seen_at = ? WHERE id = ?").run(iso, iso, started.data.id);
  opened.db.close();
  const min = 60 * 1000;
  const rows = [];
  for (let m = 0; m < 30; m += 2.5) {
    rows.push({ ts_ms: t0 + m * min, source: "prompt" }, { ts_ms: t0 + (m + 1) * min, source: "tool" }, { ts_ms: t0 + (m + 1.5) * min, source: "stop" });
  }
  addActivity(slice, started.data.id, rows);
  const row = parseOk(mental(home, root, ["track", "stop", "--json"]), "stop").data.stopped[0];
  assert.equal(row.wall_seconds, 29 * 60, "the last prompt is at 27.5 minutes and its stop 1.5 minutes later");
  assert.equal(row.human_active_seconds, row.wall_seconds);
  assert.ok(row.agent_busy_seconds < row.human_active_seconds);
  assert.equal(row.billable, "0:29", "active billing covers the interactive span in full");
});
