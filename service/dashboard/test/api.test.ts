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

  it('error envelopes keep their extra fields, such as the page a sign_in refusal names', async () => {
    mockApi({ 'GET /v1/dash/repositories/repo_a/team': { status: 409, body: { ok: false, error: { code: 'team_sign_in', message: 'sign in', url: 'https://github.com/orgs/acme/sso' } } } });
    await expect(api.teamSync('repo_a')).rejects.toMatchObject({ status: 409, code: 'team_sign_in', extra: { url: 'https://github.com/orgs/acme/sso' } });
  });
});
