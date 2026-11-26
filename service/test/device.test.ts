import { describe, expect, it } from "vitest";
import { account, call, db, freshIp, sha256, signIn } from "./helpers";

const USER_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;

async function code(name = "box", ip = freshIp()) {
  const res = await call("/v1/device/code", { json: { name, platform: "linux" }, ip });
  expect(res.status).toBe(200);
  return res.body as { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number };
}
const poll = (device_code: string) => call("/v1/device/token", { json: { device_code } });
/** Makes the next poll count as "after the interval". */
async function resetPoll(deviceCode: string) {
  await db().prepare("UPDATE device_codes SET last_polled_at = NULL WHERE device_code_hash = ?").bind(await sha256(deviceCode)).run();
}

describe("POST /v1/device/code", () => {
  it("issues the documented shape and never a verification_uri_complete", async () => {
    const c = await code();
    expect(c.device_code).toMatch(/^mtl_dvc_[A-Za-z0-9]{32}$/);
    expect(c.user_code).toMatch(USER_CODE);
    expect(c.verification_uri).toBe("https://app.getmental.dev/device");
    expect(c.expires_in).toBe(600);
    expect(c.interval).toBe(5);
    expect(c).not.toHaveProperty("verification_uri_complete");
    expect(Object.keys(c).sort()).toEqual(["device_code", "expires_in", "interval", "ok", "user_code", "verification_uri"]);
  });

  it("validates name and platform", async () => {
    expect((await call("/v1/device/code", { json: {} })).status).toBe(400);
    expect((await call("/v1/device/code", { json: { name: "" } })).status).toBe(400);
    expect((await call("/v1/device/code", { json: { name: "x".repeat(65) } })).status).toBe(400);
    expect((await call("/v1/device/code", { json: { name: "ok", platform: 5 } })).status).toBe(400);
    expect((await call("/v1/device/code", { json: { name: "ok" } })).status).toBe(200);
  });

  it("is rate limited by IP", async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) statuses.push((await call("/v1/device/code", { json: { name: "x" }, ip })).status);
    expect(statuses).toContain(429);
  });

  it("generates distinct user codes", async () => {
    const codes = new Set<string>();
    for (let i = 0; i < 25; i++) codes.add((await code()).user_code);
    expect(codes.size).toBe(25);
  });

  it("stores hashes only: no raw device code anywhere in D1", async () => {
    const c = await code("hashcheck");
    const { results } = await db().prepare("SELECT * FROM device_codes WHERE requested_name = 'hashcheck'").all<any>();
    expect(results).toHaveLength(1);
    expect(results[0].device_code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(results[0])).not.toContain(c.device_code);
    expect(results[0].ip_prefix).toMatch(/\.0\/24$/);
    expect(results[0].status).toBe("pending");
  });
});

describe("POST /v1/device/token", () => {
  it("walks pending → slow_down → approved → token once → expired_token", async () => {
    const s = await signIn();
    const c = await code();
    const first = await poll(c.device_code);
    expect(first.status).toBe(400);
    expect(first.body.error.code).toBe("authorization_pending");

    const fast = await poll(c.device_code);
    expect(fast.status).toBe(400);
    expect(fast.body.error.code).toBe("slow_down");

    await resetPoll(c.device_code);
    expect((await poll(c.device_code)).body.error.code).toBe("authorization_pending");

    const approve = await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: s.cookie });
    expect(approve.status).toBe(200);

    const granted = await poll(c.device_code);
    expect(granted.status).toBe(200);
    expect(granted.body.token).toMatch(/^mtl_dev_[A-Za-z0-9]{32}$/);
    expect(granted.body.device_id).toMatch(/^dev_[A-Za-z0-9]{20}$/);
    expect(granted.body.account_id).toBe(s.accountId);

    const second = await poll(c.device_code);
    expect(second.status).toBe(400);
    expect(second.body.error.code).toBe("expired_token");

    const me = await call("/v1/me", { bearer: granted.body.token });
    expect(me.status).toBe(200);
  });

  it("hands the token to exactly one of several parallel polls", async () => {
    const s = await signIn();
    const c = await code();
    await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: s.cookie });
    const results = await Promise.all([1, 2, 3, 4].map(() => poll(c.device_code)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const n = await db().prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id = ?").bind(s.accountId).first<any>();
    expect(n.n).toBe(1);
  });

  it("answers access_denied after a deny", async () => {
    const s = await signIn();
    const c = await code();
    expect((await call("/v1/dash/device/deny", { json: { user_code: c.user_code }, cookie: s.cookie })).status).toBe(200);
    const res = await poll(c.device_code);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("access_denied");
    const n = await db().prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id = ?").bind(s.accountId).first<any>();
    expect(n.n).toBe(0);
  });

  it("answers expired_token for an expired code, even if it was approved", async () => {
    const s = await signIn();
    const c = await code();
    await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: s.cookie });
    await db().prepare("UPDATE device_codes SET expires_at = ? WHERE user_code = ?").bind(Date.now() - 1, c.user_code).run();
    const res = await poll(c.device_code);
    expect(res.body.error.code).toBe("expired_token");
  });

  it("answers expired_token for unknown or malformed codes and 400 for a missing one", async () => {
    expect((await poll(`mtl_dvc_${"z".repeat(32)}`)).body.error.code).toBe("expired_token");
    expect((await poll("junk")).body.error.code).toBe("expired_token");
    const missing = await call("/v1/device/token", { json: {} });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("bad_request");
  });

  it("does not approve a code that was denied or already used", async () => {
    const s = await signIn();
    const c = await code();
    await call("/v1/dash/device/deny", { json: { user_code: c.user_code }, cookie: s.cookie });
    const res = await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: s.cookie });
    expect(res.status).toBe(409);
  });
});

describe("approval", () => {
  it("shows the request to a signed-in account, with case- and dash-insensitive lookup", async () => {
    const s = await signIn();
    const c = await code("my laptop");
    const variants = [c.user_code, c.user_code.toLowerCase(), c.user_code.replace("-", ""), ` ${c.user_code.toLowerCase().replace("-", " ")} `];
    for (const v of variants) {
      const res = await call(`/v1/dash/device?user_code=${encodeURIComponent(v)}`, { cookie: s.cookie });
      expect(res.status, v).toBe(200);
      expect(res.body.request).toMatchObject({ name: "my laptop", platform: "linux", status: "pending" });
      expect(res.body.request.ip_prefix).toMatch(/\.0\/24$/);
      expect(res.body.request.expires_at - res.body.request.created_at).toBe(600000);
      expect(res.body.request).toHaveProperty("country");
    }
  });

  it("requires a session to look up or approve", async () => {
    const c = await code();
    expect((await call(`/v1/dash/device?user_code=${c.user_code}`)).status).toBe(401);
    expect((await call("/v1/dash/device/approve", { json: { user_code: c.user_code } })).status).toBe(401);
    expect((await call("/v1/dash/device/deny", { json: { user_code: c.user_code } })).status).toBe(401);
  });

  it("returns 404 for unknown or expired codes and 400 for malformed ones", async () => {
    const s = await signIn();
    expect((await call("/v1/dash/device?user_code=BBBB-BBBB", { cookie: s.cookie })).status).toBe(404);
    const c = await code();
    await db().prepare("UPDATE device_codes SET expires_at = ? WHERE user_code = ?").bind(Date.now() - 1, c.user_code).run();
    expect((await call(`/v1/dash/device?user_code=${c.user_code}`, { cookie: s.cookie })).status).toBe(404);
    expect((await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: s.cookie })).status).toBe(404);
    expect((await call("/v1/dash/device?user_code=AEIO-1234", { cookie: s.cookie })).status).toBe(400);
    expect((await call("/v1/dash/device/approve", { json: { user_code: 7 }, cookie: s.cookie })).status).toBe(400);
  });

  it("approving a non-pending code returns 409", async () => {
    const s = await signIn();
    const c = await code();
    expect((await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: s.cookie })).status).toBe(200);
    const again = await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: s.cookie });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("conflict");
  });

  it("lets another account not steal a code that was already approved", async () => {
    const a = await signIn();
    const b = await signIn();
    const c = await code();
    await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: a.cookie });
    expect((await call("/v1/dash/device/approve", { json: { user_code: c.user_code }, cookie: b.cookie })).status).toBe(409);
    const granted = await poll(c.device_code);
    expect(granted.body.account_id).toBe(a.accountId);
  });

  it("lets a paired device approve another device (login --approve)", async () => {
    const { session, device } = await account();
    const c = await code("headless");
    const res = await call("/v1/device/approve", { json: { user_code: c.user_code.toLowerCase() }, bearer: device.token });
    expect(res.status).toBe(200);
    const granted = await poll(c.device_code);
    expect(granted.status).toBe(200);
    expect(granted.body.account_id).toBe(session.accountId);
    const again = await call("/v1/device/approve", { json: { user_code: c.user_code }, bearer: device.token });
    expect(again.status).toBe(409);
  });

  it("rejects Bearer approve without a valid device token", async () => {
    const c = await code();
    expect((await call("/v1/device/approve", { json: { user_code: c.user_code } })).status).toBe(401);
    expect((await call("/v1/device/approve", { json: { user_code: c.user_code }, bearer: "mtl_dev_" + "q".repeat(32) })).status).toBe(401);
  });
});

describe("token storage", () => {
  it("keeps only 64-hex hashes in D1 for device, code, link and session secrets", async () => {
    const { session, device } = await account("storage");
    const dump = JSON.stringify([
      (await db().prepare("SELECT * FROM devices WHERE account_id = ?").bind(session.accountId).all()).results,
      (await db().prepare("SELECT * FROM sessions WHERE account_id = ?").bind(session.accountId).all()).results,
      (await db().prepare("SELECT * FROM device_codes WHERE account_id = ?").bind(session.accountId).all()).results,
      (await db().prepare("SELECT * FROM login_links WHERE email_norm = ?").bind(session.email).all()).results,
    ]);
    expect(dump).not.toContain(device.token);
    expect(dump).not.toContain(session.cookie.split("=")[1]);
    expect(dump).not.toMatch(/mtl_(dev|dvc|lnk|ses)_/);
    const row = await db().prepare("SELECT token_hash FROM devices WHERE id = ?").bind(device.deviceId).first<any>();
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("protocol header", () => {
  it("returns 426 for an unsupported X-Mental-Protocol on device routes", async () => {
    for (const [path, init] of [
      ["/v1/device/code", { json: { name: "x" } }],
      ["/v1/device/token", { json: { device_code: "x" } }],
      ["/v1/me", {}],
      ["/v1/projects", {}],
    ] as const) {
      const res = await call(path, { ...init, protocol: "99" });
      expect(res.status, path).toBe(426);
      expect(res.body.error.code).toBe("upgrade_required");
    }
    expect((await call("/v1/device/code", { json: { name: "x" }, protocol: "1" })).status).toBe(200);
  });

  it("checks the protocol before authentication", async () => {
    const res = await call("/v1/me", { protocol: "2" });
    expect(res.status).toBe(426);
  });
});
