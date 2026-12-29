import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fail, mockApi, ok, renderAt, signedIn } from './helpers';

describe('signed out', () => {
  it('shows sign in at / when /v1/dash/me returns 401', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('shows sign in instead of any protected page', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/settings');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows a retry screen, not sign in, when the server is down', async () => {
    mockApi({ 'GET /v1/dash/me': fail(500, 'internal') });
    renderAt('/');
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument();
  });
});

describe('addresses of the older ways to sign in', () => {
  it.each(['/auth/verify?token=mtl_lnk_a', '/auth/verify-email?token=mtl_lnk_a', '/recover', '/merge?token=mtl_lnk_a'])('%s shows the GitHub sign-in and sends nothing', async (path) => {
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt(path);
    expect(await screen.findByRole('link', { name: 'Continue with GitHub' })).toHaveAttribute('href', '/auth/github/start?return_to=%2F');
    expect(api.calls.map((c) => c.path)).toEqual(['/v1/dash/me']);
  });
});

describe('navigation and sign out', () => {
  it('shows the nav and calls /auth/logout on Sign out', async () => {
    const api = mockApi({ ...signedIn, 'POST /auth/logout': ok() });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Home' });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Home', 'Notes', 'Repositories', 'Devices'].map((name) => expect.stringContaining(name)));
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('button', { name: /^Account/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(api.count('POST', '/auth/logout')).toBe(1);
  });

  it('moves between pages without reloading', async () => {
    mockApi(signedIn);
    renderAt('/');
    await userEvent.click(await screen.findByRole('link', { name: 'Devices' }));
    expect(await screen.findByRole('heading', { name: 'Devices' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/devices');
  });
});
