import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { networkStatus } from "../bin/lib/network.mjs";
import { removeHop } from "../bin/lib/pro-hops.mjs";
import { enroll, startTeam } from "./pro-team-helpers.mjs";
import { presenceBody, readyForPresence } from "./pro-m4-helpers.mjs";
import { tempHome } from "./helpers.mjs";

test("removeHop ignores keys that are not a hop hash, and files that are not dated journals", () => {
  const dir = tempHome("mental-removehop-");
  mkdirSync(join(dir, "journal"), { recursive: true });
  writeFileSync(join(dir, "journal", "notes.md"), "## 10:00 — x\n");
  assert.equal(removeHop(dir, "../x"), false);
  assert.equal(removeHop(dir, "a".repeat(64)), false);
  assert.equal(removeHop(join(dir, "missing"), "a".repeat(64)), false);
  rmSync(dir, { recursive: true, force: true });
});

/** A journal day file whose only hop has a Resume line. */
const writeDay = (dev, date, mark = "") =>
  dev.put(`journal/${date}.md`, `---\ntype: Journal\n${mark}---\n# ${date}\n\n## 10:15 — Reworked billing proration\nResume: finish the proration edge cases\nAgainst: plans/billing.md\n`);

test("presence stands in the latest hop for a focus only when the team has that hop", async () => {
  const t = await startTeam(["ali"]);
  try {
    const ali = readyForPresence(t, t.devices.ali);
    const told = async () => {
      await ali.publish();
      return presenceBody(ali.presenceOnServer()[0]);
    };
    writeDay(ali, "2026-01-05");
    await enroll(t, ali);
    let body = await told();
    assert.deepEqual([body.focus, body.last, body.plan], [null, null, null], "a hop from before the join is not told");
    assert.doesNotMatch(JSON.stringify(body), /proration|billing/);

    writeDay(ali, "2026-01-06");
    body = await told();
    assert.deepEqual([body.focus.source, body.focus.text, body.last, body.plan], ["resume", "finish the proration edge cases", "Reworked billing proration", "plans/billing.md"]);

    writeDay(ali, "2026-01-06", "visibility: private\n");
    body = await told();
    assert.deepEqual([body.focus, body.last, body.plan], [null, null, null], "a hop that was taken back is not told either");

    await ali.focus("Work on the sync pull");
    assert.equal((await told()).focus.source, "focus");
  } finally {
    await t.close();
  }
});

test("the doctor network row for pro says that team sync also shares presence", () => {
  const home = tempHome("mental-net-row-");
  const row = networkStatus(home, null, {}).find((r) => r.id === "pro");
  assert.match(row.sends, /team sync also shares presence \(branch, touched paths, focus\)/);
  assert.equal(row.network, true);
  assert.equal(row.off, "mental logout");
});
