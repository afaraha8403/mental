import { describe, expect, it, vi } from "vitest";
import { ORIGIN, call, db, envWith, freshIp, lastMail, signIn, tokenFromMail, unique } from "./helpers";

const email = () => `auth-${unique()}@example.com`;

describe("POST /auth/login", () => {
  it("answers 200 for any well-formed address and mails a working link", async () => {
    const to = email();
    const res = await call("/auth/login", { json: { email: to } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const mail = await lastMail(to);
    expect(mail.text).toContain(`${ORIGIN}/auth/verify?token=mtl_lnk_`);
    expect(mail.html).toContain("/auth/verify?token=mtl_lnk_");
  });

  it("answers identically for a known and an unknown address", async () => {
    const known = (await signIn()).email;
    const a = await call("/auth/login", { json: { email: known } });
    const b = await call("/auth/login", { json: { email: email() } });
    expect([a.status, a.body]).toEqual([b.status, b.body]);
  });

  it("normalizes case and whitespace", async () => {
    const to = email();
    await call("/auth/login", { json: { email: `  ${to.toUpperCase()} ` } });
    expect(await lastMail(to)).toBeTruthy();
  });

  it.each([["no-at"], ["a@b"], [""], [" "], ["a b@c.de"], [42], [null]])(
    "rejects malformed address %j with 400",
    async (bad) => {
      const res = await call("/auth/login", { json: { email: bad } });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("bad_request");
    },
  );

  it("rejects a non-JSON body with 400", async () => {
    const res = await call("/auth/login", { rawBody: "not json" });
    expect(res.status).toBe(400);
  });

  it("mails 5 links per address in 15 minutes; the 6th answers 200 and sends nothing", async () => {
    const to = email();
    for (let i = 0; i < 5; i++) {
      expect((await call("/auth/login", { json: { email: to } })).status).toBe(200);
    }
    const sixth = await call("/auth/login", { json: { email: to } });
    expect(sixth.status).toBe(200);
    expect(sixth.body).toEqual({ ok: true });
    const row = await db().prepare("SELECT COUNT(*) AS n FROM login_links WHERE email_norm = ?").bind(to).first<{ n: number }>();
    expect(row?.n).toBe(5);
    // Another address is unaffected.
    expect((await call("/auth/login", { json: { email: email() } })).status).toBe(200);
  });

  it("counts links by address even when requests come from many IPs", async () => {
    const to = email();
    for (let i = 0; i < 5; i++) await call("/auth/login", { json: { email: to }, ip: freshIp() });
    expect((await call("/auth/login", { json: { email: to }, ip: freshIp() })).status).toBe(200);
    const row = await db().prepare("SELECT COUNT(*) AS n FROM login_links WHERE email_norm = ?").bind(to).first<{ n: number }>();
    expect(row?.n).toBe(5);
  });

  it("frees the window once the earlier links have expired", async () => {
    const to = email();
    for (let i = 0; i < 5; i++) await call("/auth/login", { json: { email: to } });
    await db().prepare("UPDATE login_links SET expires_at = ? WHERE email_norm = ?").bind(Date.now() - 1, to).run();
    expect((await call("/auth/login", { json: { email: to } })).status).toBe(200);
  });

  it("shields one IP with the AUTH_LIMIT binding", async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) statuses.push((await call("/auth/login", { json: { email: email() }, ip })).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses).toContain(429);
  });

  it("stores only a hash of the link token", async () => {
    const to = email();
    await call("/auth/login", { json: { email: to } });
    const token = tokenFromMail((await lastMail(to)).text);
    const { results } = await db().prepare("SELECT token_hash FROM login_links WHERE email_norm = ?").bind(to).all<{ token_hash: string }>();
    expect(results).toHaveLength(1);
    expect(results[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(results[0].token_hash).not.toContain(token);
  });

  it("still answers 200 when mail delivery fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = { send: async () => Promise.reject(new Error("E_DAILY_LIMIT_EXCEEDED")) };
    const res = await call("/auth/login", { json: { email: email() }, env: envWith({ DEV_MODE: undefined, EMAIL: failing }) });
    expect(res.status).toBe(200);
    spy.mockRestore();
  });

  it("sends real mail through env.EMAIL outside development mode", async () => {
    const sent: any[] = [];
    const fake = { send: async (m: unknown) => (sent.push(m), { messageId: "m1" }) };
    const to = email();
    const res = await call("/auth/login", { json: { email: to }, env: envWith({ DEV_MODE: undefined, EMAIL: fake }) });
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].from).toEqual({ email: "no-reply@getmental.dev", name: "Mental" });
    expect(sent[0].to).toBe(to);
    expect(sent[0].text).toContain("/auth/verify?token=mtl_lnk_");
    expect(sent[0].html).toContain("/auth/verify?token=mtl_lnk_");
  });
});

describe("/auth/verify", () => {
  it("never spends the token on GET and serves the SPA", async () => {
    const to = email();
    await call("/auth/login", { json: { email: to } });
    const token = tokenFromMail((await lastMail(to)).text);
    for (let i = 0; i < 3; i++) {
      const page = await call(`/auth/verify?token=${token}`);
      expect(page.status).toBe(200);
      expect(String(page.body)).toContain("<html");
      expect(page.headers.get("Referrer-Policy")).toBe("no-referrer");
    }
    const post = await call("/auth/verify", { json: { token } });
    expect(post.status).toBe(200);
  });

  it("creates account, verified email and Pro grant, and sets a hardened cookie", async () => {
    const to = email();
    await call("/auth/login", { json: { email: to } });
    const token = tokenFromMail((await lastMail(to)).text);
    const res = await call("/auth/verify", { json: { token } });
    expect(res.status).toBe(200);
    expect(res.body.account).toMatchObject({ email: to, created: true });
    expect(res.body.account.id).toMatch(/^acc_[A-Za-z0-9]{20}$/);

    const cookie = res.headers.get("Set-Cookie") ?? "";
    expect(cookie).toMatch(/^__Host-mtl_ses=mtl_ses_[A-Za-z0-9]{32};/);
    for (const attr of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000"]) {
      expect(cookie).toContain(attr);
    }
    expect(cookie).not.toContain("Domain");

    const row = await db().prepare("SELECT verified_at, is_primary, account_id FROM account_emails WHERE email_norm = ?").bind(to).first<any>();
    expect(row.verified_at).toBeGreaterThan(0);
    expect(row.is_primary).toBe(1);
    const grant = await db().prepare("SELECT feature, source, ends_at FROM entitlements WHERE owner_type='account' AND owner_id = ?").bind(row.account_id).all<any>();
    expect(grant.results).toEqual([{ feature: "pro", source: "grant", ends_at: null }]);
  });

  it("skips the grant when PRO_DEFAULT_GRANT is not 1", async () => {
    const to = email();
    await call("/auth/login", { json: { email: to } });
    const token = tokenFromMail((await lastMail(to)).text);
    const res = await call("/auth/verify", { json: { token }, env: envWith({ PRO_DEFAULT_GRANT: "0" }) });
    const n = await db().prepare("SELECT COUNT(*) AS n FROM entitlements WHERE owner_id = ?").bind(res.body.account.id).first<any>();
    expect(n.n).toBe(0);
  });

  it("rejects a second use of the same token with 401", async () => {
    const to = email();
    await call("/auth/login", { json: { email: to } });
    const token = tokenFromMail((await lastMail(to)).text);
    expect((await call("/auth/verify", { json: { token } })).status).toBe(200);
    const again = await call("/auth/verify", { json: { token } });
    expect(again.status).toBe(401);
    expect(again.headers.get("Set-Cookie")).toBeNull();
  });

  it("lets only one of two parallel verifies win", async () => {
    const to = email();
    await call("/auth/login", { json: { email: to } });
    const token = tokenFromMail((await lastMail(to)).text);
    const results = await Promise.all([1, 2, 3].map(() => call("/auth/verify", { json: { token } })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401)).toHaveLength(2);
  });

  it("rejects an expired token with 401 and creates no account", async () => {
    const to = email();
    await call("/auth/login", { json: { email: to } });
    const token = tokenFromMail((await lastMail(to)).text);
    await db().prepare("UPDATE login_links SET expires_at = ? WHERE email_norm = ?").bind(Date.now() - 1, to).run();
    expect((await call("/auth/verify", { json: { token } })).status).toBe(401);
    const row = await db().prepare("SELECT 1 FROM account_emails WHERE email_norm = ?").bind(to).first();
    expect(row).toBeNull();
  });

  it("rejects unknown and malformed tokens with 401 and a missing token with 400", async () => {
    expect((await call("/auth/verify", { json: { token: `mtl_lnk_${"a".repeat(32)}` } })).status).toBe(401);
    expect((await call("/auth/verify", { json: { token: "garbage" } })).status).toBe(401);
    expect((await call("/auth/verify", { json: {} })).status).toBe(400);
  });

  it("logs an existing account in without creating a duplicate", async () => {
    const first = await signIn();
    const second = await signIn(first.email);
    expect(second.created).toBe(false);
    expect(second.accountId).toBe(first.accountId);
    const n = await db().prepare("SELECT COUNT(*) AS n FROM account_emails WHERE email_norm = ?").bind(first.email).first<any>();
    expect(n.n).toBe(1);
    const grants = await db().prepare("SELECT COUNT(*) AS n FROM entitlements WHERE owner_id = ?").bind(first.accountId).first<any>();
    expect(grants.n).toBe(1);
  });

  it("logs in by normalized address regardless of case", async () => {
    const first = await signIn(email());
    const again = await signIn(first.email.toUpperCase());
    expect(again.accountId).toBe(first.accountId);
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
    expect((await call("/auth/login", { json: { email: email() }, origin: false })).status).toBe(403);
    expect((await call("/auth/logout", { method: "POST", origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/auth/verify", { json: { token: "x" }, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/v1/dash/me", { origin: "https://evil.example" })).status).toBe(401); // GET: no Origin rule
  });

  it("does not require Origin on Bearer device routes", async () => {
    const res = await call("/v1/device/code", { json: { name: "cli" }, origin: false });
    expect(res.status).toBe(200);
  });
});
