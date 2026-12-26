/** Typed client for the Mental Pro dashboard API (plan Appendix A). */

/** A failed API call, mapped from the `{ ok: false, error }` envelope. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Extra fields of the error envelope, such as the `project` an `origin_conflict` names. */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Account-level Pro state (Appendix F1). `grace`: ended, but pull still works until `grace_until`. */
export interface ProState {
  state: 'none' | 'active' | 'grace';
  source: string | null;
  ends_at: number | null;
  grace_until: number | null;
}

/** An account notice (Appendix F3). `detail` is whatever the server stored for the kind. */
export interface Notice {
  id: string;
  kind: string;
  at: number;
  detail: Record<string, unknown>;
  read: boolean;
  /** True when this browser session caused the notice (for example it approved the device). */
  by_this_session: boolean;
}

/** An open "Request access" ask for Pro. */
export interface AccessRequest {
  created_at: number;
  message: string | null;
}

export interface Me {
  account: {
    id: string;
    display_name: string | null;
    emails: { email: string; verified_at: number | null; is_primary: boolean }[];
  };
  entitlements: { feature: string; source: string; starts_at: number; ends_at: number | null }[];
  pro: ProState;
  /** Teams the account is in that have active Pro, also when the account has no Pro of its own. */
  team_pro: { id: string; name: string }[];
  notices: Notice[];
  access_request: AccessRequest | null;
  /** The GitHub user that signs in to this account. */
  github: { login: string } | null;
}

export interface DeviceRequest {
  name: string;
  platform: string;
  ip_prefix: string;
  country: string | null;
  created_at: number;
  expires_at: number;
  status: string;
}

/** The project a device code is bound to when it came from `mental join`. */
export interface JoinTarget {
  id: string;
  name: string;
  origins: string[];
}

export interface DeviceRequestResponse {
  request: DeviceRequest;
  /** Country of this browser's own request, or null when unknown. */
  viewer_country: string | null;
  /** Set when the code is tied to a join ticket. Appendix C does not place it; `deviceRequest` accepts it on `request` or at the top level. */
  project: JoinTarget | null;
}

export interface Device {
  id: string;
  name: string;
  platform: string;
  created_at: number;
  revoked_at: number | null;
  /** Null when a browser approved the device (Appendix F3). */
  approved_by_device_id: string | null;
  approved_by_name: string | null;
  /** Ids of the devices this one approved. */
  children: string[];
  /** When a copy of this device's token was caught (Appendix F7); null otherwise. */
  cloned_at: number | null;
}

export type TeamRole = 'owner' | 'admin' | 'member';
export type ProjectRole = 'maintainer' | 'member';
export type JoinPolicy = 'admin' | 'request';

/** One row of the Projects list: a personal project (`team` null) or a team project. */
export interface Project {
  id: string;
  name: string;
  kind: string;
  owner_type: string;
  origins: string[];
  created_at: number;
  team: { id: string; name: string } | null;
  /** People in the project. A personal project has one. */
  member_count: number;
  /** The viewer's role in the project; null for a personal project and for a team admin who has not joined it. */
  my_role: ProjectRole | null;
  team_role: TeamRole | null;
  join_policy: JoinPolicy;
}

/** The project page: the project, the viewer's standing in it and the members the viewer may see. */
export interface ProjectDetail {
  project: {
    id: string;
    name: string;
    kind: string;
    owner_type: string;
    join_policy: JoinPolicy;
    created_at: number;
    origins: string[];
    team: { id: string; name: string; pro: boolean } | null;
  };
  me: {
    project_role: ProjectRole | null;
    project_status: 'active' | 'requested' | 'removed' | null;
    team_role: TeamRole | null;
    /** May rename, change the join policy and add or remove members. */
    can_manage: boolean;
    can_delete: boolean;
    /** The owner of a personal repository project may move it to a team. */
    can_move: boolean;
  };
  members: { account_id: string; handle: string; email?: string; role: ProjectRole; status: string }[];
}

export interface TeamSummary {
  id: string;
  name: string;
  slug: string;
  role: TeamRole;
  /** Present when the server reports it. */
  pro?: boolean;
}

export interface TeamMember {
  account_id: string;
  handle: string;
  /** Present for admins only. */
  email?: string;
  role: TeamRole;
  status: string;
}

/** A team-owned project as listed on the team page. Appendix C leaves the fields open; `membership` is the viewer's own row. */
export interface TeamProject {
  id: string;
  name: string;
  origins: string[];
  join_policy: JoinPolicy;
  membership: { role: ProjectRole; status: string } | null;
  /** True for team owners, admins and the project's maintainers (they may rename). */
  can_manage?: boolean;
}

export type InviteStatus = 'pending' | 'accepted' | 'expired' | 'revoked';

export interface TeamInvite {
  id: string;
  email: string;
  role: 'admin' | 'member';
  status: InviteStatus;
  projects: string[];
  /** Ids of the team projects the invite also admits the person to. */
  project_ids: string[];
  expires_at: number | null;
}

export interface TeamDetail {
  team: { id: string; name: string; slug: string };
  /** Whether the team holds Pro (its own, or inherited from an owner). Null when the server did not say. */
  pro: boolean | null;
  /** The viewer's own team role. */
  role: TeamRole | null;
  members: TeamMember[];
  projects: TeamProject[];
  /** Admins only; absent for plain members. */
  invites: TeamInvite[] | null;
}

export interface AuditEntry {
  id: string;
  action: string;
  actor: string | null;
  target: string | null;
  created_at: number;
}

export interface ProjectMember {
  account_id: string;
  handle: string;
  role: ProjectRole;
  status: 'active' | 'requested' | string;
}

export interface InviteSummary {
  team_name: string;
  inviter_handle: string;
  email_masked: string;
  projects: string[];
  status: InviteStatus;
}

export interface AcceptResult {
  join_ticket: string;
  team: { id?: string; name?: string };
  projects: JoinTarget[];
  /** Ticket expiry in ms. Appendix C says 30 minutes but does not return it; the page assumes now + 30 minutes. */
  expires_at: number | null;
}

/** An organization whose repositories GitHub does not show Mental now. */
export interface RepositoryProblem {
  owner: string;
  reason: 'suspended' | 'sign_in';
  /** For `sign_in`: the organization's single sign-on page. */
  url: string | null;
}

/** One repository with the Mental app, or one own project. */
export interface Repository {
  /** Null while the repository is known only from an own project. */
  id: string | null;
  name: string;
  /** Null when the project is not a repository on GitHub. */
  app: 'installed' | 'suspended' | 'not_installed' | null;
  permission: 'read' | 'push' | 'admin' | null;
  archived: boolean;
  /** Why team sync is stopped; null when it is not. */
  frozen: 'new_owner' | 'app_removed' | 'deleted' | null;
  /** `on`: team sync is on and the viewer has not joined. Null when it is off. */
  team: 'on' | 'joined' | 'removed' | null;
  /** The viewer's own synced notes of this repository. */
  project: { id: string; name: string } | null;
  /** The repository where the viewer can still take shared notes back, when GitHub gives them no right on it now. */
  take_back: string | null;
}

export interface RepositoryList {
  /** `sign_in_again` and `unavailable` answer what Mental knew at `checked_at`. */
  status: 'current' | 'sign_in_again' | 'unavailable';
  checked_at: number | null;
  problems: RepositoryProblem[];
  /** True when GitHub has more repositories than Mental reads. */
  truncated: boolean;
  repositories: Repository[];
}

/** One line of the note list. `at` is an ISO time, or only a day (YYYY-MM-DD) for a journal entry. */
export interface NoteRow {
  key: string;
  kind: 'hop' | 'decision' | 'attention' | 'note';
  title: string;
  status: string | null;
  at: string;
}

/** One of the viewer's own notes. `sharing`: `team` when the team gets it, `private` when it is marked so, null when only the viewer has it. */
export interface OwnNote extends NoteRow {
  sharing: 'team' | 'private' | null;
}

/** A note that someone shares with the team. */
export interface TeamNote extends NoteRow {
  author: { id: string; name: string | null; me: boolean };
}

/** `next` is the `before` of the following page; null at the end. */
export interface NotePage<T> {
  notes: T[];
  next: number | null;
}

/** Someone in the team sync of a repository. Only admins get the removed ones. */
export interface TeamPerson {
  id: string;
  name: string | null;
  login: string | null;
  status: 'joined' | 'removed';
  joined_at: number;
  me: boolean;
}

/** The team sync of one repository, as the viewer finds it. */
export interface TeamSync {
  on: boolean;
  frozen: Repository['frozen'];
  archived: boolean;
  /** An admin turned it off, so only an admin turns it on again. */
  admin_lock: boolean;
  enabled: { at: number; by: string | null } | null;
  disabled: { at: number; by: string | null } | null;
  permission: 'push' | 'admin';
  /** The viewer's own standing; null when they never joined. */
  status: 'joined' | 'left' | 'removed' | null;
  /** What still has to reach the team, or to be removed from it. `reason` says what stops it. */
  waiting: { copies: number; withdrawals: number; reason: string | null } | null;
  plan: { active: boolean; grace_until: number | null };
  people: TeamPerson[];
}

async function request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', 'Could not reach the server.');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON body: handled below as a bad response.
  }
  const envelope = data as { ok?: boolean; error?: Record<string, unknown> } | null;
  if (!res.ok || envelope?.ok !== true) {
    const { code, message, ...extra } = envelope?.error ?? {};
    throw new ApiError(
      res.status,
      typeof code === 'string' ? code : 'bad_response',
      typeof message === 'string' ? message : `Request failed (${res.status}).`,
      extra,
    );
  }
  return data as T;
}

const post = (path: string, body?: unknown) => request<{ ok: true }>('POST', path, body);
const enc = encodeURIComponent;
const teamPath = (repository: string) => `/v1/dash/repositories/${enc(repository)}/team`;
/** A raw JSON envelope. Each mapper below narrows it into the typed shapes above. */
type Raw = Record<string, any>;

function toNotice(n: Raw): Notice {
  let detail: unknown = n.detail ?? n.detail_json ?? {};
  if (typeof detail === 'string') {
    try {
      detail = JSON.parse(detail);
    } catch {
      detail = {};
    }
  }
  return {
    id: n.id,
    kind: String(n.kind ?? ''),
    at: n.at ?? n.created_at ?? 0,
    detail: detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : {},
    read: n.read_at != null || n.read === true,
    by_this_session: n.by_this_session === true,
  };
}

/**
 * Maps the server's `{ active, source, ends_at, grace_until }` (Appendix F1) to the dashboard state:
 * active, else grace while `grace_until` is set, else none. A bare boolean (older servers) is accepted.
 */
function toProState(p: unknown): ProState | null {
  if (typeof p === 'boolean') return { state: p ? 'active' : 'none', source: null, ends_at: null, grace_until: null };
  if (!p || typeof p !== 'object') return null;
  const o = p as Raw;
  return {
    state: o.active === true ? 'active' : o.grace_until ? 'grace' : 'none',
    source: typeof o.source === 'string' ? o.source : null,
    ends_at: o.ends_at ?? null,
    grace_until: o.grace_until ?? null,
  };
}

/** Maps `GET /v1/dash/me`. When the server sends no `pro`, derives it from the entitlements. */
async function toMe(): Promise<Me> {
  const r = await request<Raw>('GET', '/v1/dash/me');
  const entitlements = (r.entitlements ?? []) as Me['entitlements'];
  const now = Date.now();
  const live = entitlements.find((e) => e.feature === 'pro' && e.starts_at <= now && (e.ends_at === null || e.ends_at > now));
  const pro = toProState(r.pro) ?? (live
    ? { state: 'active' as const, source: live.source, ends_at: live.ends_at, grace_until: null }
    : { state: 'none' as const, source: null, ends_at: null, grace_until: null });
  return {
    account: r.account,
    entitlements,
    pro,
    team_pro: Array.isArray(r.team_pro) ? (r.team_pro as Me['team_pro']) : [],
    notices: ((r.notices ?? []) as Raw[]).map(toNotice),
    access_request: r.access_request ?? null,
    github: r.github && typeof r.github.login === 'string' ? { login: r.github.login as string } : null,
  };
}

const core = {
  me: toMe,
  logout: () => post('/auth/logout'),
  /** Asks the maintainer for Pro. A repeat returns the request that is already open. */
  requestAccess: async (): Promise<AccessRequest> => (await request<Raw>('POST', '/v1/pro/access-request', {})).request as AccessRequest,
  revokeAllSessions: () => post('/v1/dash/sessions/revoke-all'),
  deviceRequest: async (userCode: string): Promise<DeviceRequestResponse> => {
    const r = await request<Raw>('GET', `/v1/dash/device?user_code=${enc(userCode)}`);
    const { project: nested, ...request_ } = r.request as Raw;
    return {
      request: request_ as DeviceRequest,
      viewer_country: r.viewer_country ?? null,
      project: (nested ?? r.project ?? null) as JoinTarget | null,
    };
  },
  approveDevice: (userCode: string) => post('/v1/dash/device/approve', { user_code: userCode }),
  denyDevice: (userCode: string) => post('/v1/dash/device/deny', { user_code: userCode }),
  devices: async (): Promise<{ devices: Device[] }> => {
    const r = await request<Raw>('GET', '/v1/dash/devices');
    return {
      devices: ((r.devices ?? []) as Raw[]).map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        created_at: d.created_at,
        revoked_at: d.revoked_at ?? null,
        approved_by_device_id: d.approved_by_device_id ?? null,
        approved_by_name: d.approved_by_name ?? null,
        children: Array.isArray(d.children) ? (d.children as string[]) : [],
        cloned_at: d.cloned_at ?? null,
      })),
    };
  },
  /** Revokes the device plus each id in `also` (the chosen children). */
  revokeDevice: (id: string, also: string[] = []) => post(`/v1/dash/devices/${encodeURIComponent(id)}/revoke`, { also }),
  revokeAllDevices: () => post('/v1/dash/devices/revoke-all', {}),
  renameDevice: (id: string, name: string) => post(`/v1/dash/devices/${encodeURIComponent(id)}/rename`, { name }),
  repositories: () => request<RepositoryList>('GET', '/v1/dash/repositories'),
  /** Asks GitHub now, also when the stored list is fresh. */
  refreshRepositories: () => request<RepositoryList>('POST', '/v1/dash/repositories/refresh', {}),
  /** Plain link, not fetch: it goes on to GitHub's install page, with the repository of `project` selected. */
  installUrl: (project?: string) => `/v1/dash/repositories/install${project ? `?project=${enc(project)}` : ''}`,
  /** With `older`, only the notes that the viewer can still share with the team they joined. */
  notes: (project: string, { before, older }: { before?: number; older?: boolean } = {}) => {
    const query = [older && 'older=1', before && `before=${before}`].filter(Boolean).join('&');
    return request<NotePage<OwnNote>>('GET', `/v1/dash/projects/${enc(project)}/notes${query && `?${query}`}`);
  },
  teamNotes: (repository: string, before?: number) => request<NotePage<TeamNote>>('GET', `${teamPath(repository)}/notes${before ? `?before=${before}` : ''}`),
  teamSync: async (repository: string) => (await request<{ team: TeamSync }>('GET', teamPath(repository))).team,
  turnTeamOn: (repository: string) => post(`${teamPath(repository)}/on`, {}),
  turnTeamOff: (repository: string, delete_notes: boolean) => post(`${teamPath(repository)}/off`, { delete_notes }),
  joinTeam: (repository: string) => post(`${teamPath(repository)}/join`, {}),
  /** With `withdraw`, what the viewer shared is taken back too. Also works after they left. */
  leaveTeamSync: (repository: string, withdraw: boolean) => post(`${teamPath(repository)}/leave`, { withdraw }),
  removePerson: (repository: string, account: string, delete_notes: boolean) => post(`${teamPath(repository)}/people/${enc(account)}/remove`, { delete_notes }),
  letBack: (repository: string, account: string) => post(`${teamPath(repository)}/people/${enc(account)}/let-back`, {}),
  /** Continues team sync under the new owner of the repository. */
  confirmOwner: (repository: string, start_empty: boolean) => post(`${teamPath(repository)}/confirm`, { start_empty }),
  shareNotes: (repository: string, keys: string[]) =>
    request<{ shared: string[]; refused: { key: string; reason: string }[] }>('POST', `${teamPath(repository)}/share`, { keys }),
  projects: async (): Promise<{ projects: Project[] }> => {
    const r = await request<Raw>('GET', '/v1/dash/projects');
    return {
      projects: ((r.projects ?? []) as Raw[]).map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
        owner_type: p.owner_type,
        origins: p.origins ?? [],
        created_at: p.created_at,
        team: p.team ?? null,
        member_count: typeof p.member_count === 'number' ? p.member_count : 1,
        my_role: p.my_role ?? null,
        team_role: p.team_role ?? null,
        join_policy: p.join_policy ?? 'admin',
      })),
    };
  },
  project: async (id: string): Promise<ProjectDetail> => {
    const r = await request<Raw>('GET', `/v1/dash/projects/${encodeURIComponent(id)}`);
    return { project: r.project, me: r.me, members: (r.members ?? []) as ProjectDetail['members'] };
  },
  /** Moves a personal repository project to a team. The project keeps its id and its synced data. */
  moveProject: (id: string, team_id: string) => post(`/v1/dash/projects/${encodeURIComponent(id)}/move`, { team_id }),
  createProject: (name: string, kind: 'repo' | 'personal') =>
    request<{ ok: true; project: { id: string; name: string; kind: string; owner_type: string } }>(
      'POST',
      '/v1/dash/projects',
      { name, kind },
    ),
  renameProject: (id: string, name: string) => post(`/v1/dash/projects/${encodeURIComponent(id)}/rename`, { name }),
  /** With `personal`, the server refuses when the project belongs to a team by now. */
  deleteProject: (id: string, confirm: string, personal: boolean) =>
    post(`/v1/dash/projects/${encodeURIComponent(id)}/delete`, { confirm, personal }),
  markNoticeRead: (id: string) => post(`/v1/dash/notices/${enc(id)}/read`, {}),
  /** Plain link, not fetch: the browser streams a large export straight to disk. */
  exportUrl: '/v1/dash/export',
  deleteAccount: () => post('/v1/dash/account/delete', { confirm: 'DELETE' }),
};

// --- M3: teams, invites, admission (plan Appendix C) ---

async function teamDetail(id: string): Promise<TeamDetail> {
  const r = await request<Raw>('GET', `/v1/dash/teams/${enc(id)}`);
  const team = r.team as Raw;
  const projectNames = new Map<string, string>(((r.projects ?? []) as Raw[]).map((p) => [p.id, p.name]));
  return {
    team: { id: team.id, name: team.name, slug: team.slug },
    pro: team.pro === undefined || team.pro === null ? null : toProState(team.pro)!.state === 'active',
    role: (team.role ?? r.role ?? null) as TeamRole | null,
    members: (r.members ?? []) as TeamMember[],
    projects: ((r.projects ?? []) as Raw[]).map((p) => ({
      id: p.id,
      name: p.name,
      origins: p.origins ?? [],
      join_policy: p.join_policy ?? 'admin',
      can_manage: Boolean(p.can_manage),
      // The server sends the viewer's own row as my_role / my_status.
      membership: p.membership ?? (p.my_status ? { role: (p.my_role ?? 'member') as ProjectRole, status: p.my_status } : null),
    })),
    invites: r.invites ? (r.invites as Raw[]).map((i) => toInvite(i, projectNames)) : null,
  };
}

function toInvite(i: Raw, projectNames: Map<string, string> = new Map()): TeamInvite {
  return {
    id: i.id,
    email: i.email ?? i.email_masked ?? '',
    role: i.role,
    status: i.status,
    // The server sends project_ids; show names when the team page knows them.
    projects: (i.projects ?? ((i.project_ids ?? []) as string[]).map((id) => projectNames.get(id) ?? id)) as string[],
    project_ids: (i.project_ids ?? []) as string[],
    expires_at: i.expires_at ?? null,
  };
}

/** `resend` may return a fresh link; Appendix C says only that it mails one. */
async function inviteAction(id: string, action: 'revoke' | 'resend'): Promise<{ link: string | null }> {
  const r = await request<Raw>('POST', `/v1/dash/invites/${enc(id)}/${action}`, {});
  return { link: (r.invite?.link ?? r.link ?? null) as string | null };
}

const teamApi = {
  setDisplayName: (display_name: string) => post('/v1/dash/account/name', { display_name }),
  teams: async (): Promise<{ teams: TeamSummary[] }> => {
    const r = await request<Raw>('GET', '/v1/dash/teams');
    return {
      teams: ((r.teams ?? []) as Raw[]).map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        role: t.role,
        ...(typeof t.pro === 'boolean' ? { pro: t.pro } : {}),
      })),
    };
  },
  createTeam: (name: string) => post('/v1/dash/teams', { name }),
  team: teamDetail,
  setMemberRole: (team: string, account: string, role: TeamRole) =>
    post(`/v1/dash/teams/${enc(team)}/members/${enc(account)}/role`, { role }),
  removeMember: (team: string, account: string) =>
    post(`/v1/dash/teams/${enc(team)}/members/${enc(account)}/remove`, {}),
  leaveTeam: (team: string) => post(`/v1/dash/teams/${enc(team)}/leave`, {}),
  audit: async (team: string): Promise<AuditEntry[]> => {
    const r = await request<Raw>('GET', `/v1/dash/audit?team=${enc(team)}`);
    return ((r.entries ?? r.audit ?? []) as Raw[]).map((e) => ({
      id: e.id,
      action: e.action,
      actor: e.actor ?? e.actor_handle ?? null,
      target: e.target ?? null,
      created_at: e.created_at ?? e.at,
    }));
  },
  createTeamProject: (team: string, name: string, origin?: string) =>
    post(`/v1/dash/teams/${enc(team)}/projects`, origin ? { name, origin } : { name }),
  createInvite: async (team: string, email: string, role: 'admin' | 'member', project_ids: string[]) => {
    const r = await request<Raw>('POST', `/v1/dash/teams/${enc(team)}/invites`, { email, role, project_ids });
    return { id: r.invite.id as string, link: r.invite.link as string };
  },
  revokeInvite: (id: string) => inviteAction(id, 'revoke'),
  resendInvite: (id: string) => inviteAction(id, 'resend'),
  admitProjectMember: (project: string, account_id: string, role: ProjectRole) =>
    post(`/v1/dash/projects/${enc(project)}/members`, { account_id, role }),
  removeProjectMember: (project: string, account: string) =>
    post(`/v1/dash/projects/${enc(project)}/members/${enc(account)}/remove`, {}),
  eraseProjectRecords: (project: string, account: string) =>
    request<{ ok: true; erased: number }>('POST', `/v1/dash/projects/${enc(project)}/members/${enc(account)}/erase-records`, {}),
  approveProjectMember: (project: string, account: string) =>
    post(`/v1/dash/projects/${enc(project)}/members/${enc(account)}/approve`, {}),
  setJoinPolicy: (project: string, join_policy: JoinPolicy) =>
    post(`/v1/dash/projects/${enc(project)}/join_policy`, { join_policy }),
  requestToJoin: (project: string) => post(`/v1/dash/projects/${enc(project)}/request`, {}),
  inviteSummary: async (code: string): Promise<InviteSummary> => {
    const r = await request<Raw>('GET', `/v1/invites/${enc(code)}`);
    return r.invite as InviteSummary;
  },
  acceptInvite: async (code: string): Promise<AcceptResult> => {
    const r = await request<Raw>('POST', `/v1/dash/invites/${enc(code)}/accept`, {});
    return {
      join_ticket: r.join_ticket,
      team: r.team ?? {},
      projects: ((r.projects ?? []) as Raw[]).map((p) => ({ id: p.id, name: p.name, origins: p.origins ?? [] })),
      expires_at: r.expires_at ?? null,
    };
  },
};

/** Every dashboard API call. */
export const api = { ...core, ...teamApi };
