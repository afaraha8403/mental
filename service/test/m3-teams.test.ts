import { describe, expect, it } from "vitest";
import { account, admit, addToTeam, call, createTeam, createTeamProject, db, signIn, unique } from "./helpers";

const count = async (sql: string, ...args: unknown[]) =>
  (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;

async function team(owner: Awaited<ReturnType<typeof account>>) {
  const teamId = await createTeam(owner.session);
  return teamId;
}
const auditOf = async (cookie: string, teamId: string) =>
  (await call(`/v1/dash/audit?team=${teamId}`, { cookie })).body.entries as { action: string; target: string; detail: string | null; actor_handle: string | null }[];

describe("account display name", () => {
  it("sets the name and returns it on /me; rejects bad characters and lengths", async () => {
    const { session } = await account();
    const res = await call("/v1/dash/account/name", { json: { display_name: "  Ada L.  " }, cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, display_name: "Ada L." });
    expect((await call("/v1/dash/me", { cookie: session.cookie })).body.account.display_name).toBe("Ada L.");
    for (const bad of ["", "   ", "x".repeat(41), "a<b", "émile", "a/b", 5, null]) {
      const r = await call("/v1/dash/account/name", { json: { display_name: bad }, cookie: session.cookie });
      expect(r.status, String(bad)).toBe(400);
    }
    expect((await call("/v1/dash/account/name", { json: { display_name: "x" } })).status).toBe(401);
    expect((await call("/v1/dash/account/name", { json: { display_name: "x" }, cookie: session.cookie, origin: false })).status).toBe(403);
  });
});

describe("create, list and read teams", () => {
  it("creates a team with the caller as owner, a slug, an audit row and no team entitlement of its own", async () => {
    const owner = await account();
    const res = await call("/v1/dash/teams", { json: { name: "  Acme Robotics  " }, cookie: owner.session.cookie });
    expect(res.status).toBe(200);
    expect(res.body.team).toEqual({ id: expect.stringMatching(/^team_[A-Za-z0-9]{20}$/), name: "Acme Robotics", slug: expect.stringMatching(/^acme-robotics/), role: "owner" });
    const id = res.body.team.id;
    expect(await count("SELECT COUNT(*) AS n FROM entitlements WHERE owner_type = 'team' AND owner_id = ?", id)).toBe(0);
    expect((await auditOf(owner.session.cookie, id)).map((e) => e.action)).toEqual(["team.create"]);
    const list = await call("/v1/dash/teams", { cookie: owner.session.cookie });
    expect(list.body).toEqual({ ok: true, teams: [{ id, name: "Acme Robotics", slug: res.body.team.slug, role: "owner" }] });
  });

  it("gives two teams with the same name different slugs", async () => {
    const a = await account();
    const b = await account();
    const name = `Same ${unique()}`;
    const one = await call("/v1/dash/teams", { json: { name }, cookie: a.session.cookie });
    const two = await call("/v1/dash/teams", { json: { name }, cookie: b.session.cookie });
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    expect(one.body.team.slug).not.toBe(two.body.team.slug);
  });

  it("validates the name and needs a session and Origin", async () => {
    const { session } = await account();
    for (const name of ["", "  ", "x".repeat(101), "bad\nname", 3, undefined]) {
      expect((await call("/v1/dash/teams", { json: { name }, cookie: session.cookie })).status, String(name)).toBe(400);
    }
    expect((await call("/v1/dash/teams", { json: { name: "x" } })).status).toBe(401);
    expect((await call("/v1/dash/teams", { json: { name: "x" }, cookie: session.cookie, origin: "https://evil.example" })).status).toBe(403);
  });

  it("caps the teams one account owns", async () => {
    const { session } = await account();
    for (let i = 0; i < 10; i++) await createTeam(session);
    const res = await call("/v1/dash/teams", { json: { name: "eleventh" }, cookie: session.cookie });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("team_limit");
  });

  it("shows the team page to members with the right fields for each role", async () => {
    const owner = await account();
    const member = await account();
    const teamId = await team(owner);
    const projectId = await createTeamProject(owner.session, teamId, "api", "github.com/acme/api");
    await addToTeam(teamId, member.session.accountId);
    await call("/v1/dash/account/name", { json: { display_name: "Olive" }, cookie: owner.session.cookie });

    const asOwner = (await call(`/v1/dash/teams/${teamId}`, { cookie: owner.session.cookie })).body;
    expect(asOwner.team).toMatchObject({ id: teamId, role: "owner", pro: { active: true, source: "owner", ends_at: null, grace_until: null } });
    expect(asOwner.members).toEqual([
      { account_id: owner.session.accountId, handle: "Olive", email: owner.session.email, role: "owner", status: "active" },
      { account_id: member.session.accountId, handle: member.session.email.split("@")[0], email: member.session.email, role: "member", status: "active" },
    ]);
    expect(asOwner.projects[0]).toMatchObject({ id: projectId, name: "api", join_policy: "admin", origins: ["github.com/acme/api"], my_role: "maintainer", my_status: "active", can_manage: true });
    expect(asOwner.projects[0].members).toEqual([{ account_id: owner.session.accountId, handle: "Olive", role: "maintainer", status: "active" }]);
    expect(asOwner.invites).toEqual([]);

    const asMember = (await call(`/v1/dash/teams/${teamId}`, { cookie: member.session.cookie })).body;
    expect(asMember.team.role).toBe("member");
    expect(asMember.members.every((m: any) => !("email" in m))).toBe(true);
    expect(asMember).not.toHaveProperty("invites");
    expect(asMember.projects[0]).toMatchObject({ my_role: null, my_status: null, can_manage: false, members: [] });
    expect(JSON.stringify(asMember)).not.toContain(owner.session.email);
  });
});

describe("handles", () => {
  it("uses the display name, else the email local part, and suffixes a clash by join order", async () => {
    const owner = await account();
    const a = await signIn(`dup-${unique()}@one.example`);
    const b = await signIn(`dup-${unique()}@two.example`);
    const c = await signIn(`c-${unique()}@example.com`);
    const teamId = await team(owner);
    // Same display name for three accounts; joined in a known order.
    for (const [s, name] of [[a, "Sam"], [b, "sam"], [c, "Sam"]] as const) {
      await call("/v1/dash/account/name", { json: { display_name: name }, cookie: s.cookie });
    }
    await db().prepare("INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES (?, ?, 'member', 'active', 100), (?, ?, 'member', 'active', 200), (?, ?, 'member', 'active', 300)")
      .bind(teamId, a.accountId, teamId, b.accountId, teamId, c.accountId).run();
    const page = (await call(`/v1/dash/teams/${teamId}`, { cookie: owner.session.cookie })).body;
    const handle = (id: string) => page.members.find((m: any) => m.account_id === id).handle;
    expect(handle(a.accountId)).toBe("Sam");
    expect(handle(b.accountId)).toBe("sam-2");
    expect(handle(c.accountId)).toBe("Sam-3");
    expect(handle(owner.session.accountId)).toBe(owner.session.email.split("@")[0]);
  });

  it("keeps a handle stable after the earlier holder is removed", async () => {
    const owner = await account();
    const a = await account();
    const b = await account();
    const teamId = await team(owner);
    for (const s of [a.session, b.session]) await call("/v1/dash/account/name", { json: { display_name: "Pat" }, cookie: s.cookie });
    await db().prepare("INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES (?, ?, 'member', 'active', 100), (?, ?, 'member', 'active', 200)").bind(teamId, a.session.accountId, teamId, b.session.accountId).run();
    await call(`/v1/dash/teams/${teamId}/members/${a.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    const page = (await call(`/v1/dash/teams/${teamId}`, { cookie: owner.session.cookie })).body;
    expect(page.members.find((m: any) => m.account_id === b.session.accountId).handle).toBe("Pat-2");
  });

  it("returns the same handles in the project member view for devices", async () => {
    const owner = await account();
    const mate = await account();
    await call("/v1/dash/account/name", { json: { display_name: "Zed" }, cookie: mate.session.cookie });
    const teamId = await team(owner);
    const projectId = await createTeamProject(owner.session, teamId);
    await admit(teamId, projectId, mate.session.accountId);
    const view = await call(`/v1/projects/${projectId}`, { bearer: mate.device.token });
    expect(view.status).toBe(200);
    expect(view.body.members).toEqual([
      { account_id: owner.session.accountId, handle: owner.session.email.split("@")[0], role: "maintainer" },
      { account_id: mate.session.accountId, handle: "Zed", role: "member" },
    ].sort((x, y) => (x.account_id < y.account_id ? -1 : 1)));
    expect(view.body.project).toMatchObject({ id: projectId, kind: "repo", owner_type: "team", join_policy: "admin", origins: [] });
  });
});

describe("member roles and sole-owner protection", () => {
  it("lets an owner grant owner, and only an owner", async () => {
    const owner = await account();
    const admin = await account();
    const member = await account();
    const teamId = await team(owner);
    await addToTeam(teamId, admin.session.accountId, "admin");
    await addToTeam(teamId, member.session.accountId);
    const role = (cookie: string, acc: string, r: string) =>
      call(`/v1/dash/teams/${teamId}/members/${acc}/role`, { json: { role: r }, cookie });

    expect((await role(admin.session.cookie, member.session.accountId, "owner")).status).toBe(403);
    expect((await role(admin.session.cookie, admin.session.accountId, "owner")).status).toBe(403);
    expect((await role(admin.session.cookie, owner.session.accountId, "member")).status).toBe(403);
    expect((await role(admin.session.cookie, member.session.accountId, "admin")).status).toBe(200);
    expect((await role(owner.session.cookie, member.session.accountId, "owner")).status).toBe(200);
    // Two owners now: the first can step down.
    expect((await role(owner.session.cookie, owner.session.accountId, "admin")).status).toBe(200);
    const actions = await auditOf(member.session.cookie, teamId);
    expect(actions.filter((e) => e.action === "team.member.role").map((e) => e.detail)).toEqual(["owner -> admin", "admin -> owner", "member -> admin"]);
  });

  it("never lets the team lose its last owner (demote, remove, leave)", async () => {
    const owner = await account();
    const other = await account();
    const teamId = await team(owner);
    await addToTeam(teamId, other.session.accountId);
    const post = (path: string, json: unknown = {}) => call(`/v1/dash/teams/${teamId}/${path}`, { json, cookie: owner.session.cookie });
    for (const res of [
      await post(`members/${owner.session.accountId}/role`, { role: "member" }),
      await post(`members/${owner.session.accountId}/remove`),
      await post("leave"),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("sole_owner");
    }
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND role = 'owner' AND status = 'active'", teamId)).toBe(1);
  });

  it("keeps one owner when two owners demote each other at the same time", async () => {
    const a = await account();
    const b = await account();
    const teamId = await team(a);
    await addToTeam(teamId, b.session.accountId, "owner");
    const demote = (s: typeof a, target: string) =>
      call(`/v1/dash/teams/${teamId}/members/${target}/role`, { json: { role: "member" }, cookie: s.session.cookie });
    const [r1, r2] = await Promise.all([demote(a, b.session.accountId), demote(b, a.session.accountId)]);
    // Whichever lands second is refused: 403 once its caller was demoted, 409 if the owner check caught it.
    expect([r1.status, r2.status].filter((x) => x === 200)).toHaveLength(1);
    expect([r1.status, r2.status].some((x) => x === 403 || x === 409)).toBe(true);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND role = 'owner' AND status = 'active'", teamId)).toBe(1);
  });

  it("validates the role value and the target", async () => {
    const owner = await account();
    const teamId = await team(owner);
    const post = (acc: string, json: unknown) => call(`/v1/dash/teams/${teamId}/members/${acc}/role`, { json, cookie: owner.session.cookie });
    expect((await post(owner.session.accountId, { role: "king" })).status).toBe(400);
    expect((await post(owner.session.accountId, {})).status).toBe(400);
    expect((await post("acc_nobody", { role: "admin" })).status).toBe(404);
  });
});

describe("removal and leaving", () => {
  it("removes a member from the team and every project of it, writes the audit row, and leaves other teams alone", async () => {
    const owner = await account();
    const bob = await account();
    const teamId = await team(owner);
    const other = await team(owner);
    const p1 = await createTeamProject(owner.session, teamId);
    const p2 = await createTeamProject(owner.session, teamId);
    const q = await createTeamProject(owner.session, other);
    await admit(teamId, p1, bob.session.accountId);
    await admit(teamId, p2, bob.session.accountId);
    await admit(other, q, bob.session.accountId);

    const res = await call(`/v1/dash/teams/${teamId}/members/${bob.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    expect(res.status).toBe(200);
    const rows = (await db().prepare("SELECT project_id, status FROM project_members WHERE account_id = ?").bind(bob.session.accountId).all<any>()).results;
    expect(Object.fromEntries(rows.map((r) => [r.project_id, r.status]))).toEqual({ [p1]: "removed", [p2]: "removed", [q]: "active" });
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND account_id = ? AND status = 'removed'", teamId, bob.session.accountId)).toBe(1);
    const entries = await auditOf(owner.session.cookie, teamId);
    expect(entries.find((e) => e.action === "team.member.remove")).toMatchObject({ target: `account:${bob.session.accountId}`, actor_handle: owner.session.email.split("@")[0] });
    // Idempotent: the repeat writes no second audit row.
    expect((await call(`/v1/dash/teams/${teamId}/members/${bob.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie })).status).toBe(200);
    expect((await auditOf(owner.session.cookie, teamId)).filter((e) => e.action === "team.member.remove")).toHaveLength(1);
    // The removed member can no longer open the team page.
    expect((await call(`/v1/dash/teams/${teamId}`, { cookie: bob.session.cookie })).status).toBe(403);
    expect((await call("/v1/dash/teams", { cookie: bob.session.cookie })).body.teams.map((t: any) => t.id)).toEqual([other]);
  });

  it("leaving removes the member the same way and writes team.member.leave", async () => {
    const owner = await account();
    const amy = await account();
    const teamId = await team(owner);
    const project = await createTeamProject(owner.session, teamId);
    await admit(teamId, project, amy.session.accountId);
    expect((await call(`/v1/dash/teams/${teamId}/leave`, { json: {}, cookie: amy.session.cookie })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND account_id = ? AND status = 'removed'", project, amy.session.accountId)).toBe(1);
    expect((await auditOf(owner.session.cookie, teamId)).some((e) => e.action === "team.member.leave")).toBe(true);
    expect((await call(`/v1/dash/teams/${teamId}/leave`, { json: {}, cookie: amy.session.cookie })).status).toBe(403);
  });

  it("an admin cannot remove an owner, and an owner can", async () => {
    const owner = await account();
    const second = await account();
    const admin = await account();
    const teamId = await team(owner);
    await addToTeam(teamId, second.session.accountId, "owner");
    await addToTeam(teamId, admin.session.accountId, "admin");
    const remove = (cookie: string, acc: string) => call(`/v1/dash/teams/${teamId}/members/${acc}/remove`, { json: {}, cookie });
    expect((await remove(admin.session.cookie, owner.session.accountId)).status).toBe(403);
    expect((await remove(owner.session.cookie, second.session.accountId)).status).toBe(200);
    expect((await remove(owner.session.cookie, "acc_nobody")).status).toBe(404);
  });

  it("cancels the pending invites of a removed member and the ones they sent", async () => {
    const owner = await account();
    const admin = await account();
    const teamId = await team(owner);
    await addToTeam(teamId, admin.session.accountId, "admin");
    const invitee = `bob-${unique()}@example.com`;
    const sent = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `by-admin-${unique()}@example.com`, role: "member" }, cookie: admin.session.cookie });
    expect(sent.status).toBe(200);
    // An invite addressed to the admin themselves (an old one) dies with their removal too.
    await db().prepare("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, 1, 0)").bind(invitee, admin.session.accountId).run();
    const toAdmin = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: invitee, role: "member" }, cookie: owner.session.cookie });
    await call(`/v1/dash/teams/${teamId}/members/${admin.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    const list = (await call(`/v1/dash/teams/${teamId}/invites`, { cookie: owner.session.cookie })).body.invites;
    expect(list.map((i: any) => i.status)).toEqual(["revoked", "revoked"]);
    const code = toAdmin.body.invite.link.split("/").pop();
    expect((await call(`/v1/dash/invites/${code}/accept`, { json: {}, cookie: admin.session.cookie })).status).toBe(410);
  });
});

describe("team projects and admission", () => {
  it("creates a team project with the creator as maintainer, an origin and an audit row", async () => {
    const owner = await account();
    const teamId = await team(owner);
    const res = await call(`/v1/dash/teams/${teamId}/projects`, { json: { name: " web ", origin: "github.com/acme/web" }, cookie: owner.session.cookie });
    expect(res.status).toBe(200);
    expect(res.body.project).toEqual({ id: expect.stringMatching(/^prj_/), name: "web", kind: "repo", owner_type: "team", origins: ["github.com/acme/web"], join_policy: "admin" });
    const id = res.body.project.id;
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND account_id = ? AND role = 'maintainer' AND status = 'active'", id, owner.session.accountId)).toBe(1);
    expect((await auditOf(owner.session.cookie, teamId)).some((e) => e.action === "team.project.create" && e.detail === "web")).toBe(true);
    // The device sees it in its listing, filtered by origin.
    const list = await call("/v1/projects?origin=github.com/acme/web", { bearer: owner.device.token });
    expect(list.body.projects).toEqual([{ id, name: "web", kind: "repo", owner_type: "team" }]);
  });

  it("validates name and origin, and refuses a team without an active Pro entitlement with 402", async () => {
    const owner = await account();
    const teamId = await team(owner);
    const post = (json: unknown) => call(`/v1/dash/teams/${teamId}/projects`, { json, cookie: owner.session.cookie });
    expect((await post({ name: "" })).status).toBe(400);
    expect((await post({ name: "a", origin: "https://github.com/x" })).status).toBe(400);
    expect((await post({ name: "a", origin: "user:tok@github.com/x" })).status).toBe(400);
    await db().prepare("DELETE FROM entitlements WHERE owner_id IN (?, ?)").bind(teamId, owner.session.accountId).run();
    const res = await post({ name: "ok" });
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe("pro_required");
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?", teamId)).toBe(0);
  });

  it("caps the projects of one team", async () => {
    const owner = await account();
    const teamId = await team(owner);
    const rows = Array.from({ length: 50 }, (_, i) => db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at) VALUES (?, 'team', ?, 'p', 'repo', ?)").bind(`prj_cap${unique()}${i}`, teamId, i));
    await db().batch(rows);
    const res = await call(`/v1/dash/teams/${teamId}/projects`, { json: { name: "fifty-one" }, cookie: owner.session.cookie });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("project_limit");
    // The refused create leaves neither a member row nor an audit row.
    expect((await auditOf(owner.session.cookie, teamId)).some((e) => e.action === "team.project.create")).toBe(false);
  });

  it("admits only active team members, re-admits a removed one, and removes", async () => {
    const owner = await account();
    const mate = await account();
    const stranger = await account();
    const teamId = await team(owner);
    const project = await createTeamProject(owner.session, teamId);
    await addToTeam(teamId, mate.session.accountId);
    const add = (acc: string, role = "member") => call(`/v1/dash/projects/${project}/members`, { json: { account_id: acc, role }, cookie: owner.session.cookie });
    expect((await add(stranger.session.accountId)).status).toBe(409);
    expect((await add(mate.session.accountId, "boss")).status).toBe(400);
    expect((await add(mate.session.accountId)).status).toBe(200);
    expect((await call(`/v1/spaces/${project}/changes`, { bearer: mate.device.token })).status).toBe(200);
    // Repeating is a no-op without a second audit row.
    expect((await add(mate.session.accountId)).status).toBe(200);
    expect((await auditOf(owner.session.cookie, teamId)).filter((e) => e.action === "project.member.add")).toHaveLength(1);
    expect((await call(`/v1/dash/projects/${project}/members/${mate.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie })).status).toBe(200);
    expect((await call(`/v1/spaces/${project}/changes`, { bearer: mate.device.token })).status).toBe(403);
    expect((await add(mate.session.accountId, "maintainer")).status).toBe(200);
    expect((await call(`/v1/spaces/${project}/changes`, { bearer: mate.device.token })).status).toBe(200);
    expect((await call(`/v1/dash/projects/${project}/members/${stranger.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie })).status).toBe(404);
  });

  it("lets a project maintainer who is a plain team member admit others", async () => {
    const owner = await account();
    const lead = await account();
    const dev = await account();
    const teamId = await team(owner);
    const project = await createTeamProject(owner.session, teamId);
    await admit(teamId, project, lead.session.accountId, "maintainer");
    await addToTeam(teamId, dev.session.accountId);
    const res = await call(`/v1/dash/projects/${project}/members`, { json: { account_id: dev.session.accountId, role: "member" }, cookie: lead.session.cookie });
    expect(res.status).toBe(200);
    expect((await auditOf(owner.session.cookie, teamId)).find((e) => e.action === "project.member.add" && e.detail?.includes(dev.session.accountId))).toBeTruthy();
  });

  it("runs the request policy: refused under admin policy, request, repeat, approve, decline via remove", async () => {
    const owner = await account();
    const a = await account();
    const b = await account();
    const teamId = await team(owner);
    const project = await createTeamProject(owner.session, teamId);
    await addToTeam(teamId, a.session.accountId);
    await addToTeam(teamId, b.session.accountId);
    const request = (s: typeof a) => call(`/v1/dash/projects/${project}/request`, { json: {}, cookie: s.session.cookie });
    expect((await request(a)).status).toBe(403);
    expect((await call(`/v1/dash/projects/${project}/join_policy`, { json: { join_policy: "open" }, cookie: owner.session.cookie })).status).toBe(400);
    expect((await call(`/v1/dash/projects/${project}/join_policy`, { json: { join_policy: "request" }, cookie: owner.session.cookie })).status).toBe(200);
    expect((await request(a)).status).toBe(200);
    expect((await request(a)).status).toBe(200);
    expect((await request(b)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND status = 'requested'", project)).toBe(2);
    // A requested member is not admitted.
    expect((await call(`/v1/spaces/${project}/changes`, { bearer: a.device.token })).status).toBe(403);
    const manage = (await call(`/v1/dash/teams/${teamId}`, { cookie: owner.session.cookie })).body.projects[0].members;
    expect(manage.filter((m: any) => m.status === "requested")).toHaveLength(2);

    const approve = (acc: string, cookie = owner.session.cookie) => call(`/v1/dash/projects/${project}/members/${acc}/approve`, { json: {}, cookie });
    expect((await approve(a.session.accountId, b.session.cookie)).status).toBe(403);
    expect((await approve(a.session.accountId)).status).toBe(200);
    expect((await approve(a.session.accountId)).status).toBe(409);
    expect((await call(`/v1/spaces/${project}/changes`, { bearer: a.device.token })).status).toBe(200);
    // Declining is a remove; the member may ask again.
    expect((await call(`/v1/dash/projects/${project}/members/${b.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie })).status).toBe(200);
    expect((await approve(b.session.accountId)).status).toBe(409);
    expect((await request(b)).status).toBe(200);
    expect((await approve(b.session.accountId)).status).toBe(200);
    expect((await request(a)).status).toBe(409);
    const actions = (await auditOf(owner.session.cookie, teamId)).map((e) => e.action);
    for (const want of ["project.join_policy", "project.member.request", "project.member.approve", "project.member.remove"]) expect(actions, want).toContain(want);
  });

  it("refuses team routes on a project that is account-owned, missing or deleted", async () => {
    const owner = await account();
    const own = (await call("/v1/dash/projects", { json: { name: "mine", kind: "repo" }, cookie: owner.session.cookie })).body.project.id;
    for (const id of [own, "prj_missing"]) {
      expect((await call(`/v1/dash/projects/${id}/join_policy`, { json: { join_policy: "request" }, cookie: owner.session.cookie })).status).toBe(403);
      expect((await call(`/v1/dash/projects/${id}/members`, { json: { account_id: owner.session.accountId }, cookie: owner.session.cookie })).status).toBe(403);
    }
    const teamId = await team(owner);
    const project = await createTeamProject(owner.session, teamId);
    await db().prepare("UPDATE projects SET deleted_at = 1 WHERE id = ?").bind(project).run();
    expect((await call(`/v1/dash/projects/${project}/join_policy`, { json: { join_policy: "request" }, cookie: owner.session.cookie })).status).toBe(403);
  });

  it("lets a team owner administer a team project, but a plain member (even one admitted) not", async () => {
    const owner = await account();
    const member = await account();
    const teamId = await team(owner);
    const project = await createTeamProject(owner.session, teamId, "managed");
    await admit(teamId, project, member.session.accountId);
    expect((await call(`/v1/dash/projects/${project}/rename`, { json: { name: "x" }, cookie: member.session.cookie })).status).toBe(403);
    expect((await call(`/v1/dash/projects/${project}/delete`, { json: { confirm: "managed" }, cookie: member.session.cookie })).status).toBe(403);
    expect((await call(`/v1/projects/${project}/origins`, { json: { origin: "github.com/a/b" }, bearer: member.device.token })).status).toBe(403);
    expect((await call(`/v1/dash/projects/${project}/rename`, { json: { name: "x" }, cookie: owner.session.cookie })).status).toBe(200);
    expect((await call(`/v1/projects/${project}/origins`, { json: { origin: "github.com/a/b" }, bearer: owner.device.token })).status).toBe(200);
    expect((await call(`/v1/dash/projects/${project}/delete`, { json: { confirm: "x" }, cookie: owner.session.cookie })).status).toBe(200);
  });
});

describe("GET /v1/dash/projects/:id/members", () => {
  it("lists every row with handles for those who manage the project, and refuses the rest", async () => {
    const owner = await account();
    const dev = await account();
    const asker = await account();
    const teamId = await team(owner);
    const project = await createTeamProject(owner.session, teamId, "api");
    await admit(teamId, project, dev.session.accountId);
    await addToTeam(teamId, asker.session.accountId);
    await call(`/v1/dash/projects/${project}/join_policy`, { json: { join_policy: "request" }, cookie: owner.session.cookie });
    await call(`/v1/dash/projects/${project}/request`, { json: {}, cookie: asker.session.cookie });
    const res = await call(`/v1/dash/projects/${project}/members`, { cookie: owner.session.cookie });
    expect(res.body.project).toEqual({ id: project, name: "api", join_policy: "request", team_id: teamId });
    const byId = Object.fromEntries(res.body.members.map((m: any) => [m.account_id, [m.role, m.status]]));
    expect(byId).toEqual({
      [owner.session.accountId]: ["maintainer", "active"],
      [dev.session.accountId]: ["member", "active"],
      [asker.session.accountId]: ["member", "requested"],
    });
    expect(res.body.members.every((m: any) => typeof m.handle === "string")).toBe(true);
    expect((await call(`/v1/dash/projects/${project}/members`, { cookie: dev.session.cookie })).status).toBe(403);
  });
});

describe("audit log", () => {
  it("is newest-first, limited to 200 and scoped to the team", async () => {
    const owner = await account();
    const teamId = await team(owner);
    const other = await team(owner);
    const rows = Array.from({ length: 210 }, (_, i) => db().prepare("INSERT INTO audit_log (id, actor_account_id, action, target, at, team_id) VALUES (?, ?, 'x', 't', ?, ?)").bind(`aud_f${unique()}${i}`, owner.session.accountId, 10_000_000_000_000 + i, teamId));
    await db().batch(rows);
    const res = await call(`/v1/dash/audit?team=${teamId}`, { cookie: owner.session.cookie });
    expect(res.body.entries).toHaveLength(200);
    expect(res.body.entries[0].at).toBe(10_000_000_000_209);
    expect(res.body.entries[0]).toEqual({ id: expect.any(String), at: expect.any(Number), action: "x", target: "t", detail: null, actor_account_id: owner.session.accountId, actor_handle: owner.session.email.split("@")[0] });
    const otherEntries = (await call(`/v1/dash/audit?team=${other}`, { cookie: owner.session.cookie })).body.entries;
    expect(otherEntries.map((e: any) => e.action)).toEqual(["team.create"]);
    expect((await call("/v1/dash/audit", { cookie: owner.session.cookie })).status).toBe(400);
  });
});

