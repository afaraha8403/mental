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
  has_recovery_code: boolean;
  notices: Notice[];
  access_request: AccessRequest | null;
  /** The GitHub user linked to this account, or null when none is linked. */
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
/** A raw JSON envelope. Each mapper below narrows it into the typed shapes above. */
type Raw = Record<string, any>;


function recoveryCode(r: Raw): string | null {
  const c = r.recovery_code ?? r.account?.recovery_code;
  return typeof c === 'string' && c ? c : null;
}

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
    has_recovery_code: Boolean(r.has_recovery_code),
    team_pro: Array.isArray(r.team_pro) ? (r.team_pro as Me['team_pro']) : [],
    notices: ((r.notices ?? []) as Raw[]).map(toNotice),
    access_request: r.access_request ?? null,
    github: r.github && typeof r.github.login === 'string' ? { login: r.github.login as string } : null,
  };
}

const core = {
  me: toMe,
  login: (email: string) => post('/auth/login', { email }),
  /** `recovery_code` is set once, when the sign-in created the account. */
  verify: async (token: string) => {
    const r = await request<Raw>('POST', '/auth/verify', { token });
    return { account: r.account as { id: string; email: string; created: boolean }, recovery_code: recoveryCode(r) };
  },
  /** `same_account`: null = this browser has no session, false = a different account, true = the same account. */
  linkInfo: (token: string) =>
    request<{ ok: true; email_masked: string; same_account: boolean | null }>(
      'GET',
      `/auth/link-info?token=${enc(token)}`,
    ),
  logout: () => post('/auth/logout'),
  /** Asks the maintainer for Pro. A repeat returns the request that is already open. */
  requestAccess: async (): Promise<AccessRequest> => (await request<Raw>('POST', '/v1/pro/access-request', {})).request as AccessRequest,
  revokeAllSessions: () => post('/v1/dash/sessions/revoke-all'),
  /** Starts linking GitHub to the signed-in account. Returns the GitHub address to open. Fails with `reauth_required` when the session is older than 15 minutes. */
  githubLinkStart: async (): Promise<{ url: string }> => ({ url: (await request<Raw>('POST', '/v1/dash/github/link', {})).url as string }),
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
  deleteProject: (id: string, confirm: string) =>
    post(`/v1/dash/projects/${encodeURIComponent(id)}/delete`, { confirm }),
  /** Plain link, not fetch: the browser streams a large export straight to disk. */
  exportUrl: '/v1/dash/export',
  deleteAccount: () => post('/v1/dash/account/delete', { confirm: 'DELETE' }),
};

// --- M3: teams, invites, admission (plan Appendix C) ---

/** Clipboard-safe sign-in link. Appendix C does not name the field; `link` matches the invite response, `url` is accepted too. */
async function loginLink(): Promise<{ link: string; expires_at: number | null }> {
  const r = await request<Raw>('POST', '/v1/dash/login-link', {});
  return { link: String(r.link ?? r.url ?? ''), expires_at: r.expires_at ?? null };
}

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
  loginLink,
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

// --- Appendix F: emails, recovery code, notices ---

const identityApi = {
  /** Same answer whether or not the address belongs to someone else, so the page never learns which. */
  addEmail: (email: string) => post('/v1/dash/account/emails', { email }),
  makePrimary: (email: string) => post('/v1/dash/account/emails/primary', { email }),
  removeEmail: (email: string) => request<{ ok: true }>('DELETE', `/v1/dash/account/emails?email=${enc(email)}`),
  verifyEmail: (token: string) => post('/auth/verify-email', { token }),
  regenerateRecoveryCode: async (): Promise<string> => {
    const code = recoveryCode(await request<Raw>('POST', '/v1/dash/account/recovery-code', {}));
    if (!code) throw new ApiError(200, 'bad_response', 'The server did not return a recovery code.');
    return code;
  },
  /** Signs in with the code and returns the replacement code, which the user must save. */
  recover: async (code: string): Promise<string> => {
    const next = recoveryCode(await request<Raw>('POST', '/auth/recover', { code }));
    if (!next) throw new ApiError(200, 'bad_response', 'The server did not return a new recovery code.');
    return next;
  },
  markNoticeRead: (id: string) => post(`/v1/dash/notices/${enc(id)}/read`, {}),
};

// --- Appendix F8: passkeys ---

/** A registered passkey. The server never returns the public key. */
export interface Passkey {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

const passkeyApi = {
  passkeys: async (): Promise<Passkey[]> => {
    const r = await request<Raw>('GET', '/v1/dash/passkeys');
    return ((r.passkeys ?? []) as Raw[]).map((p) => ({
      id: p.id,
      name: p.name,
      created_at: p.created_at,
      last_used_at: p.last_used_at ?? null,
    }));
  },
  /** Registration options for `navigator.credentials.create`, as WebAuthn JSON. */
  passkeyRegisterOptions: async (): Promise<unknown> => (await request<Raw>('POST', '/v1/dash/passkeys/register/options', {})).options,
  passkeyRegisterVerify: (name: string, response: unknown) => post('/v1/dash/passkeys/register/verify', { name, response }),
  renamePasskey: (id: string, name: string) => post(`/v1/dash/passkeys/${enc(id)}/rename`, { name }),
  removePasskey: (id: string) => request<{ ok: true }>('DELETE', `/v1/dash/passkeys/${enc(id)}`),
  /** Usernameless sign-in options plus the id of the challenge they carry. */
  passkeySignInOptions: async (): Promise<{ challengeId: string; options: unknown }> => {
    const r = await request<Raw>('POST', '/auth/passkey/options', {});
    return { challengeId: String(r.challengeId), options: r.options };
  },
  passkeySignInVerify: (challengeId: string, response: unknown) => post('/auth/passkey/verify', { challengeId, response }),
};

// --- Appendix F9: account merge ---

/** What a merge would move (`GET /v1/dash/account/merge/preview`). */
export interface MergePreview {
  from: {
    emails: { email: string; verified_at: number | null }[];
    devices: { id: string; name: string; platform: string | null; revoked: boolean }[];
    projects: { id: string; name: string; kind: string }[];
    /** `role` is the other account's role, `becomes` the role the merged account holds. */
    teams: { id: string; name: string; role: TeamRole; becomes: TeamRole; already_member: boolean }[];
    entitlements: number;
    invites_revoked: number;
    display_name: string | null;
  };
  into: { emails: string[] };
}

const mergeApi = {
  /** Same answer whether or not the address belongs to another account, so the page never learns which. */
  startMerge: (email: string) => post('/v1/dash/account/merge/start', { email }),
  mergePreview: async (token: string): Promise<MergePreview> => {
    const r = await request<Raw>('GET', `/v1/dash/account/merge/preview?token=${enc(token)}`);
    return { from: r.from, into: r.into } as MergePreview;
  },
  confirmMerge: async (token: string) => {
    const r = await request<Raw>('POST', '/auth/merge/confirm', { token });
    const m = (r.merged ?? {}) as Raw;
    return {
      account: r.account as { id: string },
      merged: {
        emails: Array.isArray(m.emails) ? (m.emails as unknown[]).length : Number(m.emails ?? 0),
        devices: Number(m.devices ?? 0),
        projects: Number(m.projects ?? 0),
        teams: Number(m.teams ?? 0),
      },
    };
  },
};

/** Every dashboard API call. */
export const api = { ...core, ...teamApi, ...identityApi, ...passkeyApi, ...mergeApi };
