import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TOMBSTONE_TTL_MS, type SyncSpace } from "../src/sync-space";
import { account, addToTeam, admit, call, change, createTeam, createTeamProject, db, lastMail, pull, push, signIn, unique } from "./helpers";

// Regression tests for the independent M3 audit (server items 2-8, 11).

const codeOf = (link: string) => link.split("/join/")[1];
const count = async (sql: string, ...a: unknown[]) => (await db().prepare(sql).bind(...a).first<{ n: number }>())!.n;
const spaceOf = (id: string) => (env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>).get(env.SYNC_SPACE.idFromName(id));
const meta = (id: string, k: string) =>
  runInDurableObject(spaceOf(id), (_i, s) => s.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v);
const del = (cookie: string) => call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie });
const auditRows = async (teamId: string, action: string) => count("SELECT COUNT(*) AS n FROM audit_log WHERE team_id = ? AND action = ?", teamId, action);

async function adminInvite(owner: Awaited<ReturnType<typeof account>>, teamId: string, role: "admin" | "member" = "admin") {
  const evil = await account();
  await addToTeam(teamId, evil.session.accountId, "admin");
  const to = `acc-${unique()}@example.com`;
  const inv = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: to, role, project_ids: [] }, cookie: evil.session.cookie });
  expect(inv.status).toBe(200);
  return { evil, to, inv: inv.body.invite, owner };
}

describe("item 2: an invite carries its sender's authority only while the sender holds it", () => {
  it("demoting the sender revokes their pending invites; the accomplice's accept is 410 and adds nobody", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const { evil, to, inv } = await adminInvite(owner, teamId);
    const demote = await call(`/v1/dash/teams/${teamId}/members/${evil.session.accountId}/role`, { json: { role: "member" }, cookie: owner.session.cookie });
    expect(demote.status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM invites WHERE id = ? AND revoked_at IS NOT NULL", inv.id)).toBe(1);
    const s = await signIn(to);
    expect((await call(`/v1/dash/invites/${codeOf(inv.link)}/accept`, { json: {}, cookie: s.cookie })).status).toBe(410);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND account_id = ?", teamId, s.accountId)).toBe(0);
  });

  it("the accept itself re-checks the sender, even when a row was changed without revoking", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const { evil, to, inv } = await adminInvite(owner, teamId);
    await db().prepare("UPDATE team_members SET role = 'member' WHERE team_id = ? AND account_id = ?").bind(teamId, evil.session.accountId).run();
    const s = await signIn(to);
    expect((await call(`/v1/dash/invites/${codeOf(inv.link)}/accept`, { json: {}, cookie: s.cookie })).status).toBe(410);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND account_id = ?", teamId, s.accountId)).toBe(0);
  });

  it("deleting the sender's account revokes their pending invites", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const { evil, to, inv } = await adminInvite(owner, teamId);
    expect((await del(evil.session.cookie)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM invites WHERE id = ? AND revoked_at IS NOT NULL", inv.id)).toBe(1);
    const s = await signIn(to);
    expect((await call(`/v1/dash/invites/${codeOf(inv.link)}/accept`, { json: {}, cookie: s.cookie })).status).toBe(410);
  });

  it("a still-valid sender's invite works", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const { to, inv } = await adminInvite(owner, teamId);
    const s = await signIn(to);
    expect((await call(`/v1/dash/invites/${codeOf(inv.link)}/accept`, { json: {}, cookie: s.cookie })).status).toBe(200);
  });
});

describe("item 3: invite mail abuse", () => {
  it("caps invites per mailbox, so +tag variants share one budget", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const base = `victim${unique()}`;
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `${base}+${i}@example.com`, role: "member" }, cookie: owner.session.cookie })).status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
    // A plus-free address of the same mailbox is the same budget too, and other mailboxes are unaffected.
    expect((await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `${base}@example.com`, role: "member" }, cookie: owner.session.cookie })).status).toBe(429);
    expect((await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `other${unique()}@example.com`, role: "member" }, cookie: owner.session.cookie })).status).toBe(200);
  });

  it("treats LIKE wildcards in an address literally", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const tag = unique();
    for (let i = 0; i < 5; i++) {
      await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `a_b${tag}+${i}@example.com`, role: "member" }, cookie: owner.session.cookie });
    }
    // `_` must not match any character: axb<tag> is another mailbox.
    expect((await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `axb${tag}@example.com`, role: "member" }, cookie: owner.session.cookie })).status).toBe(200);
  });

  it("caps invites per account per day across teams", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const now = Date.now();
    for (let i = 0; i < 50; i++) {
      await db()
        .prepare(
          "INSERT INTO invites (id, team_id, email_norm, role, project_ids, code_hash, invited_by, expires_at, created_at, last_sent_at) VALUES (?, ?, ?, 'member', '[]', ?, ?, ?, ?, ?)",
        )
        .bind(`inv_fill${unique()}`, teamId, `fill${unique()}@example.com`, `h${unique()}`, owner.session.accountId, now + 1e9, now - 1000, now - 1000)
        .run();
    }
    const other = await createTeam(owner.session);
    const res = await call(`/v1/dash/teams/${other}/invites`, { json: { email: `late${unique()}@example.com`, role: "member" }, cookie: owner.session.cookie });
    expect(res.status).toBe(429);
  });

  it("sends a fixed subject and a body without any sender-chosen name", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session, "SECURITY ALERT: verify at https://evil.example/login");
    const to = `victim-${unique()}@example.com`;
    await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: to, role: "member" }, cookie: owner.session.cookie });
    const m = await lastMail(to);
    expect(m.subject).toBe("You've been invited to a team on Mental");
    expect(m.text + m.html).not.toContain("evil.example");
    expect(m.text).toMatch(/https:\/\/app\.getmental\.dev\/join\/mtl_inv_/);
  });
});

describe("item 5: parallel accepts claim the invite once", () => {
  it("writes one invite.accept audit row per invite however many requests race", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const projectId = await createTeamProject(owner.session, teamId);
    for (let i = 0; i < 12; i++) {
      const to = `race-${unique()}@example.com`;
      const inv = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: to, role: "member", project_ids: [projectId] }, cookie: owner.session.cookie });
      const s = await signIn(to);
      const code = codeOf(inv.body.invite.link);
      const results = await Promise.all(Array.from({ length: 8 }, () => call(`/v1/dash/invites/${code}/accept`, { json: {}, cookie: s.cookie })));
      expect(results.every((r) => r.status === 200)).toBe(true);
      const id = inv.body.invite.id;
      expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'invite.accept' AND target = ?", `invite:${id}`)).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'team.member.join' AND target = ? AND team_id = ?", `account:${s.accountId}`, teamId)).toBe(1);
    }
  });
});

describe("item 6: erasing records", () => {
  async function teamWithMember() {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    const member = await account();
    await admit(teamId, project, member.session.accountId);
    const peer = await account();
    await admit(teamId, project, peer.session.accountId);
    await push(member.device.token, project, [
      await change({ key: "hops/m1.json", body: "team body", visibility: "team" }),
      await change({ key: "notes/p.md", kind: "note", body: "private body", visibility: "private" }),
    ]);
    return { owner, teamId, project, member, peer };
  }
  const tombstonesOf = async (token: string, project: string, author: string) =>
    ((await pull(token, project, "?since=0")).body.changes as any[]).filter((c) => c.author_id === author && c.deleted);

  it("account deletion tombstones the author's records in every team space; peers drop them", async () => {
    const { project, member, peer, teamId } = await teamWithMember();
    expect(((await pull(peer.device.token, project)).body.changes as any[]).filter((c) => !c.deleted)).toHaveLength(1);
    expect((await del(member.session.cookie)).status).toBe(200);
    const after = (await pull(peer.device.token, project, "?since=0")).body.changes as any[];
    expect(after.filter((c) => !c.deleted)).toHaveLength(0);
    expect(after.filter((c) => c.deleted && c.key === "hops/m1.json")).toHaveLength(1);
    await runInDurableObject(spaceOf(project), (_i, s) => {
      const live = s.storage.sql.exec<{ n: number; bodies: number }>("SELECT COUNT(*) AS n, COUNT(body) AS bodies FROM records WHERE deleted = 0").one();
      expect(live).toEqual({ n: 0, bodies: 0 });
    });
    expect(await meta(project, "live_keys")).toBe("0");
    expect(teamId).toBeTruthy();
  });

  it("account deletion also erases records in a project the author had been removed from", async () => {
    const { owner, project, member, peer } = await teamWithMember();
    await call(`/v1/dash/projects/${project}/members/${member.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    expect(((await pull(peer.device.token, project)).body.changes as any[]).filter((c) => !c.deleted)).toHaveLength(1);
    await del(member.session.cookie);
    expect(((await pull(peer.device.token, project, "?since=0")).body.changes as any[]).filter((c) => !c.deleted)).toHaveLength(0);
  });

  it.each(["current", "former"])("account deletion scrubs the account's %s address from audit detail", async (which) => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const to = `scrub-${unique()}@example.com`;
    const inv = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: to, role: "member" }, cookie: owner.session.cookie });
    const s = await signIn(to);
    await call(`/v1/dash/invites/${codeOf(inv.body.invite.link)}/accept`, { json: {}, cookie: s.cookie });
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE team_id = ? AND detail LIKE ?", teamId, `%${to}%`)).toBeGreaterThan(0);
    if (which === "former") await db().prepare("UPDATE account_emails SET email_norm = ? WHERE account_id = ?").bind(`moved-${unique()}@example.com`, s.accountId).run();
    await del(s.cookie);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE team_id = ? AND detail LIKE ?", teamId, `%${to}%`)).toBe(0);
    const entries = (await call(`/v1/dash/audit?team=${teamId}`, { cookie: owner.session.cookie })).body.entries as any[];
    expect(entries.some((e) => e.action === "invite.accept")).toBe(true);
  });

  it("account deletion keeps an address in other teams' audit detail when it now belongs to another person", async () => {
    const [first, second] = [await account(), await account()];
    const [teamA, teamB] = [await createTeam(first.session), await createTeam(second.session)];
    const to = `shared-${unique()}@example.com`;
    const invite = (teamId: string, cookie: string) => call(`/v1/dash/teams/${teamId}/invites`, { json: { email: to, role: "member" }, cookie });
    const inv = await invite(teamA, first.session.cookie);
    const s = await signIn(to);
    await call(`/v1/dash/invites/${codeOf(inv.body.invite.link)}/accept`, { json: {}, cookie: s.cookie });
    // The address moves to another person, whom a second team then invites.
    const heir = await account();
    await db().prepare("UPDATE account_emails SET account_id = ?, is_primary = 0 WHERE email_norm = ?").bind(heir.session.accountId, to).run();
    expect((await invite(teamB, second.session.cookie)).status).toBe(200);
    await del(s.cookie);
    const named = (teamId: string) => count("SELECT COUNT(*) AS n FROM audit_log WHERE team_id = ? AND detail LIKE ?", teamId, `%${to}%`);
    expect(await named(teamA)).toBe(0);
    expect(await named(teamB)).toBeGreaterThan(0);
  });

  it("removing a member keeps their team records; erase-records tombstones them", async () => {
    const { owner, project, member, peer } = await teamWithMember();
    await call(`/v1/dash/projects/${project}/members/${member.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    expect(((await pull(peer.device.token, project)).body.changes as any[]).filter((c) => !c.deleted)).toHaveLength(1);

    const erase = await call(`/v1/dash/projects/${project}/members/${member.session.accountId}/erase-records`, { json: {}, cookie: owner.session.cookie });
    expect(erase.status).toBe(200);
    expect(erase.body).toEqual({ ok: true, erased: 2 });
    expect(((await pull(peer.device.token, project, "?since=0")).body.changes as any[]).filter((c) => !c.deleted)).toHaveLength(0);
    expect(await tombstonesOf(peer.device.token, project, member.session.accountId)).toHaveLength(1);
    expect(await meta(project, "live_keys")).toBe("0");
    expect(await auditRows((await db().prepare("SELECT owner_id AS t FROM projects WHERE id = ?").bind(project).first<any>()).t, "project.member.erase")).toBe(1);

    const again = await call(`/v1/dash/projects/${project}/members/${member.session.accountId}/erase-records`, { json: {}, cookie: owner.session.cookie });
    expect(again.body).toEqual({ ok: true, erased: 0 });
  });

  it("erase-records is for owners and admins, and only for a removed member", async () => {
    const { owner, project, member, peer, teamId } = await teamWithMember();
    const path = `/v1/dash/projects/${project}/members/${member.session.accountId}/erase-records`;
    expect((await call(path, { json: {}, cookie: owner.session.cookie })).status).toBe(409); // still active
    await call(`/v1/dash/projects/${project}/members/${member.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    // A plain member and a project maintainer who is not a team admin may not.
    expect((await call(path, { json: {}, cookie: peer.session.cookie })).status).toBe(403);
    await admit(teamId, project, peer.session.accountId, "maintainer");
    expect((await call(path, { json: {}, cookie: peer.session.cookie })).status).toBe(403);
    expect((await call(path, { json: {}, cookie: (await account()).session.cookie })).status).toBe(403);
    expect((await call(`/v1/dash/projects/${project}/members/acc_nobody/erase-records`, { json: {}, cookie: owner.session.cookie })).status).toBe(404);
    expect(await auditRows(teamId, "project.member.erase")).toBe(0);
    expect(((await pull(peer.device.token, project)).body.changes as any[]).filter((c) => !c.deleted)).toHaveLength(1);
  });

  it("hands out distinct increasing seqs so a paging reader misses nothing, and the alarm purges the rows", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    const member = await account();
    await admit(teamId, project, member.session.accountId);
    await push(member.device.token, project, await Promise.all(["a", "b", "c", "d"].map((k) => change({ key: k, body: k }))));
    const before = (await pull(owner.device.token, project)).body.last_seq;
    expect(await spaceOf(project).eraseAuthor(member.session.accountId)).toBe(4);
    let since = before;
    const seen: string[] = [];
    for (;;) {
      const page = (await pull(owner.device.token, project, `?since=${since}&limit=1`)).body;
      page.changes.forEach((c: any) => seen.push(c.key));
      since = page.last_seq;
      if (!page.more) break;
    }
    expect(seen.sort()).toEqual(["a", "b", "c", "d"]);
    await runInDurableObject(spaceOf(project), (_i, s) => {
      s.storage.sql.exec("UPDATE records SET updated_at = ?", Date.now() - TOMBSTONE_TTL_MS - 1000);
    });
    expect(await runDurableObjectAlarm(spaceOf(project))).toBe(true);
    expect(await meta(project, "total_rows")).toBe("0");
    expect(await meta(project, "stored_bytes")).toBe("0");
  });
});

describe("item 7: a removed member who asks to join again still gets the purge signal", () => {
  it("purge stays true after the re-request, and clears once they are re-admitted", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    await call(`/v1/dash/projects/${project}/join_policy`, { json: { join_policy: "request" }, cookie: owner.session.cookie });
    const m = await account();
    await admit(teamId, project, m.session.accountId);
    await call(`/v1/dash/projects/${project}/members/${m.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    expect((await pull(m.device.token, project)).body.error.purge).toBe(true);
    await call(`/v1/dash/projects/${project}/request`, { json: {}, cookie: m.session.cookie });
    const second = await pull(m.device.token, project);
    expect(second.status).toBe(403);
    expect(second.body.error.purge).toBe(true);
    await call(`/v1/dash/projects/${project}/members/${m.session.accountId}/approve`, { json: {}, cookie: owner.session.cookie });
    expect((await pull(m.device.token, project)).status).toBe(200);
  });

  it("a first-time requester (never admitted) still gets a plain 403", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    await call(`/v1/dash/projects/${project}/join_policy`, { json: { join_policy: "request" }, cookie: owner.session.cookie });
    const m = await account();
    await addToTeam(teamId, m.session.accountId);
    await call(`/v1/dash/projects/${project}/request`, { json: {}, cookie: m.session.cookie });
    expect((await pull(m.device.token, project)).body.error.purge).toBeUndefined();
  });

  it("a team removal flags every project row, so a later request elsewhere keeps the signal", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    const m = await account();
    await admit(teamId, project, m.session.accountId);
    await call(`/v1/dash/teams/${teamId}/members/${m.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND account_id = ? AND had_access = 1", project, m.session.accountId)).toBe(1);
  });
});

describe("item 8 (server half): retracting a record that turned private", () => {
  async function pair() {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    const mate = await account();
    await admit(teamId, project, mate.session.accountId);
    return { owner, mate, project };
  }

  it("non-authors get a tombstone-shaped change with a new seq; the author does not; no body leaks", async () => {
    const { owner, mate, project } = await pair();
    const v1 = await change({ key: "hops/x.json", body: "team v1", visibility: "team" });
    const pushed = await push(owner.device.token, project, [v1]);
    const cursor = (await pull(mate.device.token, project)).body.last_seq;
    expect(cursor).toBe(pushed.body.last_seq);

    const flip = await push(owner.device.token, project, [await change({ key: "hops/x.json", body: "secret v2", visibility: "private", base: v1.hash })]);
    const seen = await pull(mate.device.token, project, `?since=${cursor}`);
    expect(seen.body.changes).toEqual([
      {
        author_id: owner.session.accountId,
        key: "hops/x.json",
        kind: "hop",
        visibility: "team",
        hash: "-",
        body: null,
        deleted: true,
        seq: flip.body.results[0].seq,
        device_id: owner.device.deviceId,
        updated_at: expect.any(Number),
      },
    ]);
    expect(seen.body.last_seq).toBe(flip.body.last_seq);
    expect(JSON.stringify(seen.body)).not.toContain("secret");
    const own = (await pull(owner.device.token, project, `?since=${cursor}`)).body.changes;
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ deleted: false, visibility: "private", body: "secret v2" });
  });

  it("a later private edit does not lose the retraction for a peer that has not pulled", async () => {
    const { owner, mate, project } = await pair();
    const v1 = await change({ key: "k", body: "v1", visibility: "team" });
    await push(owner.device.token, project, [v1]);
    const cursor = (await pull(mate.device.token, project)).body.last_seq;
    const v2 = await change({ key: "k", body: "v2", visibility: "private", base: v1.hash });
    await push(owner.device.token, project, [v2]);
    await push(owner.device.token, project, [await change({ key: "k", body: "v3", visibility: "private", base: v2.hash })]);
    const seen = (await pull(mate.device.token, project, `?since=${cursor}`)).body.changes;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ key: "k", deleted: true });
  });

  it("covers a team record that was deleted and recreated as private before a peer pulled", async () => {
    const { owner, mate, project } = await pair();
    const v1 = await change({ key: "k", body: "v1", visibility: "team" });
    await push(owner.device.token, project, [v1]);
    const cursor = (await pull(mate.device.token, project)).body.last_seq;
    const gone = await change({ key: "k", base: v1.hash, deleted: true, visibility: "team" });
    await push(owner.device.token, project, [gone]);
    await push(owner.device.token, project, [await change({ key: "k", body: "again", visibility: "private", base: "-" })]);
    const seen = (await pull(mate.device.token, project, `?since=${cursor}`)).body.changes;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ key: "k", deleted: true });
  });

  it("a flip back to team serves the live record again and drops the retraction", async () => {
    const { owner, mate, project } = await pair();
    const v1 = await change({ key: "k", body: "v1", visibility: "team" });
    await push(owner.device.token, project, [v1]);
    const v2 = await change({ key: "k", body: "v1", visibility: "private", base: v1.hash });
    await push(owner.device.token, project, [v2]);
    await push(owner.device.token, project, [await change({ key: "k", body: "v1", visibility: "team", base: v1.hash })]);
    const seen = (await pull(mate.device.token, project, "?since=0")).body.changes;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ key: "k", deleted: false, body: "v1" });
  });

  it("a record that was always private produces no retraction, and the export never lists one", async () => {
    const { owner, mate, project } = await pair();
    await push(owner.device.token, project, [await change({ key: "p", body: "p", visibility: "private" })]);
    expect((await pull(mate.device.token, project, "?since=0")).body.changes).toEqual([]);
    const k = await change({ key: "t", body: "t", visibility: "team" });
    await push(owner.device.token, project, [k]);
    await push(owner.device.token, project, [await change({ key: "t", body: "t", visibility: "private", base: k.hash })]);
    const exported = await spaceOf(project).exportPage(owner.session.accountId, 0, 100, true);
    expect(exported.changes.map((c) => c.key).sort()).toEqual(["p", "t"]);
    expect(exported.changes.every((c) => !c.deleted)).toBe(true);
  });

  it("retractions are purged by the alarm after 30 days", async () => {
    const { owner, mate, project } = await pair();
    const v1 = await change({ key: "k", body: "v1", visibility: "team" });
    await push(owner.device.token, project, [v1]);
    await push(owner.device.token, project, [await change({ key: "k", body: "v1", visibility: "private", base: v1.hash })]);
    expect(await runInDurableObject(spaceOf(project), (_i, s) => s.storage.getAlarm())).not.toBeNull();
    await runInDurableObject(spaceOf(project), (_i, s) => {
      s.storage.sql.exec("UPDATE retractions SET updated_at = ?", Date.now() - TOMBSTONE_TTL_MS - 1000);
    });
    expect(await runDurableObjectAlarm(spaceOf(project))).toBe(true);
    expect((await pull(mate.device.token, project, "?since=0")).body.changes).toEqual([]);
  });
});

describe("item 11: audit rows ride with their change", () => {
  it("writes one audit row per successful change and none for a refused or repeated one", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    const project = await createTeamProject(owner.session, teamId);
    const m = await account();
    await addToTeam(teamId, m.session.accountId);

    // role: one row for the change, none for a no-op, none for the refused sole-owner demotion
    const role = (acc: string, r: string) => call(`/v1/dash/teams/${teamId}/members/${acc}/role`, { json: { role: r }, cookie: owner.session.cookie });
    expect((await role(m.session.accountId, "admin")).status).toBe(200);
    expect((await role(m.session.accountId, "admin")).status).toBe(200);
    expect((await role(owner.session.accountId, "admin")).status).toBe(409);
    expect(await auditRows(teamId, "team.member.role")).toBe(1);

    // approve: one row, and a repeat (409) adds none
    await call(`/v1/dash/projects/${project}/join_policy`, { json: { join_policy: "request" }, cookie: owner.session.cookie });
    await call(`/v1/dash/projects/${project}/request`, { json: {}, cookie: m.session.cookie });
    const approve = () => call(`/v1/dash/projects/${project}/members/${m.session.accountId}/approve`, { json: {}, cookie: owner.session.cookie });
    expect((await approve()).status).toBe(200);
    expect((await approve()).status).toBe(409);
    expect(await auditRows(teamId, "project.member.approve")).toBe(1);

    // resend: one row; the rate-limited repeat adds none
    const to = `rs-${unique()}@example.com`;
    const inv = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: to, role: "member" }, cookie: owner.session.cookie });
    await db().prepare("UPDATE invites SET last_sent_at = 0 WHERE id = ?").bind(inv.body.invite.id).run();
    expect((await call(`/v1/dash/invites/${inv.body.invite.id}/resend`, { json: {}, cookie: owner.session.cookie })).status).toBe(200);
    expect((await call(`/v1/dash/invites/${inv.body.invite.id}/resend`, { json: {}, cookie: owner.session.cookie })).status).toBe(429);
    expect(await auditRows(teamId, "invite.resend")).toBe(1);
  });
});
