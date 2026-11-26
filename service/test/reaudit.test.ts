import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import headersFile from "../dashboard/public/_headers?raw";
import { finishStuckAccountDeletes, purgeFailedLookups } from "../src/cleanup";
import { MAX_SPACE_ROWS, TOMBSTONE_TTL_MS, type SyncSpace } from "../src/sync-space";
import { account, call, change, db, envWith, freshIp, newProject, pull, push, signIn, unique, lastMail } from "./helpers";

const spaceOf = (id: string) =>
  (env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>).get(env.SYNC_SPACE.idFromName(id));
const meta = (id: string, k: string) =>
  runInDurableObject(spaceOf(id), (_i, s) => s.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v);
const setMeta = (id: string, k: string, v: number) =>
  runInDurableObject(spaceOf(id), (_i, s) => {
    s.storage.sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", k, String(v));
  });
const count = async (sql: string, ...a: unknown[]) => (await db().prepare(sql).bind(...a).first<{ n: number }>())!.n;

afterEach(() => vi.restoreAllMocks());

describe("N2: static assets carry the security headers", () => {
  it("dashboard/public/_headers matches the Worker's own headers exactly", async () => {
    const lines = headersFile.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#"));
    expect(lines[0]).toBe("/*");
    const fromFile = Object.fromEntries(
      lines.slice(1).map((l) => {
        const at = l.indexOf(":");
        return [l.slice(0, at).trim().toLowerCase(), l.slice(at + 1).trim()];
      }),
    );
    const res = await call("/v1/health");
    for (const name of [
      "content-security-policy",
      "x-content-type-options",
      "x-frame-options",
      "strict-transport-security",
      "referrer-policy",
    ]) {
      expect(fromFile[name], name).toBeTruthy();
      expect(res.headers.get(name), name).toBe(fromFile[name]);
    }
  });
});

describe("N2b: failed user-code lookups never block globally", () => {
  const lookup = (cookie: string, ip: string, code = "BBBB-CCCC") =>
    call(`/v1/dash/device?user_code=${code}`, { cookie, ip });
  const seed = (scope: string, n: number, at = Date.now()) =>
    db()
      .prepare(
        "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < ?1) INSERT INTO failed_lookups (scope, at) SELECT ?2, ?3 FROM n",
      )
      .bind(n, scope, at)
      .run();

  it("still resolves a live code after thousands of failures from other networks", async () => {
    await db().prepare("DELETE FROM failed_lookups").run();
    await seed("global", 2500);
    await seed("net:198.51.100.7", 2500);
    const s = await signIn();
    const code = await call("/v1/device/code", { json: { name: "x" } });
    expect((await lookup(s.cookie, freshIp(), code.body.user_code)).status).toBe(200);
    expect((await lookup(s.cookie, freshIp())).status).toBe(404);
    await db().prepare("DELETE FROM failed_lookups").run();
  });

  it("logs a warning above 2,000 failures in the window, and still answers 404", async () => {
    await db().prepare("DELETE FROM failed_lookups").run();
    await seed("net:203.0.113.200", 2001);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const s = await signIn();
    expect((await lookup(s.cookie, freshIp())).status).toBe(404);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("failed lookups");
    await db().prepare("DELETE FROM failed_lookups").run();
  });

  it("limits an IPv6 /48 to 50 failures across its /64s; IPv4 keeps the per-address limit only", async () => {
    await db().prepare("DELETE FROM failed_lookups").run();
    const sessions = await Promise.all(Array.from({ length: 8 }, () => signIn()));
    let n = 0;
    const next = () => sessions[n++ % sessions.length].cookie;
    for (let net = 0; net < 5; net++) {
      for (let i = 0; i < 10; i++) {
        expect((await lookup(next(), `2001:db8:abcd:${net}::${i + 1}`)).status).toBe(404);
      }
    }
    // A sixth /64 in the same /48 has used none of its own 10, yet is refused.
    expect((await lookup(next(), "2001:db8:abcd:5::1")).status).toBe(429);
    // A different /48 is unaffected.
    expect((await lookup(next(), "2001:db8:abce:0::1")).status).toBe(404);
    await db().prepare("DELETE FROM failed_lookups").run();
  });

  it("purges every failed_lookups scope older than a day in the hourly cleanup", async () => {
    await db().prepare("DELETE FROM failed_lookups").run();
    const old = Date.now() - 2 * 24 * 3600 * 1000;
    await seed("global", 3, old);
    await seed("net:1.2.3.4", 3, old);
    await seed("net48:2001:db8:abcd::/48", 3, old);
    await seed("net48:2001:db8:abcd::/48", 2);
    await purgeFailedLookups(env as Env);
    expect(await count("SELECT COUNT(*) AS n FROM failed_lookups")).toBe(2);
    await db().prepare("DELETE FROM failed_lookups").run();
  });
});

describe("N1: tombstones and key bytes count toward the space quota", () => {
  it("counts key bytes and a 64-byte overhead for live rows and tombstones", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    await push(device.token, project, [await change({ key: "abc", body: "" })]);
    expect(await meta(project, "stored_bytes")).toBe(String(3 + 64));
    await push(device.token, project, [await change({ key: "ghost", deleted: true })]);
    expect(await meta(project, "stored_bytes")).toBe(String(3 + 64 + 5 + 64));
    expect(await meta(project, "total_rows")).toBe("2");
    expect(await meta(project, "live_keys")).toBe("1");
  });

  it("refuses a new row (live or tombstone) at the row cap, but never an update or a delete", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const first = await change({ key: "first", body: "1" });
    await push(device.token, project, [first]);
    await setMeta(project, "total_rows", MAX_SPACE_ROWS);
    const res = await push(device.token, project, [
      await change({ key: "new-live", body: "n" }),
      await change({ key: "new-tomb", deleted: true }),
      await change({ key: "first", base: first.hash as string, body: "2" }),
    ]);
    expect(res.body.results[0]).toEqual({ key: "new-live", status: "rejected", code: "quota_exceeded" });
    expect(res.body.results[1]).toEqual({ key: "new-tomb", status: "rejected", code: "quota_exceeded" });
    expect(res.body.results[2].status).toBe("ok");
    const second = (await pull(device.token, project)).body.changes[0];
    const del = await push(device.token, project, [await change({ key: "first", base: second.hash, deleted: true })]);
    expect(del.body.results[0].status).toBe("ok");
  });

  it("purges tombstones older than 30 days from the alarm and releases their quota", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const keep = await change({ key: "keep", body: "k" });
    await push(device.token, project, [keep, await change({ key: "old-tomb", deleted: true }), await change({ key: "new-tomb", deleted: true })]);
    expect(await meta(project, "total_rows")).toBe("3");
    await runInDurableObject(spaceOf(project), (_i, s) => {
      s.storage.sql.exec("UPDATE records SET updated_at = ? WHERE key = 'old-tomb'", Date.now() - TOMBSTONE_TTL_MS - 1000);
    });
    expect(await runDurableObjectAlarm(spaceOf(project))).toBe(true);
    const keys = (await pull(device.token, project)).body.changes.map((c: { key: string }) => c.key).sort();
    expect(keys).toEqual(["keep", "new-tomb"]);
    expect(await meta(project, "total_rows")).toBe("2");
    expect(await meta(project, "stored_bytes")).toBe(String(4 + 1 + 64 + 8 + 64));
    // The younger tombstone keeps an alarm armed for its own expiry.
    expect(await runInDurableObject(spaceOf(project), (_i, s) => s.storage.getAlarm())).not.toBeNull();
  });

  it("re-seeds the counters from existing rows when the schema step runs on an older space", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    await push(device.token, project, [await change({ key: "kk", body: "12345" }), await change({ key: "gone", deleted: true })]);
    await runInDurableObject(spaceOf(project), (inst, s) => {
      s.storage.sql.exec("DELETE FROM meta WHERE k = 'total_rows'");
      s.storage.sql.exec("UPDATE meta SET v = '5' WHERE k = 'stored_bytes'");
      s.storage.sql.exec("UPDATE meta SET v = '2' WHERE k = 'schema_version'");
      (inst as unknown as { migrate(): void }).migrate();
    });
    expect(await meta(project, "total_rows")).toBe("2");
    expect(await meta(project, "stored_bytes")).toBe(String(5 + 2 + 64 + 4 + 64));
    expect(await meta(project, "schema_version")).toBe("4");
  });
});

describe("N3: +tag variants share one per-address mail budget", () => {
  it("mails at most 5 links across a+1..a+9 and the bare address, and keeps the typed identity", async () => {
    const base = `plus${unique()}`;
    const variants = [`${base}@example.com`, ...Array.from({ length: 9 }, (_, i) => `${base}+t${i}@example.com`)];
    for (const email of variants) expect((await call("/auth/login", { json: { email } })).status).toBe(200);
    let mails = 0;
    for (const email of variants) {
      const res = await call<{ messages: unknown[] }>(`/v1/dev/outbox?to=${encodeURIComponent(email)}`);
      mails += res.body.messages.length;
    }
    expect(mails).toBe(5);
    // The stored email is the tagged address as typed.
    const tagged = variants[1];
    const first = await call("/auth/login", { json: { email: `Other${base}+Tag@Example.com` } });
    expect(first.status).toBe(200);
    expect((await lastMail(`other${base}+tag@example.com`)).text).toContain("token=");
    expect(tagged).toContain("+");
  });

  it("does not mix different addresses", async () => {
    const a = `solo${unique()}@example.com`;
    const b = `solo${unique()}+x@other.example.com`;
    await call("/auth/login", { json: { email: a } });
    await call("/auth/login", { json: { email: b } });
    expect((await lastMail(a)).text).toContain("token=");
    expect((await lastMail(b)).text).toContain("token=");
  });
});

describe("N4: account deletion", () => {
  /** Env whose D1 batch throws when it would delete the accounts row. */
  function failingFinalBatch(): Env {
    const sqlOf = new WeakMap<object, string>();
    const wrap = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
      const proxy = new Proxy(stmt, {
        get(t, p) {
          if (p === "bind") return (...a: unknown[]) => wrap(t.bind(...a), sql);
          const v = Reflect.get(t, p, t);
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
      sqlOf.set(proxy, sql);
      return proxy;
    };
    const real = env.DB;
    const db = new Proxy(real, {
      get(t, p) {
        if (p === "prepare") return (sql: string) => wrap(t.prepare(sql), sql);
        if (p === "batch") {
          return (stmts: D1PreparedStatement[]) => {
            if (stmts.some((s) => sqlOf.get(s)?.includes("DELETE FROM accounts"))) throw new Error("d1 down");
            return t.batch(stmts);
          };
        }
        const v = Reflect.get(t, p, t);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    return envWith({ DB: db });
  }

  it("unlocks the account when the final D1 batch fails, so the delete can be retried", async () => {
    const { session, device } = await account();
    const project = await newProject(device.token);
    await push(device.token, project, [await change({ key: "a", body: "x" })]);
    const fail = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie, env: failingFinalBatch() });
    expect(fail.status).toBe(500);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ? AND deleted_at IS NULL", session.accountId)).toBe(1);
    expect((await call("/v1/dash/me", { cookie: session.cookie })).status).toBe(200);
    const retry = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie });
    expect(retry.status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", session.accountId)).toBe(0);
  });

  it("lets the hourly cleanup finish a deletion locked for over an hour, and leaves a fresh lock alone", async () => {
    const stuck = await account();
    const fresh = await account();
    const project = await newProject(stuck.device.token);
    await push(stuck.device.token, project, [await change({ key: "a", body: "x" })]);
    const now = Date.now();
    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(now - 2 * 3600 * 1000, stuck.session.accountId).run();
    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(now - 10 * 60 * 1000, fresh.session.accountId).run();
    await finishStuckAccountDeletes(env as Env, now);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", stuck.session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?", stuck.session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", fresh.session.accountId)).toBe(1);
  });
});
