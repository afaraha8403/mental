import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { conceptDevice, serverRecords, visibilityByKey } from "./pro-concept-helpers.mjs";
import { accountId } from "./pro-team-helpers.mjs";

/** The cached `GET /v1/projects/:id` answer of a computer, and a way to age it past its lifetime. */
const infoPath = (dev, pid) => join(dev.home, ".cache", "mental", "pro", pid, "project.json");
const readInfo = (dev, pid) => JSON.parse(readFileSync(infoPath(dev, pid), "utf8"));
const ageInfo = (dev, pid) => writeFileSync(infoPath(dev, pid), `${JSON.stringify({ ...readInfo(dev, pid), fetchedAt: 0 })}\n`);
const binding = (dev) => JSON.parse(readFileSync(join(dev.home, ".mental", "bindings.json"), "utf8")).bindings.find((b) => b.id === dev.id);

test("a computer that already syncs a personal project keeps syncing after it moves to a team, and the old history stays private", async () => {
  const fake = await startFakeProServer({ ticketApproveAfterPolls: 2 });
  try {
    const ali = accountId("ali");
    const laptop = conceptDevice(fake, {}, ali);
    const desktop = conceptDevice(fake, {}, ali);
    const paul = conceptDevice(fake, {}, accountId("paul"));
    fake.state.proAccounts.add(ali);
    fake.state.proAccounts.add(accountId("paul"));

    await laptop.decide("Before the move");
    assert.equal((await laptop.sync()).ok, true);
    assert.equal((await desktop.sync()).ok, true);
    const [project] = [...fake.state.projects.values()];
    assert.equal(project.ownerType, "account", "a repository synced alone is a personal project");
    assert.equal(readInfo(laptop, project.id).ownerType, "account");
    assert.equal(binding(laptop).teamLinkedAt, undefined);

    fake.moveProjectToTeam(project.id, { ownerHandle: "ali" });
    ageInfo(laptop, project.id);
    ageInfo(desktop, project.id);

    // No user action on either computer: the next sync notices the project belongs to a team now.
    await laptop.decide("After the move");
    const first = await laptop.sync();
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(readInfo(laptop, project.id).ownerType, "team");
    assert.ok(binding(laptop).teamLinkedAt, "the first team sync stamps the cut-off for history");
    await laptop.decide("Later decision");
    assert.equal((await laptop.sync()).ok, true);
    const second = await desktop.sync();
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(readInfo(desktop, project.id).ownerType, "team");
    assert.match(Object.values(desktop.tree()).join("\n"), /Later decision/, "the other computer pulled the record the laptop wrote after the move");

    const vis = visibilityByKey(fake, project.id);
    const keyOf = (title) => Object.keys(vis).find((k) => (serverRecords(fake, project.id).find((r) => r.key === k)?.body ?? "").includes(title));
    assert.equal(vis[keyOf("Before the move")], "private", "history from before the move is hidden");
    // Written after the move but before the first team sync stamped the cut-off: stamping later only ever keeps more private.
    assert.equal(vis[keyOf("After the move")], "private");
    assert.equal(vis[keyOf("Later decision")], "team", "what is written once the computer knows about the team follows the team rules");

    // A teammate admitted later sees the new record and none of the old ones.
    fake.addMember(project.id, accountId("paul"), "paul");
    const ticket = fake.createJoinTicket({ accountId: accountId("paul"), projectId: project.id });
    const joined = await paul.run(["join", ticket, "--yes", "--json"]);
    assert.equal(joined.status, 0, joined.stderr + joined.stdout);
    assert.equal((await paul.sync()).ok, true);
    const seen = serverRecords(fake, project.id)
      .filter((r) => r.visibility === "team" && !r.deleted)
      .map((r) => r.body)
      .join("\n");
    assert.match(seen, /Later decision/);
    assert.doesNotMatch(seen, /Before the move/);
    assert.doesNotMatch(seen, /After the move/);
  } finally {
    await fake.close();
  }
});
