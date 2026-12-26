import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEVICES, ME, mockApi, ok, renderAt, signedIn, repositoryList } from './helpers';

const pro = (active: boolean) => ({ active, source: active ? 'account' : null, ends_at: null, grace_until: null });
const me = (extra: object = {}) => ok({ ...ME, entitlements: [], pro: pro(false), repository_pro: [], notices: [], access_request: null, ...extra });
const status = () => screen.getByRole('group', { name: 'Account status' });
const idle = { 'GET /v1/dash/devices': ok({ devices: DEVICES }) };

describe('Pro through a repository', () => {
  it('says "Pro through acme/app" and offers no Request access to a person who can push there and has no Pro of their own', async () => {
    mockApi({ ...signedIn, ...idle, 'GET /v1/dash/me': me({ repository_pro: [{ id: 'repo_a', name: 'acme/app' }] }) });
    renderAt('/devices');
    const area = await screen.findByRole('group', { name: 'Account status' });
    expect(within(area).getByText(/Pro through acme\/app\. That repository syncs\./)).toBeInTheDocument();
    expect(within(area).getByText('Pro')).toHaveClass('ok');
    expect(within(area).queryByText('No Pro')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Request access|Access requested/ })).not.toBeInTheDocument();
  });

  it('names every repository with a plan', async () => {
    mockApi({
      ...signedIn,
      ...idle,
      'GET /v1/dash/me': me({ repository_pro: [{ id: 'repo_a', name: 'acme/app' }, { id: 'repo_b', name: 'acme/site' }, { id: 'repo_c', name: 'beta/api' }] }),
    });
    renderAt('/devices');
    expect(await within(await screen.findByRole('group', { name: 'Account status' })).findByText(/Pro through acme\/app, acme\/site and beta\/api\. Those repositories sync\./)).toBeInTheDocument();
  });

  it('keeps Request access for an account with no Pro and no repository with a plan', async () => {
    mockApi({ ...signedIn, ...idle, 'GET /v1/dash/me': me() });
    renderAt('/devices');
    await screen.findByRole('group', { name: 'Account status' });
    expect(within(status()).getByText('No Pro')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Request access' }).length).toBeGreaterThan(0);
  });

  it('does not block the start page on personal Pro: no request button, and the checklist is there', async () => {
    mockApi({ ...signedIn, ...idle, 'GET /v1/dash/devices': ok({ devices: [] }), 'GET /v1/dash/repositories': repositoryList([]), 'GET /v1/dash/me': me({ repository_pro: [{ id: 'repo_a', name: 'acme/app' }] }) });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Get started' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request access' })).not.toBeInTheDocument();
  });

  it('shows the plain Pro line when the account has Pro of its own, also next to a repository with a plan', async () => {
    mockApi({ ...signedIn, ...idle, 'GET /v1/dash/me': me({ pro: pro(true), repository_pro: [{ id: 'repo_a', name: 'acme/app' }] }) });
    renderAt('/devices');
    await screen.findByRole('group', { name: 'Account status' });
    expect(within(status()).getByText('Pro is active (preview grant).')).toBeInTheDocument();
    expect(within(status()).queryByText(/Pro through/)).not.toBeInTheDocument();
  });
});
