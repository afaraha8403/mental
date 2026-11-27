import { describe, expect, it } from "vitest";
import {
  account,
  addToTeam,
  admit,
  call,
  change,
  createTeam,
  createTeamProject,
  db,
  grantPro,
  newProject,
  pull,
  push,
  signIn,
  pairDevice,
  unique,
} from "./helpers";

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

  it("a team starts with no entitlement, and creating a team needs account Pro", async () => {
    const session = await signIn();
    const denied = await call("/v1/dash/teams", { json: { name: "Nope" }, cookie: session.cookie });
    expect(denied.status).toBe(402);
    expect(denied.body.error.code).toBe("pro_required");
    expect((await call("/v1/dash/teams", { cookie: session.cookie })).body.teams).toEqual([]);
    await grantPro("account", session.accountId);
    const made = await call("/v1/dash/teams", { json: { name: "Yes" }, cookie: session.cookie });
    expect(made.status).toBe(200);
    const n = await db().prepare("SELECT COUNT(*) AS n FROM entitlements WHERE owner_type = 'team' AND owner_id = ?").bind(made.body.team.id).first<any>();
    expect(n.n).toBe(0);
  });

  it("an account whose Pro ended long ago cannot create a team either", async () => {
    const session = await signIn();
    await grantPro("account", session.accountId, { endsAt: Date.now() - 1000 }); // in grace: still not active
    expect((await call("/v1/dash/teams", { json: { name: "Late" }, cookie: session.cookie })).status).toBe(402);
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

/** An owner (account Pro) with a team project, plus an admin and a member without Pro. */
async function teamOf() {
  const owner = await account();
  const admin = await account("admin-box", { pro: false });
  const member = await account("member-box", { pro: false });
  const teamId = await createTeam(owner.session);
  const project = await createTeamProject(owner.session, teamId);
  await addToTeam(teamId, admin.session.accountId, "admin");
  await admit(teamId, project, admin.session.accountId);
  await admit(teamId, project, member.session.accountId);
  return { owner, admin, member, teamId, project };
}
const clearAll = (...ids: string[]) =>
  db().prepare(`DELETE FROM entitlements WHERE owner_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).run();

describe("team Pro", () => {
  it("is held through an active owner's account Pro, for every member", async () => {
    const { owner, admin, member, teamId, project } = await teamOf();
    for (const who of [owner, admin, member]) expect((await pull(who.device.token, project)).status).toBe(200);
    expect((await push(member.device.token, project, [await change({ key: "m", body: "x" })])).status).toBe(200);
    const page = (await call(`/v1/dash/teams/${teamId}`, { cookie: owner.session.cookie })).body.team;
    expect(page.pro).toEqual({ active: true, source: "owner", ends_at: null, grace_until: null });
  });

  it("is held through the team's own grant when no owner has Pro", async () => {
    const { owner, member, teamId, project } = await teamOf();
    await clearAll(owner.session.accountId);
    expect((await pull(member.device.token, project)).status).toBe(402);
    await grantPro("team", teamId);
    expect((await pull(member.device.token, project)).status).toBe(200);
    expect((await call(`/v1/dash/teams/${teamId}`, { cookie: member.session.cookie })).body.team.pro).toEqual({
      active: true,
      source: "team",
      ends_at: null,
      grace_until: null,
    });
  });

  it("is never lent by an admin's or a member's own Pro", async () => {
    const { owner, admin, member, teamId, project } = await teamOf();
    await clearAll(owner.session.accountId);
    await grantPro("account", admin.session.accountId);
    await grantPro("account", member.session.accountId);
    for (const who of [owner, admin, member]) {
      const res = await probe(who.device.token, project);
      expect([res.pull.status, res.push.status]).toEqual([402, 402]);
    }
    expect((await call(`/v1/dash/teams/${teamId}`, { cookie: owner.session.cookie })).body.team.pro).toEqual({
      active: false,
      source: null,
      ends_at: null,
      grace_until: null,
    });
  });

  it("enters grace when the owner is demoted by a co-owner", async () => {
    const { owner, member, teamId, project } = await teamOf();
    const co = await account("co", { pro: false });
    await addToTeam(teamId, co.session.accountId, "owner");
    expect((await pull(member.device.token, project)).status).toBe(200);
    const demote = await call(`/v1/dash/teams/${teamId}/members/${owner.session.accountId}/role`, {
      json: { role: "admin" },
      cookie: co.session.cookie,
    });
    expect(demote.status).toBe(200);
    // The team lived on the demoted owner's Pro: it gets the normal 14-day grace (read-only), not an instant stop.
    expect((await pull(member.device.token, project)).status).toBe(200);
    expect((await push(member.device.token, project, [await change({ key: "x", body: "x" })])).body.error.code).toBe("pro_lapsed");
    await addToTeam(teamId, owner.session.accountId, "owner");
    expect((await push(member.device.token, project, [await change({ key: "y", body: "y" })])).status).toBe(200);
  });

  it("enters grace when the owner is removed from the team", async () => {
    const { owner, member, teamId, project } = await teamOf();
    const co = await account("co", { pro: false });
    await addToTeam(teamId, co.session.accountId, "owner");
    expect((await pull(member.device.token, project)).status).toBe(200);
    const removed = await call(`/v1/dash/teams/${teamId}/members/${owner.session.accountId}/remove`, { json: {}, cookie: co.session.cookie });
    expect(removed.status).toBe(200);
    expect((await pull(member.device.token, project)).status).toBe(200);
    expect((await push(member.device.token, project, [await change({ key: "x", body: "x" })])).body.error.code).toBe("pro_lapsed");
  });

  it("follows grace: a lapsed owner grant leaves the team read-only for its members", async () => {
    const { owner, member, teamId, project } = await teamOf();
    const endsAt = Date.now() - 2 * DAY;
    await db().prepare("UPDATE entitlements SET ends_at = ? WHERE owner_id = ?").bind(endsAt, owner.session.accountId).run();
    expect((await pull(member.device.token, project)).status).toBe(200);
    const blocked = await push(member.device.token, project, [await change({ key: "x", body: "x" })]);
    expect(blocked.status).toBe(402);
    expect(blocked.body.error).toMatchObject({ code: "pro_lapsed", grace_until: endsAt + GRACE });
    expect((await call(`/v1/dash/teams/${teamId}`, { cookie: owner.session.cookie })).body.team.pro).toEqual({
      active: false,
      source: "owner",
      ends_at: endsAt,
      grace_until: endsAt + GRACE,
    });
  });
});

describe("invites need team Pro", () => {
  const invite = (cookie: string, teamId: string, email = `i-${unique()}@example.com`) =>
    call(`/v1/dash/teams/${teamId}/invites`, { json: { email, role: "member" }, cookie });

  it("create is 402 pro_required without team Pro, even when the sending admin holds Pro", async () => {
    const { owner, admin, teamId } = await teamOf();
    await clearAll(owner.session.accountId);
    await grantPro("account", admin.session.accountId);
    for (const who of [owner, admin]) {
      const res = await invite(who.session.cookie, teamId);
      expect(res.status).toBe(402);
      expect(res.body.error.code).toBe("pro_required");
    }
    const n = await db().prepare("SELECT COUNT(*) AS n FROM invites WHERE team_id = ?").bind(teamId).first<any>();
    expect(n.n).toBe(0);
    await grantPro("team", teamId);
    expect((await invite(admin.session.cookie, teamId)).status).toBe(200);
  });

  it("resend is 402 pro_required once the team lost Pro, and does not rotate the code", async () => {
    const { owner, teamId } = await teamOf();
    const made = await invite(owner.session.cookie, teamId);
    expect(made.status).toBe(200);
    const before = await db().prepare("SELECT code_hash FROM invites WHERE id = ?").bind(made.body.invite.id).first<any>();
    await db().prepare("UPDATE invites SET last_sent_at = 1 WHERE id = ?").bind(made.body.invite.id).run();
    await clearAll(owner.session.accountId);
    const res = await call(`/v1/dash/invites/${made.body.invite.id}/resend`, { json: {}, cookie: owner.session.cookie });
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe("pro_required");
    const after = await db().prepare("SELECT code_hash FROM invites WHERE id = ?").bind(made.body.invite.id).first<any>();
    expect(after.code_hash).toBe(before.code_hash);
  });

  it("a plain member still gets 403, not 402", async () => {
    const { owner, member, teamId } = await teamOf();
    await clearAll(owner.session.accountId);
    expect((await invite(member.session.cookie, teamId)).status).toBe(403);
  });
});
