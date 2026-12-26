import { describe, expect, it } from "vitest";
import { call, db, signIn } from "./helpers";

describe("removed ways to sign in", () => {
  it.each([
    ["POST", "/auth/login"],
    ["POST", "/auth/verify"],
    ["POST", "/auth/verify-email"],
    ["POST", "/auth/recover"],
    ["POST", "/auth/merge/confirm"],
    ["POST", "/auth/passkey/options"],
    ["POST", "/auth/passkey/verify"],
    ["POST", "/v1/dash/login-link"],
    ["POST", "/v1/dash/github/link"],
    ["POST", "/v1/dash/account/emails"],
    ["POST", "/v1/dash/account/emails/primary"],
    ["DELETE", "/v1/dash/account/emails?email=a@example.com"],
    ["POST", "/v1/dash/account/recovery-code"],
    ["POST", "/v1/dash/account/merge/start"],
    ["GET", "/v1/dash/account/merge/preview?token=x"],
    ["GET", "/v1/dash/passkeys"],
    ["POST", "/v1/dash/passkeys/register/options"],
    ["POST", "/v1/dash/passkeys/register/verify"],
    ["POST", "/v1/dash/passkeys/x/rename"],
    ["DELETE", "/v1/dash/passkeys/x"],
  ])("%s %s answers 404, also with a session", async (method, path) => {
    const s = await signIn();
    const res = await call(path, { method, cookie: s.cookie, ...(method === "POST" ? { json: {} } : {}) });
    expect(res.status).toBe(404);
  });
});

describe("signing in again", () => {
  it("logs an existing account in without creating a duplicate", async () => {
    const first = await signIn();
    const second = await signIn(first.email);
    expect(second.created).toBe(false);
    expect(second.accountId).toBe(first.accountId);
    const n = await db().prepare("SELECT COUNT(*) AS n FROM account_emails WHERE email_norm = ?").bind(first.email).first<any>();
    expect(n.n).toBe(1);
    const grants = await db().prepare("SELECT COUNT(*) AS n FROM entitlements WHERE owner_id = ?").bind(first.accountId).first<any>();
    expect(grants.n).toBe(0);
  });

  it("rotates the session: presenting an old cookie at login deletes it", async () => {
    const first = await signIn();
    const second = await signIn(first.email, first.cookie);
    expect(second.cookie).not.toBe(first.cookie);
    expect((await call("/v1/dash/me", { cookie: first.cookie })).status).toBe(401);
    expect((await call("/v1/dash/me", { cookie: second.cookie })).status).toBe(200);
  });

  it("stores only a hash of the session token", async () => {
    const s = await signIn();
    const raw = s.cookie.split("=")[1];
    const { results } = await db().prepare("SELECT id_hash FROM sessions WHERE account_id = ?").bind(s.accountId).all<any>();
    expect(results.map((r) => r.id_hash)).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(results[0].id_hash).not.toBe(raw);
  });
});

describe("sessions", () => {
  it("expires after 30 days", async () => {
    const s = await signIn();
    await db().prepare("UPDATE sessions SET expires_at = ? WHERE account_id = ?").bind(Date.now() - 1, s.accountId).run();
    expect((await call("/v1/dash/me", { cookie: s.cookie })).status).toBe(401);
  });

  it("logout deletes the session server-side and clears the cookie", async () => {
    const s = await signIn();
    const out = await call("/auth/logout", { method: "POST", cookie: s.cookie });
    expect(out.status).toBe(200);
    expect(out.headers.get("Set-Cookie")).toMatch(/Max-Age=0/);
    // A stolen copy of the cookie is dead too.
    expect((await call("/v1/dash/me", { cookie: s.cookie })).status).toBe(401);
    const n = await db().prepare("SELECT COUNT(*) AS n FROM sessions WHERE account_id = ?").bind(s.accountId).first<any>();
    expect(n.n).toBe(0);
  });

  it("logout without a session still answers ok", async () => {
    expect((await call("/auth/logout", { method: "POST" })).status).toBe(200);
  });

  it("rejects dashboard calls with no cookie, a forged cookie or the wrong prefix", async () => {
    expect((await call("/v1/dash/me")).status).toBe(401);
    expect((await call("/v1/dash/me", { cookie: `__Host-mtl_ses=mtl_ses_${"x".repeat(32)}` })).status).toBe(401);
    const s = await signIn();
    const raw = s.cookie.split("=")[1];
    expect((await call("/v1/dash/me", { cookie: `mtl_ses=${raw}` })).status).toBe(401);
  });
});

describe("Origin check on browser routes", () => {
  it("returns 403 for a state-changing dashboard call without Origin or with a wrong one", async () => {
    const s = await signIn();
    const body = { confirm: "nope" };
    for (const origin of [false, "https://evil.example", "https://app.getmental.dev.evil.example", "null"] as const) {
      const res = await call("/v1/dash/account/delete", { json: body, cookie: s.cookie, origin });
      expect(res.status, String(origin)).toBe(403);
      expect(res.body.error.code).toBe("forbidden");
    }
    const ok = await call("/v1/dash/account/delete", { json: body, cookie: s.cookie });
    expect(ok.status).toBe(400); // passed the Origin check, failed confirm
  });

  it("also guards /auth/* POSTs and leaves GET alone", async () => {
    expect((await call("/auth/logout", { method: "POST", origin: false })).status).toBe(403);
    expect((await call("/auth/logout", { method: "POST", origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/v1/dash/me", { origin: "https://evil.example" })).status).toBe(401); // GET: no Origin rule
  });

  it("does not require Origin on Bearer device routes", async () => {
    const res = await call("/v1/device/code", { json: { name: "cli" }, origin: false });
    expect(res.status).toBe(200);
  });
});
