import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadBindings, projectSliceDir, resolveOrCreateBinding } from "../bin/lib/bindings.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { NO_BG, envelope, mentalAsync } from "./pro-helpers.mjs";
import { initRepo } from "./helpers.mjs";
import { conceptDevice, conceptText, pushedChanges, readTree, serverRecords } from "./pro-concept-helpers.mjs";

const prjOf = (r) => r.data.project.serverProjectId;
const ledgerRows = (d, prj) => {
  if (!existsSync(d.cache())) return 0;
  const db = new DatabaseSync(d.cache());
  try {
    return db.prepare("SELECT COUNT(*) AS n FROM sync_ledger WHERE project = ?").get(prj).n;
  } catch {
    return 0;
  } finally {
    db.close();
  }
};
const bindingOf = (d) => loadBindings(d.home).bindings.find((b) => b.id === d.id);

/** Runs the CLI from the home directory, which is not a git repo, so the personal bundle resolves. */
const personal = (fake, d) => ({
  run: (args, extra = {}) => mentalAsync(d.home, d.home, args, { MENTAL_PRO_SERVER: fake.url, ...NO_BG, ...extra }),
  json: async (args) => envelope(await mentalAsync(d.home, d.home, [...args, "--json"], { MENTAL_PRO_SERVER: fake.url, ...NO_BG })),
  root: join(d.home, ".mental"),
});

test("project link --create, unlink and relink: no server data touched, no duplicates after relinking", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    await a.decide("Linked decision");
    for (let i = 0; i < 6; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `Note ${i}` }));

    const none = await a.json(["project", "link"]);
    assert.equal(none.ok, false);
    assert.equal(none.error.code, "no-match");
    assert.match(none.error.hint, /--create/);
    assert.equal(fake.requests("POST", "/v1/projects").length, 0, "plain link never creates");

    const created = await a.json(["project", "link", "--create", "--name", "My Pro Project"]);
    assert.equal(created.ok, true, JSON.stringify(created));
    assert.equal(created.data.linked, "created");
    const prj = prjOf(created);
    assert.equal(bindingOf(a).serverProjectId, prj);
    assert.equal(fake.state.projects.get(prj).name, "My Pro Project");
    assert.deepEqual(fake.state.projects.get(prj).origins, ["github.com/afaraha8403/mental"]);
    assert.equal(fake.state.projects.get(prj).kind, "repo");

    const synced = await a.sync();
    assert.equal(prjOf(synced), prj);
    assert.equal(synced.data.linked, "existing-link");
    const records = serverRecords(fake, prj).length;
    assert.ok(ledgerRows(a, prj) >= 7);

    const unlinked = await a.json(["project", "unlink"]);
    assert.equal(unlinked.data.unlinked, true);
    assert.equal(bindingOf(a).serverProjectId, undefined);
    assert.equal(ledgerRows(a, prj), 0, "the ledger for that project is gone");
    assert.equal(serverRecords(fake, prj).length, records, "unlink never touches server data");
    assert.equal(fake.requests("DELETE").length, 0);
    assert.ok(a.read("notes/n0.md"), "local files stay");
    assert.equal((await a.json(["project", "unlink"])).data.unlinked, false, "unlink twice is fine");
    const status = envelope(await a.run(["pro", "status", "--json"]));
    assert.equal(status.data.project.serverProjectId, null);

    // Relinking finds the same project by origin and resyncs with nothing duplicated, conflicted or deleted.
    const relinked = await a.json(["project", "link"]);
    assert.equal(relinked.data.linked, "existing");
    assert.equal(prjOf(relinked), prj);
    const again = await a.sync();
    assert.equal(again.data.records.conflicts, 0);
    assert.equal(again.data.pulled, 0);
    assert.equal(serverRecords(fake, prj).length, records);
    assert.deepEqual(pushedChanges(fake).filter((c) => c.deleted), []);
    assert.equal(fake.state.projects.size, 1);
  } finally {
    await fake.close();
  }
});

test("project link --project verifies the project and its kind; bad input is a usage error", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    await a.note("Shared fact");
    const first = await a.sync();
    const prj = prjOf(first);

    const bad = await b.json(["project", "link", "--project", "nope"]);
    assert.equal(bad.error.code, "usage");
    const both = await b.json(["project", "link", "--project", prj, "--create"]);
    assert.equal(both.error.code, "usage");
    const nameOnly = await b.json(["project", "link", "--name", "x"]);
    assert.equal(nameOnly.error.code, "usage");
    const unknown = await b.json(["project", "link", "--project", "prj_xxxxxxxxxxxxxxxxxxxx"]);
    assert.equal(unknown.error.code, "not-found");
    assert.equal(bindingOf(b).serverProjectId, undefined);

    const ok = await b.json(["project", "link", "--project", prj]);
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.data.linked, "flag");
    assert.equal(bindingOf(b).serverProjectId, prj);
    const pulled = await b.sync();
    assert.equal(pulled.data.records.pulled, 1);

    // Another account cannot see the project.
    const other = await conceptDevice(fake, {}, "acc_other0000000000000");
    const denied = await other.json(["project", "link", "--project", prj]);
    assert.equal(denied.error.code, "not-found");

    const sub = await a.json(["project", "frobnicate"]);
    assert.equal(sub.error.code, "usage");
  } finally {
    await fake.close();
  }
});

test("a non-git personal bundle syncs to the account's single personal project", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    const pa = personal(fake, a);
    const pb = personal(fake, b);
    const w = await pa.run(["note", "--title", "Personal fact", "--body", "Only mine.", "--tag", "me", "--json"]);
    assert.equal(w.status, 0, w.stderr + w.stdout);
    const rel = envelope(w).data.path;
    assert.equal(existsSync(join(pa.root, rel)), true);

    const early = await pa.json(["sync"]);
    assert.equal(early.error.code, "no-personal-project");
    assert.match(early.error.message, /not in a git repository/);
    assert.match(early.error.hint, /^Go to the folder of your repository.*--create/);
    assert.equal(fake.requests("POST", "/v1/projects").length, 0);

    const made = await pa.json(["project", "link", "--create"]);
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(made.data.linked, "created");
    const prj = prjOf(made);
    assert.equal(fake.state.projects.get(prj).kind, "personal");
    assert.deepEqual(loadBindings(a.home).personal, { serverProjectId: prj, proProfile: "default" });

    const first = await pa.json(["sync"]);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.data.project.id, "personal");
    assert.equal(first.data.records.pushed, 1);
    // A personal project never shares, and nothing from the project slices or bindings travels.
    assert.deepEqual(pushedChanges(fake).map((c) => [c.key, c.join]), [[rel, undefined]]);
    assert.equal(fake.requests("GET", `/v1/spaces/${prj}/changes`).some((r) => r.query.includes("team_since")), false, "it asks for no teammate's notes");
    assert.equal(fake.sawText("bindings.json"), false);
    assert.equal(fake.sawText(a.home), false);
    assert.equal(pushedChanges(fake).some((c) => c.key.startsWith("projects/")), false);

    // A second device finds the same personal project without --create, and a second create is refused.
    const link = await pb.json(["project", "link"]);
    assert.equal(link.data.linked, "existing");
    assert.equal(prjOf(link), prj);
    const dup = await pb.json(["project", "link", "--create"]);
    assert.equal(dup.ok, false);
    assert.equal(dup.error.code, "conflict");
    assert.match(dup.error.hint, /without --create/);
    const pulled = await pb.json(["sync"]);
    assert.equal(pulled.data.records.pulled, 1);
    assert.equal(readFileSync(join(pb.root, rel), "utf8"), readFileSync(join(pa.root, rel), "utf8"));

    // Edits flow back, a conflict keeps both versions, and the personal bundle shows in pro status.
    const edit = await pb.run(["note", "--title", "Personal fact", "--body", "Edited on B.", "--tag", "me", "--slug", "x", "--json"]);
    assert.equal(edit.status, 0, edit.stderr + edit.stdout);
    for (const p of [pb, pa, pb]) assert.equal((await p.json(["sync"])).ok, true);
    assert.equal(existsSync(join(pa.root, "notes", "x.md")), true);
    const st = await pa.json(["pro", "status"]);
    assert.equal(st.data.project.id, "personal");
    assert.equal(st.data.project.serverProjectId, prj);

    // A repo cannot link to the personal project, and the personal bundle cannot link to a repo project.
    const wrong = await a.json(["project", "link", "--project", prj]);
    assert.equal(wrong.error.code, "wrong-kind");
    const repoPrj = (await a.sync()).data.project.serverProjectId;
    const wrong2 = await pa.json(["project", "unlink"]);
    assert.equal(wrong2.data.unlinked, true);
    assert.equal((await pa.json(["project", "link", "--project", repoPrj])).error.code, "wrong-kind");
    assert.equal(loadBindings(a.home).personal?.serverProjectId, undefined, "unlink cleared the personal link");
  } finally {
    await fake.close();
  }
});

/** A second repo in the same home, bound and linked to its own Pro project. */
async function secondRepo(fake, d, name, origin) {
  const repo = initRepo(d.home, { name, origin });
  const bound = resolveOrCreateBinding({ gitRoot: repo.root, origin, home: d.home });
  const run = (args) => mentalAsync(d.home, repo.root, args, { MENTAL_PRO_SERVER: fake.url, ...NO_BG });
  const sync = async (flags = []) => envelope(await run(["sync", "--json", ...flags]));
  // A move needs the destination bundle to exist; one note creates it.
  const made = await run(["note", "--title", "Seed", "--body", "Seed.", "--tag", "t1", "--json"]);
  assert.equal(made.status, 0, made.stderr + made.stdout);
  return { id: bound.id, root: repo.root, bundle: projectSliceDir(d.home, bound.id), run, sync, name };
}

test("move across two linked projects: a tombstone in the source, a create in the destination, nothing lost", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const b = await conceptDevice(fake);
    const other = await secondRepo(fake, a, "other", "git@github.com:afaraha8403/other.git");
    const decision = await a.decide("Moves house");
    for (let i = 0; i < 6; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `Note ${i}` }));
    const s1 = await a.sync();
    const o1 = await other.sync();
    const prjA = prjOf(s1);
    const prjO = prjOf(o1);
    assert.notEqual(prjA, prjO);
    await b.sync();
    const text = a.read(decision);

    const moved = envelope(await a.run(["move", decision, "--to", other.id, "--json"]));
    assert.equal(moved.ok, true, JSON.stringify(moved));
    assert.equal(a.read(decision), null);
    assert.equal(readFileSync(join(other.bundle, decision), "utf8"), text);

    // Destination first: the record exists in both projects for a moment, and is never missing from both.
    const o2 = await other.sync();
    assert.equal(o2.data.records.pushed, 1);
    assert.equal(serverRecords(fake, prjO).find((r) => r.key === decision).body, text);
    assert.equal(serverRecords(fake, prjA).find((r) => r.key === decision).deleted, false);
    const s2 = await a.sync();
    assert.equal(s2.data.records.deletedRemote, 1);
    assert.equal(s2.data.deletesHeld, 0);
    const tomb = serverRecords(fake, prjA).find((r) => r.key === decision);
    assert.equal(tomb.deleted, true);
    assert.equal(serverRecords(fake, prjO).find((r) => r.key === decision).deleted, false);

    const sb = await b.sync();
    assert.equal(sb.data.records.deletedLocal, 1, "the other device drops it from the source project");
    assert.equal(b.read(decision), null);
    // The destination device (same account, same project by origin) receives it.
    const b2 = await conceptDevice(fake, { origin: "git@github.com:afaraha8403/other.git" });
    const pulled = await b2.sync();
    assert.equal(prjOf(pulled), prjO);
    assert.equal(b2.read(decision), text);
    assert.deepEqual(a.conflicts(), []);
    assert.deepEqual(readTree(other.bundle, ["conflicts"]), {});
  } finally {
    await fake.close();
  }
});

test("move: syncing the source before the destination also loses nothing", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    const other = await secondRepo(fake, a, "other", "git@github.com:afaraha8403/other.git");
    const note = await a.note("Travelling note");
    for (let i = 0; i < 6; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `Note ${i}` }));
    const prjA = prjOf(await a.sync());
    const prjO = prjOf(await other.sync());
    const text = a.read(note);
    assert.equal(envelope(await a.run(["move", note, "--to", other.id, "--json"])).ok, true);
    assert.equal((await a.sync()).data.records.deletedRemote, 1);
    assert.equal((await other.sync()).data.records.pushed, 1);
    assert.equal(serverRecords(fake, prjA).find((r) => r.key === note).deleted, true);
    assert.equal(serverRecords(fake, prjO).find((r) => r.key === note).body, text);
  } finally {
    await fake.close();
  }
});

test("split --copy and a plain split never delete or duplicate server data", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    await a.decide("Before the split");
    for (let i = 0; i < 6; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `Note ${i}` }));
    const first = await a.sync();
    const prj = prjOf(first);
    const records = serverRecords(fake, prj).length;
    const oldTree = a.tree();

    // split --copy: a new UUID with a copy of the files and no ledger. Content is equal, so nothing conflicts.
    assert.equal((await a.run(["split", "--copy", "--json"])).status, 0);
    const copyId = envelope(await a.run(["where", "--json"])).data.id;
    assert.notEqual(copyId, a.id);
    const copied = envelope(await a.run(["sync", "--json"]));
    assert.equal(copied.ok, true, JSON.stringify(copied));
    assert.equal(prjOf(copied), prj, "the same origin finds the same project");
    assert.equal(copied.data.records.conflicts, 0);
    assert.equal(copied.data.records.deletedRemote, 0);
    assert.equal(serverRecords(fake, prj).length, records);
    assert.deepEqual(readTree(projectSliceDir(a.home, copyId), ["decisions", "notes"]), Object.fromEntries(Object.entries(oldTree).filter(([k]) => !k.startsWith("status"))));

    // A plain split starts empty. An empty bundle with no ledger must not tombstone anything; it pulls.
    assert.equal((await a.run(["split", "--json"])).status, 0);
    const emptyId = envelope(await a.run(["where", "--json"])).data.id;
    assert.notEqual(emptyId, copyId);
    const fresh = envelope(await a.run(["sync", "--json"]));
    assert.equal(fresh.ok, true, JSON.stringify(fresh));
    assert.equal(fresh.data.records.deletedRemote, 0);
    assert.equal(fresh.data.deletesHeld, 0);
    assert.equal(fresh.data.records.pulled, records - 0 - 0);
    assert.equal(serverRecords(fake, prj).filter((r) => r.deleted).length, 0);
    assert.deepEqual(readTree(projectSliceDir(a.home, emptyId), ["decisions", "notes"]), Object.fromEntries(Object.entries(oldTree).filter(([k]) => !k.startsWith("status"))));
    assert.deepEqual(pushedChanges(fake).filter((c) => c.deleted), []);
  } finally {
    await fake.close();
  }
});

test("remap back to a linked binding resumes with its own ledger and loses nothing", async () => {
  const fake = await startFakeProServer();
  try {
    const a = await conceptDevice(fake);
    await a.decide("Stays put");
    for (let i = 0; i < 6; i += 1) a.put(`notes/n${i}.md`, conceptText({ title: `Note ${i}` }));
    const prj = prjOf(await a.sync());
    const records = serverRecords(fake, prj).length;
    assert.equal((await a.run(["split", "--json"])).status, 0);
    const fresh = envelope(await a.run(["sync", "--json"]));
    assert.equal(fresh.ok, true);
    // Edit in the old slice while the clone points elsewhere, then remap back.
    a.put("notes/n0.md", conceptText({ title: "Note 0", body: "Edited while detached." }));
    const back = envelope(await a.run(["remap", "--to", a.id, "--json"]));
    assert.equal(back.ok, true, JSON.stringify(back));
    const r = envelope(await a.run(["sync", "--json"]));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(prjOf(r), prj);
    assert.equal(r.data.records.pushed, 1, "only the edit is pushed");
    assert.equal(r.data.records.conflicts, 0);
    assert.equal(r.data.records.deletedRemote, 0);
    assert.equal(serverRecords(fake, prj).length, records);
    assert.equal(serverRecords(fake, prj).find((x) => x.key === "notes/n0.md").body, a.read("notes/n0.md"));
    assert.deepEqual(pushedChanges(fake).filter((c) => c.deleted), []);
  } finally {
    await fake.close();
  }
});


test("without pro.json, project, sync, pro status and the new write flags open no sockets", async () => {
  const { fileURLToPath, pathToFileURL } = await import("node:url");
  const { mental, tempHome } = await import("./helpers.mjs");
  const guard = pathToFileURL(fileURLToPath(new URL("./fixtures/no-sockets.mjs", import.meta.url))).href;
  const home = tempHome("mental-sock-m2-");
  const repo = initRepo(home);
  const log = join(home, "sockets.log");
  const env = { NODE_OPTIONS: `--import ${guard}`, MENTAL_SOCKET_LOG: log, MENTAL_SKIP_UPDATE_CHECK: "1" };
  const runs = [
    ["decide", "--json", "--title", "Private offline", "--body", "No sockets.", "--tag", "offline", "--private"],
    ["note", "--json", "--title", "Raw offline", "--body", "No sockets.", "--tag", "offline", "--no-redact"],
    ["attention", "--json", "--title", "Private thread", "--kind", "thread", "--tag", "offline", "--private"],
    ["project", "unlink", "--json"],
    ["project", "link", "--json"],
    ["sync", "--json", "--confirm-deletes"],
    ["pro", "status", "--json"],
    ["heartbeat", "--json"],
  ];
  for (const args of runs) {
    const r = mental(home, repo.root, args, env);
    assert.doesNotThrow(() => JSON.parse(r.stdout), `${args.join(" ")}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /socket guard/, `${args.join(" ")} tried a socket`);
    assert.equal(existsSync(log) ? readFileSync(log, "utf8") : "", "", `${args.join(" ")} opened a socket`);
  }
});
