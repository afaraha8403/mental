import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ADA, BOB, ME, NOW, TEAM_ID, TEAM_PROJECT_ID, mockApi, ok, projectDetail, renderAt, signedIn, teamDetail, type PM } from './helpers';

const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent);

describe('Settings sections', () => {
  it('shows four tabs, with Profile open at /settings', async () => {
    mockApi(signedIn);
    renderAt('/settings');
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(tabNames()).toEqual(['Profile', 'Sign-in & security', 'Plan', 'Data']);
    expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Display name')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Email addresses' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });

  it('Sign-in & security holds emails, passkeys, recovery code, sessions, sign-in link and notices', async () => {
    mockApi(signedIn);
    renderAt('/settings/security');
    for (const name of ['Email addresses', 'Passkeys', 'Recovery code', 'Sessions', 'One-time sign-in link', 'Notices'])
      expect(await screen.findByRole('heading', { name })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Sign-in & security' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('heading', { name: 'Delete account' })).not.toBeInTheDocument();
  });

  it('Plan shows the Pro state and Request access when Pro is off', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, entitlements: [], pro: { active: false, source: null, ends_at: null, grace_until: null } }) });
    renderAt('/settings/plan');
    expect(await screen.findByText(/Pro is not active on this account/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Request access' })).toHaveLength(1);
  });

  it('Data holds export, merge and the delete danger zone last', async () => {
    mockApi(signedIn);
    renderAt('/settings/data');
    expect(await screen.findByRole('link', { name: 'Export my data' })).toBeInTheDocument();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings[0]).toBe('Your data');
    expect(headings).toContain('Merge another account into this one');
    expect(headings[headings.length - 1]).toBe('Delete account');
  });

  it('choosing a tab changes the URL, and the arrow keys move between tabs', async () => {
    mockApi(signedIn);
    renderAt('/settings');
    await userEvent.click(await screen.findByRole('tab', { name: 'Data' }));
    expect(window.location.pathname).toBe('/settings/data');
    expect(await screen.findByRole('heading', { name: 'Delete account' })).toBeInTheDocument();
    screen.getByRole('tab', { name: 'Data' }).focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(window.location.pathname).toBe('/settings/plan');
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(window.location.pathname).toBe('/settings');
  });
});

describe('/account redirects', () => {
  it('/account opens Profile', async () => {
    mockApi(signedIn);
    renderAt('/account');
    expect(await screen.findByLabelText('Display name')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings');
  });

  it('/account#notices opens the security section at the notices', async () => {
    mockApi(signedIn);
    renderAt('/account#notices');
    expect(await screen.findByRole('heading', { name: 'Notices' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings/security');
    expect(window.location.hash).toBe('#notices');
  });

  it('/account/data opens Data', async () => {
    mockApi(signedIn);
    renderAt('/account/data');
    expect(await screen.findByRole('heading', { name: 'Delete account' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings/data');
  });
});

describe('the Review link of a security notice', () => {
  it('lands on the security section', async () => {
    const notice = { id: 'n1', kind: 'device.cloned', at: NOW, read: false, detail: {} };
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, notices: [notice] }) });
    renderAt('/');
    const link = await screen.findByRole('link', { name: 'Review it in Settings' });
    await userEvent.click(link);
    expect(window.location.pathname).toBe('/settings/security');
    expect(await screen.findByRole('heading', { name: 'Notices' })).toBeInTheDocument();
  });
});

describe('sidebar footer', () => {
  it('links the signed-in email to Profile', async () => {
    mockApi(signedIn);
    renderAt('/projects');
    expect(await screen.findByRole('link', { name: 'Account: ada@example.com' })).toHaveAttribute('href', '/settings');
  });
});

describe('role labels', () => {
  it('show sentence case on the project Members list and send the same value', async () => {
    const ada: PM = { account_id: ADA, handle: 'ada', email: 'ada@example.com', role: 'maintainer', status: 'active' };
    const bob: PM = { account_id: BOB, handle: 'bob', email: 'bob@example.com', role: 'member', status: 'active' };
    const path = `/v1/dash/projects/${TEAM_PROJECT_ID}`;
    const api = mockApi({
      ...signedIn,
      ['GET ' + path]: projectDetail('member', { projectRole: 'maintainer', members: [ada, bob] }),
      ['GET /v1/dash/teams/' + TEAM_ID]: teamDetail('member'),
      ['POST ' + path + '/members']: ok(),
    });
    renderAt(`/projects/${TEAM_PROJECT_ID}/members`);
    const select = await screen.findByLabelText('Project role for bob');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Member', 'Maintainer']);
    await userEvent.selectOptions(select, 'Maintainer');
    await waitFor(() => expect(api.calls.find((c) => c.method === 'POST' && c.path === path + '/members')).toBeTruthy());
    expect(api.calls.find((c) => c.method === 'POST' && c.path === path + '/members')!.body).toMatchObject({ role: 'maintainer' });
  });
});
