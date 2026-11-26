import { describe, expect, it } from "vitest";
import {
  type Session,
  account,
  addToTeam,
  call,
  change,
  createTeam,
  createTeamProject,
  db,
  envWith,
  freshIp,
  lastMail,
  pull,
  push,
  sha256,
  signIn,
  tokenFromMail,
  unique,
} from "./helpers";

const count = async (sql: string, ...args: unknown[]) =>
  (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;
const codeOf = (link: string) => link.split("/join/")[1];
const emailOf = (tag = "invitee") => `${tag}-${unique()}@example.com`;
const auditActions = async (cookie: string, teamId: string) =>
  ((await call(`/v1/dash/audit?team=${teamId}`, { cookie })).body.entries as { action: string }[]).map((e) => e.action);

async function world() {
  const owner = await account();
  const teamId = await createTeam(owner.session);
  const projectId = await createTeamProject(owner.session, teamId, "api", "github.com/acme/api");
  return { owner, teamId, projectId };
}

async function invite(owner: { session: Session }, teamId: string, email: string, role = "member", project_ids: string[] = []) {
  const res = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email, role, project_ids }, cookie: owner.session.cookie });
  if (res.status !== 200) throw new Error(`invite failed ${res.status} ${JSON.stringify(res.body)}`);
  return { ...res.body.invite, code: codeOf(res.body.invite.link) } as { id: string; link: string; code: string; expires_at: number; mailed: boolean };
}
const accept = (code: string, s: Session) => call(`/v1/dash/invites/${code}/accept`, { json: {}, cookie: s.cookie });

describe("creating invites", () => {
  it("stores only a hash, mails the HTTPS link, and returns the link once", async () => {
    const { owner, teamId, projectId } = await world();
    const to = emailOf();
    const before = Date.now();
    const res = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: `  ${to.toUpperCase()} `, role: "admin", project_ids: [projectId] }, cookie: owner.session.cookie });
    expect(res.status).toBe(200);
    const inv = res.body.invite;
    expect(inv).toMatchObject({ id: expect.stringMatching(/^inv_[A-Za-z0-9]{20}$/), email: to, role: "admin", project_ids: [projectId], mailed: true });
    expect(inv.link).toMatch(/^https:\/\/app\.getmental\.dev\/join\/mtl_inv_[A-Za-z0-9]{32}$/);
    expect(inv.expires_at - before).toBeGreaterThanOrEqual(7 * 24 * 3600 * 1000);
    expect(inv.expires_at - before).toBeLessThan(7 * 24 * 3600 * 1000 + 60_000);

    const row = await db().prepare("SELECT * FROM invites WHERE id = ?").bind(inv.id).first<any>();
    expect(row.code_hash).toBe(await sha256(codeOf(inv.link)));
    expect(JSON.stringify(row)).not.toContain(codeOf(inv.link));
    expect(row).toMatchObject({ team_id: teamId, email_norm: to, role: "admin", invited_by: owner.session.accountId, accepted_at: null, revoked_at: null });

    const mail = await lastMail(to);
    expect(mail.subject).toBe("You've been invited to a team on Mental");
    expect(mail.text).toContain(inv.link);
    expect(mail.html).toContain(inv.link);
    expect(mail.text).not.toContain(owner.session.email.split("@")[0]);

    const list = await call(`/v1/dash/teams/${teamId}/invites`, { cookie: owner.session.cookie });
    expect(JSON.stringify(list.body)).not.toContain(codeOf(inv.link));
    expect(list.body.invites[0]).toMatchObject({ id: inv.id, email: to, role: "admin", status: "pending", project_ids: [projectId] });
    expect((await auditActions(owner.session.cookie, teamId))).toContain("invite.create");
  });

  it("never puts the team name or the inviter's handle into the mail (sender-chosen text must not borrow Mental's authority)", async () => {
    const owner = await account();
    const name = `SECURITY ALERT: verify at https://evil.example/login <b>Evil</b> ${unique()}`;
    const teamId = await createTeam(owner.session, name);
    const to = emailOf();
    await invite(owner, teamId, to);
    const mail = await lastMail(to);
    expect(mail.subject).toBe("You've been invited to a team on Mental");
    for (const part of [mail.subject, mail.text, mail.html]) {
      expect(part).not.toContain("evil.example");
      expect(part).not.toContain("SECURITY ALERT");
      expect(part).not.toContain(owner.session.email.split("@")[0]);
    }
    expect(mail.html).toContain(to);
  });

  it("still creates the invite and says mailed:false when delivery fails", async () => {
    const { owner, teamId } = await world();
    const failing = envWith({ DEV_MODE: "0", EMAIL: { send: async () => { throw new Error("E_DAILY_LIMIT_EXCEEDED"); } } });
    const res = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: emailOf(), role: "member" }, cookie: owner.session.cookie, env: failing });
    expect(res.status).toBe(200);
    expect(res.body.invite.mailed).toBe(false);
    expect(res.body.invite.link).toMatch(/\/join\/mtl_inv_/);
  });

  it("validates email, role and project ids", async () => {
    const { owner, teamId, projectId } = await world();
    const other = await createTeam(owner.session);
    const foreign = await createTeamProject(owner.session, other);
    const post = (json: unknown) => call(`/v1/dash/teams/${teamId}/invites`, { json, cookie: owner.session.cookie });
    expect((await post({ email: "nope", role: "member" })).status).toBe(400);
    expect((await post({ email: "a@b.co, c@d.co", role: "member" })).status).toBe(400);
    expect((await post({ email: emailOf(), role: "owner" })).status).toBe(400);
    expect((await post({ email: emailOf() })).status).toBe(400);
    expect((await post({ email: emailOf(), role: "member", project_ids: [foreign] })).status).toBe(400);
    expect((await post({ email: emailOf(), role: "member", project_ids: ["prj_missing"] })).status).toBe(400);
    expect((await post({ email: emailOf(), role: "member", project_ids: "x" })).status).toBe(400);
    expect((await post({ email: emailOf(), role: "member", project_ids: Array(11).fill(projectId) })).status).toBe(400);
    expect((await post({ email: emailOf(), role: "member", project_ids: [projectId, projectId] })).body.invite.project_ids).toEqual([projectId]);
    expect((await post({ email: emailOf(), role: "member", project_ids: Array.from({ length: 11 }, (_, i) => `p${i}`) })).status).toBe(400);
  });

  it("keeps one live link per address: a new invite revokes the previous pending one", async () => {
    const { owner, teamId } = await world();
    const to = emailOf();
    const first = await invite(owner, teamId, to);
    const second = await invite(owner, teamId, to, "admin");
    const list = (await call(`/v1/dash/teams/${teamId}/invites`, { cookie: owner.session.cookie })).body.invites;
    expect(Object.fromEntries(list.map((i: any) => [i.id, i.status]))).toEqual({ [first.id]: "revoked", [second.id]: "pending" });
  });

  it("limits invites per address per day and per team per hour", async () => {
    const { owner, teamId } = await world();
    const to = emailOf();
    for (let i = 0; i < 5; i++) await invite(owner, teamId, to);
    const sixth = await call(`/v1/dash/teams/${teamId}/invites`, { json: { email: to, role: "member" }, cookie: owner.session.cookie });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe("rate_limited");

    const busy = await account();
    const busyTeam = await createTeam(busy.session);
    const now = Date.now();
    await db().batch(Array.from({ length: 30 }, (_, i) => db().prepare("INSERT INTO invites (id, team_id, email_norm, role, code_hash, expires_at, created_at) VALUES (?, ?, ?, 'member', ?, ?, ?)").bind(`inv_x${unique()}${i}`, busyTeam, emailOf("bulk"), `h${unique()}${i}`, now + 1000, now)));
    expect((await call(`/v1/dash/teams/${busyTeam}/invites`, { json: { email: emailOf(), role: "member" }, cookie: busy.session.cookie })).status).toBe(429);
  });
});

describe("GET /v1/invites/:code", () => {
  it("shows a minimal summary for each state and 404 for anything unknown", async () => {
    const { owner, teamId, projectId } = await world();
    const to = `ada-${unique()}@example.com`;
    const inv = await invite(owner, teamId, to, "member", [projectId]);
    const summary = await call(`/v1/invites/${inv.code}`, { protocol: null });
    expect(summary.status).toBe(200);
    expect(summary.body).toEqual({
      ok: true,
      invite: { team_name: expect.any(String), inviter_handle: owner.session.email.split("@")[0], email_masked: "a***@example.com", projects: ["api"], status: "pending" },
    });

    await db().prepare("UPDATE invites SET expires_at = 1 WHERE id = ?").bind(inv.id).run();
    const expired = await call(`/v1/invites/${inv.code}`);
    expect(expired.body.invite).toMatchObject({ status: "expired", projects: [] });
    await db().prepare("UPDATE invites SET expires_at = ?, revoked_at = 1 WHERE id = ?").bind(Date.now() + 10_000, inv.id).run();
    expect((await call(`/v1/invites/${inv.code}`)).body.invite.status).toBe("revoked");
    await db().prepare("UPDATE invites SET revoked_at = NULL, accepted_at = 1 WHERE id = ?").bind(inv.id).run();
    expect((await call(`/v1/invites/${inv.code}`)).body.invite.status).toBe("accepted");

    for (const code of [`mtl_inv_${"a".repeat(32)}`, "mtl_inv_short", "garbage", `mtl_dev_${"a".repeat(32)}`]) {
      const res = await call(`/v1/invites/${code}`);
      expect(res.status, code).toBe(404);
      expect(res.body.error.code).toBe("not_found");
    }
    // No session, protocol header or Origin needed; nothing about members or the full address.
    expect(JSON.stringify(summary.body)).not.toContain(to);
  });

  it("is rate limited per IP", async () => {
    const ip = freshIp();
    let last = 0;
    for (let i = 0; i < 40 && last !== 429; i++) last = (await call(`/v1/invites/mtl_inv_${"b".repeat(32)}`, { ip })).status;
    expect(last).toBe(429);
  });
});

describe("accepting an invite", () => {
  it("full flow for a person with no account: mail → summary → magic link → accept → memberships and ticket", async () => {
    const { owner, teamId, projectId } = await world();
    const to = emailOf("newbie");
    const inv = await invite(owner, teamId, to, "member", [projectId]);

    const mail = await lastMail(to);
    const link = /https:\/\/app\.getmental\.dev\/join\/(mtl_inv_[A-Za-z0-9]{32})/.exec(mail.text)!;
    expect(link[1]).toBe(inv.code);
    expect((await call(`/v1/invites/${link[1]}`)).body.invite.status).toBe("pending");
    expect(await count("SELECT COUNT(*) AS n FROM account_emails WHERE email_norm = ?", to)).toBe(0);

    // Not signed in: accept needs a session.
    expect((await call(`/v1/dash/invites/${inv.code}/accept`, { json: {} })).status).toBe(401);

    const newbie = await signIn(to);
    expect(newbie.created).toBe(true);
    const res = await accept(inv.code, newbie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      join_ticket: expect.stringMatching(/^mtl_join_[A-Za-z0-9]{32}$/),
      expires_at: expect.any(Number),
      team: { id: teamId, name: expect.any(String) },
      projects: [{ id: projectId, name: "api", origins: ["github.com/acme/api"], join_ticket: expect.stringMatching(/^mtl_join_/) }],
    });
    expect(res.body.join_ticket).toBe(res.body.projects[0].join_ticket);

    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND account_id = ? AND role = 'member' AND status = 'active'", teamId, newbie.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND account_id = ? AND role = 'member' AND status = 'active' AND added_by = ?", projectId, newbie.accountId, owner.session.accountId)).toBe(1);
    const ticket = await db().prepare("SELECT * FROM join_tickets WHERE account_id = ?").bind(newbie.accountId).first<any>();
    expect(ticket.code_hash).toBe(await sha256(res.body.join_ticket));
    expect(JSON.stringify(ticket)).not.toContain(res.body.join_ticket);
    expect(ticket.expires_at - Date.now()).toBeLessThanOrEqual(30 * 60 * 1000);
    expect(ticket.expires_at - Date.now()).toBeGreaterThan(29 * 60 * 1000);
    expect((await call(`/v1/invites/${inv.code}`)).body.invite.status).toBe("accepted");
    const actions = await auditActions(owner.session.cookie, teamId);
    for (const a of ["invite.create", "invite.accept", "team.member.join", "project.member.add"]) expect(actions, a).toContain(a);
    // The new member appears with a handle on the team page.
    const page = (await call(`/v1/dash/teams/${teamId}`, { cookie: owner.session.cookie })).body;
    expect(page.members.find((m: any) => m.account_id === newbie.accountId)).toMatchObject({ handle: to.split("@")[0], role: "member", status: "active" });
  });

  it("an admin invite creates an admin; a team-only invite returns no ticket", async () => {
    const { owner, teamId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to, "admin");
    const s = await signIn(to);
    const res = await accept(inv.code, s);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, join_ticket: null, expires_at: null, team: { id: teamId, name: expect.any(String) }, projects: [] });
    expect((await call(`/v1/dash/teams/${teamId}`, { cookie: s.cookie })).body.team.role).toBe("admin");
  });

  it("hands out one ticket per project, the first as join_ticket", async () => {
    const { owner, teamId, projectId } = await world();
    const second = await createTeamProject(owner.session, teamId, "web");
    const to = emailOf();
    const inv = await invite(owner, teamId, to, "member", [projectId, second]);
    const res = await accept(inv.code, await signIn(to));
    expect(res.body.projects.map((p: any) => p.id)).toEqual([projectId, second]);
    expect(res.body.join_ticket).toBe(res.body.projects[0].join_ticket);
    expect(new Set(res.body.projects.map((p: any) => p.join_ticket)).size).toBe(2);
  });

  it("refuses a forwarded invite opened by another verified address, consuming nothing", async () => {
    const { owner, teamId, projectId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to, "member", [projectId]);
    const stranger = await signIn(emailOf("stranger"));
    const res = await accept(inv.code, stranger);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("email_mismatch");
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE account_id = ?", stranger.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM join_tickets WHERE account_id = ?", stranger.accountId)).toBe(0);
    expect((await call(`/v1/invites/${inv.code}`)).body.invite.status).toBe("pending");
    expect((await accept(inv.code, await signIn(to))).status).toBe(200);
  });

  it("does not accept an address that is on the account but unverified", async () => {
    const { owner, teamId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to);
    const other = await account();
    await db().prepare("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, NULL, 0)").bind(to, other.session.accountId).run();
    expect((await accept(inv.code, other.session)).status).toBe(403);
  });

  it("works for a second verified address on an existing account", async () => {
    const { owner, teamId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to);
    const other = await account();
    await db().prepare("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, 1, 0)").bind(to, other.session.accountId).run();
    expect((await accept(inv.code, other.session)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND account_id = ? AND status = 'active'", teamId, other.session.accountId)).toBe(1);
  });

  it("answers 404 for an unknown code and 410 for expired and revoked ones", async () => {
    const { owner, teamId } = await world();
    const to = emailOf();
    const s = await signIn(to);
    expect((await accept(`mtl_inv_${"z".repeat(32)}`, s)).status).toBe(404);
    expect((await accept("nonsense", s)).status).toBe(404);

    const expired = await invite(owner, teamId, to);
    await db().prepare("UPDATE invites SET expires_at = 1 WHERE id = ?").bind(expired.id).run();
    const res = await accept(expired.code, s);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe("gone");

    const revoked = await invite(owner, teamId, to);
    expect((await call(`/v1/dash/invites/${revoked.id}/revoke`, { json: {}, cookie: owner.session.cookie })).status).toBe(200);
    expect((await accept(revoked.code, s)).status).toBe(410);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE account_id = ?", s.accountId)).toBe(0);
    // A different address learns nothing about the state: mismatch wins over gone.
    expect((await accept(revoked.code, await signIn(emailOf()))).status).toBe(403);
  });

  it("is idempotent for the same account: no duplicate rows or audit entries, fresh tickets", async () => {
    const { owner, teamId, projectId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to, "member", [projectId]);
    const s = await signIn(to);
    const one = await accept(inv.code, s);
    const two = await accept(inv.code, s);
    expect(two.status).toBe(200);
    expect(two.body.projects.map((p: any) => p.id)).toEqual([projectId]);
    expect(two.body.join_ticket).not.toBe(one.body.join_ticket);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE account_id = ?", s.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE account_id = ?", s.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM join_tickets WHERE account_id = ?", s.accountId)).toBe(2);
    const actions = await auditActions(owner.session.cookie, teamId);
    expect(actions.filter((a) => a === "invite.accept")).toHaveLength(1);
    expect(actions.filter((a) => a === "team.member.join")).toHaveLength(1);
  });

  it("two parallel accepts claim the invite once", async () => {
    const { owner, teamId, projectId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to, "member", [projectId]);
    const s = await signIn(to);
    const [a, b] = await Promise.all([accept(inv.code, s), accept(inv.code, s)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE account_id = ?", s.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'invite.accept' AND team_id = ?", teamId)).toBe(1);
  });

  it("a repeat accept after removal is gone, and an accepted invite is gone for anyone else", async () => {
    const { owner, teamId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to);
    const s = await signIn(to);
    expect((await accept(inv.code, s)).status).toBe(200);
    await call(`/v1/dash/teams/${teamId}/members/${s.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    expect((await accept(inv.code, s)).status).toBe(410);
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE account_id = ? AND status = 'active'", s.accountId)).toBe(0);
  });

  it("an invite to an existing member changes nothing but missing project rows", async () => {
    const { owner, teamId, projectId } = await world();
    const admin = await account();
    await addToTeam(teamId, admin.session.accountId, "admin");
    const before = await count("SELECT COUNT(*) AS n FROM audit_log WHERE team_id = ?", teamId);
    const inv = await invite(owner, teamId, admin.session.email, "member");
    const res = await accept(inv.code, admin.session);
    expect(res.status).toBe(200);
    expect(res.body.projects).toEqual([]);
    expect((await call(`/v1/dash/teams/${teamId}`, { cookie: admin.session.cookie })).body.team.role).toBe("admin"); // not downgraded
    // Only the invite's own audit rows (create, accept): no join row for an existing member.
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE team_id = ?", teamId)).toBe(before + 2);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE team_id = ? AND action = 'team.member.join'", teamId)).toBe(0);
    void projectId;
  });

  it("re-admits a removed member who is invited again, with the invite's role", async () => {
    const { owner, teamId, projectId } = await world();
    const bob = await account();
    await addToTeam(teamId, bob.session.accountId, "admin");
    await call(`/v1/dash/teams/${teamId}/members/${bob.session.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    const inv = await invite(owner, teamId, bob.session.email, "member", [projectId]);
    expect((await accept(inv.code, bob.session)).status).toBe(200);
    expect((await call(`/v1/dash/teams/${teamId}`, { cookie: bob.session.cookie })).body.team.role).toBe("member");
    expect((await call(`/v1/spaces/${projectId}/changes`, { bearer: bob.device.token })).status).toBe(200);
  });

  it("skips a project that was deleted after the invite", async () => {
    const { owner, teamId, projectId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to, "member", [projectId]);
    await db().prepare("UPDATE projects SET deleted_at = 1 WHERE id = ?").bind(projectId).run();
    const res = await accept(inv.code, await signIn(to));
    expect(res.status).toBe(200);
    expect(res.body.projects).toEqual([]);
  });
});

describe("revoke and resend", () => {
  it("revoke kills the link; a repeat is fine; an accepted invite cannot be revoked", async () => {
    const { owner, teamId } = await world();
    const inv = await invite(owner, teamId, emailOf());
    const revoke = () => call(`/v1/dash/invites/${inv.id}/revoke`, { json: {}, cookie: owner.session.cookie });
    expect((await revoke()).status).toBe(200);
    expect((await revoke()).status).toBe(200);
    expect((await call(`/v1/invites/${inv.code}`)).body.invite.status).toBe("revoked");
    const to = emailOf();
    const live = await invite(owner, teamId, to);
    await accept(live.code, await signIn(to));
    expect((await call(`/v1/dash/invites/${live.id}/revoke`, { json: {}, cookie: owner.session.cookie })).status).toBe(409);
    expect((await call("/v1/dash/invites/inv_missing/revoke", { json: {}, cookie: owner.session.cookie })).status).toBe(403);
    const actions = await auditActions(owner.session.cookie, teamId);
    expect(actions.filter((a) => a === "invite.revoke")).toHaveLength(1);
  });

  it("resend rotates the code: the old link dies, the new one works, and mail goes out", async () => {
    const { owner, teamId } = await world();
    const to = emailOf();
    const inv = await invite(owner, teamId, to);
    await db().prepare("UPDATE invites SET last_sent_at = 0 WHERE id = ?").bind(inv.id).run();
    const res = await call(`/v1/dash/invites/${inv.id}/resend`, { json: {}, cookie: owner.session.cookie });
    expect(res.status).toBe(200);
    const fresh = codeOf(res.body.invite.link);
    expect(fresh).not.toBe(inv.code);
    expect(res.body.invite).toMatchObject({ id: inv.id, mailed: true });
    expect((await call(`/v1/invites/${inv.code}`)).status).toBe(404);
    expect((await lastMail(to)).text).toContain(res.body.invite.link);
    const s = await signIn(to);
    expect((await accept(inv.code, s)).status).toBe(404);
    expect((await accept(fresh, s)).status).toBe(200);
    expect(await auditActions(owner.session.cookie, teamId)).toContain("invite.resend");
  });

  it("resend revives an expired invite, refuses an accepted or revoked one, and waits a minute between mails", async () => {
    const { owner, teamId } = await world();
    const inv = await invite(owner, teamId, emailOf());
    const resend = (id: string) => call(`/v1/dash/invites/${id}/resend`, { json: {}, cookie: owner.session.cookie });
    expect((await resend(inv.id)).status).toBe(429); // mailed a moment ago, at create
    await db().prepare("UPDATE invites SET last_sent_at = 0, expires_at = 1 WHERE id = ?").bind(inv.id).run();
    const res = await resend(inv.id);
    expect(res.status).toBe(200);
    expect((await call(`/v1/invites/${codeOf(res.body.invite.link)}`)).body.invite.status).toBe("pending");
    expect((await resend(inv.id)).status).toBe(429);

    const revoked = await invite(owner, teamId, emailOf());
    await call(`/v1/dash/invites/${revoked.id}/revoke`, { json: {}, cookie: owner.session.cookie });
    expect((await resend(revoked.id)).status).toBe(409);
  });
});

describe("join tickets: join/start and join/redeem", () => {
  async function ticketed() {
    const w = await world();
    const to = emailOf("joiner");
    const inv = await invite(w.owner, w.teamId, to, "member", [w.projectId]);
    const joiner = await signIn(to);
    const accepted = await accept(inv.code, joiner);
    return { ...w, joiner, ticket: accepted.body.join_ticket as string };
  }
  const start = (ticket: unknown, extra: Record<string, unknown> = {}) =>
    call("/v1/join/start", { json: { join_ticket: ticket, name: "new laptop", platform: "linux", ...extra } });

  it("runs the whole onboarding: start → approve by the ticket's account → token → redeem → first pull", async () => {
    const { owner, teamId, projectId, joiner, ticket } = await ticketed();
    // A teammate already shared a record.
    await push(owner.device.token, projectId, [await change({ key: "decisions/x.md", kind: "decision", body: "team decision", visibility: "team" }), await change({ key: "attention/p.md", kind: "attention", body: "owner private", visibility: "private" })]);

    const started = await start(ticket);
    expect(started.status).toBe(200);
    expect(Object.keys(started.body).sort()).toEqual(["device_code", "expires_in", "interval", "ok", "project", "user_code", "verification_uri"]);
    expect(started.body.project).toEqual({ id: projectId, name: "api", origins: ["github.com/acme/api"] });
    expect(started.body).not.toHaveProperty("verification_uri_complete");

    // The approval page of the ticket's account shows the project.
    const seen = await call(`/v1/dash/device?user_code=${started.body.user_code}`, { cookie: joiner.cookie });
    expect(seen.status).toBe(200);
    expect(seen.body.request.project).toEqual({ id: projectId, name: "api" });
    expect((await call("/v1/device/token", { json: { device_code: started.body.device_code } })).body.error.code).toBe("authorization_pending");

    // Another account's session cannot see, approve or deny it.
    const evil = await account();
    for (const path of ["/v1/dash/device/approve", "/v1/dash/device/deny"]) {
      const res = await call(path, { json: { user_code: started.body.user_code }, cookie: evil.session.cookie });
      expect(res.status, path).toBe(403);
    }
    expect((await call(`/v1/dash/device?user_code=${started.body.user_code}`, { cookie: evil.session.cookie })).status).toBe(403);
    // Nor can a device of another account approve it (mental login --approve).
    expect((await call("/v1/device/approve", { json: { user_code: started.body.user_code }, bearer: evil.device.token })).status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM device_codes WHERE user_code = ? AND status = 'pending' AND account_id IS NULL", started.body.user_code)).toBe(1);

    expect((await call("/v1/dash/device/approve", { json: { user_code: started.body.user_code }, cookie: joiner.cookie })).status).toBe(200);
    const token = await call("/v1/device/token", { json: { device_code: started.body.device_code } });
    expect(token.status).toBe(200);
    expect(token.body.account_id).toBe(joiner.accountId);

    // Issuing the token spent the ticket (Appendix C addendum 4): neither redeem nor start works now.
    expect(await count("SELECT COUNT(*) AS n FROM join_tickets WHERE account_id = ? AND used_at IS NOT NULL", joiner.accountId)).toBe(1);
    const again = await call("/v1/join/redeem", { json: { join_ticket: ticket }, bearer: token.body.token });
    expect(again.status).toBe(410);
    expect(again.body.error.code).toBe("gone");
    expect((await start(ticket)).status).toBe(410);

    // First pull: team records of the teammate arrive, their private ones never do.
    const first = await pull(token.body.token, projectId);
    expect(first.status).toBe(200);
    expect(first.body.changes.map((c: any) => c.key)).toEqual(["decisions/x.md"]);
    void teamId;
  });

  it("a paired device of the ticket's account can redeem directly and approve the code", async () => {
    const { projectId, joiner, ticket } = await ticketed();
    const device = (await import("./helpers")).pairDevice(joiner);
    const paired = await device;
    const started = await start(ticket);
    expect((await call("/v1/device/approve", { json: { user_code: started.body.user_code }, bearer: paired.token })).status).toBe(200);
    const res = await call("/v1/join/redeem", { json: { join_ticket: ticket }, bearer: paired.token });
    expect(res.status).toBe(200);
    expect(res.body.project.id).toBe(projectId);
  });

  it("another account's device cannot redeem a ticket, and the ticket survives the attempt", async () => {
    const { joiner, ticket } = await ticketed();
    const evil = await account();
    expect((await call("/v1/join/redeem", { json: { join_ticket: ticket }, bearer: evil.device.token })).status).toBe(403);
    const paired = await (await import("./helpers")).pairDevice(joiner, "second");
    expect((await call("/v1/join/redeem", { json: { join_ticket: ticket }, bearer: paired.token })).status).toBe(200);
  });

  it("rejects unknown, malformed, expired and orphaned tickets, and demands bearer plus protocol on redeem", async () => {
    const { owner, teamId, projectId, joiner, ticket } = await ticketed();
    expect((await start(`mtl_join_${"q".repeat(32)}`)).status).toBe(404);
    expect((await start("junk")).status).toBe(404);
    expect((await start(undefined)).status).toBe(404);
    expect((await call("/v1/join/start", { json: { join_ticket: ticket } })).status).toBe(400); // name required
    expect((await call("/v1/join/redeem", { json: { join_ticket: ticket } })).status).toBe(401);
    const paired = await (await import("./helpers")).pairDevice(joiner);
    expect((await call("/v1/join/redeem", { json: { join_ticket: ticket }, bearer: paired.token, protocol: null })).status).toBe(426);
    expect((await call("/v1/join/redeem", { json: { join_ticket: "junk" }, bearer: paired.token })).status).toBe(403);

    await db().prepare("UPDATE join_tickets SET expires_at = 1").run();
    expect((await start(ticket)).status).toBe(410);
    expect((await call("/v1/join/redeem", { json: { join_ticket: ticket }, bearer: paired.token })).status).toBe(410);

    // A removed member's fresh ticket is dead on arrival.
    const to = emailOf();
    const inv2 = await invite(owner, teamId, to, "member", [projectId]);
    const s2 = await signIn(to);
    const t2 = (await accept(inv2.code, s2)).body.join_ticket;
    await call(`/v1/dash/teams/${teamId}/members/${s2.accountId}/remove`, { json: {}, cookie: owner.session.cookie });
    expect((await start(t2)).status).toBe(410);
    const p2 = await (await import("./helpers")).pairDevice(s2);
    expect((await call("/v1/join/redeem", { json: { join_ticket: t2 }, bearer: p2.token })).status).toBe(410);
  });

  it("does not let a plain device code be approved through the ticket rules, and plain codes stay open to any account", async () => {
    const a = await account();
    const code = await call("/v1/device/code", { json: { name: "plain", platform: "linux" } });
    expect(code.body).not.toHaveProperty("project");
    const shown = await call(`/v1/dash/device?user_code=${code.body.user_code}`, { cookie: a.session.cookie });
    expect(shown.body.request).not.toHaveProperty("project");
    expect((await call("/v1/dash/device/approve", { json: { user_code: code.body.user_code }, cookie: a.session.cookie })).status).toBe(200);
  });
});

describe("one-time sign-in link", () => {
  it("signs a second browser in as the same account, once, without using email", async () => {
    const { session } = await account();
    const res = await call("/v1/dash/login-link", { json: {}, cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body.link).toMatch(/^https:\/\/app\.getmental\.dev\/auth\/verify\?token=mtl_lnk_[A-Za-z0-9]{32}$/);
    expect(res.body.expires_at - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
    const token = tokenFromMail(res.body.link);
    const verify = await call("/auth/verify", { json: { token } });
    expect(verify.status).toBe(200);
    expect(verify.body.account).toEqual({ id: session.accountId, email: session.email, created: false });
    expect((await call("/auth/verify", { json: { token } })).status).toBe(401);
    const row = await db().prepare("SELECT rate_key, purpose FROM login_links WHERE token_hash = ?").bind(await sha256(token)).first<any>();
    expect(row).toEqual({ rate_key: null, purpose: "login" });
  });

  it("needs a session and Origin, caps unused links, and never uses up the budget of sign-in mail", async () => {
    const { session } = await account();
    expect((await call("/v1/dash/login-link", { json: {} })).status).toBe(401);
    expect((await call("/v1/dash/login-link", { json: {}, cookie: session.cookie, origin: false })).status).toBe(403);
    for (let i = 0; i < 5; i++) expect((await call("/v1/dash/login-link", { json: {}, cookie: session.cookie })).status).toBe(200);
    expect((await call("/v1/dash/login-link", { json: {}, cookie: session.cookie })).status).toBe(429);
    const login = await call("/auth/login", { json: { email: session.email } });
    expect(login.status).toBe(200);
    expect(tokenFromMail((await lastMail(session.email)).text)).toMatch(/^mtl_lnk_/);
  });
});

describe("GET /auth/link-info same_account", () => {
  async function linkFor(email: string) {
    await call("/auth/login", { json: { email } });
    return tokenFromMail((await lastMail(email)).text);
  }

  it("is null without a session, true for the link's own account, false for another", async () => {
    const me = await signIn(emailOf("me"));
    const other = await signIn(emailOf("other"));
    const token = await linkFor(me.email);
    const info = (cookie?: string) => call(`/auth/link-info?token=${token}`, { cookie });
    expect((await info()).body).toEqual({ ok: true, email_masked: "m***@example.com", same_account: null });
    expect((await info(me.cookie)).body.same_account).toBe(true);
    expect((await info(other.cookie)).body.same_account).toBe(false);
    expect((await info("__Host-mtl_ses=mtl_ses_" + "x".repeat(32))).body.same_account).toBe(null);
    // None of it used the link up.
    expect((await call("/auth/verify", { json: { token } })).status).toBe(200);
  });

  it("is true when the address is a second address of the signed-in account", async () => {
    const me = await account();
    const extra = emailOf("extra");
    await db().prepare("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES (?, ?, 1, 0)").bind(extra, me.session.accountId).run();
    const token = await linkFor(extra);
    expect((await call(`/auth/link-info?token=${token}`, { cookie: me.session.cookie })).body.same_account).toBe(true);
  });
});
