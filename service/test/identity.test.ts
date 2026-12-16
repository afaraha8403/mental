import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runCleanup } from "../src/cleanup";
import { ORIGIN, call, db, freshIp, lastMail, pairDevice, sha256, signIn, tokenFromMail, unique, type Session } from "./helpers";

const CODE = /^mtl_rec_[A-Za-z0-9]{32}$/;
const DAY = 24 * 60 * 60 * 1000;

interface Mail {
  to?: string;
  subject: string;
  text: string;
  html: string;
}
const outbox = async (to: string): Promise<Mail[]> =>
  (await call<{ messages: Mail[] }>(`/v1/dev/outbox?to=${encodeURIComponent(to)}`)).body.messages;

interface Fresh extends Session {
  recoveryCode: string;
}
/** Signs up through the real flow and keeps the recovery code that POST /auth/verify returned. */
async function signUp(email = `u-${unique()}@example.com`): Promise<Fresh> {
  expect((await call("/auth/login", { json: { email } })).status).toBe(200);
  const token = tokenFromMail((await lastMail(email)).text);
  const verify = await call("/auth/verify", { json: { token } });
  expect(verify.status).toBe(200);
  const cookie = /^(__Host-mtl_ses=[^;]+)/.exec(verify.headers.get("Set-Cookie") ?? "")![1];
  return { email, accountId: verify.body.account.id, cookie, created: true, recoveryCode: verify.body.recovery_code };
}

const me = async (s: Pick<Session, "cookie">) => (await call("/v1/dash/me", { cookie: s.cookie })).body;
const addEmail = (s: Pick<Session, "cookie">, email: string) =>
  call("/v1/dash/account/emails", { json: { email }, cookie: s.cookie });
const verifyToken = async (email: string) => {
  const mail = (await outbox(email))[0];
  const m = /\/auth\/verify-email\?token=(mtl_lnk_[A-Za-z0-9]{32})/.exec(mail.text);
  if (!m) throw new Error(`no verification link: ${mail.text}`);
  return m[1];
};
/** Adds an address and verifies it through the mailed link. */
async function addVerified(s: Pick<Session, "cookie">, email = `x-${unique()}@example.com`) {
  expect((await addEmail(s, email)).status).toBe(200);
  expect((await call("/auth/verify-email", { json: { token: await verifyToken(email) } })).status).toBe(200);
  return email;
}
const emailsOf = async (s: Pick<Session, "cookie">) => (await me(s)).account.emails as { email: string; verified_at: number | null; is_primary: number }[];
const allNoticesOf = async (s: Pick<Session, "cookie">) => (await me(s)).notices as { id: string; kind: string; at: number; detail: any }[];
/** Notices without the browser-approval ones that every `pairDevice` writes; those have their own test. */
const noticesOf = async (s: Pick<Session, "cookie">) => (await allNoticesOf(s)).filter((n) => n.kind !== "device.approved_in_browser");
const count = async (sql: string, ...args: unknown[]) => (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;

describe("extra emails", () => {
  it("adds an address unverified, mails a link, and verifies only on POST", async () => {
    const s = await signUp();
    const email = `second-${unique()}@example.com`;
    const res = await addEmail(s, email);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect((await emailsOf(s)).find((e) => e.email === email)).toEqual({ email, verified_at: null, is_primary: 0 });

    const mail = (await outbox(email))[0];
    expect(mail.text).toContain(`${ORIGIN}/auth/verify-email?token=mtl_lnk_`);
    expect(mail.html).toContain("/auth/verify-email?token=mtl_lnk_");
    const token = await verifyToken(email);

    const post = await call("/auth/verify-email", { json: { token } });
    expect(post.status).toBe(200);
    expect(post.body).toEqual({ ok: true, email });
    const row = (await emailsOf(s)).find((e) => e.email === email)!;
    expect(row.verified_at).toBeGreaterThan(0);
    expect(row.is_primary).toBe(0);
    expect((await noticesOf(s)).map((n) => n.kind)).toContain("email.added");
    // Single use.
    expect((await call("/auth/verify-email", { json: { token } })).status).toBe(401);
  });

  it("does not verify on GET (mail scanners prefetch links); the page is the SPA", async () => {
    const s = await signUp();
    const email = `scan-${unique()}@example.com`;
    await addEmail(s, email);
    const token = await verifyToken(email);
    const page = await call(`/auth/verify-email?token=${token}`);
    expect(page.status).toBe(200);
    expect(String(page.body)).toContain("<");
    expect(page.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect((await emailsOf(s)).find((e) => e.email === email)!.verified_at).toBeNull();
    expect((await call("/auth/verify-email", { json: { token } })).status).toBe(200);
  });

  it("verifies without a session and rejects bad, expired and wrong-purpose tokens", async () => {
    const s = await signUp();
    const email = `nosess-${unique()}@example.com`;
    await addEmail(s, email);
    const token = await verifyToken(email);
    expect((await call("/auth/verify-email", { json: {} })).status).toBe(400);
    expect((await call("/auth/verify-email", { json: { token: "nope" } })).status).toBe(401);
    expect((await call("/auth/verify-email", { json: { token: "mtl_lnk_" + "a".repeat(32) } })).status).toBe(401);
    // A sign-in link cannot verify an address ...
    const other = `login-${unique()}@example.com`;
    await call("/auth/login", { json: { email: other } });
    expect((await call("/auth/verify-email", { json: { token: tokenFromMail((await lastMail(other)).text) } })).status).toBe(401);
    // ... and a verification link cannot sign anyone in, nor is it spent by trying.
    expect((await call("/auth/verify", { json: { token } })).status).toBe(401);
    expect((await call(`/auth/link-info?token=${token}`)).status).toBe(401);
    expect((await call("/auth/verify-email", { json: { token } })).status).toBe(200);

    const stale = `stale-${unique()}@example.com`;
    await addEmail(s, stale);
    await db().prepare("UPDATE login_links SET expires_at = ? WHERE email_norm = ?").bind(Date.now() - 1, stale).run();
    expect((await call("/auth/verify-email", { json: { token: await verifyToken(stale) } })).status).toBe(401);
  });

  it("requires a session, a valid address and the service Origin", async () => {
    const s = await signUp();
    expect((await call("/v1/dash/account/emails", { json: { email: "a@example.com" } })).status).toBe(401);
    expect((await addEmail(s, "not an email")).status).toBe(400);
    expect((await call("/v1/dash/account/emails", { json: {}, cookie: s.cookie })).status).toBe(400);
    expect((await call("/v1/dash/account/emails", { json: { email: "a@example.com" }, cookie: s.cookie, origin: false })).status).toBe(403);
    expect((await call("/v1/dash/account/emails?email=a@example.com", { method: "DELETE", cookie: s.cookie, origin: false })).status).toBe(403);
  });

  it("answers the same 200 for an address another account owns, never links it, and notifies the owner", async () => {
    const owner = await signUp();
    const intruder = await signUp();
    const fresh = await addEmail(intruder, `free-${unique()}@example.com`);
    const taken = await addEmail(intruder, owner.email);
    expect(taken.status).toBe(fresh.status);
    expect(taken.body).toEqual(fresh.body);
    expect(taken.headers.get("Set-Cookie")).toBe(fresh.headers.get("Set-Cookie"));

    expect((await emailsOf(intruder)).map((e) => e.email)).not.toContain(owner.email);
    expect((await emailsOf(owner)).map((e) => e.email)).toEqual([owner.email]);
    // No verification mail went to the owner: only their sign-in mail exists.
    expect((await outbox(owner.email)).every((m) => !m.text.includes("/auth/verify-email"))).toBe(true);
    const notices = await noticesOf(owner);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: "email.claim_attempt", detail: { email: owner.email } });
    // The intruder's own dashboard learns nothing.
    expect((await noticesOf(intruder)).map((n) => n.kind)).not.toContain("email.claim_attempt");
    // A second attempt does not pile up another unread notice.
    await addEmail(intruder, owner.email);
    expect(await noticesOf(owner)).toHaveLength(1);
  });

  it("does not let a pending claim on an address sign its real owner in to the claimant's account", async () => {
    const claimant = await signUp();
    const victim = `victim-${unique()}@example.com`;
    await addEmail(claimant, victim);
    const pending = await verifyToken(victim);

    // The victim signs up for themselves with the same address.
    const own = await signUp(victim);
    expect(own.created).toBe(true);
    expect(own.accountId).not.toBe(claimant.accountId);
    expect((await emailsOf(claimant)).map((e) => e.email)).not.toContain(victim);
    expect((await emailsOf(own)).map((e) => e.email)).toEqual([victim]);
    // The claimant's link is dead.
    expect((await call("/auth/verify-email", { json: { token: pending } })).status).toBe(401);
  });

  it("lets a later claimant replace an earlier unverified claim, and stays idempotent for the same account", async () => {
    const first = await signUp();
    const second = await signUp();
    const email = `shared-${unique()}@example.com`;
    await addEmail(first, email);
    await addEmail(second, email);
    expect((await emailsOf(first)).map((e) => e.email)).not.toContain(email);
    expect((await emailsOf(second)).map((e) => e.email)).toContain(email);
    // Same account again: still one row, a fresh link.
    await addEmail(second, email);
    expect((await emailsOf(second)).filter((e) => e.email === email)).toHaveLength(1);
  });

  it("treats re-adding an address you already verified as a quiet no-op", async () => {
    const s = await signUp();
    const before = (await outbox(s.email)).length;
    const res = await addEmail(s, s.email);
    expect(res.status).toBe(200);
    expect((await outbox(s.email)).length).toBe(before);
    expect(await emailsOf(s)).toHaveLength(1);
  });

  it("limits verification mail per address (5 per 15 minutes, +tag ignored) and addresses per account (10)", async () => {
    const s = await signUp();
    const base = `lim-${unique()}`;
    for (let i = 0; i < 7; i++) expect((await addEmail(s, `${base}+${i}@example.com`)).status).toBe(200);
    let sent = 0;
    for (let i = 0; i < 7; i++) sent += (await outbox(`${base}+${i}@example.com`)).length;
    expect(sent).toBe(5);

    const t = await signUp();
    for (let i = 0; i < 9; i++) expect((await addEmail(t, `cap-${unique()}@example.com`)).status).toBe(200);
    expect((await emailsOf(t)).length).toBe(10);
    const over = await addEmail(t, `cap-${unique()}@example.com`);
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("conflict");
  });

  it("switches the primary address: verified only, own addresses only", async () => {
    const s = await signUp();
    const second = await addVerified(s);
    const unverified = `unv-${unique()}@example.com`;
    await addEmail(s, unverified);
    const setPrimary = (email: string, as: Pick<Session, "cookie"> = s) =>
      call("/v1/dash/account/emails/primary", { json: { email }, cookie: as.cookie });

    expect((await setPrimary(second)).status).toBe(200);
    const list = await emailsOf(s);
    expect(list[0]).toMatchObject({ email: second, is_primary: 1 });
    expect(list.filter((e) => e.is_primary === 1)).toHaveLength(1);
    expect(list.find((e) => e.email === s.email)!.is_primary).toBe(0);

    expect((await setPrimary(unverified)).status).toBe(409);
    expect((await setPrimary(`nobody-${unique()}@example.com`)).status).toBe(404);
    const stranger = await signUp();
    expect((await setPrimary(s.email, stranger)).status).toBe(404);
    expect((await emailsOf(stranger))[0].is_primary).toBe(1);
    expect((await setPrimary("bad")).status).toBe(400);
    expect((await call("/v1/dash/account/emails/primary", { json: { email: second } })).status).toBe(401);
  });

  it("removes addresses but never the last verified one (409 last_email)", async () => {
    const s = await signUp();
    const unverified = `unv-${unique()}@example.com`;
    await addEmail(s, unverified);
    const remove = (email: string, as: Pick<Session, "cookie"> = s) =>
      call(`/v1/dash/account/emails?email=${encodeURIComponent(email)}`, { method: "DELETE", cookie: as.cookie });

    // An unverified address is no way in, so it does not count: the only verified one stays.
    const last = await remove(s.email);
    expect(last.status).toBe(409);
    expect(last.body.error.code).toBe("last_email");
    expect((await emailsOf(s)).map((e) => e.email)).toContain(s.email);

    expect((await remove(unverified)).status).toBe(200);
    expect((await emailsOf(s)).map((e) => e.email)).toEqual([s.email]);

    // With a second verified address, the primary can go and the other is promoted.
    const second = await addVerified(s);
    expect((await remove(s.email)).status).toBe(200);
    expect(await emailsOf(s)).toEqual([{ email: second, verified_at: expect.any(Number), is_primary: 1 }]);
    expect((await remove(second)).status).toBe(409);

    const stranger = await signUp();
    expect((await remove(second, stranger)).status).toBe(404);
    expect((await remove("bad", stranger)).status).toBe(400);
    expect((await emailsOf(s)).map((e) => e.email)).toEqual([second]);
  });

  it("lets two parallel removals leave one verified address", async () => {
    const s = await signUp();
    const second = await addVerified(s);
    const rm = (email: string) => call(`/v1/dash/account/emails?email=${encodeURIComponent(email)}`, { method: "DELETE", cookie: s.cookie });
    const results = await Promise.all([rm(s.email), rm(second)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await emailsOf(s)).filter((e) => e.verified_at !== null)).toHaveLength(1);
  });

  it("signs in through a verified secondary address as the same account", async () => {
    const s = await signUp();
    const second = await addVerified(s);
    const again = await signIn(second);
    expect(again.accountId).toBe(s.accountId);
    expect(again.created).toBe(false);
  });
});

describe("recovery code", () => {
  it("is returned once on account creation and never from any read", async () => {
    const s = await signUp();
    expect(s.recoveryCode).toMatch(CODE);
    expect((await me(s)).has_recovery_code).toBe(true);

    // A later sign-in to the same account returns no code.
    await call("/auth/login", { json: { email: s.email } });
    const again = await call("/auth/verify", { json: { token: tokenFromMail((await lastMail(s.email)).text) } });
    expect(again.body.account.created).toBe(false);
    expect(again.body).not.toHaveProperty("recovery_code");

    const everything = JSON.stringify([
      (await call("/v1/dash/me", { cookie: s.cookie })).body,
      (await call("/v1/dash/devices", { cookie: s.cookie })).body,
      (await call("/v1/dash/export", { cookie: s.cookie })).body,
    ]);
    expect(everything).not.toContain(s.recoveryCode);
    expect(everything).not.toContain("mtl_rec_");
    // Only the hash is stored.
    const row = await db().prepare("SELECT recovery_hash FROM accounts WHERE id = ?").bind(s.accountId).first<{ recovery_hash: string }>();
    expect(row!.recovery_hash).toBe(await sha256(s.recoveryCode));
    expect(row!.recovery_hash).not.toContain("mtl_rec_");
  });

  it("reports has_recovery_code false for an account created before the feature", async () => {
    const s = await signUp();
    await db().prepare("UPDATE accounts SET recovery_hash = NULL WHERE id = ?").bind(s.accountId).run();
    expect((await me(s)).has_recovery_code).toBe(false);
    const regen = await call("/v1/dash/account/recovery-code", { method: "POST", cookie: s.cookie });
    expect(regen.body.recovery_code).toMatch(CODE);
    expect((await me(s)).has_recovery_code).toBe(true);
  });

  it("regenerates: returns the new code once and invalidates the old one", async () => {
    const s = await signUp();
    expect((await call("/v1/dash/account/recovery-code", { method: "POST" })).status).toBe(401);
    expect((await call("/v1/dash/account/recovery-code", { method: "POST", cookie: s.cookie, origin: false })).status).toBe(403);
    const regen = await call("/v1/dash/account/recovery-code", { method: "POST", cookie: s.cookie });
    expect(regen.status).toBe(200);
    const fresh = regen.body.recovery_code as string;
    expect(fresh).toMatch(CODE);
    expect(fresh).not.toBe(s.recoveryCode);
    expect(JSON.stringify(await me(s))).not.toContain(fresh);

    expect((await call("/auth/recover", { json: { code: s.recoveryCode } })).status).toBe(401);
    expect((await call("/auth/recover", { json: { code: fresh } })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE actor_account_id = ? AND action = 'account.recovery_regenerate'", s.accountId)).toBe(1);
  });

  it("recovers: session, a new code, mails to every verified address, audit row and notice", async () => {
    const s = await signUp();
    const second = await addVerified(s);
    const unverified = `pending-${unique()}@example.com`;
    await addEmail(s, unverified);
    const before = (await outbox(s.email)).length;
    const beforeSecond = (await outbox(second)).length;

    const res = await call("/auth/recover", { json: { code: s.recoveryCode } });
    expect(res.status).toBe(200);
    expect(res.body.account).toEqual({ id: s.accountId, email: s.email, created: false });
    const next = res.body.recovery_code as string;
    expect(next).toMatch(CODE);
    expect(next).not.toBe(s.recoveryCode);
    const cookie = /^(__Host-mtl_ses=[^;]+)/.exec(res.headers.get("Set-Cookie") ?? "")![1];
    expect((await call("/v1/dash/me", { cookie })).body.account.id).toBe(s.accountId);

    for (const [to, was] of [[s.email, before], [second, beforeSecond]] as const) {
      const mails = await outbox(to);
      expect(mails.length).toBe(was + 1);
      expect(mails[0].subject).toContain("recovery code");
      expect(mails[0].text).not.toContain("mtl_");
      expect(mails[0].html).not.toContain("mtl_");
    }
    // The unverified address got only its verification link.
    expect((await outbox(unverified)).every((m) => m.text.includes("/auth/verify-email"))).toBe(true);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE actor_account_id = ? AND action = 'account.recover'", s.accountId)).toBe(1);
    const notice = (await noticesOf({ cookie })).find((n) => n.kind === "account.recovered");
    expect(notice).toBeTruthy();
    expect(JSON.stringify(notice)).not.toContain("mtl_");

    // Consumed and rotated: the old code is dead, the new one works once.
    expect((await call("/auth/recover", { json: { code: s.recoveryCode } })).status).toBe(401);
    const chained = await call("/auth/recover", { json: { code: next } });
    expect(chained.status).toBe(200);
    expect(chained.body.recovery_code).toMatch(CODE);
    expect((await call("/auth/recover", { json: { code: next } })).status).toBe(401);
  });

  it("rotates the session cookie it was called with", async () => {
    const s = await signUp();
    const res = await call("/auth/recover", { json: { code: s.recoveryCode }, cookie: s.cookie });
    expect(res.status).toBe(200);
    expect((await call("/v1/dash/me", { cookie: s.cookie })).status).toBe(401);
  });

  it("refuses malformed, unknown, missing and deleted-account codes with a uniform 401", async () => {
    const s = await signUp();
    const tryCode = (code: unknown) => call("/auth/recover", { json: { code } });
    expect((await tryCode("nope")).status).toBe(401);
    expect((await tryCode("mtl_rec_" + "a".repeat(32))).status).toBe(401);
    expect((await tryCode(s.recoveryCode.slice(0, -1))).status).toBe(401);
    expect((await tryCode(s.recoveryCode.replace("mtl_rec_", "mtl_ses_"))).status).toBe(401);
    expect((await call("/auth/recover", { json: {} })).status).toBe(400);
    expect((await tryCode(5)).status).toBe(400);
    const unknown = await tryCode("mtl_rec_" + "b".repeat(32));
    expect(unknown.body).toEqual({ ok: false, error: { code: "unauthorized", message: "unauthorized" } });
    expect((await call("/auth/recover", { json: { code: s.recoveryCode }, origin: false })).status).toBe(403);

    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now(), s.accountId).run();
    expect((await tryCode(s.recoveryCode)).status).toBe(401);
  });

  it("limits failed attempts per network, even for a correct code", async () => {
    const s = await signUp();
    const ip = freshIp();
    const globalBefore = await count("SELECT COUNT(*) AS n FROM failed_lookups WHERE scope = 'rec:global'");
    for (let i = 0; i < 10; i++) {
      expect((await call("/auth/recover", { json: { code: "mtl_rec_" + "c".repeat(32) }, ip })).status).toBe(401);
    }
    const blocked = await call("/auth/recover", { json: { code: s.recoveryCode }, ip });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("rate_limited");
    // Each failure also counts toward the global budget.
    expect(await count("SELECT COUNT(*) AS n FROM failed_lookups WHERE scope = 'rec:global'")).toBe(globalBefore + 10);
    // Another network is unaffected.
    expect((await call("/auth/recover", { json: { code: s.recoveryCode } })).status).toBe(200);
  });

  it("only warns above the service-wide failure level, so nobody can block every recovery", async () => {
    const { vi } = await import("vitest");
    const s = await signUp();
    const now = Date.now();
    await db().batch(Array.from({ length: 300 }, () => db().prepare("INSERT INTO failed_lookups (scope, at) VALUES ('rec:global', ?)").bind(now)));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect((await call("/auth/recover", { json: { code: s.recoveryCode } })).status).toBe(200);
      expect(warn.mock.calls.some((c) => String(c[0]).includes("global warning level"))).toBe(true);
    } finally {
      warn.mockRestore();
      await db().prepare("DELETE FROM failed_lookups WHERE scope = 'rec:global'").run();
    }
  });
});

/** Starts a device grant and has a paired device approve it. `poll` claims the token. */
async function approveUnclaimed(approver: { token: string }, name: string, platform = "linux") {
  const code = await call("/v1/device/code", { json: { name, platform } });
  const approve = await call("/v1/device/approve", { json: { user_code: code.body.user_code }, bearer: approver.token });
  expect(approve.status).toBe(200);
  return { poll: () => call("/v1/device/token", { json: { device_code: code.body.device_code } }) };
}

/** Like {@link approveUnclaimed}, then claims the token and returns the new device. */
async function approveByDevice(approver: { token: string }, name: string, platform = "linux") {
  const { poll } = await approveUnclaimed(approver, name, platform);
  const token = await poll();
  expect(token.status).toBe(200);
  return { deviceId: token.body.device_id as string, token: token.body.token as string };
}

describe("device lineage", () => {
  it("records no approver for a device approved from a browser", async () => {
    const s = await signUp();
    const d = await pairDevice(s, "from-browser");
    const row = await db().prepare("SELECT approved_by_device_id FROM devices WHERE id = ?").bind(d.deviceId).first<any>();
    expect(row.approved_by_device_id).toBeNull();
    const list = (await call("/v1/dash/devices", { cookie: s.cookie })).body.devices;
    expect(list).toEqual([
      expect.objectContaining({ id: d.deviceId, approved_by_device_id: null, approved_by_name: null, children: [] }),
    ]);
    // A browser approval is announced too (audit item 4): a notice and a mail, so a stolen session cannot add a device silently.
    expect((await allNoticesOf(s)).map((n) => [n.kind, n.detail.device_name])).toEqual([["device.approved_in_browser", "from-browser"]]);
    expect((await outbox(s.email)).filter((m) => m.subject.includes("new device"))).toHaveLength(1);
  });

  it("records the approving device, lists children, and writes a notice", async () => {
    const s = await signUp();
    const parent = await pairDevice(s, "parent mac");
    const child = await approveByDevice(parent, "child box", "darwin");

    const row = await db().prepare("SELECT approved_by_device_id FROM devices WHERE id = ?").bind(child.deviceId).first<any>();
    expect(row.approved_by_device_id).toBe(parent.deviceId);

    const list = (await call("/v1/dash/devices", { cookie: s.cookie })).body.devices as any[];
    const byId = Object.fromEntries(list.map((d) => [d.id, d]));
    expect(byId[child.deviceId]).toMatchObject({ approved_by_device_id: parent.deviceId, approved_by_name: "parent mac", children: [] });
    expect(byId[parent.deviceId]).toMatchObject({ approved_by_device_id: null, approved_by_name: null, children: [child.deviceId] });

    const notices = await noticesOf(s);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: "device.approved_by_device",
      detail: { device_name: "child box", platform: "darwin", approved_by_device_id: parent.deviceId, approved_by_name: "parent mac" },
    });
    expect(notices[0].at).toBeGreaterThan(0);
  });

  it("mails every verified address on a device-to-device approval, with names and no token", async () => {
    const s = await signUp();
    const second = await addVerified(s);
    const unverified = `unv-${unique()}@example.com`;
    await addEmail(s, unverified);
    const parent = await pairDevice(s, "parent mac");
    await approveByDevice(parent, "<b>evil</b> box", "darwin");

    for (const to of [s.email, second]) {
      const mail = (await outbox(to)).find((m) => m.subject.includes("new device"));
      expect(mail, to).toBeTruthy();
      expect(mail!.text).toContain("parent mac");
      expect(mail!.text).toContain("<b>evil</b> box");
      expect(mail!.text).toContain("darwin");
      expect(mail!.text).toMatch(/\d{4}-\d\d-\d\dT/);
      expect(mail!.text).not.toContain("mtl_");
      expect(mail!.html).not.toContain("mtl_");
      expect(mail!.html).not.toContain("<b>evil");
      expect(mail!.html).toContain("&#60;b&#62;evil");
    }
    expect((await outbox(unverified)).some((m) => m.subject.includes("new device"))).toBe(false);
  });

  it("does not record or announce a denied or never-claimed request twice", async () => {
    const s = await signUp();
    const parent = await pairDevice(s, "parent");
    const { poll } = await approveUnclaimed(parent, "late");
    expect(await noticesOf(s)).toHaveLength(1);
    expect((await poll()).status).toBe(200);
    expect((await poll()).status).toBe(400); // single use
    expect(await noticesOf(s)).toHaveLength(1);
  });

  it("revokes the device plus exactly the `also` list and nothing else", async () => {
    const s = await signUp();
    const root = await pairDevice(s, "root");
    const a = await approveByDevice(root, "a");
    const grand = await approveByDevice(a, "grand");
    const b = await approveByDevice(root, "b");
    const unrelated = await pairDevice(s, "unrelated");
    const status = async (t: { token: string }) => (await call("/v1/me", { bearer: t.token })).status;

    // No `also`: a's children stay live.
    const plain = await call(`/v1/dash/devices/${a.deviceId}/revoke`, { method: "POST", cookie: s.cookie });
    expect(plain.status).toBe(200);
    expect(plain.body.revoked).toEqual([a.deviceId]);
    expect(await status(a)).toBe(401);
    for (const t of [root, grand, b, unrelated]) expect(await status(t)).toBe(200);

    const res = await call(`/v1/dash/devices/${root.deviceId}/revoke`, {
      json: { also: [grand.deviceId, grand.deviceId, root.deviceId] },
      cookie: s.cookie,
    });
    expect(res.status).toBe(200);
    expect([...res.body.revoked].sort()).toEqual([root.deviceId, grand.deviceId].sort());
    expect(await status(root)).toBe(401);
    expect(await status(grand)).toBe(401);
    expect(await status(b)).toBe(200);
    expect(await status(unrelated)).toBe(200);
  });

  it("rejects an `also` list with another account's, an already revoked, or a malformed id, and revokes nothing", async () => {
    const s = await signUp();
    const target = await pairDevice(s, "target");
    const mine = await pairDevice(s, "mine");
    const gone = await pairDevice(s, "gone");
    await call(`/v1/dash/devices/${gone.deviceId}/revoke`, { method: "POST", cookie: s.cookie });
    const other = await signUp();
    const theirs = await pairDevice(other, "theirs");

    for (const also of [[theirs.deviceId], [mine.deviceId, gone.deviceId], ["dev_missing"], "x", [5], [""], Array.from({ length: 51 }, (_, i) => `dev_${i}`)]) {
      const res = await call(`/v1/dash/devices/${target.deviceId}/revoke`, { json: { also }, cookie: s.cookie });
      expect(res.status, JSON.stringify(also).slice(0, 40)).toBe(400);
      expect(res.body.error.code).toBe("bad_request");
    }
    expect((await call(`/v1/dash/devices/${target.deviceId}/revoke`, { rawBody: "{bad", cookie: s.cookie })).status).toBe(400);
    for (const t of [target, mine]) expect((await call("/v1/me", { bearer: t.token })).status).toBe(200);
    expect((await call("/v1/me", { bearer: theirs.token })).status).toBe(200);
  });

  it("expires a code a revoked device approved but whose token was never issued", async () => {
    const s = await signUp();
    const parent = await pairDevice(s, "parent");
    const keep = await pairDevice(s, "keep");
    const fromParent = await approveUnclaimed(parent, "clone");
    const fromKeep = await approveUnclaimed(keep, "legit");
    await call(`/v1/dash/devices/${parent.deviceId}/revoke`, { method: "POST", cookie: s.cookie });
    const dead = await fromParent.poll();
    expect(dead.status).toBe(400);
    expect(dead.body.error.code).toBe("expired_token");
    expect((await fromKeep.poll()).status).toBe(200);
  });

  it("DELETE /v1/device also expires the codes the caller approved", async () => {
    const s = await signUp();
    const parent = await pairDevice(s, "parent");
    const pending = await approveUnclaimed(parent, "clone");
    expect((await call("/v1/device", { method: "DELETE", bearer: parent.token })).status).toBe(200);
    expect((await pending.poll()).body.error.code).toBe("expired_token");
  });

  it("revokes every device from the dashboard, keeps browser sessions, writes a notice, and spares other accounts", async () => {
    const s = await signUp();
    const root = await pairDevice(s, "root");
    const child = await approveByDevice(root, "child");
    const old = await pairDevice(s, "old");
    await call(`/v1/dash/devices/${old.deviceId}/revoke`, { method: "POST", cookie: s.cookie });
    const bystander = await pairDevice(await signUp(), "bystander");
    const pending = await approveUnclaimed(root, "unclaimed");
    const fromBrowser = await call("/v1/device/code", { json: { name: "browser-approved" } });
    await call("/v1/dash/device/approve", { json: { user_code: fromBrowser.body.user_code }, cookie: s.cookie });

    const res = await call("/v1/dash/devices/revoke-all", { method: "POST", cookie: s.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, revoked: 2 });
    for (const t of [root, child]) expect((await call("/v1/me", { bearer: t.token })).status).toBe(401);
    expect((await call("/v1/me", { bearer: bystander.token })).status).toBe(200);
    expect((await call("/v1/dash/me", { cookie: s.cookie })).status).toBe(200);
    // Approved-but-unclaimed codes cannot mint a fresh device after the revoke.
    expect((await pending.poll()).body.error.code).toBe("expired_token");
    expect((await call("/v1/device/token", { json: { device_code: fromBrowser.body.device_code } })).body.error.code).toBe("expired_token");

    const notice = (await noticesOf(s)).find((n) => n.kind === "device.revoked_all");
    expect(notice!.detail).toEqual({ count: 2, via: "dashboard" });
    expect((await call("/v1/dash/devices/revoke-all", { method: "POST", cookie: s.cookie })).body.revoked).toBe(0);
    expect((await call("/v1/dash/devices/revoke-all", { method: "POST" })).status).toBe(401);
    expect((await call("/v1/dash/devices/revoke-all", { method: "POST", cookie: s.cookie, origin: false })).status).toBe(403);
  });

  it("revokes every device with a Bearer call, the caller included (mental logout --all)", async () => {
    const s = await signUp();
    const a = await pairDevice(s, "a");
    const b = await approveByDevice(a, "b");
    const other = await pairDevice(await signUp(), "other");
    expect((await call("/v1/devices/revoke-all", { method: "POST" })).status).toBe(401);
    expect((await call("/v1/devices/revoke-all", { method: "POST", bearer: a.token, protocol: null })).status).toBe(426);
    expect((await call("/v1/devices/revoke-all", { method: "POST", cookie: s.cookie })).status).toBe(401);
    expect((await call("/v1/me", { bearer: b.token })).status).toBe(200);

    const res = await call("/v1/devices/revoke-all", { method: "POST", bearer: b.token });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, revoked: 2 });
    for (const t of [a, b]) expect((await call("/v1/me", { bearer: t.token })).status).toBe(401);
    expect((await call("/v1/devices/revoke-all", { method: "POST", bearer: b.token })).status).toBe(401);
    expect((await call("/v1/me", { bearer: other.token })).status).toBe(200);
    expect((await call("/v1/dash/me", { cookie: s.cookie })).status).toBe(200);
    expect((await noticesOf(s)).find((n) => n.kind === "device.revoked_all")!.detail).toEqual({ count: 2, via: "device", device_id: b.deviceId });
  });
});

describe("notices", () => {
  it("lists unread notices newest first, marks one read, and keeps accounts apart", async () => {
    const s = await signUp();
    const parent = await pairDevice(s, "parent");
    await approveByDevice(parent, "one");
    await approveByDevice(parent, "two");
    const shown = await noticesOf(s);
    expect(shown.map((n) => n.detail.device_name)).toEqual(["two", "one"]);
    expect(Object.keys(shown[0]).sort()).toEqual(["at", "by_this_session", "detail", "id", "kind"]);

    const stranger = await signUp();
    expect((await call(`/v1/dash/notices/${shown[0].id}/read`, { method: "POST", cookie: stranger.cookie })).status).toBe(404);
    expect(await noticesOf(s)).toHaveLength(2);
    expect((await call(`/v1/dash/notices/${shown[0].id}/read`, { method: "POST" })).status).toBe(401);
    expect((await call(`/v1/dash/notices/${shown[0].id}/read`, { method: "POST", cookie: s.cookie, origin: false })).status).toBe(403);
    expect((await call("/v1/dash/notices/ntc_missing/read", { method: "POST", cookie: s.cookie })).status).toBe(404);

    const read = await call(`/v1/dash/notices/${shown[0].id}/read`, { method: "POST", cookie: s.cookie });
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ ok: true });
    expect((await noticesOf(s)).map((n) => n.detail.device_name)).toEqual(["one"]);
    const first = await db().prepare("SELECT read_at FROM account_notices WHERE id = ?").bind(shown[0].id).first<any>();
    expect(first.read_at).toBeGreaterThan(0);
    // Idempotent: the first read time stays.
    expect((await call(`/v1/dash/notices/${shown[0].id}/read`, { method: "POST", cookie: s.cookie })).status).toBe(200);
    const second = await db().prepare("SELECT read_at FROM account_notices WHERE id = ?").bind(shown[0].id).first<any>();
    expect(second.read_at).toBe(first.read_at);
  });

  it("gives /v1/dash/me the new fields for a fresh account", async () => {
    const s = await signUp();
    const body = await me(s);
    expect(body.has_recovery_code).toBe(true);
    expect(body.notices).toEqual([]);
    expect(body.account.emails).toEqual([{ email: s.email, verified_at: expect.any(Number), is_primary: 1 }]);
  });

  it("deletes notices and recovery data with the account", async () => {
    const s = await signUp();
    await approveByDevice(await pairDevice(s, "p"), "c");
    expect(await count("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ?", s.accountId)).toBe(2);
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: s.cookie })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ?", s.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM devices WHERE account_id = ?", s.accountId)).toBe(0);
  });
});

describe("hourly cleanup", () => {
  it("purges used and expired verify_email links and old read notices, and nothing else", async () => {
    const s = await signUp();
    const expired = `exp-${unique()}@example.com`;
    const used = `used-${unique()}@example.com`;
    const live = `live-${unique()}@example.com`;
    for (const e of [expired, used, live]) await addEmail(s, e);
    await db().prepare("UPDATE login_links SET expires_at = ? WHERE email_norm = ?").bind(Date.now() - 60_000, expired).run();
    expect((await call("/auth/verify-email", { json: { token: await verifyToken(used) } })).status).toBe(200);
    const login = `cl-${unique()}@example.com`;
    await call("/auth/login", { json: { email: login } });

    const now = Date.now();
    const insertNotice = (id: string, readAt: number | null) =>
      db().prepare("INSERT INTO account_notices (id, account_id, kind, detail_json, created_at, read_at) VALUES (?, ?, 'email.added', '{}', ?, ?)").bind(id, s.accountId, now - 200 * DAY, readAt).run();
    await insertNotice("ntc_oldread", now - 91 * DAY);
    await insertNotice("ntc_newread", now - 89 * DAY);
    await insertNotice("ntc_oldunread", null);
    await db().prepare("INSERT INTO account_notices (id, account_id, kind, detail_json, created_at) VALUES ('ntc_oldsecurity', ?, 'device.cloned', '{}', ?)").bind(s.accountId, now - 200 * DAY).run();

    await runCleanup(env as Env, now);
    const links = async (email: string) => count("SELECT COUNT(*) AS n FROM login_links WHERE email_norm = ? AND purpose = 'verify_email'", email);
    expect(await links(expired)).toBe(0);
    expect(await links(used)).toBe(0);
    expect(await links(live)).toBe(1);
    // A sign-in link keeps the usual day of grace.
    expect(await count("SELECT COUNT(*) AS n FROM login_links WHERE email_norm = ?", login)).toBe(1);
    const ids = (await db().prepare("SELECT id FROM account_notices WHERE id LIKE 'ntc\\_%' ESCAPE '\\' AND account_id = ?").bind(s.accountId).all<{ id: string }>()).results.map((r) => r.id);
    expect(ids).toContain("ntc_newread");
    // An unread notice is purged after 90 days too, except a security kind, which stays until it is read.
    expect(ids).not.toContain("ntc_oldunread");
    expect(ids).toContain("ntc_oldsecurity");
    expect(ids).not.toContain("ntc_oldread");

    await runCleanup(env as Env, now + 10 * DAY);
    expect(await links(live)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM login_links WHERE email_norm = ?", login)).toBe(0);
  });
});
