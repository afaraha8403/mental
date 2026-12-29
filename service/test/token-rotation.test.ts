import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { purgeTokenHistory, runCleanup } from "../src/cleanup";
import { RETIRED_GRACE_MS } from "../src/rotation";
import { account, call, envWith, lastMail, newProject, pull, sha256 } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;

const rotate = (bearer: string) => call("/v1/device/rotate", { method: "POST", bearer, json: {} });
const me = (bearer: string) => call("/v1/me", { bearer });
const row = (id: string) =>
  env.DB.prepare("SELECT token_hash, prev_token_hash, rotated_at, cloned_at, revoked_at FROM devices WHERE id = ?")
    .bind(id)
    .first<{ token_hash: string; prev_token_hash: string | null; rotated_at: number | null; cloned_at: number | null; revoked_at: number | null }>();
const history = (id: string) =>
  env.DB.prepare("SELECT token_hash, retired_at FROM device_token_history WHERE device_id = ? ORDER BY retired_at").bind(id).all<{ token_hash: string; retired_at: number }>();
const notices = async (accountId: string, kind: string) =>
  (await env.DB.prepare("SELECT detail_json FROM account_notices WHERE account_id = ? AND kind = ?").bind(accountId, kind).all<{ detail_json: string }>()).results;
/** Makes a retired token old enough that its reuse counts as a copy. */
const ageHistory = (id: string) =>
  env.DB.prepare("UPDATE device_token_history SET retired_at = retired_at - ? WHERE device_id = ?").bind(RETIRED_GRACE_MS + 1000, id).run();

describe("POST /v1/device/rotate", () => {
  it("returns a new token once and stores only hashes", async () => {
    const { device } = await account();
    const res = await rotate(device.token);
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^mtl_dev_[A-Za-z0-9]{32}$/);
    expect(res.body.token).not.toBe(device.token);
    expect(res.body.device_id).toBe(device.deviceId);
    const r = await row(device.deviceId);
    expect(r!.token_hash).toBe(await sha256(res.body.token));
    expect(r!.prev_token_hash).toBe(await sha256(device.token));
    expect(r!.rotated_at).toBe(res.body.rotated_at);
    expect(JSON.stringify(r)).not.toContain(res.body.token);
  });

  it("needs a valid device token and the protocol header", async () => {
    const { device } = await account();
    expect((await call("/v1/device/rotate", { method: "POST", json: {} })).status).toBe(401);
    expect((await rotate("mtl_dev_" + "z".repeat(32))).status).toBe(401);
    expect((await call("/v1/device/rotate", { method: "POST", bearer: device.token, json: {}, protocol: null })).status).toBe(426);
    expect((await row(device.deviceId))!.rotated_at).toBeNull();
  });

  it("keeps the old token valid until the new one is used once, then retires it", async () => {
    const { device } = await account();
    const { token: next } = (await rotate(device.token)).body;
    // Both work; using the old token does not retire it.
    expect((await me(device.token)).status).toBe(200);
    expect((await me(device.token)).status).toBe(200);
    expect((await row(device.deviceId))!.prev_token_hash).not.toBeNull();
    expect((await history(device.deviceId)).results).toHaveLength(0);
    // First use of the new token clears the previous hash into the history.
    expect((await me(next)).status).toBe(200);
    expect((await row(device.deviceId))!.prev_token_hash).toBeNull();
    expect((await history(device.deviceId)).results.map((h) => h.token_hash)).toEqual([await sha256(device.token)]);
    expect((await me(next)).status).toBe(200);
  });

  it("flags a retired token as cloned: revoked device, notice, mail without a token, 401 device_cloned", async () => {
    const { session, device } = await account();
    const { token: next } = (await rotate(device.token)).body;
    expect((await me(next)).status).toBe(200);
    await ageHistory(device.deviceId);

    const copy = await me(device.token);
    expect(copy.status).toBe(401);
    expect(copy.body.error.code).toBe("device_cloned");
    const r = await row(device.deviceId);
    expect(r!.cloned_at).not.toBeNull();
    expect(r!.revoked_at).not.toBeNull();
    const found = await notices(session.accountId, "device.cloned");
    expect(found).toHaveLength(1);
    expect(JSON.parse(found[0].detail_json)).toEqual({ device_id: device.deviceId, device_name: "laptop" });
    const mail = await lastMail(session.email);
    expect(mail.subject).toMatch(/copied/);
    expect(mail.html).toContain("https://getmental.dev/logo.png");
    expect(mail.html).toContain("Open devices");
    for (const text of [mail.text, mail.html]) {
      expect(text).not.toMatch(/mtl_dev_/);
      expect(text).not.toContain(device.token);
      expect(text).not.toContain(next);
    }
    // The original is signed out too, and is told why.
    const original = await me(next);
    expect(original.status).toBe(401);
    expect(original.body.error.code).toBe("device_cloned");
    // Replaying the copy raises no second notice.
    await me(device.token);
    expect(await notices(session.accountId, "device.cloned")).toHaveLength(1);
    // A device that was only revoked (never cloned) keeps the plain 401.
    const { device: plain } = await account();
    await call("/v1/device", { method: "DELETE", bearer: plain.token });
    expect((await me(plain.token)).body.error.code).toBe("unauthorized");
  });

  it("does not revoke when a retired token shows up inside the grace window", async () => {
    const { session, device } = await account();
    const { token: next } = (await rotate(device.token)).body;
    await me(next);
    const stale = await me(device.token);
    expect(stale.status).toBe(401);
    expect(stale.body.error.code).toBe("token_rotated");
    expect((await row(device.deviceId))!.cloned_at).toBeNull();
    expect(await notices(session.accountId, "device.cloned")).toHaveLength(0);
    expect((await me(next)).status).toBe(200);
  });

  it("also catches reuse on space routes, and clears the previous token on the first space request", async () => {
    const { device } = await account();
    const prj = await newProject(device.token);
    const { token: next } = (await rotate(device.token)).body;
    expect((await pull(next, prj)).status).toBe(200);
    expect((await row(device.deviceId))!.prev_token_hash).toBeNull();
    await ageHistory(device.deviceId);
    const copy = await pull(device.token, prj);
    expect(copy.status).toBe(401);
    expect(copy.body.error.code).toBe("device_cloned");
    expect((await row(device.deviceId))!.revoked_at).not.toBeNull();
  });

  it("recovers from a lost response: rotating again with the old token returns a fresh token and never revokes", async () => {
    const { session, device } = await account();
    const first = (await rotate(device.token)).body.token;
    // The CLI crashed before it saved `first`, so it still holds the old token.
    const second = await rotate(device.token);
    expect(second.status).toBe(200);
    expect(second.body.token).not.toBe(first);
    expect(second.body.token).not.toBe(device.token);
    const r = await row(device.deviceId);
    expect(r!.token_hash).toBe(await sha256(second.body.token));
    expect(r!.prev_token_hash).toBe(await sha256(device.token));
    expect(r!.revoked_at).toBeNull();
    expect(r!.cloned_at).toBeNull();
    // Third time, still the old token: still no alarm.
    const third = await rotate(device.token);
    expect(third.status).toBe(200);
    expect((await row(device.deviceId))!.revoked_at).toBeNull();
    // The latest token works and retires the old one; the old one is then a reuse.
    expect((await me(third.body.token)).status).toBe(200);
    expect((await me(device.token)).status).toBe(401);
    expect(await notices(session.accountId, "device.cloned")).toHaveLength(0);
  });

  it("never revokes a device that rotates repeatedly with the token it used last", async () => {
    const { device } = await account();
    let token = device.token;
    for (let i = 0; i < 4; i++) {
      const res = await rotate(token);
      expect(res.status).toBe(200);
      token = res.body.token;
      expect((await me(token)).status).toBe(200);
    }
    expect((await row(device.deviceId))!.revoked_at).toBeNull();
    expect((await history(device.deviceId)).results).toHaveLength(4);
  });
});

describe("token history retention", () => {
  it("purges retired hashes after 30 days, keeps newer ones and every live token", async () => {
    const { device } = await account();
    let token = device.token;
    for (let i = 0; i < 2; i++) {
      token = (await rotate(token)).body.token;
      await me(token);
    }
    const [older, newer] = (await history(device.deviceId)).results;
    const now = Date.now();
    await env.DB.prepare("UPDATE device_token_history SET retired_at = ? WHERE token_hash = ?").bind(now - 31 * DAY, older.token_hash).run();
    await env.DB.prepare("UPDATE device_token_history SET retired_at = ? WHERE token_hash = ?").bind(now - 29 * DAY, newer.token_hash).run();
    await runCleanup(env);
    expect((await history(device.deviceId)).results.map((h) => h.token_hash)).toEqual([newer.token_hash]);
    // A laptop that was offline for 60 days still holds the latest token, which is never purged.
    await purgeTokenHistory(env, now + 60 * DAY);
    expect((await history(device.deviceId)).results).toHaveLength(0);
    expect((await me(token)).status).toBe(200);
    // A purged hash is no longer recognizable: a plain 401, no alarm.
    expect((await me(device.token)).body.error.code).toBe("unauthorized");
  });
});

describe("authorization hot path", () => {
  /** An env whose DB records every statement that is executed, with its kind. */
  function recording() {
    const sql: string[] = [];
    const real = new WeakMap<object, D1PreparedStatement>();
    const texts = new WeakMap<object, string>();
    const wrap = (stmt: D1PreparedStatement, text: string): D1PreparedStatement => {
      const proxy: D1PreparedStatement = new Proxy(stmt, {
        get(target, prop) {
          if (prop === "bind") return (...args: unknown[]) => wrap(target.bind(...args), text);
          if (prop === "first" || prop === "all" || prop === "run" || prop === "raw") {
            return (...args: unknown[]) => {
              sql.push(text);
              return (target as any)[prop](...args);
            };
          }
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
      real.set(proxy, stmt);
      texts.set(proxy, text);
      return proxy;
    };
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare") return (text: string) => wrap(target.prepare(text), text);
        if (prop === "batch") {
          return (stmts: D1PreparedStatement[]) => {
            sql.push(...stmts.map((s) => `BATCH: ${texts.get(s) ?? ""}`));
            return target.batch(stmts.map((s) => real.get(s) ?? s));
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    return { env: envWith({ DB: db }), sql };
  }

  it("authorizes a normal space request with one read of devices and no writes", async () => {
    const { device } = await account();
    const prj = await newProject(device.token);
    const { token: next } = (await rotate(device.token)).body;
    // First request with the new token: it writes once (retires the previous token).
    const first = recording();
    expect((await call(`/v1/spaces/${prj}/changes`, { bearer: next, env: first.env })).status).toBe(200);
    expect(first.sql.filter((s) => /^BATCH: UPDATE devices SET prev_token_hash = NULL/.test(s))).toHaveLength(1);
    expect((await row(device.deviceId))!.prev_token_hash).toBeNull();
    // Steady state: exactly one statement touches devices, and nothing writes to them.
    const steady = recording();
    for (let i = 0; i < 3; i++) {
      expect((await call(`/v1/spaces/${prj}/changes`, { bearer: next, env: steady.env })).status).toBe(200);
    }
    expect(steady.sql.filter((s) => /\bdevices\b/.test(s))).toHaveLength(3);
    expect(steady.sql.filter((s) => /^(BATCH: )?\s*(INSERT|UPDATE|DELETE)/i.test(s))).toHaveLength(0);
    const meSteady = recording();
    expect((await call("/v1/me", { bearer: next, env: meSteady.env })).status).toBe(200);
    expect(meSteady.sql.filter((s) => /\bdevices\b/.test(s))).toHaveLength(1);
  });

  it("writes the first-use update exactly once per rotation", async () => {
    const { device } = await account();
    const { token: next } = (await rotate(device.token)).body;
    const rec = recording();
    for (let i = 0; i < 3; i++) expect((await call("/v1/me", { bearer: next, env: rec.env })).status).toBe(200);
    expect(rec.sql.filter((s) => /^BATCH: UPDATE devices SET prev_token_hash = NULL/.test(s))).toHaveLength(1);
    // Using the previous token of a pending rotation writes nothing.
    await rotate(next);
    const prevUse = recording();
    expect((await call("/v1/me", { bearer: next, env: prevUse.env })).status).toBe(200);
    expect(prevUse.sql.filter((s) => /^(BATCH: )?\s*(INSERT|UPDATE|DELETE)/i.test(s))).toHaveLength(0);
  });
});
