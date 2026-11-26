/** Typed client for the Mental Pro dashboard API (plan Appendix A). */

/** A failed API call, mapped from the `{ ok: false, error }` envelope. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface Me {
  account: {
    id: string;
    display_name: string | null;
    emails: { email: string; verified_at: number | null; is_primary: boolean }[];
  };
  entitlements: { feature: string; source: string; starts_at: number; ends_at: number | null }[];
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
}

export interface Project {
  id: string;
  name: string;
  kind: string;
  owner_type: string;
  origins: string[];
  created_at: number;
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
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
  const envelope = data as { ok?: boolean; error?: { code?: unknown; message?: unknown } } | null;
  if (!res.ok || envelope?.ok !== true) {
    const e = envelope?.error;
    throw new ApiError(
      res.status,
      typeof e?.code === 'string' ? e.code : 'bad_response',
      typeof e?.message === 'string' ? e.message : `Request failed (${res.status}).`,
    );
  }
  return data as T;
}

const post = (path: string, body?: unknown) => request<{ ok: true }>('POST', path, body);

export const api = {
  me: () => request<{ ok: true } & Me>('GET', '/v1/dash/me'),
  login: (email: string) => post('/auth/login', { email }),
  verify: (token: string) =>
    request<{ ok: true; account: { id: string; email: string; created: boolean } }>('POST', '/auth/verify', { token }),
  linkInfo: (token: string) =>
    request<{ ok: true; email_masked: string }>('GET', `/auth/link-info?token=${encodeURIComponent(token)}`),
  logout: () => post('/auth/logout'),
  revokeAllSessions: () => post('/v1/dash/sessions/revoke-all'),
  deviceRequest: (userCode: string) =>
    request<{ ok: true } & DeviceRequestResponse>('GET', `/v1/dash/device?user_code=${encodeURIComponent(userCode)}`),
  approveDevice: (userCode: string) => post('/v1/dash/device/approve', { user_code: userCode }),
  denyDevice: (userCode: string) => post('/v1/dash/device/deny', { user_code: userCode }),
  devices: () => request<{ ok: true; devices: Device[] }>('GET', '/v1/dash/devices'),
  revokeDevice: (id: string) => post(`/v1/dash/devices/${encodeURIComponent(id)}/revoke`),
  renameDevice: (id: string, name: string) => post(`/v1/dash/devices/${encodeURIComponent(id)}/rename`, { name }),
  projects: () => request<{ ok: true; projects: Project[] }>('GET', '/v1/dash/projects'),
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
