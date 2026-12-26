import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncHops } from "../bin/lib/pro-sync.mjs";
import { tempHome } from "./helpers.mjs";
import { conceptText } from "./pro-concept-helpers.mjs";

const sha = (t) => createHash("sha256").update(t).digest("hex");
const ME = "acc_me00000000000000000";

/** A client whose answers a test scripts; it counts every call. */
function stubClient({ push = () => ({ ok: true, results: [], last_seq: 0 }), changes = () => ({ ok: true, changes: [], last_seq: 0, more: false }) } = {}) {
  const calls = { push: 0, changes: 0, me: 0 };
  return {
    calls,
    push: async (_p, c) => { calls.push += 1; return push(c); },
    changes: async (_p, since) => { calls.changes += 1; return changes(since); },
    me: async () => { calls.me += 1; return { ok: true, account: { id: ME } }; },
  };
}

function bundle() {
  const home = tempHome("mental-hostile-");
  const root = join(home, "bundle");
  mkdirSync(join(root, "notes"), { recursive: true });
  return { home, root, env: { XDG_CACHE_HOME: join(home, ".cache") } };
}
const run = (b, client) =>
  syncHops({ home: b.home, env: b.env, localId: "hostile-test", root: b.root, gitRoot: null, serverProjectId: "prj_xxxxxxxxxxxxxxxxxxxx", client, concepts: { personal: false } });

test("a conflict answer whose body does not match its hash is refused and writes nothing", async () => {
  const b = bundle();
  const mine = conceptText({ title: "Mine" });
  writeFileSync(join(b.root, "notes/a.md"), mine);
  const client = stubClient({
    push: (changes) => ({ ok: true, last_seq: 1, results: changes.map((c) => ({ key: c.key, status: "conflict", server: { hash: sha("other"), body: "tampered", deleted: false, seq: 1 } })) }),
  });
  const r = await run(b, client);
  assert.equal(r.rejected, 1);
  assert.equal(existsSync(join(b.root, "conflicts")), false);
  assert.equal((await import("node:fs")).readFileSync(join(b.root, "notes/a.md"), "utf8"), mine);
});

test("push results for keys that were never sent are ignored", async () => {
  const b = bundle();
  writeFileSync(join(b.root, "notes/a.md"), conceptText({ title: "Mine" }));
  const client = stubClient({
    push: () => ({ ok: true, last_seq: 9, results: [{ key: "notes/ghost.md", status: "ok", seq: 9 }, { key: "../../etc/x.md", status: "ok", seq: 10 }] }),
  });
  const r = await run(b, client);
  assert.equal(r.pushed, 0);
  assert.equal(r.records.pushed, 0);
  // Not recorded as synced, so it is sent again next time.
  const again = stubClient({ push: (c) => ({ ok: true, last_seq: 1, results: c.map((x) => ({ key: x.key, status: "ok", seq: 1 })) }) });
  assert.equal((await run(b, again)).records.pushed, 1);
});

test("pulled records without an author, from another author, or of an unknown kind change nothing", async () => {
  const b = bundle();
  const body = "x\n";
  const rec = (over) => ({ key: "notes/x.md", kind: "note", visibility: "private", hash: sha(body), body, deleted: false, seq: 1, author_id: ME, ...over });
  const client = stubClient({
    changes: () => ({
      ok: true,
      last_seq: 4,
      more: false,
      changes: [rec({ author_id: undefined, seq: 1 }), rec({ author_id: "acc_other", seq: 2 }), rec({ kind: "presence", seq: 3 }), rec({ key: "notes/ok.md", seq: 4 })],
    }),
  });
  const r = await run(b, client);
  assert.equal(r.pulled, 1);
  assert.equal(existsSync(join(b.root, "notes/x.md")), false);
  assert.equal(existsSync(join(b.root, "notes/ok.md")), true);
  assert.equal(client.calls.me, 1, "the account id is asked for once, and only when a concept arrives");
});

test("a server that names the account is not asked who it is", async () => {
  const b = bundle();
  const client = stubClient({ changes: () => ({ ok: true, last_seq: 0, more: false, changes: [], account_id: ME, device_id: "dev_1", owner_type: "account" }) });
  await run(b, client);
  assert.equal(client.calls.me, 0);
});

test("a tombstone pulled for a file that was never synced and is not on disk is only recorded", async () => {
  const b = bundle();
  const client = stubClient({
    changes: () => ({ ok: true, last_seq: 1, more: false, changes: [{ key: "notes/gone.md", kind: "note", visibility: "private", hash: "-", body: null, deleted: true, seq: 1, author_id: ME }] }),
  });
  const r = await run(b, client);
  assert.equal(r.records.deletedLocal, 0);
  assert.equal(r.rejected, 0);
});

test("a tombstone with a hash other than \"-\" is refused", async () => {
  const b = bundle();
  writeFileSync(join(b.root, "notes/keep.md"), conceptText({ title: "Keep" }));
  const first = stubClient({ push: (c) => ({ ok: true, last_seq: 1, results: c.map((x) => ({ key: x.key, status: "ok", seq: 1 })) }) });
  await run(b, first);
  const client = stubClient({
    changes: () => ({ ok: true, last_seq: 2, more: false, changes: [{ key: "notes/keep.md", kind: "note", visibility: "private", hash: "abc", body: null, deleted: true, seq: 2, author_id: ME }] }),
  });
  const r = await run(b, client);
  assert.equal(r.rejected, 1);
  assert.equal(existsSync(join(b.root, "notes/keep.md")), true);
});
