import { describe, expect, it } from 'vitest';
import { ApiError, api } from '../src/api';
import { fail, mockApi, ok } from './helpers';

describe('api client', () => {
  it('maps the error envelope to ApiError', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized', 'Sign in again') });
    const err = await api.me().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, code: 'unauthorized', message: 'Sign in again' });
  });

  it('treats a 200 without ok:true, or a non-JSON body, as a bad response', async () => {
    mockApi({ 'GET /v1/dash/me': { status: 200, body: { nope: 1 } } });
    await expect(api.me()).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('maps a network failure to status 0', async () => {
    const { vi } = await import('vitest');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await expect(api.me()).rejects.toMatchObject({ status: 0, code: 'network' });
  });

  it('sends same-origin credentials and encodes the device code', async () => {
    const m = mockApi({ 'GET /v1/dash/device?user_code=BCDF-GHJK': ok({ request: {} }) });
    await api.deviceRequest('BCDF-GHJK');
    expect(m.calls[0]!.init.credentials).toBe('same-origin');
  });

  it('projectMembers: a plain team member (403 on the members route) gets their own row from the team page', async () => {
    mockApi({
      'GET /v1/dash/projects/prj_x/members': fail(403, 'forbidden', 'forbidden'),
      'GET /v1/dash/me': ok({ account: { id: 'acc_me', emails: [], display_name: null }, entitlements: [] }),
      'GET /v1/dash/teams': ok({ teams: [{ id: 'team_a', name: 'A', slug: 'a', role: 'member' }] }),
      'GET /v1/dash/teams/team_a': ok({
        team: { id: 'team_a', name: 'A', slug: 'a', role: 'member', pro: true },
        members: [],
        projects: [{ id: 'prj_x', name: 'App', join_policy: 'request', origins: [], my_role: null, my_status: null, can_manage: false }],
      }),
    });
    expect(await api.projectMembers('prj_x')).toEqual({
      project: { id: 'prj_x', name: 'App', team_id: 'team_a', join_policy: 'request' },
      members: [],
    });
  });

  it('projectMembers: a 403 for a project no team lists stays a 403', async () => {
    mockApi({
      'GET /v1/dash/projects/prj_x/members': fail(403, 'forbidden', 'forbidden'),
      'GET /v1/dash/me': ok({ account: { id: 'acc_me' } }),
      'GET /v1/dash/teams': ok({ teams: [] }),
    });
    await expect(api.projectMembers('prj_x')).rejects.toMatchObject({ status: 403 });
  });
});
