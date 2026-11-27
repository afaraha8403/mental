import { describe, expect, it } from "vitest";
import { account, addToTeam, admit, call, change, createTeam, createTeamProject, db, newProject, pull, push } from "./helpers";

async function crew() {
  const owner = await account();
  const a = await account();
  const b = await account();
  const outsider = await account();
  const teamId = await createTeam(owner.session);
  const project = await createTeamProject(owner.session, teamId);
  await admit(teamId, project, a.session.accountId);
  await admit(teamId, project, b.session.accountId);
  return { owner, a, b, outsider, teamId, project };
}
const keys = (res: { body: any }) => (res.body.changes as { key: string }[]).map((c) => c.key).sort();
const remove = (cookie: string, teamId: string, acc: string) =>
  call(`/v1/dash/teams/${teamId}/members/${acc}/remove`, { json: {}, cookie });

describe("team project records", () => {
  it("members pull everyone's team records plus their own private ones, never another's private ones", async () => {
    const { owner, a, b, project } = await crew();
    await push(a.device.token, project, [
      await change({ key: "a-team", body: "A shares", visibility: "team" }),
      await change({ key: "a-private", body: "A secret", visibility: "private" }),
    ]);
    await push(b.device.token, project, [
      await change({ key: "b-team", body: "B shares", visibility: "team" }),
      await change({ key: "b-private", body: "B secret", visibility: "private" }),
    ]);
    await push(owner.device.token, project, [await change({ key: "o-private", body: "O secret", visibility: "private" })]);

    const seenByA = await pull(a.device.token, project);
    const seenByB = await pull(b.device.token, project);
    const seenByOwner = await pull(owner.device.token, project);
    expect(keys(seenByA)).toEqual(["a-private", "a-team", "b-team"]);
    expect(keys(seenByB)).toEqual(["a-team", "b-private", "b-team"]);
    expect(keys(seenByOwner)).toEqual(["a-team", "b-team", "o-private"]);
    for (const res of [seenByA, seenByB, seenByOwner]) {
      const text = JSON.stringify(res.body);
      const mine = res === seenByA ? "A secret" : res === seenByB ? "B secret" : "O secret";
      for (const secret of ["A secret", "B secret", "O secret"]) expect(text.includes(secret), secret).toBe(secret === mine);
    }
    // The author on every record is the server-stamped account.
    const aTeam = seenByB.body.changes.find((c: any) => c.key === "a-team");
    expect(aTeam.author_id).toBe(a.session.accountId);
  });

  it("keeps the same key separate per author and lets a record flip private again", async () => {
    const { a, b, project } = await crew();
    await push(a.device.token, project, [await change({ key: "same", body: "from A", visibility: "team" })]);
    const r = await push(b.device.token, project, [await change({ key: "same", body: "from B", visibility: "team" })]);
    expect(r.body.results[0].status).toBe("ok");
    expect((await pull(a.device.token, project)).body.changes.map((c: any) => c.body).sort()).toEqual(["from A", "from B"]);
    const first = await change({ key: "flip", body: "v1", visibility: "team" });
    await push(a.device.token, project, [first]);
    expect(keys(await pull(b.device.token, project))).toContain("flip");
    await push(a.device.token, project, [await change({ key: "flip", body: "v1", visibility: "private", base: first.hash })]);
    // Peers no longer get the record; they get a tombstone for the key (a retraction).
    const afterFlip = (await pull(b.device.token, project, "?since=0")).body.changes.filter((c: any) => c.key === "flip");
    expect(afterFlip).toHaveLength(1);
    expect(afterFlip[0]).toMatchObject({ deleted: true, body: null, hash: "-", visibility: "team", author_id: a.session.accountId });
  });

  it("a stranger and a requesting member get a plain 403 with no purge", async () => {
    const { outsider, teamId, project } = await crew();
    const asker = await account();
    await addToTeam(teamId, asker.session.accountId);
    await db().prepare("UPDATE projects SET join_policy = 'request' WHERE id = ?").bind(project).run();
    await call(`/v1/dash/projects/${project}/request`, { json: {}, cookie: asker.session.cookie });
    for (const who of [outsider, asker]) {
      for (const res of [await pull(who.device.token, project), await push(who.device.token, project, [])]) {
        expect(res.status).toBe(403);
        expect(res.body).toEqual({ ok: false, error: { code: "forbidden", message: "forbidden" } });
      }
      expect((await call(`/v1/projects/${project}`, { bearer: who.device.token })).status).toBe(403);
    }
  });
});

describe("removal", () => {
  it("a removed member's next request is 403 with purge:true; the others are unaffected and get nothing leaked", async () => {
    const { owner, a, b, teamId, project } = await crew();
    await push(a.device.token, project, [await change({ key: "before", body: "x", visibility: "team" })]);
    expect((await pull(b.device.token, project)).status).toBe(200);

    expect((await remove(owner.session.cookie, teamId, b.session.accountId)).status).toBe(200);

    for (const res of [await pull(b.device.token, project), await push(b.device.token, project, [await change({ key: "late", body: "y" })]), await call(`/v1/projects/${project}`, { bearer: b.device.token })]) {
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ ok: false, error: { code: "forbidden", message: "forbidden", purge: true } });
    }
    // A's new record never reaches B, and B's rejected push never reached A.
    await push(a.device.token, project, [await change({ key: "after", body: "secret news", visibility: "team" })]);
    expect(JSON.stringify((await pull(b.device.token, project)).body)).not.toContain("secret news");
    expect(keys(await pull(a.device.token, project))).toEqual(["after", "before"]);
    expect((await pull(owner.device.token, project)).status).toBe(200);
  });

  it("removal from only the project, leaving the team and being re-admitted all behave", async () => {
    const { owner, a, b, teamId, project } = await crew();
    expect((await call(`/v1/dash/projects/${project}/members/${a.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie })).status).toBe(200);
    const gone = await pull(a.device.token, project);
    expect(gone.status).toBe(403);
    expect(gone.body.error.purge).toBe(true);

    expect((await call(`/v1/dash/teams/${teamId}/leave`, { json: {}, cookie: b.session.cookie })).status).toBe(200);
    expect((await pull(b.device.token, project)).body.error.purge).toBe(true);

    await call(`/v1/dash/projects/${project}/members`, { json: { account_id: a.session.accountId, role: "member" }, cookie: owner.session.cookie });
    expect((await pull(a.device.token, project)).status).toBe(200);
    // B is out of the team, so admitting B is refused until they rejoin the team.
    expect((await call(`/v1/dash/projects/${project}/members`, { json: { account_id: b.session.accountId }, cookie: owner.session.cookie })).status).toBe(409);
  });

  it("a team removal wins even when the project row was left active (defence in depth)", async () => {
    const { a, teamId, project } = await crew();
    await db().prepare("UPDATE team_members SET status = 'removed' WHERE team_id = ? AND account_id = ?").bind(teamId, a.session.accountId).run();
    const res = await pull(a.device.token, project);
    expect(res.status).toBe(403);
    expect(res.body.error.purge).toBe(true);
    expect((await call("/v1/projects", { bearer: a.device.token })).status).toBe(200);
  });

  it("a revoked device is still 401, ahead of any membership answer", async () => {
    const { a, project } = await crew();
    await call("/v1/device", { method: "DELETE", bearer: a.device.token });
    expect((await pull(a.device.token, project)).status).toBe(401);
  });
});

describe("team entitlement", () => {
  it("is 402 on a team project without an active team Pro entitlement, for push and pull, but metadata stays readable", async () => {
    const { owner, a, teamId, project } = await crew();
    await db().prepare("DELETE FROM entitlements WHERE owner_id IN (?, ?)").bind(teamId, owner.session.accountId).run();
    for (const res of [await pull(a.device.token, project), await push(a.device.token, project, []), await pull(owner.device.token, project)]) {
      expect(res.status).toBe(402);
      expect(res.body.error.code).toBe("pro_required");
    }
    expect((await call(`/v1/projects/${project}`, { bearer: a.device.token })).status).toBe(200);
    // The member's own personal Pro never covers a team project.
    expect((await call("/v1/me", { bearer: a.device.token })).body.pro.active).toBe(true);
    await db().prepare("INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at, ends_at) VALUES ('team', ?, 'pro', 'grant', ?, ?)").bind(teamId, 1, Date.now() - 15 * 86_400_000).run();
    expect((await pull(a.device.token, project)).status).toBe(402);
  });
});

describe("other project kinds under the new rule", () => {
  it("a stray project_members row never opens an account-owned project", async () => {
    const owner = await account();
    const other = await account();
    const project = await newProject(owner.device.token);
    await db().prepare("INSERT INTO project_members (project_id, account_id, role, status) VALUES (?, ?, 'member', 'active')").bind(project, other.session.accountId).run();
    expect((await pull(other.device.token, project)).status).toBe(403);
    expect((await pull(owner.device.token, project)).status).toBe(200);
  });

  it("GET /v1/projects/:id on an account project lists no members; a deleted project is 403; the device needs the protocol header", async () => {
    const owner = await account();
    const project = await newProject(owner.device.token, "repo", "github.com/acme/solo");
    const res = await call(`/v1/projects/${project}`, { bearer: owner.device.token });
    expect(res.body).toEqual({ ok: true, project: { id: project, name: expect.any(String), kind: "repo", owner_type: "account", join_policy: "admin", origins: ["github.com/acme/solo"] }, members: [] });
    expect((await call(`/v1/projects/${project}`, { bearer: owner.device.token, protocol: null })).status).toBe(426);
    expect((await call(`/v1/projects/${project}`)).status).toBe(401);
    await db().prepare("UPDATE projects SET deleted_at = 1 WHERE id = ?").bind(project).run();
    expect((await call(`/v1/projects/${project}`, { bearer: owner.device.token })).status).toBe(403);
  });

  it("lists a team project for an admitted device, and only for it", async () => {
    const { a, outsider, project } = await crew();
    expect((await call("/v1/projects", { bearer: a.device.token })).body.projects.map((p: any) => p.id)).toContain(project);
    expect((await call("/v1/projects", { bearer: outsider.device.token })).body.projects.map((p: any) => p.id)).not.toContain(project);
  });
});
