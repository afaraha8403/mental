import { describe, expect, it } from "vitest";
import { account, addToTeam, admit, call, change, createTeam, createTeamProject, db, newProject, pull, push, signIn, unique } from "./helpers";

type Acct = Awaited<ReturnType<typeof account>>;

const move = (who: Acct, projectId: string, teamId: string) =>
  call(`/v1/dash/projects/${projectId}/move`, { json: { team_id: teamId }, cookie: who.session.cookie });
const auditOf = async (cookie: string, teamId: string) =>
  (await call(`/v1/dash/audit?team=${teamId}`, { cookie })).body.entries as { action: string; target: string; detail: string | null }[];

/** A repo project of `owner` with one team-visible and one private record already synced. */
async function syncedRepo(owner: Acct, origin = `github.com/acme/${unique()}`) {
  const id = await newProject(owner.device.token, "repo", origin);
  const pushed = await push(owner.device.token, id, [
    await change({ key: "notes/a.md", kind: "note", visibility: "team", body: "A" }),
    await change({ key: "notes/b.md", kind: "note", visibility: "private", body: "B" }),
  ]);
  expect(pushed.status).toBe(200);
  return { id, origin };
}

describe("move a personal project to a team", () => {
  it("keeps the id, origins and data, makes the caller its maintainer and audits it", async () => {
    const owner = await account("laptop");
    const { id, origin } = await syncedRepo(owner);
    const teamId = await createTeam(owner.session);

    const res = await move(owner, id, teamId);
    expect(res.status).toBe(200);
    expect(res.body.project).toEqual({ id, name: expect.any(String), kind: "repo", owner_type: "team", team_id: teamId, join_policy: "admin" });

    const row = await db().prepare("SELECT owner_type, owner_id, join_policy FROM projects WHERE id = ?").bind(id).first();
    expect(row).toEqual({ owner_type: "team", owner_id: teamId, join_policy: "admin" });
    const origins = await db().prepare("SELECT origin_norm FROM project_origins WHERE project_id = ?").bind(id).all();
    expect(origins.results).toEqual([{ origin_norm: origin }]);
    const members = await db().prepare("SELECT account_id, role, status FROM project_members WHERE project_id = ?").bind(id).all();
    expect(members.results).toEqual([{ account_id: owner.session.accountId, role: "maintainer", status: "active" }]);
    expect((await auditOf(owner.session.cookie, teamId)).map((e) => [e.action, e.target])).toContainEqual(["team.project.move", `project:${id}`]);

    // The same device, with no change on its side, still reads the data and sees the project as a team project.
    const pulled = await pull(owner.device.token, id);
    expect(pulled.status).toBe(200);
    expect(pulled.body.changes.map((c: { key: string }) => c.key).sort()).toEqual(["notes/a.md", "notes/b.md"]);
    const listed = await call(`/v1/projects?origin=${encodeURIComponent(origin)}`, { bearer: owner.device.token });
    expect(listed.body.projects).toEqual([{ id, name: expect.any(String), kind: "repo", owner_type: "team" }]);
    const again = await push(owner.device.token, id, [await change({ key: "notes/c.md", kind: "note", visibility: "team", body: "C" })]);
    expect(again.body.results[0].status).toBe("ok");
  });

  it("keeps what was synced before the move private from teammates, and shares what is pushed after", async () => {
    const owner = await account("laptop");
    const { id } = await syncedRepo(owner);
    const teamId = await createTeam(owner.session);
    const mate = await account("mate");
    await admit(teamId, id, mate.session.accountId);
    // Before the move the teammate is not in the project; admit() only adds the rows afterwards, as an admin would.
    await db().prepare("UPDATE project_members SET status = 'removed' WHERE project_id = ? AND account_id = ?").bind(id, mate.session.accountId).run();
    expect((await move(owner, id, teamId)).status).toBe(200);
    await admit(teamId, id, mate.session.accountId);

    const before = await pull(mate.device.token, id);
    expect(before.status).toBe(200);
    expect(before.body.changes).toEqual([]);

    await push(owner.device.token, id, [await change({ key: "notes/after.md", kind: "note", visibility: "team", body: "after" })]);
    const after = await pull(mate.device.token, id);
    expect(after.body.changes.map((c: { key: string }) => c.key)).toEqual(["notes/after.md"]);

    const own = await pull(owner.device.token, id);
    expect(Object.fromEntries(own.body.changes.map((c: { key: string; visibility: string }) => [c.key, c.visibility]))).toEqual({
      "notes/a.md": "private",
      "notes/b.md": "private",
      "notes/after.md": "team",
    });
  });

  it("refuses anyone who does not own the project", async () => {
    const owner = await account("laptop");
    const { id } = await syncedRepo(owner);
    const other = await account("other");
    const teamId = await createTeam(other.session);
    await addToTeam(teamId, owner.session.accountId, "admin");
    const res = await move(other, id, teamId);
    expect(res.status).toBe(403);
    expect((await db().prepare("SELECT owner_type FROM projects WHERE id = ?").bind(id).first())!.owner_type).toBe("account");
    expect((await call(`/v1/dash/projects/${id}/move`, { json: { team_id: teamId } })).status).toBe(401);
  });

  it("refuses a plain member and a non-member of the target team", async () => {
    const owner = await account("laptop");
    const { id } = await syncedRepo(owner);
    const boss = await account("boss");
    const teamId = await createTeam(boss.session);
    expect((await move(owner, id, teamId)).status).toBe(403);
    await addToTeam(teamId, owner.session.accountId, "member");
    expect((await move(owner, id, teamId)).status).toBe(403);
    await addToTeam(teamId, owner.session.accountId, "admin");
    expect((await move(owner, id, teamId)).status).toBe(200);
  });

  it("needs a team with active Pro", async () => {
    const boss = await account("boss");
    const teamId = await createTeam(boss.session);
    const admin = await account("admin");
    await addToTeam(teamId, admin.session.accountId, "admin");
    const { id } = await syncedRepo(admin);
    await db().prepare("DELETE FROM entitlements WHERE owner_type = 'account' AND owner_id = ?").bind(boss.session.accountId).run();
    const res = await move(admin, id, teamId);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe("pro_required");
    expect((await db().prepare("SELECT owner_type FROM projects WHERE id = ?").bind(id).first())!.owner_type).toBe("account");
  });

  it("refuses when the team already has a project for the same repository, and names it", async () => {
    const owner = await account("laptop");
    const { id, origin } = await syncedRepo(owner);
    const teamId = await createTeam(owner.session);
    const existing = await createTeamProject(owner.session, teamId, "Already here", origin);
    const res = await move(owner, id, teamId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("origin_conflict");
    expect(res.body.error.message).toContain("Already here");
    expect(res.body.error.project).toEqual({ id: existing, name: "Already here" });
    expect((await db().prepare("SELECT owner_type FROM projects WHERE id = ?").bind(id).first())!.owner_type).toBe("account");
    expect((await pull(owner.device.token, id)).body.changes).toHaveLength(2);
  });

  it("refuses the project of notes that belong to no repository", async () => {
    const owner = await account("laptop");
    const id = await newProject(owner.device.token, "personal");
    const teamId = await createTeam(owner.session);
    const res = await move(owner, id, teamId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("personal_project");
  });

  it("cannot be repeated once the project belongs to a team", async () => {
    const owner = await account("laptop");
    const { id } = await syncedRepo(owner);
    const teamId = await createTeam(owner.session);
    const second = await createTeam(owner.session);
    expect((await move(owner, id, teamId)).status).toBe(200);
    expect((await move(owner, id, second)).status).toBe(403);
    expect((await move(owner, id, teamId)).status).toBe(403);
  });

  it("validates the body", async () => {
    const owner = await account("laptop");
    const { id } = await syncedRepo(owner);
    for (const team_id of [undefined, "", 5, "team_missing"]) {
      const res = await call(`/v1/dash/projects/${id}/move`, { json: { team_id }, cookie: owner.session.cookie });
      expect(res.status, String(team_id)).toBeGreaterThanOrEqual(400);
    }
  });
});

describe("the project list and the project page", () => {
  it("lists personal and team projects with owner, member count and the caller's role", async () => {
    const owner = await account("laptop");
    const solo = await syncedRepo(owner);
    const teamId = await createTeam(owner.session, "Acme");
    const shared = await createTeamProject(owner.session, teamId, "Shared");
    const mate = await account("mate");
    await admit(teamId, shared, mate.session.accountId);

    const list = (await call("/v1/dash/projects", { cookie: owner.session.cookie })).body.projects as Record<string, any>[];
    const byId = Object.fromEntries(list.map((p) => [p.id, p]));
    expect(byId[solo.id]).toMatchObject({ team: null, member_count: 1, my_role: null, team_role: null, origins: [solo.origin] });
    expect(byId[shared]).toMatchObject({ team: { id: teamId, name: "Acme" }, member_count: 2, my_role: "maintainer", team_role: "owner" });

    const theirs = (await call("/v1/dash/projects", { cookie: mate.session.cookie })).body.projects as Record<string, any>[];
    expect(theirs.map((p) => p.id)).toEqual([shared]);
    expect(theirs[0]).toMatchObject({ my_role: "member", team_role: "member" });
  });

  it("lists a team project to an admin who has not joined it, but not to a plain member who has not", async () => {
    const owner = await account("laptop");
    const teamId = await createTeam(owner.session);
    const shared = await createTeamProject(owner.session, teamId, "Shared");
    const admin = await account("admin");
    const plain = await account("plain");
    await addToTeam(teamId, admin.session.accountId, "admin");
    await addToTeam(teamId, plain.session.accountId, "member");
    const ids = async (a: Acct) => ((await call("/v1/dash/projects", { cookie: a.session.cookie })).body.projects as { id: string }[]).map((p) => p.id);
    expect(await ids(admin)).toEqual([shared]);
    expect(await ids(plain)).toEqual([]);
  });

  it("serves the project page by role", async () => {
    const owner = await account("laptop");
    const solo = await syncedRepo(owner);
    const personal = await call(`/v1/dash/projects/${solo.id}`, { cookie: owner.session.cookie });
    expect(personal.status).toBe(200);
    expect(personal.body.project).toMatchObject({ id: solo.id, owner_type: "account", team: null, origins: [solo.origin] });
    expect(personal.body.me).toMatchObject({ can_manage: true, can_delete: true, can_move: true });
    expect(personal.body.members).toEqual([]);
    expect((await call(`/v1/dash/projects/${solo.id}`, { cookie: (await account("x")).session.cookie })).status).toBe(403);

    const teamId = await createTeam(owner.session, "Acme");
    const shared = await createTeamProject(owner.session, teamId, "Shared", `github.com/acme/${unique()}`);
    const mate = await account("mate");
    const outsider = await account("outsider");
    const stranger = await account("stranger");
    await admit(teamId, shared, mate.session.accountId);
    await addToTeam(teamId, outsider.session.accountId, "member");

    const asOwner = await call(`/v1/dash/projects/${shared}`, { cookie: owner.session.cookie });
    expect(asOwner.body.project.team).toEqual({ id: teamId, name: "Acme", pro: true });
    expect(asOwner.body.me).toMatchObject({ team_role: "owner", project_role: "maintainer", can_manage: true, can_delete: true, can_move: false });
    expect(asOwner.body.members).toHaveLength(2);
    expect(asOwner.body.members.every((m: { email?: string }) => typeof m.email === "string")).toBe(true);

    const asMate = await call(`/v1/dash/projects/${shared}`, { cookie: mate.session.cookie });
    expect(asMate.body.me).toMatchObject({ project_role: "member", can_manage: false, can_delete: false });
    expect(asMate.body.members).toHaveLength(2);
    expect(asMate.body.members.some((m: { email?: string }) => "email" in m)).toBe(false);

    const asOutsider = await call(`/v1/dash/projects/${shared}`, { cookie: outsider.session.cookie });
    expect(asOutsider.status).toBe(200);
    expect(asOutsider.body.me).toMatchObject({ project_role: null, can_manage: false });
    expect(asOutsider.body.members).toEqual([]);

    expect((await call(`/v1/dash/projects/${shared}`, { cookie: stranger.session.cookie })).status).toBe(403);
    expect((await call(`/v1/dash/projects/prj_missing`, { cookie: owner.session.cookie })).status).toBe(403);
  });
});

describe("Pro through a team on /v1/dash/me", () => {
  it("lists the teams that have Pro, also for an account with no Pro of its own", async () => {
    const owner = await account("laptop");
    const teamId = await createTeam(owner.session, "Acme");
    const invitee = await account("mate", { pro: false });
    await addToTeam(teamId, invitee.session.accountId, "member");
    const me = await call("/v1/dash/me", { cookie: invitee.session.cookie });
    expect(me.body.pro.active).toBe(false);
    expect(me.body.team_pro).toEqual([{ id: teamId, name: "Acme" }]);

    const lone = await signIn();
    expect((await call("/v1/dash/me", { cookie: lone.cookie })).body.team_pro).toEqual([]);
  });

  it("leaves out a team whose owner lost Pro and a team the account left", async () => {
    const owner = await account("laptop");
    const dry = await createTeam(owner.session, "Dry");
    const kept = await account("mate", { pro: false });
    await addToTeam(dry, kept.session.accountId, "member");
    await db().prepare("DELETE FROM entitlements WHERE owner_type = 'account' AND owner_id = ?").bind(owner.session.accountId).run();
    expect((await call("/v1/dash/me", { cookie: kept.session.cookie })).body.team_pro).toEqual([]);

    const funded = await account("laptop2");
    const t = await createTeam(funded.session, "Acme");
    await addToTeam(t, kept.session.accountId, "member");
    expect((await call("/v1/dash/me", { cookie: kept.session.cookie })).body.team_pro).toEqual([{ id: t, name: "Acme" }]);
    await db().prepare("UPDATE team_members SET status = 'removed' WHERE team_id = ? AND account_id = ?").bind(t, kept.session.accountId).run();
    expect((await call("/v1/dash/me", { cookie: kept.session.cookie })).body.team_pro).toEqual([]);
  });
});
