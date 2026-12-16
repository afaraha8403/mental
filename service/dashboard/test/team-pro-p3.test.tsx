import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEVICES, ME, mockApi, ok, renderAt, signedIn } from './helpers';

const pro = (active: boolean) => ({ active, source: active ? 'account' : null, ends_at: null, grace_until: null });
const me = (extra: object = {}) => ok({ ...ME, entitlements: [], pro: pro(false), team_pro: [], has_recovery_code: true, notices: [], access_request: null, ...extra });
const status = () => screen.getByRole('group', { name: 'Account status' });
const idle = { 'GET /v1/dash/devices': ok({ devices: DEVICES }), 'GET /v1/dash/projects': ok({ projects: [] }), 'GET /v1/dash/teams': ok({ teams: [] }) };

describe('Pro through a team', () => {
  it('says "Pro through Acme" and offers no Request access to an invitee with no Pro of their own', async () => {
    mockApi({ ...signedIn, ...idle, 'GET /v1/dash/me': me({ team_pro: [{ id: 'team_a', name: 'Acme' }] }) });
    renderAt('/teams');
    const area = await screen.findByRole('group', { name: 'Account status' });
    expect(within(area).getByText(/Pro through Acme\./)).toBeInTheDocument();
    expect(within(area).getByText('Pro')).toHaveClass('ok');
    expect(within(area).queryByText('No Pro')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Request access|Access requested/ })).not.toBeInTheDocument();
  });

  it('names every team that lends Pro', async () => {
    mockApi({
      ...signedIn,
      ...idle,
      'GET /v1/dash/me': me({ team_pro: [{ id: 'team_a', name: 'Acme' }, { id: 'team_b', name: 'Beta' }, { id: 'team_c', name: 'Gamma' }] }),
    });
    renderAt('/teams');
    expect(await within(await screen.findByRole('group', { name: 'Account status' })).findByText(/Pro through Acme, Beta and Gamma\./)).toBeInTheDocument();
  });

  it('keeps Request access for an account with no Pro and no team Pro', async () => {
    mockApi({ ...signedIn, ...idle, 'GET /v1/dash/me': me() });
    renderAt('/teams');
    await screen.findByRole('group', { name: 'Account status' });
    expect(within(status()).getByText('No Pro')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Request access' }).length).toBeGreaterThan(0);
  });

  it('does not block Home on personal Pro: no "not active yet" box, and the checklist is there', async () => {
    mockApi({ ...signedIn, ...idle, 'GET /v1/dash/devices': ok({ devices: [] }), 'GET /v1/dash/me': me({ team_pro: [{ id: 'team_a', name: 'Acme' }] }) });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Get started' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Mental Pro is not active yet' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request access' })).not.toBeInTheDocument();
  });

  it('shows the plain Pro line when the account has Pro of its own, even in a team with Pro', async () => {
    mockApi({ ...signedIn, ...idle, 'GET /v1/dash/me': me({ pro: pro(true), team_pro: [{ id: 'team_a', name: 'Acme' }] }) });
    renderAt('/teams');
    await screen.findByRole('group', { name: 'Account status' });
    expect(within(status()).getByText('Pro is active (preview grant).')).toBeInTheDocument();
    expect(within(status()).queryByText(/Pro through/)).not.toBeInTheDocument();
  });
});
