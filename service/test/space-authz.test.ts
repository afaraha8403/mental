import { describe, expect, it } from "vitest";
import { account, call, change, db, newProject, pairDevice, pull, push } from "./helpers";

const probe = async (token: string | undefined, projectId: string) => {
  const c = await change({ key: "k", body: "x" });
  const p = await call(`/v1/spaces/${projectId}/push`, { json: { changes: [c] }, bearer: token });
  const g = await call(`/v1/spaces/${projectId}/changes`, { bearer: token });
  return [p, g] as const;
};

describe("space authorization", () => {
  it("lets the owner's device push and pull", async () => {
    const { device } = await account();
    const prj = await newProject(device.token);
    const [p, g] = await probe(device.token, prj);
    expect([p.status, g.status]).toEqual([200, 200]);
  });

  it("returns 401 without a token or with a bad one", async () => {
    const { device } = await account();
    const prj = await newProject(device.token);
    for (const token of [undefined, "junk", "mtl_dev_" + "k".repeat(32)]) {
      const [p, g] = await probe(token, prj);
      expect([p.status, g.status]).toEqual([401, 401]);
      expect(p.body.error.code).toBe("unauthorized");
    }
  });

  it("returns 401 for a revoked device on its very next request", async () => {
    const { session, device } = await account();
    const prj = await newProject(device.token);
    expect((await pull(device.token, prj)).status).toBe(200);
    await call(`/v1/dash/devices/${device.deviceId}/revoke`, { method: "POST", cookie: session.cookie });
    const [p, g] = await probe(device.token, prj);
    expect([p.status, g.status]).toEqual([401, 401]);
    // A second device of the same account keeps access.
    const other = await pairDevice(session, "second");
    expect((await pull(other.token, prj)).status).toBe(200);
  });

  it("returns 403 for another account's project, without revealing it exists", async () => {
    const a = await account();
    const b = await account();
    const prj = await newProject(a.device.token);
    const [p, g] = await probe(b.device.token, prj);
    expect([p.status, g.status]).toEqual([403, 403]);
    expect(p.body.error.code).toBe("forbidden");
    const missing = await probe(b.device.token, "prj_doesnotexist0000000");
    expect(missing[0].status).toBe(403);
    expect(missing[0].body).toEqual(p.body);
    // Nothing leaked into the space by the refused push.
    expect((await pull(a.device.token, prj)).body.changes).toEqual([]);
  });

  it("returns 403 for a nonexistent project", async () => {
    const { device } = await account();
    const [p, g] = await probe(device.token, "prj_nope");
    expect([p.status, g.status]).toEqual([403, 403]);
  });

  it("returns 402 when the owner has no Pro entitlement", async () => {
    const { session, device } = await account();
    const prj = await newProject(device.token);
    await db().prepare("DELETE FROM entitlements WHERE owner_id = ?").bind(session.accountId).run();
    const [p, g] = await probe(device.token, prj);
    expect([p.status, g.status]).toEqual([402, 402]);
    expect(p.body.error.code).toBe("pro_required");
  });

  it("returns 402 for an entitlement that ended past grace and for one that has not started", async () => {
    const { session, device } = await account();
    const prj = await newProject(device.token);
    await db().prepare("UPDATE entitlements SET ends_at = ? WHERE owner_id = ?").bind(Date.now() - 15 * 86_400_000, session.accountId).run();
    expect((await pull(device.token, prj)).status).toBe(402);
    await db().prepare("UPDATE entitlements SET ends_at = NULL, starts_at = ? WHERE owner_id = ?").bind(Date.now() + 60_000, session.accountId).run();
    expect((await pull(device.token, prj)).status).toBe(402);
    await db().prepare("UPDATE entitlements SET starts_at = ?, ends_at = ? WHERE owner_id = ?").bind(Date.now() - 1000, Date.now() + 60_000, session.accountId).run();
    expect((await pull(device.token, prj)).status).toBe(200);
  });

  it("checks authorization before reading a malformed body", async () => {
    const a = await account();
    const b = await account();
    const prj = await newProject(a.device.token);
    const res = await call(`/v1/spaces/${prj}/push`, { rawBody: "not json", bearer: b.device.token });
    expect(res.status).toBe(403);
  });

  it("serves a team-owned project only to active members", async () => {
    const owner = await account();
    const member = await account();
    const outsider = await account();
    await db().prepare("INSERT INTO teams (id, name, slug, created_by, created_at) VALUES ('team_t1','T','t-slug-" + owner.session.accountId + "',?,1)").bind(owner.session.accountId).run();
    await db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at) VALUES ('prj_teamproj0000000001','team','team_t1','tp','repo',1)").run();
    await db().prepare("INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES ('team_t1',?,'member','active',1)").bind(member.session.accountId).run();
    await db().prepare("INSERT INTO project_members (project_id, account_id, role, status) VALUES ('prj_teamproj0000000001',?,'member','active')").bind(member.session.accountId).run();
    await db().prepare("INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at) VALUES ('team','team_t1','pro','grant',1)").run();
    expect((await pull(member.device.token, "prj_teamproj0000000001")).status).toBe(200);
    expect((await pull(outsider.device.token, "prj_teamproj0000000001")).status).toBe(403);
    await db().prepare("UPDATE project_members SET status = 'removed' WHERE account_id = ?").bind(member.session.accountId).run();
    expect((await pull(member.device.token, "prj_teamproj0000000001")).status).toBe(403);
    await db().prepare("DELETE FROM entitlements WHERE owner_id = 'team_t1'").run();
    await db().prepare("UPDATE project_members SET status = 'active' WHERE account_id = ?").bind(member.session.accountId).run();
    expect((await pull(member.device.token, "prj_teamproj0000000001")).status).toBe(402);
  });

  it("is not reachable without going through the Worker's checks (push needs Bearer, not a session)", async () => {
    const { session, device } = await account();
    const prj = await newProject(device.token);
    const res = await call(`/v1/spaces/${prj}/changes`, { cookie: session.cookie });
    expect(res.status).toBe(401);
    void push;
  });
});
