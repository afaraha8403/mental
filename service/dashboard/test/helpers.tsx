import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { App } from '../src/App';

export interface Call {
  method: string;
  path: string;
  body: unknown;
  init: RequestInit;
}

type Handler = { status: number; body: unknown } | ((call: Call) => { status: number; body: unknown });

/** Realistic Appendix A envelopes. */
export const ok = (extra: object = {}, status = 200) => ({ status, body: { ok: true, ...extra } });
export const fail = (status: number, code: string, message = code) => ({
  status,
  body: { ok: false, error: { code, message } },
});

export const NOW = Date.now();

export const ME = {
  account: {
    id: 'acc_aaaaaaaaaaaaaaaaaaaa',
    display_name: null,
    emails: [{ email: 'ada@example.com', verified_at: NOW - 1000, is_primary: true }],
  },
  entitlements: [{ feature: 'pro', source: 'grant', starts_at: NOW - 86_400_000, ends_at: null }],
};

export const DEVICES = [
  { id: 'dev_aaaaaaaaaaaaaaaaaaaa', name: 'work-laptop', platform: 'linux', created_at: NOW - 86_400_000, revoked_at: null },
  { id: 'dev_bbbbbbbbbbbbbbbbbbbb', name: 'old-mac', platform: 'darwin', created_at: NOW - 9 * 86_400_000, revoked_at: NOW - 3_600_000 },
];

export const DEVICE_REQUEST = {
  name: 'ada-desktop',
  platform: 'linux',
  ip_prefix: '203.0.113.0/24',
  country: 'CA',
  created_at: NOW - 60_000,
  expires_at: NOW + 540_000,
  status: 'pending',
};

export const PROJECTS = [
  {
    id: 'prj_aaaaaaaaaaaaaaaaaaaa',
    name: 'mental',
    kind: 'repo',
    owner_type: 'account',
    origins: ['github.com/balacode/mental'],
    created_at: NOW - 5 * 86_400_000,
  },
  { id: 'prj_bbbbbbbbbbbbbbbbbbbb', name: 'Personal', kind: 'personal', owner_type: 'account', origins: [], created_at: NOW - 86_400_000 },
];

/** `GET /v1/dash/repositories`: two repositories, the first with synced notes. */
export const REPOSITORIES = [
  { id: 'repo_aaaaaaaaaaaaaaaaaaaa', name: 'balacode/mental', app: 'installed', permission: 'admin', archived: false, frozen: null, team: null, project: { id: PROJECTS[0]!.id, name: 'mental' }, take_back: null },
  { id: 'repo_bbbbbbbbbbbbbbbbbbbb', name: 'acme/app', app: 'installed', permission: 'push', archived: false, frozen: null, team: null, project: null, take_back: null },
];
export const repositoryList = (repositories: object[] = REPOSITORIES, extra: object = {}) =>
  ok({ status: 'current', checked_at: NOW - 60_000, problems: [], truncated: false, repositories, ...extra });

/** Signed-in routes. Spread into `mockApi` and override per test. */
export const signedIn: Record<string, Handler> = {
  'GET /v1/dash/me': ok(ME),
  'GET /v1/dash/devices': ok({ devices: DEVICES }),
  'GET /v1/dash/projects': ok({ projects: PROJECTS }),
  'GET /v1/dash/repositories': repositoryList(),
  'GET /v1/dash/teams': ok({ teams: [] }),
};

/** Replaces global fetch with a route table keyed `"METHOD /path?query"`. Unmatched calls fail the test. */
export function mockApi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const call = { method, path, body, init };
    calls.push(call);
    const route = routes[`${method} ${path}`];
    if (!route) throw new Error(`Unmocked request: ${method} ${path}`);
    const { status, body: payload } = typeof route === 'function' ? route(call) : route;
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    calls,
    count: (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path).length,
  };
}

/** Renders the whole app at `path`. */
export function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

// --- M3 fixtures (Appendix C envelopes) ---

export const TEAM_ID = 'team_aaaaaaaaaaaaaaaaaaaa';
export const TEAM_PROJECT_ID = 'prj_tttttttttttttttttttt';
export const ADA = 'acc_aaaaaaaaaaaaaaaaaaaa'; // the signed-in user in ME
export const BOB = 'acc_bbbbbbbbbbbbbbbbbbbb';
export const CY = 'acc_cccccccccccccccccccc';

type Role = 'owner' | 'admin' | 'member';

/** `GET /v1/dash/teams/:id`. `viewer` is the signed-in user's team role; ada holds it. */
export function teamDetail(viewer: Role, extra: { ownerBob?: boolean; invites?: object[] | null; projects?: object[] } = {}) {
  const admin = viewer !== 'member';
  const member = (account_id: string, handle: string, email: string, role: Role) => ({
    account_id,
    handle,
    ...(admin ? { email } : {}),
    role,
    status: 'active',
  });
  return ok({
    team: { id: TEAM_ID, name: 'Acme', slug: 'acme', role: viewer },
    members: [
      member(ADA, 'ada', 'ada@example.com', viewer),
      member(BOB, 'bob', 'bob@example.com', extra.ownerBob ? 'owner' : 'admin'),
      member(CY, 'cy', 'cy@example.com', 'member'),
    ],
    projects: extra.projects ?? [
      { id: TEAM_PROJECT_ID, name: 'acme-app', origins: ['github.com/acme/app'], join_policy: 'admin', membership: null },
    ],
    ...(admin ? { invites: extra.invites ?? [] } : {}),
  });
}

export const teamsList = ok({ teams: [{ id: TEAM_ID, name: 'Acme', slug: 'acme', role: 'owner' }] });

/** Installs a clipboard double and returns its `writeText` spy. */
export function stubClipboard(fail = false) {
  const writeText = vi.fn(async (_: string) => {
    if (fail) throw new Error('denied');
  });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return writeText;
}

export interface PM {
  account_id: string;
  handle: string;
  email?: string;
  role: 'maintainer' | 'member';
  status: string;
}

/**
 * `GET /v1/dash/projects/:id` for a team project as `viewer` (ada's team role) sees it. `projectRole`
 * is ada's own project role (null: not in the project). Managers (owner, admin, maintainer) get all
 * non-removed rows with emails; others only the active rows without emails.
 */
export function projectDetail(
  viewer: Role,
  o: { projectRole?: 'maintainer' | 'member' | null; status?: 'active' | 'requested' | null; members?: PM[]; join_policy?: 'admin' | 'request'; origins?: string[]; pro?: boolean } = {},
) {
  const projectRole = o.projectRole === undefined ? null : o.projectRole;
  const status = o.status === undefined ? (projectRole ? 'active' : null) : o.status;
  const manage = viewer !== 'member' || (projectRole === 'maintainer' && status === 'active');
  const members = o.members ?? [];
  return ok({
    project: {
      id: TEAM_PROJECT_ID,
      name: 'acme-app',
      kind: 'repo',
      owner_type: 'team',
      join_policy: o.join_policy ?? 'admin',
      created_at: NOW - 86_400_000,
      origins: o.origins ?? ['github.com/acme/app'],
      team: { id: TEAM_ID, name: 'Acme', pro: o.pro ?? true },
    },
    me: {
      project_role: projectRole,
      project_status: status,
      team_role: viewer,
      can_manage: manage,
      can_delete: viewer !== 'member',
      can_move: false,
    },
    members: members.filter((m) => (manage ? m.status !== 'removed' : status === 'active' && m.status === 'active')).map((m) => (manage ? m : { ...m, email: undefined })),
  });
}

/** `GET /v1/dash/projects/:id` for ada's own project (personal when `kind` is repo, a repository project). */
export function personalProjectDetail(kind: 'repo' | 'personal' = 'repo') {
  return ok({
    project: {
      id: 'prj_aaaaaaaaaaaaaaaaaaaa',
      name: kind === 'repo' ? 'mental' : 'Personal',
      kind,
      owner_type: 'account',
      join_policy: 'admin',
      created_at: NOW - 5 * 86_400_000,
      origins: kind === 'repo' ? ['github.com/balacode/mental'] : [],
      team: null,
    },
    me: { project_role: null, project_status: null, team_role: null, can_manage: true, can_delete: true, can_move: kind === 'repo' },
    members: [],
  });
}
