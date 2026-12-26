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

  it('projects: fills in the fields an older server does not send', async () => {
    mockApi({ 'GET /v1/dash/projects': ok({ projects: [{ id: 'prj_x', name: 'App', kind: 'repo', owner_type: 'account', created_at: 1 }] }) });
    expect((await api.projects()).projects).toEqual([
      { id: 'prj_x', name: 'App', kind: 'repo', owner_type: 'account', origins: [], created_at: 1, team: null, member_count: 1, my_role: null, team_role: null, join_policy: 'admin' },
    ]);
  });

  it('error envelopes keep their extra fields, such as the project an origin_conflict names', async () => {
    mockApi({ 'POST /v1/dash/projects/prj_x/move': { status: 409, body: { ok: false, error: { code: 'origin_conflict', message: 'taken', project: { id: 'prj_y', name: 'Y' } } } } });
    await expect(api.moveProject('prj_x', 'team_a')).rejects.toMatchObject({ status: 409, code: 'origin_conflict', extra: { project: { id: 'prj_y', name: 'Y' } } });
  });
});
