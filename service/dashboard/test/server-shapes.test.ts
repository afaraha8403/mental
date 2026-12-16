import { describe, expect, it } from 'vitest';
import { api } from '../src/api';
import { fail, mockApi, ok } from './helpers';

// Bodies copied from the M3 server's actual responses (service/src/teams.ts,
// invites.ts). They guard against the dashboard drifting from the server.
describe('M3 server response shapes', () => {
  it('reads the viewer membership from my_role / my_status and names invite projects', async () => {
    mockApi({
      'GET /v1/dash/teams/team_1': ok({
        team: { id: 'team_1', name: 'Acme', slug: 'acme', role: 'admin', pro: true },
        members: [],
        projects: [
          { id: 'prj_a', name: 'App', join_policy: 'request', origins: ['github.com/acme/app'], my_role: 'maintainer', my_status: 'active', can_manage: true, members: 2 },
          { id: 'prj_b', name: 'Site', join_policy: 'admin', origins: [], my_role: null, my_status: null, can_manage: true, members: 1 },
        ],
        invites: [
          { id: 'inv_1', email: 'paul@example.com', role: 'member', project_ids: ['prj_a', 'prj_b'], status: 'pending', expires_at: 1, created_at: 0, invited_by: 'acc_1', inviter_handle: 'ali' },
        ],
      }),
    });
    const detail = await api.team('team_1');
    expect(detail.projects[0]!.membership).toEqual({ role: 'maintainer', status: 'active' });
    expect(detail.projects[1]!.membership).toBeNull();
    expect(detail.invites![0]!.projects).toEqual(['App', 'Site']);
  });

  it('reads audit timestamps from `at` and actors from actor_handle', async () => {
    mockApi({
      'GET /v1/dash/audit?team=team_1': ok({
        entries: [{ id: 'aud_1', at: 1700000000000, action: 'member.remove', target: 'acc_2', detail: null, actor_account_id: 'acc_1', actor_handle: 'ali' }],
      }),
    });
    const [entry] = await api.audit('team_1');
    expect(entry).toMatchObject({ created_at: 1700000000000, actor: 'ali', action: 'member.remove' });
  });
});

// Appendix F bodies, copied from what the service sends (service/src/dash.ts, identity.ts,
// entitlements.ts, teams.ts). The e2e suite checks the same fields against a real server.
describe('Appendix F server response shapes', () => {
  const DAY = 86_400_000;
  const ACCOUNT = { id: 'acc_1', display_name: null, emails: [{ email: 'ada@example.com', verified_at: 1, is_primary: 1 }] };

  it('maps pro { active, source, ends_at, grace_until } to active, grace and none', async () => {
    const meBody = (pro: object) => ok({ account: ACCOUNT, entitlements: [], pro, has_recovery_code: true, notices: [] });
    mockApi({ 'GET /v1/dash/me': meBody({ active: true, source: 'owner', ends_at: null, grace_until: null }) });
    expect((await api.me()).pro).toEqual({ state: 'active', source: 'owner', ends_at: null, grace_until: null });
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
        has_recovery_code: false,
        notices: [{ id: 'ntc_1', kind: 'email.added', at: 99, detail: { email: 'b@example.com' } }],
      }),
    });
    const me = await api.me();
    expect(me.has_recovery_code).toBe(false);
    expect(me.notices).toEqual([{ id: 'ntc_1', kind: 'email.added', at: 99, detail: { email: 'b@example.com' }, read: false, by_this_session: false }]);
  });

  it('maps team.pro from the object to a boolean for active only', async () => {
    const team = (pro: object) => ok({ team: { id: 't', name: 'A', slug: 'a', role: 'owner', pro }, members: [], projects: [], invites: [] });
    mockApi({ 'GET /v1/dash/teams/t': team({ active: true, source: 'owner', ends_at: null, grace_until: null }) });
    expect((await api.team('t')).pro).toBe(true);
    mockApi({ 'GET /v1/dash/teams/t': team({ active: false, source: 'team', ends_at: 1, grace_until: 2 }) });
    expect((await api.team('t')).pro).toBe(false);
    mockApi({ 'GET /v1/dash/teams/t': team({ active: false, source: null, ends_at: null, grace_until: null }) });
    expect((await api.team('t')).pro).toBe(false);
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

  it('takes recovery_code at the top level of verify, regenerate and recover', async () => {
    mockApi({
      'POST /auth/verify': ok({ account: { id: 'acc_1', email: 'a@example.com', created: true }, recovery_code: 'mtl_rec_x' }),
      'POST /v1/dash/account/recovery-code': ok({ recovery_code: 'mtl_rec_y' }),
      'POST /auth/recover': ok({ account: { id: 'acc_1' }, recovery_code: 'mtl_rec_z' }),
    });
    expect((await api.verify('t')).recovery_code).toBe('mtl_rec_x');
    expect(await api.regenerateRecoveryCode()).toBe('mtl_rec_y');
    expect(await api.recover('c')).toBe('mtl_rec_z');
  });

  it('verify without account.created carries no recovery code', async () => {
    mockApi({ 'POST /auth/verify': ok({ account: { id: 'acc_1', email: 'a@example.com', created: false } }) });
    expect((await api.verify('t')).recovery_code).toBeNull();
  });

  it.each([
    [401, 'unauthorized'],
    [400, 'bad_request'],
    [429, 'rate_limited'],
  ])('maps a recover failure %i to ApiError %s', async (status, code) => {
    mockApi({ 'POST /auth/recover': fail(status, code) });
    await expect(api.recover('c')).rejects.toMatchObject({ status, code });
  });
});
