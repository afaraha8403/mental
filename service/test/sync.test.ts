import { describe, expect, it } from "vitest";
import { account, admit, call, change, createTeam, createTeamProject, db, newProject, pairDevice, pull, push, sha256 } from "./helpers";

async function setup() {
  const acc = await account();
  const project = await newProject(acc.device.token);
  return { ...acc, project };
}
const res0 = (r: { body: any }) => r.body.results[0];

describe("push outcomes", () => {
  it("inserts a new record with a server seq and returns last_seq", async () => {
    const { device, project } = await setup();
    const r = await push(device.token, project, [await change({ key: "a", body: "hello" })]);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, results: [{ key: "a", status: "ok", seq: 1 }], last_seq: 1 });
    const g = await pull(device.token, project);
    expect(g.body.changes).toHaveLength(1);
    expect(g.body.changes[0]).toMatchObject({ key: "a", kind: "hop", visibility: "team", body: "hello", deleted: false, seq: 1 });
    expect(g.body.changes[0].hash).toBe(await sha256("hello"));
  });

  it("accepts an empty body string and an empty change list", async () => {
    const { device, project } = await setup();
    expect(res0(await push(device.token, project, [await change({ key: "empty", body: "" })])).status).toBe("ok");
    const none = await push(device.token, project, []);
    expect(none.body.results).toEqual([]);
  });

  it("is idempotent: re-pushing the same change returns the same seq and writes nothing", async () => {
    const { device, project } = await setup();
    const c = await change({ key: "a", body: "x" });
    const first = res0(await push(device.token, project, [c]));
    const again = await push(device.token, project, [c]);
    expect(res0(again)).toEqual(first);
    expect(again.body.last_seq).toBe(1);
    expect((await pull(device.token, project)).body.changes).toHaveLength(1);
  });

  it("is idempotent even when the client's base is stale (retry after a lost response)", async () => {
    const { device, project } = await setup();
    const c = await change({ key: "a", body: "x", base: null });
    await push(device.token, project, [c]);
    const retry = await push(device.token, project, [{ ...c, base: "0".repeat(64) }]);
    expect(res0(retry)).toMatchObject({ key: "a", status: "ok", seq: 1 });
  });

  it("updates with the right base and bumps seq", async () => {
    const { device, project } = await setup();
    const v1 = await change({ key: "a", body: "one" });
    await push(device.token, project, [v1]);
    const v2 = await change({ key: "a", body: "two", base: v1.hash });
    const r = await push(device.token, project, [v2]);
    expect(res0(r)).toMatchObject({ key: "a", status: "ok", seq: 2 });
    const g = await pull(device.token, project);
    expect(g.body.changes).toHaveLength(1);
    expect(g.body.changes[0].body).toBe("two");
  });

  it("returns the server version on a base mismatch and keeps the stored record", async () => {
    const { device, project } = await setup();
    const v1 = await change({ key: "a", body: "one" });
    await push(device.token, project, [v1]);
    const stale = await change({ key: "a", body: "mine", base: "f".repeat(64) });
    const r = res0(await push(device.token, project, [stale]));
    expect(r).toMatchObject({ key: "a", status: "conflict", server: { hash: v1.hash, body: "one", deleted: false, seq: 1, visibility: "team" } });
    expect((await pull(device.token, project)).body.changes[0].body).toBe("one");
  });

  it("conflicts when a new key is pushed against an existing record with base null", async () => {
    const { device, project } = await setup();
    await push(device.token, project, [await change({ key: "a", body: "one" })]);
    const r = res0(await push(device.token, project, [await change({ key: "a", body: "other", base: null })]));
    expect(r.status).toBe("conflict");
    expect(r.server.body).toBe("one");
  });

  it("conflicts when base names a record that does not exist", async () => {
    const { device, project } = await setup();
    const r = res0(await push(device.token, project, [await change({ key: "ghost", body: "x", base: "a".repeat(64) })]));
    expect(r).toMatchObject({ key: "ghost", status: "conflict", server: { hash: null, body: null, deleted: false, seq: 0, visibility: null } });
  });

  it("deletes with a '-' tombstone, serves it, and refuses a recreate with base null", async () => {
    const { device, project } = await setup();
    const v1 = await change({ key: "a", body: "one" });
    await push(device.token, project, [v1]);
    const del = await push(device.token, project, [await change({ key: "a", deleted: true, base: v1.hash })]);
    expect(res0(del)).toMatchObject({ key: "a", status: "ok", seq: 2 });
    const g = await pull(device.token, project);
    expect(g.body.changes).toHaveLength(1);
    expect(g.body.changes[0]).toMatchObject({ key: "a", hash: "-", body: null, deleted: true, seq: 2 });

    const naive = res0(await push(device.token, project, [await change({ key: "a", body: "again", base: null })]));
    expect(naive).toMatchObject({ key: "a", status: "conflict", server: { hash: "-", body: null, deleted: true, seq: 2, visibility: "team" } });
  });

  it("recreates after a tombstone with base '-'", async () => {
    const { device, project } = await setup();
    const v1 = await change({ key: "a", body: "one" });
    await push(device.token, project, [v1]);
    await push(device.token, project, [await change({ key: "a", deleted: true, base: v1.hash })]);
    const r = res0(await push(device.token, project, [await change({ key: "a", body: "reborn", base: "-" })]));
    expect(r).toMatchObject({ key: "a", status: "ok", seq: 3 });
    const g = await pull(device.token, project);
    expect(g.body.changes[0]).toMatchObject({ body: "reborn", deleted: false, seq: 3 });
  });

  it("treats re-deleting a tombstone as idempotent and a delete with a stale base as a conflict", async () => {
    const { device, project } = await setup();
    const v1 = await change({ key: "a", body: "one" });
    await push(device.token, project, [v1]);
    const del = await change({ key: "a", deleted: true, base: v1.hash });
    await push(device.token, project, [del]);
    expect(res0(await push(device.token, project, [del]))).toMatchObject({ key: "a", status: "ok", seq: 2 });

    const v2 = await change({ key: "b", body: "x" });
    await push(device.token, project, [v2]);
    const stale = res0(await push(device.token, project, [await change({ key: "b", deleted: true, base: "e".repeat(64) })]));
    expect(stale.status).toBe("conflict");
    expect((await pull(device.token, project)).body.changes.find((c: any) => c.key === "b").deleted).toBe(false);
  });

  it("rejects a wrong hash and stores nothing", async () => {
    const { device, project } = await setup();
    const c = { ...(await change({ key: "a", body: "real" })), hash: await sha256("other") };
    expect(res0(await push(device.token, project, [c]))).toEqual({ key: "a", status: "rejected", code: "bad_request" });
    const upper = { ...(await change({ key: "u", body: "real" })) };
    upper.hash = upper.hash.toUpperCase();
    expect(res0(await push(device.token, project, [upper])).status).toBe("rejected");
    expect((await pull(device.token, project)).body.changes).toEqual([]);
  });

  it("hashes the UTF-8 bytes, not UTF-16 units", async () => {
    const { device, project } = await setup();
    const body = "héllo 🧠 日本語";
    expect(res0(await push(device.token, project, [await change({ key: "u", body })])).status).toBe("ok");
    expect((await pull(device.token, project)).body.changes[0].body).toBe(body);
  });

  it.each([
    ["empty key", { key: "" }],
    ["key over 512 chars", { key: "k".repeat(513) }],
    ["unknown kind", { kind: "journal" }],
    ["unknown visibility", { visibility: "public" }],
    ["base not a hash", { base: "abc" }],
    ["base of the wrong type", { base: 5 }],
    ["deleted of the wrong type", { deleted: "yes" }],
  ])("rejects a bad field: %s", async (_name, patch) => {
    const { device, project } = await setup();
    const c = { ...(await change({ key: "ok", body: "x" })), ...patch };
    const r = res0(await push(device.token, project, [c]));
    expect(r.status).toBe("rejected");
    expect(r.code).toBe("bad_request");
    expect((await pull(device.token, project)).body.changes).toEqual([]);
  });

  it("rejects a change that is not an object, a missing body and a delete with a body", async () => {
    const { device, project } = await setup();
    const r = await push(device.token, project, [
      "string",
      null,
      { key: "nobody", kind: "hop", visibility: "team", base: null, hash: await sha256("") },
      { key: "d", kind: "hop", visibility: "team", base: null, hash: "-", deleted: true, body: "x" },
      { key: "nohash", kind: "hop", visibility: "team", base: null, body: "x" },
    ]);
    expect(r.body.results.map((x: any) => x.status)).toEqual(Array(5).fill("rejected"));
    expect(r.body.results[0].key).toBeNull();
    expect(r.body.results[2].key).toBe("nobody");
  });

  it("accepts a 512-char key and a body of exactly 1 MiB, and rejects 1 MiB + 1 byte", async () => {
    const { device, project } = await setup();
    const exact = "a".repeat(1024 * 1024);
    const over = "a".repeat(1024 * 1024 + 1);
    const r = await push(device.token, project, [
      await change({ key: "k".repeat(512), body: "x" }),
      await change({ key: "exact", body: exact }),
      await change({ key: "over", body: over }),
    ]);
    expect(r.status).toBe(200);
    expect(r.body.results.map((x: any) => x.status)).toEqual(["ok", "ok", "rejected"]);
  });

  it("counts a 1 MiB limit in bytes: multibyte text over the limit is rejected", async () => {
    const { device, project } = await setup();
    const body = "é".repeat(600_000); // 1.2 MB in UTF-8, 600k UTF-16 units
    const r = await push(device.token, project, [await change({ key: "wide", body })]);
    expect(res0(r).status).toBe("rejected");
  });

  it("rejects a request body over 4 MB with 400", async () => {
    const { device, project } = await setup();
    const chunk = "b".repeat(1024 * 1024);
    const changes = await Promise.all([0, 1, 2, 3, 4].map((i) => change({ key: `big${i}`, body: chunk + i })));
    const r = await push(device.token, project, changes);
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("bad_request");
    expect((await pull(device.token, project)).body.changes).toEqual([]);
  });

  it("accepts exactly 500 changes and rejects 501 with 400", async () => {
    const { device, project } = await setup();
    const make = async (n: number) => Promise.all(Array.from({ length: n }, (_, i) => change({ key: `k${i}`, body: `b${i}` })));
    const over = await push(device.token, project, await make(501));
    expect(over.status).toBe(400);
    expect((await pull(device.token, project)).body.changes).toEqual([]);
    const exact = await push(device.token, project, await make(500));
    expect(exact.status).toBe(200);
    expect(exact.body.results.every((r: any) => r.status === "ok")).toBe(true);
    expect(exact.body.last_seq).toBe(500);
  });

  it("rejects a body that is not { changes: [...] }", async () => {
    const { device, project } = await setup();
    for (const rawBody of ["[]", "{}", '{"changes":"x"}', "null", "nope"]) {
      const r = await call(`/v1/spaces/${project}/push`, { rawBody, bearer: device.token });
      expect(r.status, rawBody).toBe(400);
    }
  });

  it("applies a mixed batch in order: some ok, some rejected, some conflicts", async () => {
    const { device, project } = await setup();
    const seed = await change({ key: "seed", body: "s" });
    await push(device.token, project, [seed]);
    const r = await push(device.token, project, [
      await change({ key: "n1", body: "1" }),
      { ...(await change({ key: "bad", body: "x" })), hash: "0".repeat(64) },
      await change({ key: "seed", body: "other", base: null }),
      await change({ key: "n2", body: "2" }),
    ]);
    expect(r.body.results.map((x: any) => [x.key, x.status])).toEqual([
      ["n1", "ok"],
      ["bad", "rejected"],
      ["seed", "conflict"],
      ["n2", "ok"],
    ]);
    expect(r.body.results[0].seq).toBe(2);
    expect(r.body.results[3].seq).toBe(3);
    expect(r.body.last_seq).toBe(3);
  });

  it("applies two changes to one key inside one batch in order", async () => {
    const { device, project } = await setup();
    const v1 = await change({ key: "a", body: "one" });
    const v2 = await change({ key: "a", body: "two", base: v1.hash });
    const r = await push(device.token, project, [v1, v2]);
    expect(r.body.results.map((x: any) => x.status)).toEqual(["ok", "ok"]);
    expect((await pull(device.token, project)).body.changes[0].body).toBe("two");
  });

  it("serializes parallel pushes: seqs are unique and gapless", async () => {
    const { device, project } = await setup();
    const rs = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => push(device.token, project, [await change({ key: `p${i}`, body: `${i}` })])),
    );
    const seqs = rs.map((r) => r.body.results[0].seq).sort((a: number, b: number) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("allows each record kind", async () => {
    const { device, project } = await setup();
    const kinds = ["hop", "decision", "attention", "note", "status", "presence"];
    const r = await push(device.token, project, await Promise.all(kinds.map((kind) => change({ key: kind, kind, body: kind }))));
    expect(r.body.results.every((x: any) => x.status === "ok")).toBe(true);
  });
});

describe("changes", () => {
  it("orders by seq ascending and returns only seq > since", async () => {
    const { device, project } = await setup();
    // Re-writing a key moves it to the end: ordering follows seq, not key or insertion.
    const a1 = await change({ key: "a", body: "1" });
    await push(device.token, project, [a1, await change({ key: "b", body: "b" }), await change({ key: "c", body: "c" })]);
    await push(device.token, project, [await change({ key: "a", body: "2", base: a1.hash })]);
    const all = await pull(device.token, project);
    expect(all.body.changes.map((c: any) => [c.key, c.seq])).toEqual([["b", 2], ["c", 3], ["a", 4]]);
    expect(all.body.last_seq).toBe(4);
    expect(all.body.more).toBe(false);
    const since = await pull(device.token, project, "?since=2");
    expect(since.body.changes.map((c: any) => c.key)).toEqual(["c", "a"]);
    const caughtUp = await pull(device.token, project, "?since=4");
    expect(caughtUp.body).toMatchObject({ ok: true, changes: [], last_seq: 4, more: false });
  });

  it("pages with limit and more, and a client following last_seq sees every record once", async () => {
    const { device, project } = await setup();
    await push(device.token, project, await Promise.all(Array.from({ length: 25 }, (_, i) => change({ key: `k${String(i).padStart(2, "0")}`, body: `${i}` }))));
    const seen: string[] = [];
    let since = 0;
    let pages = 0;
    for (;;) {
      const page = await pull(device.token, project, `?since=${since}&limit=10`);
      pages++;
      seen.push(...page.body.changes.map((c: any) => c.key));
      since = page.body.last_seq;
      if (!page.body.more) break;
    }
    expect(pages).toBe(3);
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    expect(since).toBe(25);
  });

  it("reports more=false when the page is exactly full", async () => {
    const { device, project } = await setup();
    await push(device.token, project, await Promise.all(Array.from({ length: 5 }, (_, i) => change({ key: `k${i}`, body: `${i}` }))));
    const page = await pull(device.token, project, "?limit=5");
    expect(page.body.changes).toHaveLength(5);
    expect(page.body.more).toBe(false);
  });

  it("defaults the limit to 500 and caps it at 1000", async () => {
    const { device, project } = await setup();
    const all = await Promise.all(Array.from({ length: 1100 }, (_, i) => change({ key: `k${i}`, body: `${i}` })));
    for (let i = 0; i < all.length; i += 500) await push(device.token, project, all.slice(i, i + 500));
    const def = await pull(device.token, project);
    expect(def.body.changes).toHaveLength(500);
    expect(def.body.more).toBe(true);
    const big = await pull(device.token, project, "?limit=5000");
    expect(big.body.changes).toHaveLength(1000);
    expect(big.body.more).toBe(true);
    expect(big.body.last_seq).toBe(1000);
    const rest = await pull(device.token, project, `?since=${big.body.last_seq}&limit=5000`);
    expect(rest.body.changes).toHaveLength(100);
    expect(rest.body.more).toBe(false);
  });

  it.each(["?since=-1", "?since=abc", "?since=1.5", "?limit=0", "?limit=-3", "?limit=x", "?since="])("rejects bad query %s with 400", async (q) => {
    const { device, project } = await setup();
    const r = await pull(device.token, project, q);
    expect(r.status).toBe(400);
  });

  it("includes author_id, device_id and updated_at on every record", async () => {
    const { session, device, project } = await setup();
    const before = Date.now();
    await push(device.token, project, [await change({ key: "a", body: "x" })]);
    const rec = (await pull(device.token, project)).body.changes[0];
    expect(Object.keys(rec).sort()).toEqual(["author_id", "body", "deleted", "device_id", "hash", "key", "kind", "seq", "shared_from", "updated_at", "visibility"].sort());
    expect(rec.author_id).toBe(session.accountId);
    expect(rec.device_id).toBe(device.deviceId);
    expect(rec.updated_at).toBeGreaterThanOrEqual(before);
  });

  it("stamps the author and device server-side and ignores spoofed fields", async () => {
    const { session, device, project } = await setup();
    const c = await change({ key: "a", body: "x", author_id: "acc_victim", device_id: "dev_victim", seq: 999, updated_at: 5, hop: "x" });
    const r = await push(device.token, project, [c]);
    expect(res0(r).seq).toBe(1);
    const rec = (await pull(device.token, project)).body.changes[0];
    expect(rec).toMatchObject({ author_id: session.accountId, device_id: device.deviceId, seq: 1 });
    expect(rec.updated_at).toBeGreaterThan(1000);
  });

  it("records which device wrote last when two devices of one account write", async () => {
    const { session, device, project } = await setup();
    const second = await pairDevice(session, "second");
    const v1 = await change({ key: "a", body: "1" });
    await push(device.token, project, [v1]);
    await push(second.token, project, [await change({ key: "a", body: "2", base: v1.hash })]);
    const rec = (await pull(device.token, project)).body.changes[0];
    expect(rec.device_id).toBe(second.deviceId);
  });
});

describe("two devices of one account (the M1 exit scenario)", () => {
  it("converge to identical hop sets with no duplicates after repeated rounds", async () => {
    const { session, device, project } = await setup();
    const second = await pairDevice(session, "second");
    const hop = (n: string) => change({ key: `hop-${n}`, body: `hop ${n}`, visibility: "private" });
    const a = [await hop("a1"), await hop("a2")];
    const b = [await hop("b1"), await hop("a2")]; // a2 exists on both devices
    for (let round = 0; round < 3; round++) {
      await push(device.token, project, a);
      await push(second.token, project, b);
    }
    const keys = (r: any) => r.body.changes.map((c: any) => c.key).sort();
    const x = await pull(device.token, project);
    const y = await pull(second.token, project);
    expect(keys(x)).toEqual(["hop-a1", "hop-a2", "hop-b1"]);
    expect(keys(y)).toEqual(keys(x));
  });
});

describe("visibility", () => {
  async function twoMembers() {
    // Two accounts in one team project.
    const owner = await account();
    const mate = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    await admit(teamId, project, mate.session.accountId);
    return { owner, mate, project };
  }

  it("never returns another author's private records, but returns team records", async () => {
    const { owner, mate, project } = await twoMembers();
    await push(owner.device.token, project, [
      await change({ key: "shared", body: "team", visibility: "team" }),
      await change({ key: "secret", body: "mine", visibility: "private" }),
    ]);
    await push(mate.device.token, project, [await change({ key: "mate-private", body: "x", visibility: "private" })]);

    const seenByMate = await pull(mate.device.token, project);
    expect(seenByMate.body.changes.map((c: any) => c.key).sort()).toEqual(["mate-private", "shared"]);
    expect(JSON.stringify(seenByMate.body)).not.toContain("mine");
    const seenByOwner = await pull(owner.device.token, project);
    expect(seenByOwner.body.changes.map((c: any) => c.key).sort()).toEqual(["secret", "shared"]);
  });

  it("hides a record again when its author flips it to private, and shows it when flipped to team", async () => {
    const { owner, mate, project } = await twoMembers();
    const v1 = await change({ key: "k", body: "v", visibility: "team" });
    await push(owner.device.token, project, [v1]);
    expect((await pull(mate.device.token, project)).body.changes).toHaveLength(1);
    await push(owner.device.token, project, [await change({ key: "k", body: "v2", visibility: "private", base: v1.hash })]);
    const retracted = await pull(mate.device.token, project, "?since=0");
    expect(retracted.body.changes).toHaveLength(1);
    expect(retracted.body.changes[0]).toMatchObject({ key: "k", deleted: true, body: null, hash: "-" });
    expect(JSON.stringify(retracted.body)).not.toContain("v2");
    expect((await pull(owner.device.token, project)).body.changes).toHaveLength(1);
    expect((await pull(owner.device.token, project)).body.changes[0]).toMatchObject({ deleted: false, visibility: "private" });
  });

  it("keeps keys scoped to the author: the same key from two authors never collides", async () => {
    const { owner, mate, project } = await twoMembers();
    const r1 = await push(owner.device.token, project, [await change({ key: "same", body: "owner" })]);
    const r2 = await push(mate.device.token, project, [await change({ key: "same", body: "mate" })]);
    expect(res0(r1).status).toBe("ok");
    expect(res0(r2).status).toBe("ok");
    const seen = (await pull(owner.device.token, project)).body.changes;
    expect(seen.map((c: any) => [c.author_id, c.body]).sort()).toEqual(
      [[owner.session.accountId, "owner"], [mate.session.accountId, "mate"]].sort(),
    );
  });

  it("does not let one author delete another author's record, and a conflict never exposes it", async () => {
    const { owner, mate, project } = await twoMembers();
    const v = await change({ key: "k", body: "owner-secret", visibility: "private" });
    await push(owner.device.token, project, [v]);
    // The mate's "k" is their own record (author-scoped): base mismatch reports an empty server side.
    const r = res0(await push(mate.device.token, project, [await change({ key: "k", deleted: true, base: v.hash })]));
    expect(r).toMatchObject({ key: "k", status: "conflict", server: { hash: null, body: null, deleted: false, seq: 0, visibility: null } });
    expect((await pull(owner.device.token, project)).body.changes[0].deleted).toBe(false);
  });

  it("returns nothing, and no more pages, when a space holds only others' private records", async () => {
    const { owner, mate, project } = await twoMembers();
    await push(owner.device.token, project, [await change({ key: "p", body: "x", visibility: "private" })]);
    const seen = await pull(mate.device.token, project, "?limit=1");
    expect(seen.body.changes).toEqual([]);
    expect(seen.body.more).toBe(false);
  });
});
