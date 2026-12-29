import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runCleanup } from "../src/cleanup";
import { call, db, pairDevice, signIn, unique, type Session } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;

interface Mail {
  to?: string;
  subject: string;
  text: string;
  html: string;
}
const outbox = async (to: string): Promise<Mail[]> =>
  (await call<{ messages: Mail[] }>(`/v1/dev/outbox?to=${encodeURIComponent(to)}`)).body.messages;

const me = async (s: Pick<Session, "cookie">) => (await call("/v1/dash/me", { cookie: s.cookie })).body;
/** Gives the account a second address. */
async function addAddress(s: Session, verified: boolean) {
  const email = `x-${unique()}@example.com`;
  await db().prepare("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, ?, 0)").bind(email, s.accountId, verified ? 1 : null).run();
  return email;
}
const allNoticesOf = async (s: Pick<Session, "cookie">) => (await me(s)).notices as { id: string; kind: string; at: number; detail: any }[];
/** Notices without the browser-approval ones that every `pairDevice` writes; those have their own test. */
const noticesOf = async (s: Pick<Session, "cookie">) => (await allNoticesOf(s)).filter((n) => n.kind !== "device.approved_in_browser");
const count = async (sql: string, ...args: unknown[]) => (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;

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
    const s = await signIn();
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
    const s = await signIn();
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
    const s = await signIn();
    const second = await addAddress(s, true);
    const unverified = await addAddress(s, false);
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
      expect(mail!.html).toContain("https://getmental.dev/logo.png");
      expect(mail!.html).toContain("Open devices");
    }
    expect((await outbox(unverified)).some((m) => m.subject.includes("new device"))).toBe(false);
  });

  it("does not record or announce a denied or never-claimed request twice", async () => {
    const s = await signIn();
    const parent = await pairDevice(s, "parent");
    const { poll } = await approveUnclaimed(parent, "late");
    expect(await noticesOf(s)).toHaveLength(1);
    expect((await poll()).status).toBe(200);
    expect((await poll()).status).toBe(400); // single use
    expect(await noticesOf(s)).toHaveLength(1);
  });

  it("revokes the device plus exactly the `also` list and nothing else", async () => {
    const s = await signIn();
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
    const s = await signIn();
    const target = await pairDevice(s, "target");
    const mine = await pairDevice(s, "mine");
    const gone = await pairDevice(s, "gone");
    await call(`/v1/dash/devices/${gone.deviceId}/revoke`, { method: "POST", cookie: s.cookie });
    const other = await signIn();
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
    const s = await signIn();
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
    const s = await signIn();
    const parent = await pairDevice(s, "parent");
    const pending = await approveUnclaimed(parent, "clone");
    expect((await call("/v1/device", { method: "DELETE", bearer: parent.token })).status).toBe(200);
    expect((await pending.poll()).body.error.code).toBe("expired_token");
  });

  it("revokes every device from the dashboard, keeps browser sessions, writes a notice, and spares other accounts", async () => {
    const s = await signIn();
    const root = await pairDevice(s, "root");
    const child = await approveByDevice(root, "child");
    const old = await pairDevice(s, "old");
    await call(`/v1/dash/devices/${old.deviceId}/revoke`, { method: "POST", cookie: s.cookie });
    const bystander = await pairDevice(await signIn(), "bystander");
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
    const s = await signIn();
    const a = await pairDevice(s, "a");
    const b = await approveByDevice(a, "b");
    const other = await pairDevice(await signIn(), "other");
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
    const s = await signIn();
    const parent = await pairDevice(s, "parent");
    await approveByDevice(parent, "one");
    await approveByDevice(parent, "two");
    const shown = await noticesOf(s);
    expect(shown.map((n) => n.detail.device_name)).toEqual(["two", "one"]);
    expect(Object.keys(shown[0]).sort()).toEqual(["at", "by_this_session", "detail", "id", "kind"]);

    const stranger = await signIn();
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

  it("lists no notice and one verified address for a fresh account", async () => {
    const s = await signIn();
    const body = await me(s);
    expect(body).not.toHaveProperty("has_recovery_code");
    expect(body.notices).toEqual([]);
    expect(body.account.emails).toEqual([{ email: s.email, verified_at: expect.any(Number), is_primary: 1 }]);
  });

  it("deletes notices with the account", async () => {
    const s = await signIn();
    await approveByDevice(await pairDevice(s, "p"), "c");
    expect(await count("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ?", s.accountId)).toBe(2);
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: s.cookie })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ?", s.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM devices WHERE account_id = ?", s.accountId)).toBe(0);
  });
});

describe("hourly cleanup", () => {
  it("purges old notices, and keeps a security notice until it is read", async () => {
    const s = await signIn();
    const now = Date.now();
    const insertNotice = (id: string, readAt: number | null) =>
      db().prepare("INSERT INTO account_notices (id, account_id, kind, detail_json, created_at, read_at) VALUES (?, ?, 'device.revoked_all', '{}', ?, ?)").bind(id, s.accountId, now - 200 * DAY, readAt).run();
    await insertNotice("ntc_oldread", now - 91 * DAY);
    await insertNotice("ntc_newread", now - 89 * DAY);
    await insertNotice("ntc_oldunread", null);
    await db().prepare("INSERT INTO account_notices (id, account_id, kind, detail_json, created_at) VALUES ('ntc_oldsecurity', ?, 'device.cloned', '{}', ?)").bind(s.accountId, now - 200 * DAY).run();

    await runCleanup(env as Env, now);
    const ids = (await db().prepare("SELECT id FROM account_notices WHERE id LIKE 'ntc\\_%' ESCAPE '\\' AND account_id = ?").bind(s.accountId).all<{ id: string }>()).results.map((r) => r.id);
    expect(ids).toContain("ntc_newread");
    // An unread notice is purged after 90 days too, except a security kind, which stays until it is read.
    expect(ids).not.toContain("ntc_oldunread");
    expect(ids).toContain("ntc_oldsecurity");
    expect(ids).not.toContain("ntc_oldread");
  });
});
