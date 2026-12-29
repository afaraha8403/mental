import { describe, expect, it } from "vitest";
import { account, call, db, grantPro, pairDevice, signIn } from "./helpers";

describe("GET /v1/me", () => {
  it("returns account, device and Pro state", async () => {
    const { session, device } = await account("work mac");
    const res = await call("/v1/me", { bearer: device.token });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      account: { id: session.accountId },
      device: { id: device.deviceId, name: "work mac" },
      pro: { active: true, source: "account", ends_at: null, grace_until: null },
    });
  });

  it("reports pro: false without an active entitlement", async () => {
    const { session, device } = await account();
    await db().prepare("UPDATE entitlements SET ends_at = ? WHERE owner_id = ?").bind(Date.now() - 1, session.accountId).run();
    expect((await call("/v1/me", { bearer: device.token })).body.pro.active).toBe(false);
    await db().prepare("UPDATE entitlements SET ends_at = NULL, starts_at = ? WHERE owner_id = ?").bind(Date.now() + 60_000, session.accountId).run();
    expect((await call("/v1/me", { bearer: device.token })).body.pro.active).toBe(false);
  });

  it("rejects missing, malformed and unknown tokens", async () => {
    expect((await call("/v1/me")).status).toBe(401);
    expect((await call("/v1/me", { headers: { Authorization: "Basic abc" } })).status).toBe(401);
    expect((await call("/v1/me", { bearer: "nope" })).status).toBe(401);
    expect((await call("/v1/me", { bearer: "mtl_dev_" + "a".repeat(32) })).status).toBe(401);
  });

  it("rejects a dashboard session cookie on a device route", async () => {
    const s = await signIn();
    expect((await call("/v1/me", { cookie: s.cookie })).status).toBe(401);
  });
});

describe("dashboard device management", () => {
  it("lists devices including revoked ones", async () => {
    const s = await signIn();
    const a = await pairDevice(s, "alpha");
    const b = await pairDevice(s, "beta");
    await call(`/v1/dash/devices/${b.deviceId}/revoke`, { method: "POST", cookie: s.cookie });
    const res = await call("/v1/dash/devices", { cookie: s.cookie });
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.devices.map((d: any) => [d.id, d]));
    expect(Object.keys(byId).sort()).toEqual([a.deviceId, b.deviceId].sort());
    expect(byId[a.deviceId]).toMatchObject({ name: "alpha", platform: "linux", revoked_at: null });
    expect(byId[b.deviceId].revoked_at).toBeGreaterThan(0);
    expect(Object.keys(byId[a.deviceId]).sort()).toEqual(["approved_by_device_id", "approved_by_name", "children", "cloned_at", "created_at", "id", "last_seen_at", "name", "platform", "revoked_at"]);
  });

  it("says when a device last used its token, and writes that at most every ten minutes", async () => {
    const s = await signIn();
    const d = await pairDevice(s, "laptop");
    const seen = async () => (await call("/v1/dash/devices", { cookie: s.cookie })).body.devices[0].last_seen_at;
    const set = (at: number) => db().prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").bind(at, d.deviceId).run();
    await db().prepare("UPDATE devices SET last_seen_at = NULL WHERE id = ?").bind(d.deviceId).run();
    expect(await seen()).toBeNull();
    await call("/v1/me", { bearer: d.token });
    expect(Date.now() - (await seen())).toBeLessThan(60_000);

    const recent = Date.now() - 5 * 60_000;
    await set(recent);
    await call("/v1/me", { bearer: d.token });
    expect(await seen()).toBe(recent);

    // A sync goes another way than the other calls.
    const project = await call("/v1/projects", { json: { name: "app", kind: "repo", origins: [] }, bearer: d.token });
    await grantPro("account", s.accountId);
    await set(Date.now() - 11 * 60_000);
    await call(`/v1/spaces/${project.body.project.id}/push`, { json: { changes: [] }, bearer: d.token });
    expect(Date.now() - (await seen())).toBeLessThan(60_000);
  });

  it("reports cloned_at: null for a normal device and the time a copy of its token was caught", async () => {
    const s = await signIn();
    const normal = await pairDevice(s, "normal");
    const copied = await pairDevice(s, "copied");
    await db().prepare("UPDATE devices SET cloned_at = 1234, revoked_at = 1234 WHERE id = ?").bind(copied.deviceId).run();
    const byId = Object.fromEntries((await call("/v1/dash/devices", { cookie: s.cookie })).body.devices.map((d: any) => [d.id, d]));
    expect(byId[normal.deviceId].cloned_at).toBeNull();
    expect(byId[copied.deviceId].cloned_at).toBe(1234);
  });

  it("renames within 1-64 characters and rejects the rest", async () => {
    const s = await signIn();
    const d = await pairDevice(s, "old");
    const rename = (name: unknown) => call(`/v1/dash/devices/${d.deviceId}/rename`, { json: { name }, cookie: s.cookie });
    expect((await rename("new name")).status).toBe(200);
    expect((await call("/v1/me", { bearer: d.token })).body.device.name).toBe("new name");
    expect((await rename("x".repeat(64))).status).toBe(200);
    for (const bad of ["", "   ", "x".repeat(65), 5, null, undefined]) {
      const res = await rename(bad);
      expect(res.status, String(bad)).toBe(400);
    }
    expect((await call("/v1/me", { bearer: d.token })).body.device.name).toBe("x".repeat(64));
  });

  it("revokes one device: its next Bearer request is 401 and others keep working", async () => {
    const s = await signIn();
    const keep = await pairDevice(s, "keep");
    const gone = await pairDevice(s, "gone");
    expect((await call("/v1/me", { bearer: gone.token })).status).toBe(200);
    const res = await call(`/v1/dash/devices/${gone.deviceId}/revoke`, { method: "POST", cookie: s.cookie });
    expect(res.status).toBe(200);
    expect((await call("/v1/me", { bearer: gone.token })).status).toBe(401);
    expect((await call("/v1/projects", { bearer: gone.token })).status).toBe(401);
    expect((await call("/v1/me", { bearer: keep.token })).status).toBe(200);
    // Revoking again is harmless and keeps the first timestamp.
    const first = await db().prepare("SELECT revoked_at FROM devices WHERE id = ?").bind(gone.deviceId).first<any>();
    expect((await call(`/v1/dash/devices/${gone.deviceId}/revoke`, { method: "POST", cookie: s.cookie })).status).toBe(200);
    const second = await db().prepare("SELECT revoked_at FROM devices WHERE id = ?").bind(gone.deviceId).first<any>();
    expect(second.revoked_at).toBe(first.revoked_at);
  });

  it("DELETE /v1/device revokes the caller only", async () => {
    const s = await signIn();
    const a = await pairDevice(s, "a");
    const b = await pairDevice(s, "b");
    const res = await call("/v1/device", { method: "DELETE", bearer: a.token });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect((await call("/v1/me", { bearer: a.token })).status).toBe(401);
    expect((await call("/v1/me", { bearer: b.token })).status).toBe(200);
    expect((await call("/v1/device", { method: "DELETE", bearer: a.token })).status).toBe(401);
  });

  it("keeps accounts apart: A cannot see, revoke or rename B's device", async () => {
    const a = await account("a-dev");
    const b = await account("b-dev");
    const list = await call("/v1/dash/devices", { cookie: a.session.cookie });
    expect(list.body.devices.map((d: any) => d.id)).toEqual([a.device.deviceId]);

    const revoke = await call(`/v1/dash/devices/${b.device.deviceId}/revoke`, { method: "POST", cookie: a.session.cookie });
    expect(revoke.status).toBe(404);
    const rename = await call(`/v1/dash/devices/${b.device.deviceId}/rename`, { json: { name: "pwned" }, cookie: a.session.cookie });
    expect(rename.status).toBe(404);
    const still = await call("/v1/me", { bearer: b.device.token });
    expect(still.status).toBe(200);
    expect(still.body.device.name).toBe("b-dev");
    expect((await call("/v1/dash/devices/dev_missing/revoke", { method: "POST", cookie: a.session.cookie })).status).toBe(404);
  });

  it("returns /v1/dash/me with emails and entitlements", async () => {
    const s = await signIn();
    await grantPro("account", s.accountId);
    const res = await call("/v1/dash/me", { cookie: s.cookie });
    expect(res.status).toBe(200);
    expect(res.body.account.id).toBe(s.accountId);
    expect(res.body.account).toHaveProperty("display_name", null);
    expect(res.body.account.emails).toEqual([{ email: s.email, verified_at: expect.any(Number), is_primary: 1 }]);
    expect(res.body.entitlements).toEqual([{ feature: "pro", source: "grant", starts_at: expect.any(Number), ends_at: null }]);
    expect(res.body.pro).toEqual({ active: true, source: "account", ends_at: null, grace_until: null });
  });
});
