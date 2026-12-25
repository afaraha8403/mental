import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { projectPro } from "../src/entitlements";
import { TOMBSTONE_TTL_MS, type SyncSpace } from "../src/sync-space";
import { account, admit, change, createTeam, createTeamProject, newProject, pull, push } from "./helpers";

const namespace = env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>;
const spaceOf = (id: string) => namespace.get(namespace.idFromName(id));

/** Runs one call inside the space and counts what Cloudflare bills for: rows read and rows written. */
async function billed<T>(projectId: string, fn: (space: SyncSpace) => T | Promise<T>) {
  return runInDurableObject(spaceOf(projectId), async (space, state) => {
    const proto = Object.getPrototypeOf(state.storage.sql);
    const real = proto.exec;
    const cursors: SqlStorageCursor<any>[] = [];
    proto.exec = function (...args: unknown[]) {
      const cursor = real.apply(this, args);
      cursors.push(cursor);
      return cursor;
    };
    try {
      const value = await fn(space);
      return {
        value,
        read: cursors.reduce((n, c) => n + c.rowsRead, 0),
        written: cursors.reduce((n, c) => n + c.rowsWritten, 0),
        statements: cursors.length,
      };
    } finally {
      proto.exec = real;
    }
  });
}

/** Fills a space directly, which is much faster than pushing. */
async function fill(projectId: string, author: string, rows: number, visibility = "private") {
  await runInDurableObject(spaceOf(projectId), (_i, state) => {
    state.storage.transactionSync(() => {
      const sql = state.storage.sql;
      for (let i = 1; i <= rows; i++) {
        sql.exec(
          "INSERT INTO records (author_id, key, kind, visibility, hash, body, seq, device_id, updated_at) VALUES (?, ?, 'note', ?, ?, 'x', ?, 'dev', 1)",
          author, `notes/${String(i).padStart(6, "0")}.md`, visibility, "a".repeat(64), i,
        );
      }
      sql.exec("UPDATE meta SET v = ? WHERE k IN ('last_seq', 'live_keys', 'total_rows')", String(rows));
    });
  });
}

describe("what a sync costs the space", () => {
  it("an idle pull of a large space reads a handful of rows", async () => {
    const { device, session } = await account();
    const project = await newProject(device.token);
    await pull(device.token, project);
    await fill(project, session.accountId, 3000);
    const who = { accountId: session.accountId, deviceId: device.deviceId };
    const idle = await billed(project, (s) => s.changes(who, 3000, 500));
    expect(idle.value).toMatchObject({ changes: [], last_seq: 3000, more: false });
    expect(idle.read).toBeLessThan(20);
    expect(idle.written).toBe(0);
  });

  it("a page reads each of its rows about once, however many follow", async () => {
    const { device, session } = await account();
    const project = await newProject(device.token);
    await pull(device.token, project);
    await fill(project, session.accountId, 3000);
    const who = { accountId: session.accountId, deviceId: device.deviceId };
    const page = await billed(project, (s) => s.changes(who, 0, 500));
    expect(page.value.changes).toHaveLength(500);
    expect(page.value).toMatchObject({ last_seq: 500, more: true });
    expect(page.read).toBeLessThan(1100);
  });

  it("a push of 100 new records needs about two statements per record", async () => {
    const { device, session } = await account();
    const project = await newProject(device.token);
    await pull(device.token, project);
    const changes = await Promise.all(Array.from({ length: 100 }, (_, i) => change({ key: `notes/${i}.md`, kind: "note", body: `n${i}` })));
    const r = await billed(project, (s) => s.push({ accountId: session.accountId, deviceId: device.deviceId }, changes));
    expect(r.value.results.every((x) => x.status === "ok")).toBe(true);
    expect(r.value.last_seq).toBe(100);
    expect(r.statements).toBeLessThan(230);
    expect(r.written).toBeLessThan(420);
  });

  it("finding the oldest deleted record does not scan the live ones", async () => {
    const { device, session } = await account();
    const project = await newProject(device.token);
    await pull(device.token, project);
    await fill(project, session.accountId, 3000);
    const r = await billed(project, (s) => s.alarm());
    expect(r.read).toBeLessThan(30);
  });
});

describe("answers of a space", () => {
  it("push and changes name the caller and the kind of project", async () => {
    const owner = await account();
    const mine = await newProject(owner.device.token);
    const caller = { account_id: owner.session.accountId, device_id: owner.device.deviceId };
    expect((await push(owner.device.token, mine, [])).body).toMatchObject({ ...caller, owner_type: "account" });
    expect((await pull(owner.device.token, mine)).body).toMatchObject({ ...caller, owner_type: "account", purged_seq: 0 });
    const team = await createTeamProject(owner.session, await createTeam(owner.session));
    expect((await pull(owner.device.token, team)).body).toMatchObject({ ...caller, owner_type: "team" });
  });

  it("a page of bodies that JSON makes six times larger stays under the client's 8 MiB limit", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    for (let i = 0; i < 8; i++) await push(device.token, project, [await change({ key: `notes/${i}.md`, kind: "note", body: `${i}${"\u0001".repeat(600_000)}` })]);
    let since = 0;
    const keys: string[] = [];
    for (let pages = 0; pages < 10; pages++) {
      const res = await pull(device.token, project, `?since=${since}`);
      expect(JSON.stringify(res.body).length).toBeLessThan(8 * 1024 * 1024);
      keys.push(...res.body.changes.map((c: { key: string }) => c.key));
      since = res.body.last_seq;
      if (!res.body.more) break;
    }
    expect(keys).toHaveLength(8);
  });

  it("many conflicts at once answer with some bodies and name the rest", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const big = (tag: string) => tag.padEnd(1_000_000, "\n");
    for (let i = 0; i < 6; i++) await push(device.token, project, [await change({ key: `notes/${i}.md`, kind: "note", visibility: "private", body: big(`server ${i}`) })]);
    const res = await push(device.token, project, await Promise.all(Array.from({ length: 6 }, (_, i) => change({ key: `notes/${i}.md`, kind: "note", body: `mine ${i}` }))));
    const servers = res.body.results.map((r: any) => r.server);
    expect(res.body.results.every((r: any) => r.status === "conflict")).toBe(true);
    expect(servers.every((s: any) => /^[0-9a-f]{64}$/.test(s.hash) && s.visibility === "private" && s.seq > 0)).toBe(true);
    const bodies = servers.filter((s: any) => typeof s.body === "string").length;
    expect(bodies).toBeGreaterThan(0);
    expect(bodies).toBeLessThan(6);
  });

  it("a member sees withdrawn records in order between the others, across pages", async () => {
    const owner = await account();
    const peer = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    await admit(teamId, project, peer.session.accountId);
    const c = (key: string, visibility: "team" | "private", base?: string) => change({ key, kind: "note", body: key, visibility, base });
    const first = await Promise.all(["a", "b", "c", "d"].map((k) => c(k, "team")));
    await push(owner.device.token, project, first);
    await push(owner.device.token, project, [await c("b", "private", first[1].hash), await c("e", "team"), await c("d", "private", first[3].hash), await c("f", "private")]);
    const seen: [string, boolean][] = [];
    let since = 0;
    for (;;) {
      const res = await pull(peer.device.token, project, `?since=${since}&limit=2`);
      seen.push(...res.body.changes.map((x: any) => [x.key, x.deleted]));
      since = res.body.last_seq;
      if (!res.body.more) break;
    }
    expect(seen).toEqual([["a", false], ["c", false], ["b", true], ["e", false], ["d", true]]);
    expect(since).toBe(8);
  });

  it("tells devices which deletes it has forgotten", async () => {
    const { device, session } = await account();
    const project = await newProject(device.token);
    const a = await change({ key: "notes/a.md", kind: "note", body: "a" });
    await push(device.token, project, [a, await change({ key: "notes/b.md", kind: "note", body: "b" })]);
    await push(device.token, project, [{ key: a.key, kind: "note", visibility: "private", base: a.hash, hash: "-", deleted: true }]);
    await push(device.token, project, [await change({ key: "notes/c.md", kind: "note", body: "c" })]);
    await runInDurableObject(spaceOf(project), (_i, s) => void s.storage.sql.exec("UPDATE records SET updated_at = ? WHERE deleted = 1", Date.now() - TOMBSTONE_TTL_MS - 1));
    expect((await pull(device.token, project)).body.purged_seq).toBe(0);
    await runDurableObjectAlarm(spaceOf(project));
    const after = await pull(device.token, project);
    expect(after.body.purged_seq).toBe(3);
    expect(after.body.changes.map((x: any) => x.key)).toEqual(["notes/b.md", "notes/c.md"]);
    expect(session.accountId).toBe(after.body.account_id);
  });
});

describe("the Pro check of a request", () => {
  it("reads only the entitlements of the project's own owners", async () => {
    const real = env.DB.prepare.bind(env.DB);
    const asked: string[] = [];
    const db = { prepare: (sql: string) => (asked.push(sql), real(sql)) };
    projectPro({ ...env, DB: db } as unknown as Env, "prj_x");
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${asked[0]}`).bind("prj_x", Date.now()).all<{ detail: string }>();
    const plan = results.map((r) => r.detail).filter((d) => /entitlements| e /.test(d));
    expect(plan).toHaveLength(2);
    for (const step of plan) expect(step).toMatch(/owner_type=\? AND owner_id=\?/);
    expect(results.map((r) => r.detail).join("\n")).not.toMatch(/SCAN/);
  });
});
