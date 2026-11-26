import { describe, expect, it } from 'vitest';
import { api } from '../src/api';
import { mockApi, ok } from './helpers';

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
