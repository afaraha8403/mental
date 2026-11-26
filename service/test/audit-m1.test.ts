import { runInDurableObject } from "cloudflare:test";
import { MAX_FAILED_GLOBAL } from "../src/device";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { normalizeEmail } from "../src/login";
import type { SyncSpace } from "../src/sync-space";
import {
  ORIGIN,
  account,
  call,
  change,
  db,
  envWith,
  freshIp,
  newProject,
  pairDevice,
  pull,
  push,
  signIn,
  tokenFromMail,
  lastMail,
  unique,
} from "./helpers";

const MIB = 1024 * 1024;
const namespace = env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>;
const email = () => `audit-${unique()}@example.com`;

/** A body of exactly `bytes` ASCII bytes that is unique per `tag`. */
const bodyOf = (tag: string, bytes: number) => tag.padEnd(bytes, "x");

function spaceOf(projectId: string) {
  return namespace.get(namespace.idFromName(projectId));
}

async function meta(projectId: string, key: string): Promise<string | undefined> {
  return runInDurableObject(spaceOf(projectId), (_i, state) => {
    const row = state.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", key).toArray()[0];
    return row?.v;
  });
}

async function setMeta(projectId: string, key: string, value: number) {
  await runInDurableObject(spaceOf(projectId), (_i, state) => {
    state.storage.sql.exec(
      "INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
      key,
      String(value),
    );
  });
}

describe("S1 storage bounds", () => {
  it("pages a space larger than the 32 MiB RPC limit by byte budget", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const total = 34;
    for (let i = 0; i < total; i += 3) {
      const batch = [];
      for (let j = i; j < Math.min(i + 3, total); j++) {
        batch.push(await change({ key: `big-${j}`, body: bodyOf(`b${j}-`, MIB) }));
      }
      const res = await push(device.token, project, batch);
      expect(res.status).toBe(200);
      expect(res.body.results.every((r: { status: string }) => r.status === "ok")).toBe(true);
    }

    // The client loop: page with the default limit until `more` is false.
    let since = 0;
    const keys: string[] = [];
    let pages = 0;
    for (;;) {
      const res = await pull(device.token, project, `?since=${since}&limit=1000`);
      expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBe(200);
      pages++;
      const bytes = res.body.changes.reduce((n: number, c: { body: string }) => n + c.body.length, 0);
      expect(bytes).toBeLessThanOrEqual(4 * MIB);
      expect(res.body.changes.length).toBeGreaterThanOrEqual(1);
      for (const c of res.body.changes) keys.push(c.key);
      if (!res.body.more) break;
      expect(res.body.last_seq).toBeGreaterThan(since);
      since = res.body.last_seq;
    }
    expect(keys).toHaveLength(total);
    expect(new Set(keys).size).toBe(total);
    expect(pages).toBeGreaterThanOrEqual(9);
  }, 120_000);

  it("always returns one row even when it alone exceeds the budget", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    await push(device.token, project, [await change({ key: "one", body: bodyOf("one", MIB) })]);
    const res = await pull(device.token, project, "?limit=1");
    expect(res.body.changes).toHaveLength(1);
    expect(res.body.more).toBe(false);
  });

  it("tracks stored bytes and live keys as records are written, replaced and deleted", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const a1 = await change({ key: "a", body: "x".repeat(1000) });
    await push(device.token, project, [a1]);
    expect(await meta(project, "stored_bytes")).toBe("1000");
    expect(await meta(project, "live_keys")).toBe("1");
    const a2 = await change({ key: "a", base: a1.hash as string, body: "y".repeat(400) });
    await push(device.token, project, [a2]);
    expect(await meta(project, "stored_bytes")).toBe("400");
    expect(await meta(project, "live_keys")).toBe("1");
    await push(device.token, project, [await change({ key: "a", base: a2.hash as string, deleted: true })]);
    expect(await meta(project, "stored_bytes")).toBe("0");
    expect(await meta(project, "live_keys")).toBe("0");
  });

  it("rejects a change past the per-space byte quota with quota_exceeded and keeps going", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    await push(device.token, project, [await change({ key: "seed", body: "s" })]);
    await setMeta(project, "stored_bytes", 256 * MIB - 1.5 * MIB);
    const res = await push(device.token, project, [
      await change({ key: "fits", body: bodyOf("f", MIB) }),
      await change({ key: "over", body: bodyOf("o", MIB) }),
      await change({ key: "tiny", body: "t" }),
    ]);
    expect(res.status).toBe(200);
    expect(res.body.results[0].status).toBe("ok");
    expect(res.body.results[1]).toEqual({ key: "over", status: "rejected", code: "quota_exceeded" });
    expect(res.body.results[2].status).toBe("ok");
  });

  it("lets a delete through when the space is over its byte quota", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const seed = await change({ key: "seed", body: "s" });
    await push(device.token, project, [seed]);
    await setMeta(project, "stored_bytes", 256 * MIB);
    const res = await push(device.token, project, [
      await change({ key: "seed", base: seed.hash as string, deleted: true }),
    ]);
    expect(res.body.results[0].status).toBe("ok");
  });

  it("rejects a new key past the per-space key quota but still allows an update", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const first = await change({ key: "first", body: "1" });
    await push(device.token, project, [first]);
    await setMeta(project, "live_keys", 200_000);
    const res = await push(device.token, project, [
      await change({ key: "new-key", body: "n" }),
      await change({ key: "first", base: first.hash as string, body: "2" }),
    ]);
    expect(res.body.results[0]).toEqual({ key: "new-key", status: "rejected", code: "quota_exceeded" });
    expect(res.body.results[1].status).toBe("ok");
  });

  it("caps an account at 50 projects with 409 project_limit, even under parallel creates", async () => {
    const { device } = await account();
    const create = () =>
      call("/v1/projects", { json: { name: `p-${unique()}`, kind: "repo" }, bearer: device.token });
    for (let i = 0; i < 45; i++) expect((await create()).status).toBe(200);
    const burst = await Promise.all(Array.from({ length: 10 }, create));
    const accepted = burst.filter((r) => r.status === 200);
    expect(accepted).toHaveLength(5);
    const refused = burst.find((r) => r.status !== 200)!;
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("project_limit");
    const list = await call("/v1/projects", { bearer: device.token });
    expect(list.body.projects).toHaveLength(50);
  });
});

describe("S3 login link limits", () => {
  const outbox = async (to: string) =>
    (await call<{ messages: unknown[] }>(`/v1/dev/outbox?to=${encodeURIComponent(to)}`)).body.messages;

  it("answers 200 and sends nothing past 5 links per address", async () => {
    const to = email();
    for (let i = 0; i < 10; i++) {
      const res = await call("/auth/login", { json: { email: to } });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
    }
    expect(await outbox(to)).toHaveLength(5);
  });

  it("never exceeds 5 links when 25 requests race", async () => {
    const to = email();
    const results = await Promise.all(Array.from({ length: 25 }, () => call("/auth/login", { json: { email: to } })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    const row = await db().prepare("SELECT COUNT(*) AS n FROM login_links WHERE email_norm = ?").bind(to).first<{ n: number }>();
    expect(row?.n).toBe(5);
    expect(await outbox(to)).toHaveLength(5);
  });

  it("does not lock the owner out: a link mailed before the flood still signs in", async () => {
    const to = email();
    await call("/auth/login", { json: { email: to } });
    const token = tokenFromMail((await lastMail(to)).text);
    for (let i = 0; i < 12; i++) await call("/auth/login", { json: { email: to } });
    expect((await call("/auth/verify", { json: { token } })).status).toBe(200);
  });
});

describe("S4 per-IP keys", () => {
  it("shares one budget across a whole IPv6 /64, however the address is written", async () => {
    let ok = 0;
    for (let i = 0; i < 60; i++) {
      const ip = i % 2 ? `2001:db8:5:5:${i}::1` : `2001:0db8:0005:0005:${i.toString(16)}:0:0:2`;
      const res = await call("/v1/device/code", { json: { name: "n" }, ip });
      if (res.status === 200) ok++;
    }
    expect(ok).toBe(30);
    const other = await call("/v1/device/code", { json: { name: "n" }, ip: "2001:db8:5:6::1" });
    expect(other.status).toBe(200);
  });

  it("keeps IPv4 addresses in one /24 on separate budgets", async () => {
    for (let i = 0; i < 31; i++) await call("/v1/device/code", { json: { name: "n" }, ip: "198.51.100.1" });
    const neighbour = await call("/v1/device/code", { json: { name: "n" }, ip: "198.51.100.2" });
    expect(neighbour.status).toBe(200);
  });
});

describe("S5 link-info", () => {
  async function mailedToken(to: string) {
    await call("/auth/login", { json: { email: to } });
    return tokenFromMail((await lastMail(to)).text);
  }

  it("returns only the masked address and does not consume the link", async () => {
    const to = `ada-${unique()}@example.com`;
    const token = await mailedToken(to);
    for (let i = 0; i < 2; i++) {
      const res = await call(`/auth/link-info?token=${token}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, email_masked: "a***@example.com" });
    }
    expect((await call("/auth/verify", { json: { token } })).status).toBe(200);
  });

  it("answers 401 for unknown, malformed, used and expired links", async () => {
    const used = await mailedToken(email());
    await call("/auth/verify", { json: { token: used } });
    const expired = await mailedToken(email());
    await db().prepare("UPDATE login_links SET expires_at = 1").run();
    const cases = [`mtl_lnk_${"a".repeat(32)}`, "nonsense", used, expired];
    for (const token of cases) {
      const res = await call(`/auth/link-info?token=${token}`);
      expect(res.status, token).toBe(401);
      expect(res.body.ok).toBe(false);
    }
    expect((await call("/auth/link-info")).status).toBe(401);
  });

  it("rate-limits lookups per IP", async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) statuses.push((await call(`/auth/link-info?token=mtl_lnk_${"b".repeat(32)}`, { ip })).status);
    expect(statuses).toContain(429);
  });

  it("tells the device page who the browser is signed in as and where the request came from", async () => {
    const { session } = await account();
    const code = await call("/v1/device/code", { json: { name: "x" } });
    const res = await call(`/v1/dash/device?user_code=${code.body.user_code}`, { cookie: session.cookie });
    expect(res.body.request).toHaveProperty("name", "x");
    expect(res.body).toHaveProperty("viewer_country");
  });
});

describe("S8 visibility and kind changes", () => {
  it("writes a new seq when only the visibility changes, and stays idempotent on an exact retry", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const first = await change({ key: "k", visibility: "private", body: "same" });
    const r1 = await push(device.token, project, [first]);
    const flip = await change({ key: "k", visibility: "team", base: first.hash as string, body: "same" });
    const r2 = await push(device.token, project, [flip]);
    expect(r2.body.results[0].status).toBe("ok");
    expect(r2.body.results[0].seq).toBeGreaterThan(r1.body.results[0].seq);
    const r3 = await push(device.token, project, [flip]);
    expect(r3.body.results[0]).toEqual(r2.body.results[0]);
    const peer = await pull(device.token, project);
    expect(peer.body.changes.find((c: { key: string }) => c.key === "k").visibility).toBe("team");
  });

  it("writes a new seq when only the kind changes", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    const first = await change({ key: "k", kind: "hop", body: "same" });
    const r1 = await push(device.token, project, [first]);
    const r2 = await push(device.token, project, [
      await change({ key: "k", kind: "note", base: first.hash as string, body: "same" }),
    ]);
    expect(r2.body.results[0].seq).toBeGreaterThan(r1.body.results[0].seq);
    expect((await pull(device.token, project)).body.changes[0].kind).toBe("note");
  });
});

describe("S9 account deletion ordering", () => {
  /** Env whose SyncSpace stubs run `hook` before each real deleteAll. */
  function spying(hook: () => Promise<void>): Env {
    const real = env.SYNC_SPACE;
    return envWith({
      SYNC_SPACE: {
        idFromName: (name: string) => real.idFromName(name),
        get: (id: DurableObjectId) => {
          const stub = real.get(id);
          return {
            deleteAll: async () => {
              await hook();
              return stub.deleteAll();
            },
          };
        },
      },
    });
  }

  it("locks the account before it wipes any space", async () => {
    const { session, device } = await account();
    await newProject(device.token);
    await newProject(device.token);
    const seen: Record<string, unknown>[] = [];
    const testEnv = spying(async () => {
      const row = await db().prepare("SELECT deleted_at FROM accounts WHERE id = ?").bind(session.accountId).first<{ deleted_at: number | null }>();
      seen.push({
        deletedAt: row?.deleted_at,
        me: (await call("/v1/me", { bearer: device.token })).status,
        dash: (await call("/v1/dash/me", { cookie: session.cookie })).status,
        create: (await call("/v1/projects", { json: { name: "late", kind: "repo" }, bearer: device.token })).status,
      });
    });
    const res = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie, env: testEnv });
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.deletedAt).not.toBeNull();
      expect([s.me, s.dash, s.create]).toEqual([401, 401, 401]);
    }
  });

  it("restores the account when a wipe fails so the request can be retried", async () => {
    const { session, device } = await account();
    await newProject(device.token);
    const testEnv = spying(async () => {
      throw new Error("wipe failed");
    });
    const res = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie, env: testEnv });
    expect(res.status).toBe(500);
    expect((await call("/v1/dash/me", { cookie: session.cookie })).status).toBe(200);
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie })).status).toBe(200);
  });
});

describe("S10 security headers", () => {
  const assertHeaders = (h: Headers, label: string) => {
    const csp = h.get("content-security-policy") ?? "";
    expect(csp, label).toContain("default-src 'self'");
    expect(csp, label).toContain("frame-ancestors 'none'");
    expect(csp, label).toContain("script-src 'self'");
    expect(h.get("x-content-type-options"), label).toBe("nosniff");
    expect(h.get("x-frame-options"), label).toBe("DENY");
    expect(h.get("strict-transport-security"), label).toMatch(/max-age=\d+/);
  };

  it("sets them on API, error, SPA and asset responses", async () => {
    assertHeaders((await call("/v1/health")).headers, "health");
    assertHeaders((await call("/v1/me")).headers, "401");
    assertHeaders((await call("/nope", { method: "POST" })).headers, "404");
    const spa = await call("/device");
    assertHeaders(spa.headers, "spa");
    expect(spa.headers.get("referrer-policy")).toBe("no-referrer");
    const asset = /src="(\/assets\/[^"]+)"/.exec(String(spa.body))![1];
    assertHeaders((await call(asset)).headers, "asset");
  });

  it("keeps the SPA entry free of inline script, style and handlers so the CSP does not break it", async () => {
    const html = String((await call("/device")).body);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
    expect(html).not.toMatch(/<style/);
    expect(html).not.toMatch(/\son[a-z]+=/);
    expect(html).not.toMatch(/\sstyle=/);
  });
});

describe("S11 malformed percent escapes", () => {
  it("answers 404, not 500", async () => {
    const { device, session } = await account();
    expect((await call("/v1/spaces/%E0%A4%A/changes", { bearer: device.token })).status).toBe(404);
    expect((await call("/v1/dash/devices/%E0%A4%A/revoke", { json: {}, cookie: session.cookie })).status).toBe(404);
  });
});

describe("S12 email syntax", () => {
  it.each([
    "a,b@example.com",
    "evil<x@example.org>",
    "a\u0000b@example.com",
    'a"b@example.com',
    "a'b@example.com",
    "a\\b@example.com",
    "a;b@example.com",
    "a\u0007b@example.com",
    `${"a".repeat(65)}@example.com`,
    "a@exa mple.com",
  ])("rejects %j", (input) => {
    expect(normalizeEmail(input)).toBeNull();
  });

  it("still accepts ordinary addresses", () => {
    expect(normalizeEmail(" First.Last+tag@Sub.Example.co.uk ")).toBe("first.last+tag@sub.example.co.uk");
  });

  it("answers 400 over HTTP", async () => {
    expect((await call("/auth/login", { json: { email: "a,b@example.com" } })).status).toBe(400);
  });
});

describe("S13 streamed body limit", () => {
  it("stops reading at the limit when there is no Content-Length", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(32);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 100) return controller.close();
        pulled++;
        controller.enqueue(chunk);
      },
    });
    const res = await exports.default.fetch(
      new Request(`${ORIGIN}/auth/login`, {
        method: "POST",
        body: stream,
        // @ts-expect-error duplex is required for stream bodies and missing from the lib types
        duplex: "half",
        headers: { Origin: ORIGIN, "CF-Connecting-IP": freshIp(), "X-Mental-Protocol": "1" },
      }),
    );
    expect(res.status).toBe(400);
    expect(pulled).toBeLessThan(10);
  });
});

describe("S14 housekeeping", () => {
  it("purges expired login links, device codes and sessions after a day of grace", async () => {
    const { session } = await account();
    const now = Date.now();
    const day = 86_400_000;
    const sql = db();
    await sql.batch([
      sql.prepare("INSERT INTO login_links (token_hash, email_norm, purpose, expires_at) VALUES ('old', 'x@y.z', 'login', ?), ('recent', 'x@y.z', 'login', ?), ('live', 'x@y.z', 'login', ?)").bind(now - 3 * day, now - day / 2, now + 1000),
      sql.prepare("INSERT INTO device_codes (device_code_hash, user_code, status, expires_at) VALUES ('dold', 'BBBB-BBBB', 'pending', ?), ('dlive', 'CCCC-CCCC', 'pending', ?)").bind(now - 3 * day, now + 1000),
      sql.prepare("INSERT INTO sessions (id_hash, account_id, created_at, expires_at) VALUES ('sold', ?, 1, ?)").bind(session.accountId, now - 3 * day),
    ]);
    await worker.scheduled!({ scheduledTime: now, cron: "17 * * * *", noRetry() {} } as ScheduledController, env);
    const left = async (table: string, col: string) =>
      (await sql.prepare(`SELECT ${col} AS k FROM ${table}`).all<{ k: string }>()).results.map((r) => r.k);
    const links = await left("login_links", "token_hash");
    expect(links).not.toContain("old");
    expect(links).toEqual(expect.arrayContaining(["recent", "live"]));
    expect(await left("device_codes", "device_code_hash")).not.toContain("dold");
    expect(await left("device_codes", "device_code_hash")).toContain("dlive");
    expect(await left("sessions", "id_hash")).not.toContain("sold");
    expect((await call("/v1/dash/me", { cookie: session.cookie })).status).toBe(200);
  });

  it("signs out everywhere: every session of the account dies, other accounts keep theirs", async () => {
    const to = email();
    const first = await signIn(to);
    const second = await signIn(to);
    const other = await signIn();
    expect((await call("/v1/dash/me", { cookie: first.cookie })).status).toBe(200);
    expect((await call("/v1/dash/sessions/revoke-all", { json: {}, cookie: second.cookie, origin: false })).status).toBe(403);
    const res = await call("/v1/dash/sessions/revoke-all", { json: {}, cookie: second.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toMatch(/Max-Age=0/);
    expect((await call("/v1/dash/me", { cookie: first.cookie })).status).toBe(401);
    expect((await call("/v1/dash/me", { cookie: second.cookie })).status).toBe(401);
    expect((await call("/v1/dash/me", { cookie: other.cookie })).status).toBe(200);
  });

  it("requires X-Mental-Protocol on device API routes only", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    for (const [path, init] of [
      ["/v1/device/code", { json: { name: "x" } }],
      ["/v1/device/token", { json: { device_code: "x" } }],
      ["/v1/device/approve", { json: { user_code: "x" }, bearer: device.token }],
      ["/v1/device", { method: "DELETE", bearer: device.token }],
      ["/v1/me", { bearer: device.token }],
      ["/v1/projects", { bearer: device.token }],
      [`/v1/spaces/${project}/changes`, { bearer: device.token }],
      [`/v1/spaces/${project}/push`, { json: { changes: [] }, bearer: device.token }],
    ] as const) {
      const res = await call(path, { ...init, protocol: null });
      expect(res.status, path).toBe(426);
      expect(res.body.error.code).toBe("upgrade_required");
    }
    expect((await call("/v1/health", { protocol: null })).status).toBe(200);
    expect((await call("/v1/me", { bearer: device.token })).status).toBe(200);
    const s = await signIn();
    expect((await call("/v1/dash/me", { cookie: s.cookie, protocol: null })).status).toBe(200);
    expect((await call("/auth/login", { json: { email: email() }, protocol: null })).status).toBe(200);
  });

  describe("failed user-code lookups", () => {
    const lookup = (cookie: string, ip: string, code = "BBBB-CCCC") =>
      call(`/v1/dash/device?user_code=${code}`, { cookie, ip });

    it("limits failures per IP, counting a whole IPv6 /64 as one source", async () => {
      const a = await signIn();
      const b = await signIn();
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) statuses.push((await lookup(i % 2 ? a.cookie : b.cookie, `2001:db8:9:9:${i}::1`)).status);
      expect(statuses.slice(0, 10).every((s) => s === 404)).toBe(true);
      expect(statuses.slice(10)).toEqual([429, 429]);
      // A different network is unaffected, and a real code still resolves there.
      const code = await call("/v1/device/code", { json: { name: "x" } });
      expect((await lookup(a.cookie, freshIp(), code.body.user_code)).status).toBe(200);
    });

    it("limits failures globally across IPs and accounts", async () => {
      await db().prepare("DELETE FROM failed_lookups").run();
      // Seed the window just under the global cap instead of making 2,000 calls.
      await db()
        .prepare(
          "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < ?1) INSERT INTO failed_lookups (scope, at) SELECT 'global', ?2 FROM n",
        )
        .bind(MAX_FAILED_GLOBAL - 3, Date.now())
        .run();
      const sessions = await Promise.all(Array.from({ length: 5 }, () => signIn()));
      let tripped = 0;
      for (let i = 1; i <= 10 && !tripped; i++) {
        const res = await lookup(sessions[i % 5].cookie, freshIp());
        if (res.status === 429) tripped = i;
      }
      expect(tripped).toBe(4);
      const code = await call("/v1/device/code", { json: { name: "x" } });
      expect((await lookup(sessions[0].cookie, freshIp(), code.body.user_code)).status).toBe(429);
      await db().prepare("DELETE FROM failed_lookups").run();
    });

    it("applies to approve and to device-side approve too", async () => {
      await db().prepare("DELETE FROM failed_lookups").run();
      const { session, device } = await account();
      const ip = freshIp();
      for (let i = 0; i < 10; i++) {
        expect((await call("/v1/dash/device/approve", { json: { user_code: "BBBB-CCCC" }, cookie: session.cookie, ip })).status).toBe(404);
      }
      expect((await call("/v1/dash/device/approve", { json: { user_code: "BBBB-CCCC" }, cookie: session.cookie, ip })).status).toBe(429);
      expect((await call("/v1/device/approve", { json: { user_code: "BBBB-CCCC" }, bearer: device.token, ip })).status).toBe(429);
      await db().prepare("DELETE FROM failed_lookups").run();
    });
  });
});

