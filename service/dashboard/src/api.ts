/** Typed client for the Mental Pro dashboard API (plan Appendix A). */

/** A failed API call, mapped from the `{ ok: false, error }` envelope. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Extra fields of the error envelope, such as the `project` an `origin_conflict` names. */
    readonly extra: Record<string, unknown> = {},
    /** Names the line of this request in the server's log. */
    readonly requestId: string | null = null,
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
  /** Repositories with an active plan of their own that the person can push to. */
  repository_pro: { id: string; name: string }[];
  notices: Notice[];
  access_request: AccessRequest | null;
  /** The GitHub user that signs in to this account. */
  github: { login: string; avatar: string | null } | null;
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

export interface DeviceRequestResponse {
  request: DeviceRequest;
  /** Country of this browser's own request, or null when unknown. */
  viewer_country: string | null;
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
  /** When it last used its token, to within ten minutes; null for never. */
  last_seen_at: number | null;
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
  /** The profile picture of the owner, when Mental has seen the repository on GitHub. */
  avatar: string | null;
  /** The icon that the CLI found in the repository. */
  icon: string | null;
  /** Where the code is, as `host/path`. Null for a project without a remote. */
  origin: string | null;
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

/** Someone whose notes or work the viewer sees. */
export interface Person {
  id: string;
  /** Null for someone who deleted their account. */
  name: string | null;
  avatar: string | null;
  me: boolean;
}

export type NoteKind = 'hop' | 'decision' | 'attention' | 'note';

/** One line of a list of notes. `at` is an ISO time, or only a day (YYYY-MM-DD) for a journal entry. */
export interface NoteRow {
  key: string;
  kind: NoteKind;
  title: string;
  status: string | null;
  at: string;
  /** When it was written, in milliseconds. */
  written_at: number;
  tags: string[];
  /** Of an attention item: `question`, `concern`, `direction` or `thread`. */
  topic: string | null;
  /** The first words of the text, or in a search the words around the first match. */
  excerpt: string;
}

/** `team`: the team gets it, `earlier`: the team still has the version from before the viewer left or was removed, `private`: marked so, null: only the viewer has it. */
export type Sharing = 'team' | 'earlier' | 'private' | null;

/** One of the viewer's own notes. */
export interface OwnNote extends NoteRow {
  sharing: Sharing;
}

/** A repository, as other data names it. `id` is the one in the address of its page. */
export interface Place {
  id: string;
  name: string;
  /** The profile picture of the owner. */
  avatar: string | null;
  /** The icon that the CLI found in the repository. */
  icon: string | null;
  /** Where the code is, as `host/path`. */
  origin: string | null;
}

/** A note of any repository. */
export interface FeedNote extends NoteRow {
  author: Person;
  repository: Place;
  /** The repository whose team shares it, or null for one of the viewer's own. */
  team: string | null;
  /** Only on the viewer's own notes in {@link api.feed}. */
  sharing?: Sharing;
}

/** A note with its text. */
export interface NoteText {
  note: NoteRow & { author?: Person; sharing?: Sharing };
  /** Markdown. */
  text: string;
  /** The app that wrote it. */
  via: string | null;
  paths: string[];
  /** Of a journal entry: the next step. */
  resume: string | null;
}

/** `next` is the `before` of the following page; null at the end. */
export interface NotePage<T> {
  notes: T[];
  next: string | null;
}

/** A team sync that the viewer is in, but whose notes cannot be read now. `reason` is a refusal of the server without its `team_`. */
export interface MissingTeam {
  id: string;
  name: string;
  reason: string;
}

/** What narrows a list of notes. `in`: a repository, `by`: an author. */
export interface NoteFilter {
  in?: string;
  by?: string;
  q?: string;
  kind?: string;
  status?: string;
  tag?: string;
}

export interface FeedPage extends NotePage<FeedNote> {
  /** What there is to filter by, before the filter. */
  summary: {
    total: number;
    kinds: Record<string, number>;
    statuses: Record<string, number>;
    tags: { tag: string; count: number }[];
    people: (Person & { count: number })[];
  };
  missing: MissingTeam[];
}

/** What someone works on now, as their computer said last. */
export interface Working {
  text: string | null;
  branch: string | null;
  via: string | null;
  at: number;
}

/** A repository on the start page. */
export interface PlaceSummary extends Place {
  total: number;
  open: number;
  /** When something was synced last. */
  last_at: number | null;
  /** Notes written on each day (YYYY-MM-DD) of the last 12 weeks that has any. */
  days: Record<string, number>;
  /** How many notes there are of each kind. */
  kinds: Partial<Record<NoteKind, number>>;
  latest: FeedNote | null;
  people: Person[];
}

/** What happened in everything the viewer syncs, and in every team they are in. */
export interface Home {
  repositories: PlaceSummary[];
  recent: FeedNote[];
  open: { total: number; notes: FeedNote[] };
  working: (Working & { person: Person; repository: Place })[];
  missing: MissingTeam[];
}

/** Someone in the team sync of a repository. Only admins get the removed ones. */
export interface TeamPerson {
  id: string;
  name: string | null;
  login: string | null;
  avatar: string | null;
  status: 'joined' | 'removed';
  joined_at: number;
  me: boolean;
  /** Null when they said nothing in the last days, or when the viewer has not joined. */
  working: Working | null;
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
      res.headers.get('x-request-id'),
    );
  }
  return data as T;
}

const post = (path: string, body?: unknown) => request<{ ok: true }>('POST', path, body);
const enc = encodeURIComponent;
/** The query of an address, without what has no value. */
export function query(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams(Object.entries(values).filter((v): v is [string, string] => !!v[1]));
  return params.size > 0 ? `?${params}` : '';
}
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
    repository_pro: Array.isArray(r.repository_pro) ? (r.repository_pro as Me['repository_pro']) : [],
    notices: ((r.notices ?? []) as Raw[]).map(toNotice),
    access_request: r.access_request ?? null,
    github: r.github && typeof r.github.login === 'string' ? { login: r.github.login as string, avatar: r.github.avatar ?? null } : null,
  };
}

/** Every dashboard API call. */
export const api = {
  me: toMe,
  logout: () => post('/auth/logout'),
  /** Asks the maintainer for Pro. A repeat returns the request that is already open. */
  requestAccess: async (): Promise<AccessRequest> => (await request<Raw>('POST', '/v1/pro/access-request', {})).request as AccessRequest,
  revokeAllSessions: () => post('/v1/dash/sessions/revoke-all'),
  deviceRequest: async (userCode: string): Promise<DeviceRequestResponse> => {
    const r = await request<Raw>('GET', `/v1/dash/device?user_code=${enc(userCode)}`);
    return { request: r.request as DeviceRequest, viewer_country: r.viewer_country ?? null };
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
        last_seen_at: d.last_seen_at ?? null,
      })),
    };
  },
  /** Revokes the device plus each id in `also` (the chosen children). */
  revokeDevice: (id: string, also: string[] = []) => post(`/v1/dash/devices/${encodeURIComponent(id)}/revoke`, { also }),
  revokeAllDevices: () => post('/v1/dash/devices/revoke-all', {}),
  renameDevice: (id: string, name: string) => post(`/v1/dash/devices/${encodeURIComponent(id)}/rename`, { name }),
  repositories: () => request<RepositoryList>('GET', '/v1/dash/repositories'),
  /** What an address names: `id` is a repository, an own project, or a teammate's project. `project` is the own one. */
  openRepository: (id: string) => request<{ repository: string | null; project: string | null }>('GET', `/v1/dash/repositories/${enc(id)}`),
  /** Where the team has the note `key` of a teammate's project `project`. */
  sharedNote: (project: string, key: string) => request<{ repository: string; author: string; key: string }>('GET', `/v1/dash/projects/${enc(project)}/note/team?key=${enc(key)}`),
  /** Asks GitHub now, also when the stored list is fresh. */
  refreshRepositories: () => request<RepositoryList>('POST', '/v1/dash/repositories/refresh', {}),
  /** Plain link, not fetch: it goes on to GitHub's install page, with the repository of `project` selected. */
  installUrl: (project?: string) => `/v1/dash/repositories/install${project ? `?project=${enc(project)}` : ''}`,
  home: () => request<Home>('GET', '/v1/dash/home'),
  /** The notes of every repository of the viewer, the last written first. */
  feed: (filter: NoteFilter, before?: string) => request<FeedPage>('GET', `/v1/dash/notes${query({ ...filter, before })}`),
  /** The viewer's own notes that they can still share with the team they joined. */
  olderNotes: (project: string, before?: string) => request<NotePage<OwnNote>>('GET', `/v1/dash/projects/${enc(project)}/notes${query({ older: '1', before })}`),
  note: (project: string, key: string) => request<NoteText>('GET', `/v1/dash/projects/${enc(project)}/note${query({ key })}`),
  teamNote: (repository: string, author: string, key: string) => request<NoteText>('GET', `${teamPath(repository)}/note${query({ author, key })}`),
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
  deleteProject: (id: string, confirm: string) => post(`/v1/dash/projects/${enc(id)}/delete`, { confirm }),
  markNoticeRead: (id: string) => post(`/v1/dash/notices/${enc(id)}/read`, {}),
  /** Plain link, not fetch: the browser streams a large export straight to disk. */
  exportUrl: '/v1/dash/export',
  setDisplayName: (display_name: string) => post('/v1/dash/account/name', { display_name }),
  /** `finished` is false when the account is closed but the server still has to delete some of its data. */
  deleteAccount: () => request<{ finished: boolean }>('POST', '/v1/dash/account/delete', { confirm: 'DELETE' }),
};
