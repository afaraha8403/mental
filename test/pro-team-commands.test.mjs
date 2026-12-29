import { test } from "node:test";
import assert from "node:assert/strict";
import { conceptText } from "./pro-concept-helpers.mjs";
import { enroll, enrolled, startTeam } from "./pro-team-helpers.mjs";
import { makeHome, mentalAsync, NO_BG, envelope } from "./pro-helpers.mjs";

const JOURNAL = "journal/2026-03-01.md";
const day = `---\ntype: Journal\n---\n# 2026-03-01\n\n## 09:00 — First\n\nResume: a\n\n## 10:00 — Second\n\nResume: b\n`;

/** Runs `fn` with Ali, who has notes from before the join. */
const withOld = (fn) => async () => {
  const t = await startTeam(["ali"]);
  try {
    const { ali } = t.devices;
    ali.put("notes/old.md", conceptText({ title: "Old" }));
    ali.put("notes/private.md", conceptText({ title: "Private", extra: "visibility: private\n" }));
    ali.put(JOURNAL, day);
    await enroll(t, ali);
    await fn(t, ali);
  } finally {
    await t.close();
  }
};

test("team join gives the page of this repository and never joins for the person", async () => {
  const t = await startTeam(["ali"]);
  try {
    const { ali } = t.devices;
    await ali.ok();
    const before = t.fake.state.log.length;
    const r = await ali.json(["team", "join"]);
    assert.deepEqual(r.data, { url: `${t.fake.url}/repositories/${t.sync.id}/team`, repository: "afaraha8403/mental", joined: false });
    assert.equal(t.fake.state.log.length, before, "nothing is asked and nothing is changed");
    t.fake.join(t.sync, ali.account, "ali");
    await ali.ok();
    const human = (await ali.run(["team", "join", "--no-open"])).stdout;
    assert.match(human, /You joined the team sync of afaraha8403\/mental: http/);
  } finally {
    await t.close();
  }
});

test("team join leads to the list of repositories when the server said nothing about this one, and to a login when there is none", async () => {
  const t = await startTeam(["ali"]);
  try {
    const { ali } = t.devices;
    t.fake.state.teams.clear();
    await ali.ok();
    assert.equal((await ali.json(["team", "join"])).data.url, `${t.fake.url}/repositories`);
    const h = makeHome();
    const out = await mentalAsync(h.home, h.root, ["team", "join", "--json"], NO_BG);
    assert.equal(out.status, 1);
    assert.equal(envelope(out).ok, false);
  } finally {
    await t.close();
  }
});

test("team share shares the named notes and journal days, as they are now, and nothing else", withOld(async (t, ali) => {
  assert.deepEqual(t.sharedKeys(ali), []);
  ali.put("notes/old.md", conceptText({ title: "Old", body: "Edited just now." }));
  const r = await ali.json(["team", "share", ali.abs("notes/old.md"), "2026-03-01"]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.data, { repository: "afaraha8403/mental", shared: ["notes/old.md", "2026-03-01 09:00 — First", "2026-03-01 10:00 — Second"], refused: [] });
  assert.equal(t.sharedKeys(ali).length, 3);
  assert.match(t.shared(ali)["notes/old.md"].body, /Edited just now/);
  await ali.ok();
  ali.put("notes/old.md", conceptText({ title: "Old", body: "Edited later." }));
  await ali.ok();
  assert.match(t.shared(ali)["notes/old.md"].body, /Edited later/, "it stays shared");
}));

test("team share of a day includes the entries of another computer", withOld(async (t, ali) => {
  const second = t.secondComputer(ali);
  const r = await second.json(["team", "share", "2026-03-01"]);
  assert.deepEqual(r.data.shared, ["2026-03-01 09:00 — First", "2026-03-01 10:00 — Second"]);
}));

test("team share names what it could not share", withOld(async (t, ali) => {
  const r = await ali.run(["team", "share", "notes/private.md", "notes/old.md", "notes/none.md"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /shared with the team of afaraha8403\/mental: 1/);
  assert.match(r.stdout, /not shared: notes\/private\.md \(marked private\)/);
  assert.match(r.stdout, /not shared: notes\/none\.md \(not found on the server\)/);
  assert.equal((await ali.run(["team", "share", "notes/private.md"])).status, 1);
  assert.deepEqual(t.sharedKeys(ali), ["notes/old.md"]);
}));

test("team share says why a note stays private that nobody marked private", withOld(async (t, ali) => {
  ali.put("attention/said.md", conceptText({ type: "Attention", title: "Said", extra: "kind: thread\nfrom: Paul\n" }));
  ali.put("attention/worry.md", conceptText({ type: "Attention", title: "Worry", extra: "kind: concern\n" }));
  ali.put("notes/raw.md", conceptText({ title: "Raw", extra: "redact: false\n" }));
  const { stdout } = await ali.run(["team", "share", "attention/said.md", "attention/worry.md", "notes/raw.md", "notes/private.md"]);
  assert.match(stdout, /attention\/said\.md \(it has `from:`, and what a person said stays private\)/);
  assert.match(stdout, /attention\/worry\.md \(a concern stays private\)/);
  assert.match(stdout, /notes\/raw\.md \(it was written with --no-redact, so it stays private\)/);
  assert.match(stdout, /notes\/private\.md \(marked private\)/);
  assert.deepEqual(t.sharedKeys(ali), []);
}));

test("team share never shares an older copy when the newest edit or entry stayed on this computer", withOld(async (t, ali) => {
  const secret = `token: ghp_${"a".repeat(36)}`;
  ali.put("notes/old.md", conceptText({ title: "Old", body: secret }));
  ali.put(JOURNAL, `${day}\n## 11:00 — Third\n\nResume: ${secret}\n\n## 12:00 — Fourth\n\nResume: \u001b[2Jd\n`);
  const r = await ali.json(["team", "share", "notes/old.md", "2026-03-01"]);
  assert.deepEqual(r.data.shared, ["2026-03-01 09:00 — First", "2026-03-01 10:00 — Second"], JSON.stringify(r));
  assert.deepEqual(r.data.refused, [
    { name: "notes/old.md", reason: "not_sent" },
    { name: "2026-03-01 11:00", reason: "not_sent" },
    { name: "2026-03-01 12:00", reason: "not_sent" },
  ]);
  assert.equal(t.shared(ali)["notes/old.md"], undefined, "the old text is not shared either");
  const text = await ali.run(["team", "share", "notes/old.md"]);
  assert.equal(text.status, 1);
  assert.match(text.stdout, /not shared: notes\/old\.md \(the text here is not on the server; `mental sync` says why\)/);
  ali.put("notes/old.md", conceptText({ title: "Old", body: "Clean again." }));
  assert.deepEqual((await ali.json(["team", "share", "notes/old.md"])).data.shared, ["notes/old.md"]);
}));

test("team share refuses what is no note, a day without a journal, and a person who has not joined", withOld(async (t, ali) => {
  for (const name of ["README.md", "../notes/old.md", "status/current.md", "notes"]) {
    const r = await ali.run(["team", "share", name, "--json"]);
    assert.deepEqual([r.status, envelope(r).error.code], [2, "usage"], name);
  }
  assert.equal((await ali.json(["team", "share", "2020-01-01"])).error.code, "not-found");
  t.fake.leave(t.sync, ali.account);
  const r = await ali.json(["team", "share", "notes/old.md"]);
  assert.equal(r.error.code, "not-joined");
  assert.match(r.error.hint, /mental team join/);
  assert.deepEqual(t.sharedKeys(ali), []);
}));

test("team show lists teammates only while the person is in the team sync", async () => {
  const t = await enrolled(["ali", "paul"]);
  try {
    const { ali, paul } = t;
    await paul.run(["focus", "Paul's task", "--json"]);
    await paul.run(["sync", "--background", "--json"]);
    await ali.ok();
    const on = (await ali.json(["team", "show"])).data;
    assert.deepEqual([on.team, on.repository, on.peers.map((p) => p.handle)], [true, "afaraha8403/mental", ["paul"]]);
    t.fake.leave(t.sync, ali.account);
    await ali.ok();
    assert.deepEqual((await ali.json(["team", "show"])).data, { team: false, peers: [] });
  } finally {
    await t.close();
  }
});
