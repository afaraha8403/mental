import { describe, expect, it } from 'vitest';
import { api } from '../src/api';
import { mockApi, ok } from './helpers';

// Appendix F bodies, copied from what the service sends (service/src/dash.ts, identity.ts,
// entitlements.ts). The e2e suite checks the same fields against a real server.
describe('Appendix F server response shapes', () => {
  const DAY = 86_400_000;
  const ACCOUNT = { id: 'acc_1', display_name: null, emails: [{ email: 'ada@example.com', verified_at: 1, is_primary: 1 }] };

  it('maps pro { active, source, ends_at, grace_until } to active, grace and none', async () => {
    const meBody = (pro: object) => ok({ account: ACCOUNT, entitlements: [], pro, notices: [] });
    mockApi({ 'GET /v1/dash/me': meBody({ active: true, source: 'account', ends_at: null, grace_until: null }) });
    expect((await api.me()).pro).toEqual({ state: 'active', source: 'account', ends_at: null, grace_until: null });
    mockApi({ 'GET /v1/dash/me': meBody({ active: false, source: 'account', ends_at: 5, grace_until: 5 + 14 * DAY }) });
    expect((await api.me()).pro).toEqual({ state: 'grace', source: 'account', ends_at: 5, grace_until: 5 + 14 * DAY });
    mockApi({ 'GET /v1/dash/me': meBody({ active: false, source: 'account', ends_at: 5, grace_until: null }) });
    expect((await api.me()).pro.state).toBe('none');
    mockApi({ 'GET /v1/dash/me': meBody({ active: false, source: null, ends_at: null, grace_until: null }) });
    expect((await api.me()).pro.state).toBe('none');
  });

  it('reads unread notices { id, kind, at, detail } as unread', async () => {
    mockApi({
      'GET /v1/dash/me': ok({
        account: ACCOUNT,
        entitlements: [],
        pro: { active: false, source: null, ends_at: null, grace_until: null },
        notices: [{ id: 'ntc_1', kind: 'pro.lapsed', at: 99, detail: { grace_until: 5 } }],
      }),
    });
    const me = await api.me();
    expect(me.notices).toEqual([{ id: 'ntc_1', kind: 'pro.lapsed', at: 99, detail: { grace_until: 5 }, read: false, by_this_session: false }]);
  });

  it('reads device lineage: approved_by_device_id, approved_by_name and children (revoked included)', async () => {
    mockApi({
      'GET /v1/dash/devices': ok({
        devices: [
          { id: 'dev_a', name: 'a', platform: 'linux', created_at: 1, revoked_at: null, approved_by_device_id: null, approved_by_name: null, children: ['dev_b'] },
          { id: 'dev_b', name: 'b', platform: 'linux', created_at: 2, revoked_at: 9, approved_by_device_id: 'dev_a', approved_by_name: 'a', children: [] },
        ],
      }),
    });
    const { devices } = await api.devices();
    expect(devices[0]).toMatchObject({ approved_by_device_id: null, children: ['dev_b'] });
    expect(devices[1]).toMatchObject({ approved_by_device_id: 'dev_a', approved_by_name: 'a', revoked_at: 9 });
  });

  it('sends the revoke body { also } and accepts { ok, revoked: [...] }', async () => {
    const calls = mockApi({ 'POST /v1/dash/devices/dev_a/revoke': ok({ revoked: ['dev_a', 'dev_b'] }), 'POST /v1/dash/devices/revoke-all': ok({ revoked: 3 }) });
    await api.revokeDevice('dev_a', ['dev_b']);
    expect(calls.calls[0]!.body).toEqual({ also: ['dev_b'] });
    await api.revokeAllDevices();
  });
});
