import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { visibilityOf } from "../bin/lib/pro-concepts.mjs";
import { hopIsHistory } from "../bin/lib/pro-sync.mjs";
import { conceptText, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { enroll, startTeam } from "./pro-team-helpers.mjs";

const local = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Writes a journal day file by hand, so a hop can be dated in the past. */
function writeHopDay(dev, date, time, title) {
  const dir = join(dev.bundle, "journal");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${date}.md`), `---\ntype: Journal\ntitle: Journal ${date}\ntimestamp: ${date}T09:00:00.000Z\n---\n## ${time} — ${title}\n\nWhat happened.\n`);
}

test("history stays private: records and hops older than the team link never reach the team (addendum 1)", async () => {
  const t = await startTeam(["ali", "paul"]);
  try {
    const { ali, paul } = t.devices;
    const yesterday = local(new Date(Date.now() - 86_400_000));
    writeHopDay(paul, yesterday, "10:15", "Old private hop");
    paul.put("decisions/old-decision.md", conceptText({ type: "Decision", title: "Old decision" }));
    paul.put("notes/old-shared.md", conceptText({ title: "Old shared note", extra: "visibility: team\n" }));
    const joined = await enroll(t, paul);
    assert.equal(joined.data.bound, true);
    assert.ok(paul.binding().teamLinkedAt, "the join stamps the binding");
    await paul.decide("New decision after linking");
    await paul.hop("New hop after linking");
    assert.equal((await paul.sync()).ok, true);

    const vis = visibilityByKey(t.fake, t.pid);
    assert.equal(vis["decisions/old-decision.md"], "private");
    assert.equal(vis["notes/old-shared.md"], "team", "explicit visibility: team opts an old record in");
    const newKey = Object.keys(vis).find((k) => k.startsWith("decisions/") && k !== "decisions/old-decision.md");
    assert.equal(vis[newKey], "team", "a record written after linking follows the normal rules");
    const hops = serverRecords(t.fake, t.pid).filter((r) => r.kind === "hop");
    assert.equal(hops.find((h) => h.body.includes("Old private hop")).visibility, "private");
    assert.equal(hops.find((h) => h.body.includes("New hop after linking")).visibility, "team");

    await enroll(t, ali);
    const got = await ali.sync();
    assert.equal(got.ok, true);
    const seen = JSON.stringify(Object.fromEntries(ali.overlayFiles(paul).map((f) => [f, readOverlay(ali, paul, f)])));
    assert.match(seen, /New decision after linking/);
    assert.match(seen, /New hop after linking/);
    assert.match(seen, /Old shared note/);
    assert.doesNotMatch(seen, /Old decision/);
    assert.doesNotMatch(seen, /Old private hop/);
  } finally {
    await t.close();
  }
});

import { readFileSync } from "node:fs";
const readOverlay = (viewer, author, rel) => readFileSync(join(viewer.overlay(author), rel), "utf8");

test("a record with no readable timestamp is history; the cut-off compares exact times", () => {
  const at = "2026-06-01T12:00:00.000Z";
  const doc = (stamp) => `---\ntype: Note\ntitle: N\n${stamp}---\n# N\n`;
  assert.equal(visibilityOf("notes/a.md", doc("timestamp: 2026-06-01T12:00:01.000Z\n"), { teamLinkedAt: at }), "team");
  assert.equal(visibilityOf("notes/a.md", doc("timestamp: 2026-06-01T11:59:59.000Z\n"), { teamLinkedAt: at }), "private");
  assert.equal(visibilityOf("notes/a.md", doc(""), { teamLinkedAt: at }), "private");
  assert.equal(visibilityOf("notes/a.md", doc("timestamp: soon\n"), { teamLinkedAt: at }), "private");
  assert.equal(visibilityOf("notes/a.md", doc("timestamp: 2020-01-01T00:00:00.000Z\nvisibility: Team\n"), { teamLinkedAt: at }), "team");
  assert.equal(visibilityOf("notes/a.md", doc(""), {}), "team", "without a team link nothing changes");
});

test("hop cut-off: an earlier minute or day is history, the same minute fails closed, a later minute is new", () => {
  const linked = new Date(2026, 5, 10, 14, 30, 20).toISOString();
  const hop = (date, heading, extra = {}) => ({ date, heading, ...extra });
  assert.equal(hopIsHistory(hop("2026-06-09", "23:59 — x"), linked), true);
  assert.equal(hopIsHistory(hop("2026-06-10", "14:29 — x"), linked), true);
  assert.equal(hopIsHistory(hop("2026-06-10", "14:30 — x"), linked), true, "same minute is treated as before the link");
  assert.equal(hopIsHistory(hop("2026-06-10", "14:31 — x"), linked), false);
  assert.equal(hopIsHistory(hop("2026-06-11", "00:01 — x"), linked), false);
  assert.equal(hopIsHistory(hop("2026-06-10", "no time"), linked), true, "no time on the day of linking");
  assert.equal(hopIsHistory(hop("2026-06-11", "no time"), linked), false);
  assert.equal(hopIsHistory(hop("2026-06-09", "10:00 — x", { explicitTeam: true }), linked), false, "journal frontmatter visibility: team opts in");
  assert.equal(hopIsHistory(hop("2026-06-09", "10:00 — x"), null), false, "no team link, no cut-off");
});

test("no re-upload after a purge: sync will not link or create a project until project link or join (addendum 2)", async () => {
  const t = await startTeam(["ali", "paul"]);
  try {
    const { paul } = t.devices;
    await enroll(t, paul);
    await paul.decide("Paul's own work");
    assert.equal((await paul.sync()).ok, true);
    t.fake.removeMember(t.pid, paul.account);
    const purged = await paul.sync();
    assert.equal(purged.ok, true);
    assert.equal(purged.data.purged, true);
    assert.equal(paul.binding().purgedFrom, t.pid, "the purge marks the binding");
    assert.equal(paul.binding().teamLinkedAt, undefined, "and drops the history cut-off");

    const before = t.fake.state.log.length;
    for (const flags of [[], ["--background"]]) {
      const again = await paul.sync(flags);
      if (flags.length === 0) {
        assert.equal(again.ok, false);
        assert.equal(again.status, 2);
        assert.equal(again.error.code, "purged");
        assert.match(again.error.hint, /project link --create|mental join/);
      }
    }
    assert.equal(t.fake.state.log.length, before, "no request at all: nothing is created, found or uploaded");
    assert.equal(t.fake.state.projects.size, 1, "no project was created");

    const linked = await paul.json(["project", "link", "--create"]);
    assert.equal(linked.ok, true, JSON.stringify(linked));
    assert.equal(paul.binding().purgedFrom, undefined, "project link clears the mark");
    t.fake.state.proAccounts.add(paul.account);
    const next = await paul.sync();
    assert.equal(next.ok, true, JSON.stringify(next));
    assert.notEqual(next.data.project.serverProjectId, t.pid);
    assert.equal(existsSync(paul.projectDir), false);
  } finally {
    await t.close();
  }
});

test("a new invite after a purge clears the mark: mental join binds and syncs again", async () => {
  const t = await startTeam(["paul"]);
  try {
    const { paul } = t.devices;
    await enroll(t, paul);
    t.fake.removeMember(t.pid, paul.account);
    assert.equal((await paul.sync()).data.purged, true);
    assert.equal(paul.binding().purgedFrom, t.pid);
    const back = await enroll(t, paul);
    assert.equal(back.data.bound, true);
    assert.equal(paul.binding().purgedFrom, undefined);
    assert.equal(paul.binding().serverProjectId, t.pid);
  } finally {
    await t.close();
  }
});
