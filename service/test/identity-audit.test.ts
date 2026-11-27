// Regression tests for the final identity audit (frozen at 600a5cd): items 2, 4, 5, 6, 7, 8 and 11.
// Item 3 (operator script) is in pro-script.node-test.mjs.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { purgeExpired } from "../src/cleanup";
import { deleteAccountData } from "../src/dash";
import { RETIRED_GRACE_MS } from "../src/rotation";
import { account, addToTeam, call, createTeam, db, freshIp, grantPro, lastMail, pairDevice, signIn, tokenFromMail, unique, type Session } from "./helpers";
import { SoftAuthenticator } from "./passkey-authenticator";

type Mail = { subject: string; text: string; html: string };
const outbox = async (to: string): Promise<Mail[]> =>
  (await call<{ messages: Mail[] }>(`/v1/dev/outbox?to=${encodeURIComponent(to)}`)).body.messages;
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const count = async (sql: string, ...args: unknown[]) => (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;

const verifyLink = async (email: string) => {
  const m = /\/auth\/verify-email\?token=(mtl_lnk_[A-Za-z0-9]{32})/.exec((await outbox(email))[0].text);
  if (!m) throw new Error("no verification link");
  return m[1];
};

/** Adds and verifies a second address, so the account has two to mail. */
async function addVerified(s: Session): Promise<string> {
  const email = `second-${unique()}@example.com`;
  expect((await call("/v1/dash/account/emails", { json: { email }, cookie: s.cookie })).status).toBe(200);
  expect((await call("/auth/verify-email", { json: { token: await verifyLink(email) } })).status).toBe(200);
  return email;
}

const notices = async (s: Session): Promise<{ kind: string; detail: Record<string, unknown> }[]> =>
  (await call("/v1/dash/me", { cookie: s.cookie })).body.notices;

describe("item 2: a verify-email link only verifies for the account it was made for", () => {
  it("the victim's link cannot verify an address on the attacker who replaced the pending claim", async () => {
    const victim = await signIn();
    const attacker = await signIn();
    const e2 = `second-${unique()}@example.com`;
    expect((await call("/v1/dash/account/emails", { json: { email: e2 }, cookie: victim.cookie })).status).toBe(200);
    const l1 = await verifyLink(e2);
    expect((await call("/v1/dash/account/emails", { json: { email: e2 }, cookie: attacker.cookie })).status).toBe(200);

    const res = await call("/auth/verify-email", { json: { token: l1 } });
    expect(res.status).toBe(401);
    const row = await db().prepare("SELECT account_id, verified_at FROM account_emails WHERE email_norm = ?").bind(e2).first<{ account_id: string; verified_at: number | null }>();
    expect(row).toEqual({ account_id: attacker.accountId, verified_at: null });
    // A sign-in with the address makes its own account; it never lands in the attacker's.
    await call("/auth/login", { json: { email: e2 } });
    const verified = await call("/auth/verify", { json: { token: tokenFromMail((await lastMail(e2)).text) } });
    expect(verified.body.account.id).not.toBe(attacker.accountId);
  });

  it("still verifies for the account that asked", async () => {
    const s = await signIn();
    const e2 = await addVerified(s);
    const row = await db().prepare("SELECT account_id, verified_at FROM account_emails WHERE email_norm = ?").bind(e2).first<{ account_id: string; verified_at: number | null }>();
    expect(row!.account_id).toBe(s.accountId);
    expect(row!.verified_at).not.toBeNull();
  });

  it("refuses a link that names no account (made before the binding)", async () => {
    const s = await signIn();
    const e2 = `legacy-${unique()}@example.com`;
    await call("/v1/dash/account/emails", { json: { email: e2 }, cookie: s.cookie });
    const token = await verifyLink(e2);
    await db().prepare("UPDATE login_links SET account_id = NULL WHERE purpose = 'verify_email' AND email_norm = ?").bind(e2).run();
    expect((await call("/auth/verify-email", { json: { token } })).status).toBe(401);
  });
});

describe("item 4: mail on every new passkey and every new device", () => {
  const noTokens = (m: Mail) => {
    expect(m.text).not.toMatch(/mtl_[a-z]+_/);
    expect(m.html).not.toMatch(/mtl_[a-z]+_/);
  };

  it("passkey.added mails every verified address, with no credential in the mail", async () => {
    const s = await signIn();
    const second = await addVerified(s);
    const options = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: s.cookie });
    const res = await call("/v1/dash/passkeys/register/verify", {
      json: { name: "Work key", response: new SoftAuthenticator().register(options.body.options) },
      cookie: s.cookie,
    });
    expect(res.status).toBe(200);
    for (const to of [s.email, second]) {
      const mail = (await outbox(to)).find((m) => m.subject === "A passkey was added to your Mental account");
      expect(mail, to).toBeDefined();
      expect(mail!.text).toContain("Work key");
      expect(mail!.text).toMatch(/revoke the device or passkey you do not know/);
      expect(mail!.text).toMatch(/recovery code/);
      noTokens(mail!);
    }
  });

  it("a browser-approved device mails every verified address and writes device.approved_in_browser", async () => {
    const s = await signIn();
    const second = await addVerified(s);
    await pairDevice(s, "new-laptop");
    for (const to of [s.email, second]) {
      const mail = (await outbox(to)).find((m) => m.subject === "A new device was approved for your Mental account");
      expect(mail, to).toBeDefined();
      expect(mail!.text).toContain("new-laptop");
      expect(mail!.text).toContain("linux");
      expect(mail!.text).toMatch(/A browser signed in to your account approved/);
      expect(mail!.text).toMatch(/revoke the device or passkey you do not know/);
      noTokens(mail!);
    }
    const n = (await notices(s)).find((x) => x.kind === "device.approved_in_browser");
    expect(n!.detail).toMatchObject({ device_name: "new-laptop", platform: "linux" });
    expect(JSON.stringify(n)).not.toMatch(/mtl_/);
  });

  it("a device-approved device still mails and writes device.approved_by_device", async () => {
    const { session, device } = await account("first");
    const code = await call("/v1/device/code", { json: { name: "second", platform: "mac" } });
    expect((await call("/v1/device/approve", { json: { user_code: code.body.user_code }, bearer: device.token })).status).toBe(200);
    const mails = (await outbox(session.email)).filter((m) => m.subject === "A new device was approved for your Mental account");
    expect(mails.some((m) => m.text.includes('Your device "first" approved a new device, "second"'))).toBe(true);
    expect((await notices(session)).some((x) => x.kind === "device.approved_by_device")).toBe(true);
  });

  it("a denied request mails nothing", async () => {
    const s = await signIn();
    const code = await call("/v1/device/code", { json: { name: "nope", platform: "linux" } });
    expect((await call("/v1/dash/device/deny", { json: { user_code: code.body.user_code }, cookie: s.cookie })).status).toBe(200);
    expect((await outbox(s.email)).some((m) => m.subject === "A new device was approved for your Mental account")).toBe(false);
  });

  it("the recovery and merge mails tell the person to review devices and passkeys", async () => {
    const s = await signIn();
    const code = (await call("/v1/dash/account/recovery-code", { method: "POST", cookie: s.cookie })).body.recovery_code;
    expect((await call("/auth/recover", { json: { code } })).status).toBe(200);
    const recovered = (await outbox(s.email)).find((m) => m.subject.includes("recovery code"))!;
    expect(recovered.text).toMatch(/review your devices and passkeys/);

    const a = await signIn();
    const b = await signIn();
    await call("/v1/dash/account/merge/start", { json: { email: b.email }, cookie: a.cookie });
    const token = tokenFromMail((await lastMail(b.email)).text);
    expect((await call("/auth/merge/confirm", { json: { token }, cookie: a.cookie })).status).toBe(200);
    const merged = (await outbox(a.email)).find((m) => m.subject === "Two Mental accounts were merged")!;
    expect(merged.text).toMatch(/review your devices and passkeys/);
  });
});

describe("item 5: a retired token stays a rotation for 30 minutes", () => {
  const rotate = (bearer: string) => call("/v1/device/rotate", { method: "POST", bearer, json: {} });
  const me = (bearer: string) => call("/v1/me", { bearer });
  const ageBy = (id: string, ms: number) =>
    env.DB.prepare("UPDATE device_token_history SET retired_at = retired_at - ? WHERE device_id = ?").bind(ms, id).run();

  it("the grace window is 30 minutes", () => {
    expect(RETIRED_GRACE_MS).toBe(30 * 60 * 1000);
  });

  it("10 minutes after the new token was first used: token_rotated, not cloned", async () => {
    const { session, device } = await account();
    const { token: next } = (await rotate(device.token)).body;
    expect((await me(next)).status).toBe(200);
    await ageBy(device.deviceId, 10 * 60 * 1000);
    const stale = await me(device.token);
    expect(stale.body.error.code).toBe("token_rotated");
    const d = await env.DB.prepare("SELECT cloned_at, revoked_at FROM devices WHERE id = ?").bind(device.deviceId).first<{ cloned_at: number | null; revoked_at: number | null }>();
    expect(d).toEqual({ cloned_at: null, revoked_at: null });
    expect(await count("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ? AND kind = 'device.cloned'", session.accountId)).toBe(0);
    expect((await me(next)).status).toBe(200);
  });

  it("31 minutes after: device_cloned", async () => {
    const { device } = await account();
    const { token: next } = (await rotate(device.token)).body;
    await me(next);
    await ageBy(device.deviceId, 31 * 60 * 1000);
    expect((await me(device.token)).body.error.code).toBe("device_cloned");
  });
});

describe("item 6: a locked account issues no new device", () => {
  it("an approved code polled after the account started merging is refused, and the code stays unspent", async () => {
    const s = await signIn();
    const code = await call("/v1/device/code", { json: { name: "x", platform: "linux" } });
    expect((await call("/v1/dash/device/approve", { json: { user_code: code.body.user_code }, cookie: s.cookie })).status).toBe(200);
    await env.DB.prepare("UPDATE accounts SET merging_at = ? WHERE id = ?").bind(Date.now(), s.accountId).run();
    const polled = await call("/v1/device/token", { json: { device_code: code.body.device_code } });
    expect(polled.status).toBe(400);
    expect(polled.body.token).toBeUndefined();
    expect(await count("SELECT COUNT(*) AS n FROM devices WHERE account_id = ?", s.accountId)).toBe(0);
    // The merge unwinds: the same code works again.
    await env.DB.prepare("UPDATE accounts SET merging_at = NULL WHERE id = ?").bind(s.accountId).run();
    expect((await call("/v1/device/token", { json: { device_code: code.body.device_code } })).status).toBe(200);
  });

  it("an approved code polled after the account was marked deleted is refused", async () => {
    const s = await signIn();
    const code = await call("/v1/device/code", { json: { name: "x", platform: "linux" } });
    await call("/v1/dash/device/approve", { json: { user_code: code.body.user_code }, cookie: s.cookie });
    await env.DB.prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now(), s.accountId).run();
    expect((await call("/v1/device/token", { json: { device_code: code.body.device_code } })).status).toBe(400);
  });

  it("passkey sign-in for a merging account is refused", async () => {
    const s = await signIn();
    const auth = new SoftAuthenticator();
    const options = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: s.cookie });
    await call("/v1/dash/passkeys/register/verify", { json: { name: "k", response: auth.register(options.body.options) }, cookie: s.cookie });
    const attempt = async () => {
      const opts = await call("/auth/passkey/options", { json: {}, ip: freshIp() });
      return call("/auth/passkey/verify", { json: { challengeId: opts.body.challengeId, response: auth.assert(opts.body.options) } });
    };
    expect((await attempt()).status).toBe(200);
    await env.DB.prepare("UPDATE accounts SET merging_at = ? WHERE id = ?").bind(Date.now(), s.accountId).run();
    expect((await attempt()).status).toBe(401);
  });
});

describe("item 7: a team keeps a 14-day grace when its Pro owner stops being an owner", () => {
  const teamPro = async (viewer: Session, teamId: string) => (await call(`/v1/dash/teams/${teamId}`, { cookie: viewer.cookie })).body.team.pro;
  const teamRows = (teamId: string) =>
    db().prepare("SELECT source, starts_at, ends_at, note FROM entitlements WHERE owner_type = 'team' AND owner_id = ?").bind(teamId).all<{ source: string; starts_at: number; ends_at: number; note: string }>();

  /** A team whose only Pro comes from owner `pro`; `other` is a second owner without Pro. */
  async function world() {
    const pro = await signIn();
    const other = await signIn();
    const teamId = await createTeam(pro);
    await addToTeam(teamId, other.accountId, "owner");
    expect((await teamPro(other, teamId)).active).toBe(true);
    return { pro, other, teamId };
  }

  const expectGrace = async (viewer: Session, teamId: string) => {
    const pro = await teamPro(viewer, teamId);
    expect(pro.active).toBe(false);
    expect(pro.grace_until).toBeGreaterThan(Date.now() + 13 * DAY);
    const rows = (await teamRows(teamId)).results;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "grant", note: "owner lapse" });
  };

  it("demote", async () => {
    const { pro, other, teamId } = await world();
    const res = await call(`/v1/dash/teams/${teamId}/members/${pro.accountId}/role`, { json: { role: "member" }, cookie: other.cookie });
    expect(res.status).toBe(200);
    await expectGrace(other, teamId);
  });

  it("remove", async () => {
    const { pro, other, teamId } = await world();
    expect((await call(`/v1/dash/teams/${teamId}/members/${pro.accountId}/remove`, { json: {}, cookie: other.cookie })).status).toBe(200);
    await expectGrace(other, teamId);
  });

  it("leave", async () => {
    const { pro, other, teamId } = await world();
    expect((await call(`/v1/dash/teams/${teamId}/leave`, { json: {}, cookie: pro.cookie })).status).toBe(200);
    await expectGrace(other, teamId);
  });

  it("account delete", async () => {
    const { pro, other, teamId } = await world();
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: pro.cookie })).status).toBe(200);
    await expectGrace(other, teamId);
  });

  it("another owner with Pro remaining: no grace row is written and the team stays active", async () => {
    const { pro, other, teamId } = await world();
    await grantPro("account", other.accountId);
    expect((await call(`/v1/dash/teams/${teamId}/members/${pro.accountId}/role`, { json: { role: "member" }, cookie: other.cookie })).status).toBe(200);
    expect((await teamRows(teamId)).results).toHaveLength(0);
    expect((await teamPro(other, teamId)).active).toBe(true);
  });

  it("a team with its own open Pro row writes no grace row", async () => {
    const { pro, other, teamId } = await world();
    await grantPro("team", teamId);
    await call(`/v1/dash/teams/${teamId}/members/${pro.accountId}/remove`, { json: {}, cookie: other.cookie });
    expect((await teamRows(teamId)).results).toHaveLength(1);
    expect((await teamPro(other, teamId)).active).toBe(true);
  });

  it("a refused change (sole owner) writes no grace row", async () => {
    const pro = await signIn();
    const teamId = await createTeam(pro);
    await addToTeam(teamId, (await signIn()).accountId, "member");
    const res = await call(`/v1/dash/teams/${teamId}/members/${pro.accountId}/role`, { json: { role: "member" }, cookie: pro.cookie });
    expect(res.status).toBe(409);
    expect((await teamRows(teamId)).results).toHaveLength(0);
    expect((await teamPro(pro, teamId)).active).toBe(true);
  });

  it("an owner without Pro leaving writes no grace row", async () => {
    const { other, teamId } = await world();
    expect((await call(`/v1/dash/teams/${teamId}/leave`, { json: {}, cookie: other.cookie })).status).toBe(200);
    expect((await teamRows(teamId)).results).toHaveLength(0);
  });
});

describe("item 8: notice flooding", () => {
  const insertNotice = (accountId: string, kind: string, createdAt: number, readAt: number | null = null) =>
    db().prepare("INSERT INTO account_notices (id, account_id, kind, detail_json, created_at, read_at) VALUES (?, ?, ?, '{}', ?, ?)").bind(`ntc_${unique()}`, accountId, kind, createdAt, readAt).run();

  it("merge_requested: one unread per requesting account per hour", async () => {
    const target = await signIn();
    const a = await signIn();
    const b = await signIn();
    const ask = async (from: Session) => {
      expect((await call("/v1/dash/account/merge/start", { json: { email: target.email }, cookie: from.cookie })).status).toBe(200);
    };
    const merges = () => count("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ? AND kind = 'account.merge_requested'", target.accountId);
    await ask(a);
    await ask(a);
    await ask(a);
    expect(await merges()).toBe(1);
    await ask(b);
    expect(await merges()).toBe(2);
    // An hour later the same requester may notify again.
    await db().prepare("UPDATE account_notices SET created_at = created_at - ? WHERE account_id = ?").bind(HOUR + 1000, target.accountId).run();
    await ask(a);
    expect(await merges()).toBe(3);
    // Read notices do not block a new one (the link budget per address is a separate cap, so reset it).
    await db().prepare("DELETE FROM login_links WHERE purpose = 'merge'").run();
    await db().prepare("UPDATE account_notices SET read_at = ? WHERE account_id = ?").bind(Date.now(), target.accountId).run();
    await ask(a);
    expect(await merges()).toBe(4);
  });

  it("cleanup purges unread notices older than 90 days except security kinds", async () => {
    const s = await signIn();
    const old = Date.now() - 91 * DAY;
    for (const kind of ["email.added", "account.merge_requested", "pro.lapsed", "device.cloned", "account.recovered", "device.approved_by_device", "device.approved_in_browser", "passkey.counter_regression"]) {
      await insertNotice(s.accountId, kind, old);
    }
    await insertNotice(s.accountId, "email.added", Date.now() - 10 * DAY);
    await purgeExpired(env);
    const left = (await db().prepare("SELECT kind, created_at FROM account_notices WHERE account_id = ? ORDER BY kind").bind(s.accountId).all<{ kind: string; created_at: number }>()).results;
    expect(left.filter((n) => n.created_at === old).map((n) => n.kind).sort()).toEqual([
      "account.recovered",
      "device.approved_by_device",
      "device.approved_in_browser",
      "device.cloned",
      "passkey.counter_regression",
    ]);
    expect(left.filter((n) => n.created_at !== old)).toHaveLength(1);
  });

  it("dashMe lists security kinds first, newest first inside each group", async () => {
    const s = await signIn();
    const now = Date.now();
    await insertNotice(s.accountId, "email.added", now - 1000);
    await insertNotice(s.accountId, "device.cloned", now - 5 * HOUR);
    await insertNotice(s.accountId, "pro.lapsed", now - 2000);
    await insertNotice(s.accountId, "device.approved_in_browser", now - 4 * HOUR);
    // signIn itself may add notices of its own, so look at the relative order of the four.
    const mine = (await notices(s)).map((n) => n.kind).filter((k) => ["email.added", "device.cloned", "pro.lapsed", "device.approved_in_browser"].includes(k));
    expect(mine).toEqual(["device.approved_in_browser", "device.cloned", "email.added", "pro.lapsed"]);
  });
});

describe("item 11: delete and merge cannot both win", () => {
  it("the delete lock refuses while a merge row exists, and sets nothing", async () => {
    const s = await signIn();
    await db()
      .prepare("INSERT INTO account_merges (id, from_account_id, into_account_id, link_hash, state, started_at, touched_at) VALUES (?, ?, ?, 'h', 'locked', 1, 1)")
      .bind(`mrg_${unique()}`, s.accountId, `acc_${unique()}`)
      .run();
    await expect(deleteAccountData(env, s.accountId)).rejects.toMatchObject({ status: 409 });
    const row = await db().prepare("SELECT deleted_at FROM accounts WHERE id = ?").bind(s.accountId).first<{ deleted_at: number | null }>();
    expect(row!.deleted_at).toBeNull();
    // As the target side too.
    await db().prepare("DELETE FROM account_merges").run();
    await db()
      .prepare("INSERT INTO account_merges (id, from_account_id, into_account_id, link_hash, state, started_at, touched_at) VALUES (?, ?, ?, 'h', 'locked', 1, 1)")
      .bind(`mrg_${unique()}`, `acc_${unique()}`, s.accountId)
      .run();
    await expect(deleteAccountData(env, s.accountId)).rejects.toMatchObject({ status: 409 });
    await db().prepare("DELETE FROM account_merges").run();
  });

  it("the hourly retry of a delete that already holds its lock still passes", async () => {
    const s = await signIn();
    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now() - 2 * HOUR, s.accountId).run();
    await deleteAccountData(env, s.accountId, { unlockOnFailure: false });
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", s.accountId)).toBe(0);
  });

  it("a merge cannot lock an account that is being deleted", async () => {
    const a = await signIn();
    const b = await signIn();
    await call("/v1/dash/account/merge/start", { json: { email: b.email }, cookie: a.cookie });
    const token = tokenFromMail((await lastMail(b.email)).text);
    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now(), b.accountId).run();
    expect((await call("/auth/merge/confirm", { json: { token }, cookie: a.cookie })).status).toBeGreaterThanOrEqual(400);
    expect(await count("SELECT COUNT(*) AS n FROM account_merges WHERE from_account_id = ?", b.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ? AND merging_at IS NULL", b.accountId)).toBe(1);
  });
});
