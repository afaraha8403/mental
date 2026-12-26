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
  'GET /v1/dash/repositories': repositoryList(),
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

/** Installs a clipboard double and returns its `writeText` spy. */
export function stubClipboard(fail = false) {
  const writeText = vi.fn(async (_: string) => {
    if (fail) throw new Error('denied');
  });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return writeText;
}
