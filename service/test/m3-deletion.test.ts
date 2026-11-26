import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import migration from "../migrations/0006_teams_created_by_nullable.sql?raw";
import { account, addToTeam, admit, call, change, createTeam, createTeamProject, db, pull, push, unique } from "./helpers";

const count = async (sql: string, ...args: unknown[]) =>
  (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;
const del = (cookie: string) => call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie });
async function recordCount(projectId: string): Promise<number> {
  const stub = env.SYNC_SPACE.get(env.SYNC_SPACE.idFromName(projectId));
  return runInDurableObject(stub, (_i, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM records").one().n);
}

describe("account deletion with teams", () => {
  it("a plain member deletes cleanly: memberships go, the team and its data stay", async () => {
    const owner = await account();
    const member = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    await admit(teamId, project, member.session.accountId);
    await push(member.device.token, project, [await change({ key: "k", body: "mine", visibility: "team" })]);

    expect((await del(member.session.cookie)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE account_id = ?", member.session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE account_id = ?", member.session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM teams WHERE id = ?", teamId)).toBe(1);
    expect((await pull(owner.device.token, project)).status).toBe(200);
    // The audit trail survives with the actor cleared; the page does not crash on it.
    expect((await call(`/v1/dash/audit?team=${teamId}`, { cookie: owner.session.cookie })).status).toBe(200);
  });

  it("the creator may delete while another owner remains: created_by becomes null and the team lives on", async () => {
    const creator = await account();
    const heir = await account();
    const teamId = await createTeam(creator.session);
    const project = await createTeamProject(creator.session, teamId);
    await addToTeam(teamId, heir.session.accountId, "owner");
    await admit(teamId, project, heir.session.accountId, "maintainer");

    expect((await del(creator.session.cookie)).status).toBe(200);
    const team = await db().prepare("SELECT created_by FROM teams WHERE id = ?").bind(teamId).first<{ created_by: string | null }>();
    expect(team).toEqual({ created_by: null });
    expect((await call(`/v1/dash/teams/${teamId}`, { cookie: heir.session.cookie })).status).toBe(200);
    expect((await pull(heir.device.token, project)).status).toBe(200);
    const audit = (await call(`/v1/dash/audit?team=${teamId}`, { cookie: heir.session.cookie })).body.entries;
    expect(audit.find((e: any) => e.action === "team.create")).toMatchObject({ actor_account_id: null, actor_handle: null });
  });

  it("a creator who already left or was demoted does not block deletion either", async () => {
    const creator = await account();
    const owner2 = await account();
    const teamId = await createTeam(creator.session);
    await addToTeam(teamId, owner2.session.accountId, "owner");
    expect((await call(`/v1/dash/teams/${teamId}/leave`, { json: {}, cookie: creator.session.cookie })).status).toBe(200);
    expect((await del(creator.session.cookie)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM teams WHERE id = ? AND created_by IS NULL", teamId)).toBe(1);
  });

  it("the only owner of a team that still has active members gets 409 sole_owner naming the team, and nothing is deleted", async () => {
    const owner = await account();
    const member = await account();
    const teamId = await createTeam(owner.session, "Blocking Team");
    const alone = await createTeam(owner.session, "Empty Team");
    await addToTeam(teamId, member.session.accountId);
    const res = await del(owner.session.cookie);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("sole_owner");
    expect(res.body.error.teams).toEqual([{ id: teamId, name: "Blocking Team" }]);
    expect(res.body.error.message).toContain("Blocking Team");
    expect(res.body.error.message).not.toContain("Empty Team");
    expect((await call("/v1/me", { bearer: owner.device.token })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM teams WHERE id IN (?, ?)", teamId, alone)).toBe(2);

    // Handing over ownership unblocks it; the empty team goes with the account.
    expect((await call(`/v1/dash/teams/${teamId}/members/${member.session.accountId}/role`, { json: { role: "owner" }, cookie: owner.session.cookie })).status).toBe(200);
    expect((await del(owner.session.cookie)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM teams WHERE id = ?", teamId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM teams WHERE id = ?", alone)).toBe(0);
  });

  it("a team nobody else uses is deleted with the account: projects, spaces, entitlements, invites, audit", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId, "solo", "github.com/acme/solo");
    await push(owner.device.token, project, [await change({ key: "k", body: "bye", visibility: "team" })]);
    await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `x-${unique()}@example.com`, role: "member" }, cookie: owner.session.cookie });
    // Someone who left earlier does not count as another user of the team.
    const gone = await account();
    await addToTeam(teamId, gone.session.accountId);
    await call(`/v1/dash/teams/${teamId}/leave`, { json: {}, cookie: gone.session.cookie });

    expect((await del(owner.session.cookie)).status).toBe(200);
    for (const [table, col] of [["teams", "id"], ["team_members", "team_id"], ["invites", "team_id"], ["audit_log", "team_id"]] as const) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`, teamId), table).toBe(0);
    }
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", project)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM project_origins WHERE project_id = ?", project)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM entitlements WHERE owner_type = 'team' AND owner_id = ?", teamId)).toBe(0);
    expect(await recordCount(project)).toBe(0);
  });

  it("a member of two teams is only blocked by the team it solely owns with others present", async () => {
    const a = await account();
    const b = await account();
    const mine = await createTeam(a.session);
    const theirs = await createTeam(b.session);
    await addToTeam(theirs, a.session.accountId, "owner");
    await addToTeam(mine, b.session.accountId);
    const res = await del(a.session.cookie);
    expect(res.status).toBe(409);
    expect(res.body.error.teams).toEqual([{ id: mine, name: expect.any(String) }]);
  });

  it("the cleanup of a stuck account deletion also removes a team it alone used", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    await db().prepare("UPDATE accounts SET deleted_at = 1 WHERE id = ?").bind(owner.session.accountId).run();
    const { finishStuckAccountDeletes } = await import("../src/cleanup");
    await finishStuckAccountDeletes(env);
    expect(await count("SELECT COUNT(*) AS n FROM teams WHERE id = ?", teamId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", owner.session.accountId)).toBe(0);
  });
});

describe("migration 0006 (teams rebuild)", () => {
  /** Runs the migration text again on a populated database, as D1 would on live data. */
  async function rerun() {
    const statements = migration
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
  }

  it("keeps every team, member and invite, keeps the cascades and makes created_by nullable", async () => {
    const owner = await account();
    const member = await account();
    const teamId = await createTeam(owner.session, "Keep Me");
    await addToTeam(teamId, member.session.accountId);
    const project = await createTeamProject(owner.session, teamId);
    const inv = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `k-${unique()}@example.com`, role: "member", project_ids: [project] }, cookie: owner.session.cookie });
    const teamsBefore = await count("SELECT COUNT(*) AS n FROM teams");
    const membersBefore = await count("SELECT COUNT(*) AS n FROM team_members");
    const invitesBefore = await count("SELECT COUNT(*) AS n FROM invites");

    await rerun();

    expect(await count("SELECT COUNT(*) AS n FROM teams")).toBe(teamsBefore);
    expect(await count("SELECT COUNT(*) AS n FROM team_members")).toBe(membersBefore);
    expect(await count("SELECT COUNT(*) AS n FROM invites")).toBe(invitesBefore);
    const row = await db().prepare("SELECT name, created_by FROM teams WHERE id = ?").bind(teamId).first<any>();
    expect(row).toEqual({ name: "Keep Me", created_by: owner.session.accountId });
    expect(await count("SELECT COUNT(*) AS n FROM invites WHERE id = ?", inv.body.invite.id)).toBe(1);
    const tables = (await db().prepare("SELECT name FROM sqlite_master WHERE name LIKE '\\_%' ESCAPE '\\'").all()).results;
    expect(tables).toEqual([]);
    const fk = (await db().prepare("PRAGMA foreign_key_list(teams)").all<any>()).results;
    expect(fk).toEqual([expect.objectContaining({ table: "accounts", from: "created_by", on_delete: "SET NULL" })]);
    const col = (await db().prepare("PRAGMA table_info(teams)").all<any>()).results.find((c: any) => c.name === "created_by");
    expect(col.notnull).toBe(0);
    // Cascades from teams still reach the children after the rebuild.
    await db().prepare("DELETE FROM teams WHERE id = ?").bind(teamId).run();
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ?", teamId)).toBe(0);
  });
});
