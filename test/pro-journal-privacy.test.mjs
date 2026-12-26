import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { appendJournal, classifyText, journalAsks, localDate, mergeJournalFile, parseFrontmatter, updateDecision } from "../bin/lib/okf.mjs";
import { createProClient } from "../bin/lib/pro-client.mjs";
import { hopWireBody, insertHop } from "../bin/lib/pro-hops.mjs";
import { syncHops } from "../bin/lib/pro-sync.mjs";
import { saveProCredentials } from "../bin/lib/pro.mjs";
import { buildPresence } from "../bin/lib/team-presence.mjs";
import { tempDir } from "./helpers.mjs";
import { conceptDevice, conceptText, serverRecords } from "./pro-concept-helpers.mjs";
import { sleep } from "./pro-helpers.mjs";
import { accountId, enrollAll, startTeam } from "./pro-team-helpers.mjs";

const HEADS = {
  indented: "---\ntype: Journal\n  visibility: private\n---\n",
  "a second mark": "---\ntype: Journal\nvisibility: private\nvisibility: team\n---\n",
  "a byte order mark": "\uFEFF---\ntype: Journal\nvisibility: private\n---\n",
  "a blank line first": "\n---\ntype: Journal\nvisibility: private\n---\n",
  "a space after the fence": "--- \ntype: Journal\nvisibility: private\n--- \n",
  "windows line ends": "---\r\ntype: Journal\r\n  visibility: private\r\n---\r\n",
};
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
  return () => readFileSync(join(root, rel), "utf8");
};

test("no write to a file takes its privacy mark out", () => {
  for (const [name, head] of Object.entries(HEADS)) {
    const root = tempDir("mental-privacy-mark-");
    const day = "2026-03-01";
    const pulled = put(root, `journal/${day}.md`, `${head}# ${day}\n\n## 09:00 — Mine\n\nResume: x\n`);
    assert.equal(insertHop(root, hopWireBody(day, { heading: "08:00 — Other", body: "Resume: y" })).added, true, name);
    assert.equal(journalAsks(pulled()), "private", `pulled hop, ${name}`);
    assert.ok(pulled().indexOf("08:00") < pulled().indexOf("09:00"), name);

    const now = new Date();
    const today = put(root, `journal/${localDate(now)}.md`, `${head}# today\n\n## 00:00 — Mine\n\nResume: x\n`);
    appendJournal(root, { title: "Next", resume: "go", now });
    assert.equal(journalAsks(today()), "private", `mental journal, ${name}`);

    const pack = put(root, "pack.md", `---\ntype: Journal\n---\n# ${day}\n\n## 10:00 — Backup\n\nResume: z\n`);
    assert.ok(pack());
    mergeJournalFile(join(root, "journal", `${day}.md`), join(root, "pack.md"));
    assert.match(pulled(), /Backup/);
    assert.equal(journalAsks(pulled()), "private", `restore, ${name}`);

    const decision = put(root, "decisions/d.md", `${head.replace("Journal", "Decision")}# D\n\nOld text.\n`);
    updateDecision(root, "decisions/d.md", { title: "D", body: "New text.", status: "decided", tags: ["one", "two"] });
    assert.equal(classifyText("decisions/d.md", decision()).own, "private", `mental decide, ${name}`);
    const { data, body } = parseFrontmatter(decision());
    assert.deepEqual([data.status, data.tags, body.trim()], ["decided", ["one", "two"], "# D\n\nNew text."], name);
  }
});

test("a journal file without frontmatter does not become shareable when a hop is pulled into it", () => {
  const root = tempDir("mental-privacy-plain-");
  const read = put(root, "journal/2026-03-01.md", "# 2026-03-01\n\n## 09:00 — Mine\n\nResume: x\n");
  insertHop(root, hopWireBody("2026-03-01", { heading: "10:00 — Other", body: "Resume: y" }));
  assert.match(read(), /Other/);
  assert.equal(journalAsks(read()), "private");
});

/** Two devices of ali and one of paul in one team. */
const withTwoDevices = (fn) => async () => {
  const team = await startTeam(["ali", "paul"]);
  try {
    const second = conceptDevice(team.fake, {}, accountId("ali"));
    Object.assign(second, { name: "ali", account: accountId("ali"), projectDir: join(second.home, ".cache", "mental", "pro", team.pid), binding: () => JSON.parse(readFileSync(join(second.home, ".mental", "bindings.json"), "utf8")).bindings.find((b) => b.id === second.id) });
    await enrollAll(team, [team.devices.ali, team.devices.paul, second]);
    const hops = () => Object.fromEntries(serverRecords(team.fake, team.pid).filter((r) => r.kind === "hop").map((r) => [r.body.match(/— (\w+)/)[1], r.visibility]));
    const seq = () => team.fake.state.spaces.get(team.pid).lastSeq;
    await fn({ a: team.devices.ali, b: second, paul: team.devices.paul, fake: team.fake, pid: team.pid, hops, seq });
  } finally {
    await team.close();
  }
};
const soon = new Date(Date.now() + 24 * 3600_000);
const DAY = localDate(soon);
const journal = (mark, ...hops) => `---\ntype: Journal\n${mark}---\n# ${DAY}\n\n${hops.map(([t, h]) => `## ${t} — ${h}\n\nResume: ${h}\n`).join("\n")}`;

test("a pulled hop does not make this device's private day public", withTwoDevices(async ({ a, b, hops }) => {
  a.put(`journal/${DAY}.md`, journal("", ["08:00", "Open"]));
  await a.sync();
  b.put(`journal/${DAY}.md`, journal("  visibility: private\n", ["09:00", "Secret"]));
  await b.sync();
  assert.equal(hops().Secret, "private");
}));

test("one day marked private here and team there: private wins, and it ends", withTwoDevices(async ({ a, b, paul, hops, seq }) => {
  a.put(`journal/${DAY}.md`, journal("visibility: private\n", ["08:00", "Secret"]));
  b.put(`journal/${DAY}.md`, journal("visibility: team\n", ["09:00", "Open"]));
  await a.sync();
  await b.sync();
  assert.equal(hops().Secret, "private", "the other device's mark does not reach it");
  await a.sync();
  await b.sync();
  const settled = seq();
  for (const d of [a, b, a, b]) {
    await d.sync();
    assert.deepEqual(hops(), { Secret: "private", Open: "private" });
  }
  assert.equal(seq(), settled, "nothing is sent again");
  await paul.sync();
  assert.deepEqual(paul.overlayFiles(a).filter((f) => f.startsWith("journal/")), []);
}));

test("marking a day for the team shares the hops this device already had as private", withTwoDevices(async ({ a, b, hops }) => {
  const old = "2026-03-01";
  const text = (mark) => journal(mark, ["08:00", "Early"]).replaceAll(DAY, old);
  a.put(`journal/${old}.md`, text(""));
  await a.sync();
  await b.sync();
  assert.equal(hops().Early, "private", "older than the link");
  a.put(`journal/${old}.md`, text("visibility: team\n"));
  await a.sync();
  assert.equal(hops().Early, "team");
  b.put(`journal/${old}.md`, text("visibility: private\n"));
  await b.sync();
  assert.equal(hops().Early, "private");
  await a.sync();
  await a.sync();
  assert.equal(hops().Early, "private", "a's older mark does not undo it");
  a.put(`journal/${old}.md`, text(""));
  await a.sync();
  a.put(`journal/${old}.md`, text("visibility: team\n"));
  await a.sync();
  assert.equal(hops().Early, "team", "a new mark is a new wish");
}));

test("the same project under another profile starts with that person's own view", withTwoDevices(async ({ a, paul, fake, pid }) => {
  const now = Date.now();
  const note = (title, body, at) => conceptText({ title, body }).replace(/timestamp: .*/, `timestamp: ${new Date(at).toISOString()}`);
  a.put("notes/old.md", note("Old", "First.", Date.parse("2026-01-01")));
  await a.sync();
  a.put("notes/old.md", note("Old", "Edited.", now));
  await a.sync();
  const token = fake.issueDevice(paul.account, "second profile");
  saveProCredentials(a.home, { server: fake.url, deviceId: token.device_id, token: token.token }, { profile: "paul" });
  const linked = await a.json(["project", "link", "--project", pid, "--profile", "paul"]);
  assert.equal(linked.ok, true, JSON.stringify(linked));
  await a.sync();
  const own = serverRecords(fake, pid).filter((r) => r.key === "notes/old.md");
  assert.ok(own.length > 1, "both accounts hold it");
  assert.deepEqual([...new Set(own.map((r) => r.visibility))], ["private"]);
}));

test("a private hop from another device stays private here: in presence during a broken pull, and when it is edited", withTwoDevices(async ({ a, b, fake, pid, hops }) => {
  const now = new Date();
  const two = (n) => String(n).padStart(2, "0");
  const today = localDate(now);
  const time = `${two(now.getHours())}:${two(now.getMinutes())}`;
  a.put(`journal/${today}.md`, `---\ntype: Journal\nvisibility: private\n---\n# ${today}\n\n## ${time} — Quiet\n\nResume: quiet resume\n`);
  await a.sync();
  for (let i = 0; i < 4; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `n${i}` }));
  await a.sync();
  await b.sync();
  assert.match(b.read(`journal/${today}.md`), /quiet resume/);
  const shared = { projectDir: b.projectDir, linkedAt: b.binding().teamLinkedAt };
  b.dropCache();
  const client = createProClient({ server: fake.url, token: b.deviceInfo.token });
  const r = await syncHops({
    home: b.home, env: { XDG_CACHE_HOME: join(b.home, ".cache") }, localId: b.id, root: b.bundle, gitRoot: b.root, serverProjectId: pid, concepts: {}, team: shared,
    client: { ...client, changes: async () => ({ ok: true, changes: [], last_seq: 999, more: true }) },
  });
  assert.equal(r.partial, "stalled");
  const built = buildPresence({ home: b.home, env: { XDG_CACHE_HOME: join(b.home, ".cache") }, localId: b.id, root: b.bundle, gitRoot: b.root, teamLinkedAt: r.linkedAt, storedVisibility: r.storedVisibility });
  assert.doesNotMatch(built.wire, /quiet/i);

  await b.sync();
  utimesSync(b.abs(`journal/${today}.md`), new Date(now - 60_000), new Date(now - 60_000));
  await sleep(2100);
  await b.sync(["--background"]);
  b.put(`journal/${today}.md`, b.read(`journal/${today}.md`).replace("quiet resume", "quiet and edited"));
  await b.sync();
  const edited = serverRecords(fake, pid).filter((x) => x.kind === "hop" && /edited/.test(x.body));
  assert.deepEqual(edited.map((x) => x.visibility), ["private"]);
  assert.equal(hops().Quiet, "private");
}));

test("a private day from a backup stays private in a day that is marked for the team", () => {
  const day = "2026-03-01";
  const text = (head, hop) => `${head}# ${day}\n\n## ${hop}\n\nResume: x\n`;
  const merged = (dest, pack) => {
    const root = tempDir("mental-restore-privacy-");
    const read = put(root, `journal/${day}.md`, dest);
    put(root, "pack.md", pack);
    mergeJournalFile(join(root, "journal", `${day}.md`), join(root, "pack.md"));
    assert.match(read(), /Backup/);
    return journalAsks(read());
  };
  for (const dest of ["---\ntype: Journal\nvisibility: team\n---\n", "---\ntype: Journal\n---\n", "---\ntype: Journal\n  visibility: team\n---\n"]) {
    for (const [name, head] of Object.entries({ ...HEADS, "no frontmatter": "" })) {
      assert.equal(merged(text(dest, "09:00 — Mine"), text(head, "10:00 — Backup")), "private", `${name} into ${dest}`);
    }
  }
  const team = "---\ntype: Journal\nvisibility: team\n---\n";
  // The backup adds no entry, and its mark still counts.
  for (const dryRun of [true, false]) {
    const root = tempDir("mental-restore-same-");
    const read = put(root, `journal/${day}.md`, text(team, "10:00 — Backup"));
    put(root, "pack.md", text(HEADS.indented, "10:00 — Backup"));
    const merge = (opts) => mergeJournalFile(join(root, "journal", `${day}.md`), join(root, "pack.md"), opts).changed;
    assert.equal(merge({ dryRun }), true);
    assert.equal(journalAsks(read()), dryRun ? "team" : "private");
    assert.equal(read().split("10:00").length, 2);
    if (!dryRun) assert.equal(merge({}), false, "a second restore changes nothing");
  }
  assert.equal(merged(text(team, "09:00 — Mine"), text("---\ntype: Journal\n---\n", "10:00 — Backup")), "team");
});

test("a new value replaces a bracketed list that is written over several lines", () => {
  const root = tempDir("mental-long-list-");
  const update = (refs) => {
    const read = put(root, "decisions/d.md", `---\ntype: Decision\ntitle: D\n${refs}\nstatus: decided\n  visibility: private\n---\n# D\n\nText.\n`);
    updateDecision(root, "decisions/d.md", { title: "D", refs: ["https://example.com/new"] });
    return read();
  };
  const whole = update("refs: [\n  https://example.com/a,\n  https://example.com/b\n]");
  assert.match(whole, /\nrefs: \[[^\n]*https:\/\/example\.com\/new[^\n]*\]\nstatus: decided\n {2}visibility: private\ntimestamp: /);
  for (const refs of ['refs: [\n  "https://example.com/a?b[]=1",\n  https://example.com/b\n]', 'refs: ["https://example.com/a?b[]=1",\n  https://example.com/b # see [1]\n  ,https://example.com/c\n]']) {
    assert.match(update(refs), /\nrefs: \[[^\n]*new[^\n]*\]\nstatus: decided\n {2}visibility: private\n/);
  }
  assert.match(update("refs: [\n  visibility: private # [personal]"), /\n {2}visibility: private # \[personal\]\nstatus: decided\n/);
  assert.match(update('refs: ["https://example.com/a?b[]=1",\nvisibility:[private]'), /\nvisibility:\[private\]\nstatus: decided\n/);
  // A list that never ends must not swallow the lines after it.
  assert.match(update("refs: [\n  https://example.com/a,"), /\nstatus: decided\n {2}visibility: private\ntimestamp: /);
});
