import { describe, expect, it, vi } from "vitest";
import { call, db, envWith, pairDevice, signIn, unique } from "./helpers";

const REQUEST = "/v1/pro/access-request";
const OPERATOR = "operator@example.com";

async function operatorMail() {
  return (await call<{ messages: { subject: string; text: string; html: string }[] }>(`/v1/dev/outbox?to=${OPERATOR}`)).body.messages;
}

describe("POST /v1/pro/access-request", () => {
  it("needs a signed-in browser session and the service origin", async () => {
    expect((await call(REQUEST, { json: {} })).status).toBe(401);
    const s = await signIn();
    expect((await call(REQUEST, { json: {}, cookie: s.cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(REQUEST, { json: {}, cookie: s.cookie, origin: false })).status).toBe(403);
    const device = await pairDevice(s);
    expect((await call(REQUEST, { json: {}, bearer: device.token })).status).toBe(401);
  });

  it("keeps one open request per account and reports it on /me", async () => {
    const s = await signIn();
    expect((await call("/v1/dash/me", { cookie: s.cookie })).body.access_request).toBeNull();

    const first = await call(REQUEST, { json: { message: "  I use Mental on two laptops  " }, cookie: s.cookie });
    expect(first.status).toBe(200);
    expect(first.body.request.message).toBe("I use Mental on two laptops");

    const again = await call(REQUEST, { json: { message: "a different message" }, cookie: s.cookie });
    expect(again.status).toBe(200);
    expect(again.body.request).toEqual(first.body.request);
    const rows = await db().prepare("SELECT COUNT(*) AS n FROM pro_access_requests WHERE account_id = ?").bind(s.accountId).first<{ n: number }>();
    expect(rows!.n).toBe(1);
    expect((await call("/v1/dash/me", { cookie: s.cookie })).body.access_request).toEqual(first.body.request);
  });

  it("allows no message, and refuses more than 500 characters or a non-text message", async () => {
    const s = await signIn();
    expect((await call(REQUEST, { json: { message: "x".repeat(501) }, cookie: s.cookie })).status).toBe(400);
    expect((await call(REQUEST, { json: { message: 5 }, cookie: s.cookie })).status).toBe(400);
    expect((await call("/v1/dash/me", { cookie: s.cookie })).body.access_request).toBeNull();
    const limit = await call(REQUEST, { json: { message: "x".repeat(500) }, cookie: s.cookie });
    expect(limit.status).toBe(200);
    const t = await signIn();
    const bare = await call(REQUEST, { json: {}, cookie: t.cookie });
    expect(bare.body.request.message).toBeNull();
  });

  it("opens a new request after the old one is closed", async () => {
    const s = await signIn();
    await call(REQUEST, { json: {}, cookie: s.cookie });
    await db().prepare("UPDATE pro_access_requests SET closed_at = ? WHERE account_id = ?").bind(Date.now(), s.accountId).run();
    expect((await call("/v1/dash/me", { cookie: s.cookie })).body.access_request).toBeNull();
    expect((await call(REQUEST, { json: {}, cookie: s.cookie })).status).toBe(200);
    const rows = await db().prepare("SELECT COUNT(*) AS n FROM pro_access_requests WHERE account_id = ?").bind(s.accountId).first<{ n: number }>();
    expect(rows!.n).toBe(2);
  });

  it("mails OPERATOR_EMAIL once with the account email and message, and never mails when it is unset", async () => {
    const s = await signIn();
    const env = envWith({ OPERATOR_EMAIL: OPERATOR });
    const before = (await operatorMail()).length;
    await call(REQUEST, { json: { message: "please" }, cookie: s.cookie, env });
    await call(REQUEST, { json: { message: "please" }, cookie: s.cookie, env });
    const mails = await operatorMail();
    expect(mails.length - before).toBe(1);
    expect(mails[0]!.text).toContain(s.email);
    expect(mails[0]!.text).toContain("please");
    expect(mails[0]!.text).toContain(`grant --account ${s.accountId} --remote`);
    expect(mails[0]!.html).toContain("https://getmental.dev/logo.png");
    expect(mails[0]!.html).toContain("please");
    expect(mails[0]!.html).not.toContain("<script");

    const t = await signIn();
    expect((await call(REQUEST, { json: {}, cookie: t.cookie })).status).toBe(200);
    expect((await operatorMail()).length).toBe(before + 1);
  });

  it("escapes a request message in the operator HTML mail", async () => {
    const s = await signIn();
    const env = envWith({ OPERATOR_EMAIL: OPERATOR });
    await call(REQUEST, { json: { message: "<script>alert(1)</script>" }, cookie: s.cookie, env });
    const mail = (await operatorMail())[0]!;
    expect(mail.html).not.toContain("<script>alert(1)</script>");
    expect(mail.html).toContain("&#60;script&#62;alert(1)&#60;/script&#62;");
  });

  it("still succeeds and stores the request when the mail fails", async () => {
    const s = await signIn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = envWith({ OPERATOR_EMAIL: OPERATOR, DEV_MODE: undefined, EMAIL: { send: async () => { throw new Error(`E_DOWN ${OPERATOR}`); } } });
    const res = await call(REQUEST, { json: { message: `m-${unique()}` }, cookie: s.cookie, env });
    expect(res.status).toBe(200);
    expect((await call("/v1/dash/me", { cookie: s.cookie })).body.access_request).not.toBeNull();
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain(OPERATOR);
    error.mockRestore();
  });
});

describe("notice session marker", () => {
  it("marks a browser-approved device notice as caused by the approving session only", async () => {
    const s = await signIn();
    const other = await signIn(s.email);
    await pairDevice(s, "ada-laptop");
    const mine = (await call("/v1/dash/me", { cookie: s.cookie })).body.notices;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: "device.approved_in_browser", by_this_session: true });
    const theirs = (await call("/v1/dash/me", { cookie: other.cookie })).body.notices;
    expect(theirs[0]).toMatchObject({ kind: "device.approved_in_browser", by_this_session: false });
    expect(JSON.stringify(mine)).not.toContain("session_hash");
  });

  it("is false for a device-approved notice and for a notice with no session", async () => {
    const s = await signIn();
    const first = await pairDevice(s, "first");
    const code = await call("/v1/device/code", { json: { name: "second", platform: "linux" } });
    expect((await call("/v1/device/approve", { json: { user_code: code.body.user_code }, bearer: first.token })).status).toBe(200);
    const notices = (await call("/v1/dash/me", { cookie: s.cookie })).body.notices as { kind: string; by_this_session: boolean }[];
    expect(notices.find((n) => n.kind === "device.approved_by_device")!.by_this_session).toBe(false);
  });
});
