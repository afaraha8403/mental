import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ME, NOW, mockApi, ok, renderAt, signedIn } from './helpers';

const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent);

describe('Settings sections', () => {
  it('shows four tabs, with Profile open at /settings', async () => {
    mockApi(signedIn);
    renderAt('/settings');
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(tabNames()).toEqual(['Profile', 'Sign-in & security', 'Plan', 'Data']);
    expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText(/^Display name/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'GitHub' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });

  it('Sign-in & security holds GitHub, sessions and notices', async () => {
    mockApi(signedIn);
    renderAt('/settings/security');
    for (const name of ['GitHub', 'Sessions', 'Notices'])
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

  it('Data holds export, and the delete danger zone last', async () => {
    mockApi(signedIn);
    renderAt('/settings/data');
    expect(await screen.findByRole('link', { name: 'Export my data' })).toBeInTheDocument();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Your data', 'Delete account']);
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
  it('/repositories, which `mental team join` opens before a repository has team sync, shows the repositories', async () => {
    mockApi(signedIn);
    renderAt('/repositories');
    expect(await screen.findByRole('heading', { name: 'Repositories', level: 1 })).toBeInTheDocument();
  });

  it('/account opens Profile', async () => {
    mockApi(signedIn);
    renderAt('/account');
    expect(await screen.findByLabelText(/^Display name/)).toBeInTheDocument();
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
    renderAt('/devices');
    expect(await screen.findByRole('link', { name: 'Account: ada@example.com' })).toHaveAttribute('href', '/settings');
  });
});
