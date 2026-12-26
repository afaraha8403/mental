import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finishStuckAccountDeletes, finishStuckDeletes, runCleanup } from "../src/cleanup";
import worker from "../src/index";
import type { SyncSpace } from "../src/sync-space";
import { account, call, change, db, envWith, newProject, push, unique } from "./helpers";

const namespace = env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>;
const spaceOf = (id: string) => namespace.get(namespace.idFromName(id));
const count = async (sql: string, ...args: unknown[]) =>
  (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;
const HOUR = 3_600_000;

/** Env whose SyncSpace stubs fail to retire. */
function failingWipe(): Env {
  const real = env.SYNC_SPACE;
  return envWith({
    SYNC_SPACE: {
      idFromName: (name: string) => real.idFromName(name),
      get: () => ({
        retire: async () => {
          throw new Error("wipe failed");
        },
      }),
    },
  });
}

/** Env whose D1 refuses to prepare any statement that matches `pattern`. */
function breaking(pattern: RegExp): Env {
  const real = env.DB;
  const proxy = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql: string) => {
          if (pattern.test(sql)) throw new Error(`forced failure: ${sql}`);
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return envWith({ DB: proxy });
}

afterEach(() => vi.restoreAllMocks());

describe("stuck deletes never resurrect a requested deletion", () => {
  it("keeps a locked project locked when the cron wipe fails, and logs a warning with the id", async () => {
    const { device } = await account();
    const id = await newProject(device.token);
    await push(device.token, id, [await change({ key: "a", body: "1" })]);
    await db().prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(Date.now() - 2 * HOUR, id).run();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await finishStuckDeletes(failingWipe());
    const row = await db().prepare("SELECT deleted_at FROM projects WHERE id = ?").bind(id).first<{ deleted_at: number | null }>();
    expect(row?.deleted_at).not.toBeNull();
    expect(warn.mock.calls.some((c) => c.includes(id))).toBe(true);
    expect((await call("/v1/projects", { bearer: device.token })).body.projects.map((p: { id: string }) => p.id)).not.toContain(id);

    // The next hour finishes it.
    await finishStuckDeletes(env as Env);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", id)).toBe(0);
  });

  it("keeps the account locked when the cron account delete fails", async () => {
    const { session, device } = await account();
    const owned = await newProject(device.token);
    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now() - 2 * HOUR, session.accountId).run();
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await finishStuckAccountDeletes(failingWipe());
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ? AND deleted_at IS NOT NULL", session.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", owned)).toBe(1);

    await finishStuckAccountDeletes(env as Env);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", owned)).toBe(0);
  });

  it("the request path still unlocks on failure so the person can retry", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    const name = (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(id).first<{ name: string }>())!.name;
    const res = await call(`/v1/dash/projects/${id}/delete`, { json: { confirm: name }, cookie: session.cookie, env: failingWipe() });
    expect(res.status).toBe(500);
    expect(await db().prepare("SELECT deleted_at FROM projects WHERE id = ?").bind(id).first()).toEqual({ deleted_at: null });
  });

  it("a failed account delete request keeps the account closed, says so, and the cleanup finishes it", async () => {
    const { session, device } = await account();
    await newProject(device.token);
    const res = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie, env: failingWipe() });
    expect(res.status).toBe(200);
    expect(res.body.finished).toBe(false);
    expect((await call("/v1/dash/me", { cookie: session.cookie })).status).toBe(401);
    await finishStuckAccountDeletes(env as Env, Date.now() + 2 * 3600 * 1000);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", session.accountId)).toBe(0);
  });
});

describe("cleanup step isolation", () => {
  const steps: [string, RegExp][] = [
    ["purge expired rows", /device_codes WHERE expires_at/],
    ["failed_lookups purge", /DELETE FROM failed_lookups/],
    ["stuck project deletes", /FROM projects WHERE deleted_at IS NOT NULL/],
    ["stuck account deletes", /FROM accounts WHERE deleted_at IS NOT NULL/],
  ];

  for (const [label, pattern] of steps) {
    it(`a failing "${label}" step does not skip the others, and is logged`, async () => {
      const now = Date.now();
      const old = now - 3 * 24 * HOUR;
      const mark = unique();
      const victim = await account();
      const doomed = await account();
      const project = await newProject(victim.device.token);
      await db().batch([
        db().prepare("INSERT INTO device_codes (device_code_hash, user_code, status, expires_at) VALUES (?1, ?1, 'pending', ?2)").bind(`old-${mark}`, old),
        db().prepare("INSERT INTO failed_lookups (scope, at) VALUES (?, ?)").bind(`global-${mark}`, old),
        db().prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(now - 2 * HOUR, project),
        db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(now - 2 * HOUR, doomed.session.accountId),
      ]);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      await worker.scheduled!({ scheduledTime: now, cron: "17 * * * *", noRetry() {} } as ScheduledController, breaking(pattern));

      const done = {
        "purge expired rows": (await count("SELECT COUNT(*) AS n FROM device_codes WHERE device_code_hash = ?", `old-${mark}`)) === 0,
        "failed_lookups purge": (await count("SELECT COUNT(*) AS n FROM failed_lookups WHERE scope = ?", `global-${mark}`)) === 0,
        "stuck project deletes": (await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", project)) === 0,
        "stuck account deletes": (await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", doomed.session.accountId)) === 0,
      };
      for (const [name] of steps) expect(done[name as keyof typeof done], name).toBe(name !== label);
      expect(error.mock.calls.some((c) => String(c[0]).includes(label.split(" ")[0]) || String(c[0]).includes("cleanup step failed"))).toBe(true);
    });
  }

  it("runCleanup never rejects when a step fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(runCleanup(breaking(/device_codes WHERE expires_at/))).resolves.toBeUndefined();
  });
});

describe("export rate limit", () => {
  it("allows five exports an hour per account, then 429 rate_limited", async () => {
    const a = await account();
    const b = await account();
    for (let i = 0; i < 5; i++) expect((await call("/v1/dash/export", { cookie: a.session.cookie })).status).toBe(200);
    const sixth = await call("/v1/dash/export", { cookie: a.session.cookie });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe("rate_limited");
    // Another account has its own budget.
    expect((await call("/v1/dash/export", { cookie: b.session.cookie })).status).toBe(200);
  });

  it("counts only the last hour", async () => {
    const a = await account();
    for (let i = 0; i < 5; i++) {
      await db().prepare("INSERT INTO failed_lookups (scope, at) VALUES (?, ?)").bind(`export:${a.session.accountId}`, Date.now() - 2 * HOUR).run();
    }
    expect((await call("/v1/dash/export", { cookie: a.session.cookie })).status).toBe(200);
  });
});
