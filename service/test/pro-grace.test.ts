import { describe, expect, it } from "vitest";
import { account, call, change, db, grantPro, newProject, pairDevice, pull, push, signIn, unique } from "./helpers";

const DAY = 86_400_000;
const GRACE = 14 * DAY;
const probe = async (token: string, project: string) => ({
  pull: await pull(token, project),
  push: await push(token, project, [await change({ key: `k-${unique()}`, body: "x" })]),
});
const meOf = async (token: string) => (await call("/v1/me", { bearer: token })).body.pro;

describe("no free Pro", () => {
  it("a fresh account has no Pro and gets 402 pro_required on both space routes", async () => {
    const session = await signIn();
    const device = await pairDevice(session);
    const project = await newProject(device.token); // creating a project never needs Pro
    const res = await probe(device.token, project);
    expect([res.pull.status, res.push.status]).toEqual([402, 402]);
    expect([res.pull.body.error.code, res.push.body.error.code]).toEqual(["pro_required", "pro_required"]);
    const none = { active: false, source: null, ends_at: null, grace_until: null };
    expect((await call("/v1/dash/me", { cookie: session.cookie })).body.pro).toEqual(none);
    expect(await meOf(device.token)).toEqual(none);
    expect((await call("/v1/dash/me", { cookie: session.cookie })).body.entitlements).toEqual([]);
  });

  it("an explicit grant opens the space routes", async () => {
    const session = await signIn();
    const device = await pairDevice(session);
    const project = await newProject(device.token);
    await grantPro("account", session.accountId);
    const res = await probe(device.token, project);
    expect([res.pull.status, res.push.status]).toEqual([200, 200]);
  });

});

describe("grace after ends_at", () => {
  it("inside grace: pull and export work, push is 402 pro_lapsed with grace_until", async () => {
    const { session, device } = await account("laptop", { pro: false });
    const project = await newProject(device.token);
    const endsAt = Date.now() - DAY;
    await grantPro("account", session.accountId, { endsAt: Date.now() + 60_000 });
    await push(device.token, project, [await change({ key: "mine", body: "kept" })]);
    await db().prepare("UPDATE entitlements SET ends_at = ? WHERE owner_id = ?").bind(endsAt, session.accountId).run();

    const got = await pull(device.token, project);
    expect(got.status).toBe(200);
    expect(got.body.changes.map((c: any) => c.key)).toEqual(["mine"]);
    const blocked = await push(device.token, project, [await change({ key: "late", body: "x" })]);
    expect(blocked.status).toBe(402);
    expect(blocked.body.error).toMatchObject({ code: "pro_lapsed", grace_until: endsAt + GRACE });
    const exp = await call("/v1/dash/export", { cookie: session.cookie });
    expect(exp.status).toBe(200);
    expect(exp.body.projects[0].records[0].body).toBe("kept");

    const state = { active: false, source: "account", ends_at: endsAt, grace_until: endsAt + GRACE };
    expect(await meOf(device.token)).toEqual(state);
    expect((await call("/v1/dash/me", { cookie: session.cookie })).body.pro).toEqual(state);
  });

  it("after grace every space route is 402 pro_required, but export still works", async () => {
    const { session, device } = await account("laptop", { pro: false });
    const project = await newProject(device.token);
    const endsAt = Date.now() - GRACE - 1000;
    await grantPro("account", session.accountId, { endsAt });
    const res = await probe(device.token, project);
    expect([res.pull.status, res.push.status]).toEqual([402, 402]);
    expect([res.pull.body.error.code, res.push.body.error.code]).toEqual(["pro_required", "pro_required"]);
    expect(res.push.body.error.grace_until).toBeUndefined();
    expect((await call("/v1/dash/export", { cookie: session.cookie })).status).toBe(200);
    expect(await meOf(device.token)).toEqual({ active: false, source: "account", ends_at: endsAt, grace_until: null });
  });

  it("renewing during grace (a new open-ended grant) restores push", async () => {
    const { session, device } = await account("laptop", { pro: false });
    const project = await newProject(device.token);
    await grantPro("account", session.accountId, { endsAt: Date.now() - DAY });
    expect((await probe(device.token, project)).push.status).toBe(402);
    await grantPro("account", session.accountId);
    expect((await probe(device.token, project)).push.status).toBe(200);
    expect(await meOf(device.token)).toMatchObject({ active: true, ends_at: null, grace_until: null });
  });

  it("a grant that has not started gives nothing, not even grace", async () => {
    const { session, device } = await account("laptop", { pro: false });
    const project = await newProject(device.token);
    await grantPro("account", session.accountId, { startsAt: Date.now() + 60_000, endsAt: Date.now() + DAY });
    expect((await pull(device.token, project)).status).toBe(402);
    expect((await pull(device.token, project)).body.error.code).toBe("pro_required");
  });
});
