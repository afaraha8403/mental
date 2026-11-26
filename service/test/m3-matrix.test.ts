import { beforeAll, describe, expect, it } from "vitest";
import { type Session, account, addToTeam, call, createTeamProject, db, unique } from "./helpers";

type Role =
  | "owner" // team owner, creator and maintainer of the project
  | "admin" // team admin, not on the project
  | "member" // team member, not on the project
  | "maintainer" // team member who maintains the project
  | "projectMember" // team member admitted to the project
  | "outsider" // no relation to the team
  | "removed" // removed from the team and the project
  | "anonymous";
const ROLES: Role[] = ["owner", "admin", "member", "maintainer", "projectMember", "outsider", "removed", "anonymous"];

type Actor = Awaited<ReturnType<typeof account>>;
const actors = {} as Record<Exclude<Role, "anonymous"> | "victim" | "candidate" | "requester", Actor>;

beforeAll(async () => {
  for (const key of ["owner", "admin", "member", "maintainer", "projectMember", "outsider", "removed", "victim", "candidate", "requester"] as const) {
    actors[key] = await account();
  }
});

/** One fresh team with every role in place, so a mutating route never changes the next cell's answer. */
async function world() {
  // Direct rows: the per-account team cap would stop a hundred API-created teams.
  const teamId = `team_${unique()}`;
  await db().batch([
    db().prepare("INSERT INTO teams (id, name, slug, created_by, created_at) VALUES (?, 'T', ?, ?, 1)").bind(teamId, teamId, actors.owner.session.accountId),
    db().prepare("INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES (?, ?, 'owner', 'active', 1)").bind(teamId, actors.owner.session.accountId),
    db().prepare("INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at) VALUES ('team', ?, 'pro', 'grant', 1)").bind(teamId),
  ]);
  const projectId = await createTeamProject(actors.owner.session, teamId, "api");
  const id = (k: keyof typeof actors) => actors[k].session.accountId;
  await addToTeam(teamId, id("admin"), "admin");
  await addToTeam(teamId, id("member"));
  for (const k of ["maintainer", "projectMember", "victim", "candidate", "requester"] as const) await addToTeam(teamId, id(k));
  await addToTeam(teamId, id("removed"));
  const pm = (k: keyof typeof actors, role: string, status = "active") =>
    db().prepare("INSERT INTO project_members (project_id, account_id, role, status) VALUES (?, ?, ?, ?)").bind(projectId, id(k), role, status);
  await db().batch([
    pm("maintainer", "maintainer"),
    pm("projectMember", "member"),
    pm("victim", "member"),
    pm("requester", "member", "requested"),
    pm("removed", "member", "removed"),
    db().prepare("UPDATE team_members SET status = 'removed' WHERE team_id = ? AND account_id = ?").bind(teamId, id("removed")),
  ]);
  // A pending invite that was mailed long ago, so resend is allowed.
  const inviteId = `inv_${unique()}`;
  await db().prepare("INSERT INTO invites (id, team_id, email_norm, role, code_hash, invited_by, expires_at, created_at, last_sent_at) VALUES (?, ?, ?, 'member', ?, ?, ?, 1, 0)")
    .bind(inviteId, teamId, `m-${unique()}@example.com`, `hash-${unique()}`, actors.owner.session.accountId, Date.now() + 86_400_000).run();
  return { teamId, projectId, inviteId, id };
}
type World = Awaited<ReturnType<typeof world>>;

interface Row {
  name: string;
  /** Builds the request. `policyRequest` switches the project to the request policy first. */
  req: (w: World) => { path: string; json?: unknown; method?: string };
  prep?: (w: World) => Promise<void>;
  /** Device routes use the bearer; the rest use the session cookie. */
  device?: boolean;
  expect: Record<Role, number>;
  /** Roles whose 403 must carry error.purge = true. */
  purge?: Role[];
}

const all = (v: number): Record<Role, number> => ({ owner: v, admin: v, member: v, maintainer: v, projectMember: v, outsider: v, removed: v, anonymous: v });
const memberOnly = (anon = 401): Record<Role, number> => ({ ...all(403), owner: 200, admin: 200, member: 200, maintainer: 200, projectMember: 200, anonymous: anon });
const managers = (): Record<Role, number> => ({ ...all(403), owner: 200, admin: 200, anonymous: 401 });
const projectManagers = (): Record<Role, number> => ({ ...managers(), maintainer: 200 });

const ROWS: Row[] = [
  { name: "GET /v1/dash/teams/:id", req: (w) => ({ path: `/v1/dash/teams/${w.teamId}` }), expect: memberOnly() },
  {
    name: "POST /v1/dash/teams/:id/members/:acc/role",
    req: (w) => ({ path: `/v1/dash/teams/${w.teamId}/members/${w.id("victim")}/role`, json: { role: "admin" } }),
    expect: managers(),
  },
  {
    name: "POST /v1/dash/teams/:id/members/:acc/remove",
    req: (w) => ({ path: `/v1/dash/teams/${w.teamId}/members/${w.id("victim")}/remove`, json: {} }),
    expect: managers(),
  },
  {
    name: "POST /v1/dash/teams/:id/leave",
    req: (w) => ({ path: `/v1/dash/teams/${w.teamId}/leave`, json: {} }),
    // The only owner may not leave; everyone else active may.
    expect: { ...memberOnly(), owner: 409 },
  },
  {
    name: "POST /v1/dash/teams/:id/projects",
    req: (w) => ({ path: `/v1/dash/teams/${w.teamId}/projects`, json: { name: `n-${unique()}` } }),
    expect: managers(),
  },
  {
    name: "POST /v1/dash/projects/:id/members",
    req: (w) => ({ path: `/v1/dash/projects/${w.projectId}/members`, json: { account_id: w.id("candidate"), role: "member" } }),
    expect: projectManagers(),
  },
  { name: "GET /v1/dash/projects/:id/members", req: (w) => ({ path: `/v1/dash/projects/${w.projectId}/members` }), expect: projectManagers() },
  {
    name: "POST /v1/dash/projects/:id/members/:acc/remove",
    req: (w) => ({ path: `/v1/dash/projects/${w.projectId}/members/${w.id("victim")}/remove`, json: {} }),
    expect: projectManagers(),
  },
  {
    name: "POST /v1/dash/projects/:id/join_policy",
    req: (w) => ({ path: `/v1/dash/projects/${w.projectId}/join_policy`, json: { join_policy: "request" } }),
    expect: projectManagers(),
  },
  {
    name: "POST /v1/dash/projects/:id/request",
    prep: async (w) => void (await db().prepare("UPDATE projects SET join_policy = 'request' WHERE id = ?").bind(w.projectId).run()),
    req: (w) => ({ path: `/v1/dash/projects/${w.projectId}/request`, json: {} }),
    // Active project members are already in (409); active team members who are not ask (200).
    expect: { ...all(403), owner: 409, admin: 200, member: 200, maintainer: 409, projectMember: 409, anonymous: 401 },
  },
  {
    name: "POST /v1/dash/projects/:id/members/:acc/approve",
    req: (w) => ({ path: `/v1/dash/projects/${w.projectId}/members/${w.id("requester")}/approve`, json: {} }),
    expect: projectManagers(),
  },
  {
    name: "POST /v1/dash/teams/:id/invites",
    req: (w) => ({ path: `/v1/dash/teams/${w.teamId}/invites`, json: { email: `i-${unique()}@example.com`, role: "member", project_ids: [w.projectId] } }),
    expect: managers(),
  },
  { name: "GET /v1/dash/teams/:id/invites", req: (w) => ({ path: `/v1/dash/teams/${w.teamId}/invites` }), expect: managers() },
  {
    name: "POST /v1/dash/invites/:id/revoke",
    req: (w) => ({ path: `/v1/dash/invites/${w.inviteId}/revoke`, json: {} }),
    expect: managers(),
  },
  {
    name: "POST /v1/dash/invites/:id/resend",
    req: (w) => ({ path: `/v1/dash/invites/${w.inviteId}/resend`, json: {} }),
    expect: managers(),
  },
  { name: "GET /v1/dash/audit?team=", req: (w) => ({ path: `/v1/dash/audit?team=${w.teamId}` }), expect: managers() },
  // Device routes: only admitted project members (the owner is the creator and maintainer).
  {
    name: "GET /v1/projects/:id (device)",
    device: true,
    req: (w) => ({ path: `/v1/projects/${w.projectId}` }),
    expect: { ...all(403), owner: 200, maintainer: 200, projectMember: 200, anonymous: 401 },
    purge: ["removed"],
  },
  {
    name: "GET /v1/spaces/:id/changes (device)",
    device: true,
    req: (w) => ({ path: `/v1/spaces/${w.projectId}/changes` }),
    expect: { ...all(403), owner: 200, maintainer: 200, projectMember: 200, anonymous: 401 },
    purge: ["removed"],
  },
  {
    name: "POST /v1/spaces/:id/push (device)",
    device: true,
    req: (w) => ({ path: `/v1/spaces/${w.projectId}/push`, json: { changes: [] } }),
    expect: { ...all(403), owner: 200, maintainer: 200, projectMember: 200, anonymous: 401 },
    purge: ["removed"],
  },
];

describe("role × route matrix", () => {
  for (const row of ROWS) {
    describe(row.name, () => {
      for (const role of ROLES) {
        it(`${role} → ${row.expect[role]}`, async () => {
          const w = await world();
          await row.prep?.(w);
          const { path, json } = row.req(w);
          const who = role === "anonymous" ? null : actors[role];
          const opts: Record<string, unknown> = { json, method: json === undefined ? "GET" : "POST" };
          if (who) {
            if (row.device) opts.bearer = who.device.token;
            else opts.cookie = (who.session as Session).cookie;
          }
          const res = await call(path, opts);
          expect(res.status, JSON.stringify(res.body)).toBe(row.expect[role]);
          if (row.expect[role] === 403) {
            expect(res.body.ok).toBe(false);
            expect(res.body.error.code).toBe("forbidden");
            expect(res.body.error.purge === true, "purge flag").toBe(row.purge?.includes(role) ?? false);
          }
        });
      }
    });
  }
});
