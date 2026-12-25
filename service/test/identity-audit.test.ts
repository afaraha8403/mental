// Regression tests for the final identity audit (frozen at 600a5cd): items 2, 4, 5, 6, 7, 8 and 11.
// Item 3 (operator script) is in pro-script.node-test.mjs.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { purgeExpired } from "../src/cleanup";
import { deleteAccountData } from "../src/dash";
import { RETIRED_GRACE_MS } from "../src/rotation";
import { account, addToTeam, call, createTeam, db, grantPro, pairDevice, signIn, unique, type Session } from "./helpers";

type Mail = { subject: string; text: string; html: string };
const outbox = async (to: string): Promise<Mail[]> =>
  (await call<{ messages: Mail[] }>(`/v1/dev/outbox?to=${encodeURIComponent(to)}`)).body.messages;
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const count = async (sql: string, ...args: unknown[]) => (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;

/** Gives the account a second verified address, so it has two to mail. */
async function addVerified(s: Session): Promise<string> {
  const email = `second-${unique()}@example.com`;
  await db().prepare("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, 1, 0)").bind(email, s.accountId).run();
  return email;
}

const notices = async (s: Session): Promise<{ kind: string; detail: Record<string, unknown> }[]> =>
  (await call("/v1/dash/me", { cookie: s.cookie })).body.notices;

describe("item 4: mail on every new device", () => {
  const noTokens = (m: Mail) => {
    expect(m.text).not.toMatch(/mtl_[a-z]+_/);
    expect(m.html).not.toMatch(/mtl_[a-z]+_/);
  };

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
      expect(mail!.text).toMatch(/revoke the device you do not know/);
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
  it("an approved code polled after the account was marked deleted is refused", async () => {
    const s = await signIn();
    const code = await call("/v1/device/code", { json: { name: "x", platform: "linux" } });
    await call("/v1/dash/device/approve", { json: { user_code: code.body.user_code }, cookie: s.cookie });
    await env.DB.prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now(), s.accountId).run();
    expect((await call("/v1/device/token", { json: { device_code: code.body.device_code } })).status).toBe(400);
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

  it("cleanup purges unread notices older than 90 days except security kinds", async () => {
    const s = await signIn();
    const old = Date.now() - 91 * DAY;
    for (const kind of ["email.claim_attempt", "device.revoked_all", "pro.lapsed", "device.cloned", "device.approved_by_device", "device.approved_in_browser"]) {
      await insertNotice(s.accountId, kind, old);
    }
    await insertNotice(s.accountId, "device.revoked_all", Date.now() - 10 * DAY);
    await purgeExpired(env);
    const left = (await db().prepare("SELECT kind, created_at FROM account_notices WHERE account_id = ? ORDER BY kind").bind(s.accountId).all<{ kind: string; created_at: number }>()).results;
    expect(left.filter((n) => n.created_at === old).map((n) => n.kind).sort()).toEqual([
      "device.approved_by_device",
      "device.approved_in_browser",
      "device.cloned",
    ]);
    expect(left.filter((n) => n.created_at !== old)).toHaveLength(1);
  });

  it("dashMe lists security kinds first, newest first inside each group", async () => {
    const s = await signIn();
    const now = Date.now();
    await insertNotice(s.accountId, "device.revoked_all", now - 1000);
    await insertNotice(s.accountId, "device.cloned", now - 5 * HOUR);
    await insertNotice(s.accountId, "pro.lapsed", now - 2000);
    await insertNotice(s.accountId, "device.approved_in_browser", now - 4 * HOUR);
    // signIn itself may add notices of its own, so look at the relative order of the four.
    const mine = (await notices(s)).map((n) => n.kind).filter((k) => ["device.revoked_all", "device.cloned", "pro.lapsed", "device.approved_in_browser"].includes(k));
    expect(mine).toEqual(["device.approved_in_browser", "device.cloned", "device.revoked_all", "pro.lapsed"]);
  });
});

describe("item 11: a stuck delete", () => {
  it("the hourly retry of a delete that already holds its lock still passes", async () => {
    const s = await signIn();
    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now() - 2 * HOUR, s.accountId).run();
    await deleteAccountData(env, s.accountId, { unlockOnFailure: false });
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", s.accountId)).toBe(0);
  });

});
