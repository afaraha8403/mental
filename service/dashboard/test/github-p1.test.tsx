import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { api } from '../src/api';
import { ME, fail, mockApi, ok, renderAt, signedIn } from './helpers';

const out = { 'GET /v1/dash/me': fail(401, 'unauthorized') };
const CODE = 'mtl_inv_' + 'e'.repeat(32);

describe('Continue with GitHub', () => {
  it('the sign-in page links to GitHub and returns to / afterwards', async () => {
    mockApi(out);
    renderAt('/');
    const link = await screen.findByRole('link', { name: 'Continue with GitHub' });
    expect(link).toHaveAttribute('href', '/auth/github/start?return_to=%2F');
    expect(screen.getByText(/Never your code/)).toBeInTheDocument();
  });

  it('a device approval sends the user back to /device', async () => {
    mockApi(out);
    renderAt('/device?user_code=ABCD-EFGH');
    const link = await screen.findByRole('link', { name: 'Continue with GitHub' });
    expect(link).toHaveAttribute('href', '/auth/github/start?return_to=%2Fdevice');
  });

  it('an invite sends the user back to the invite', async () => {
    mockApi({
      ...out,
      [`GET /v1/invites/${CODE}`]: ok({
        invite: { team_name: 'Acme', inviter_handle: 'ada', email_masked: 'b***@example.com', projects: ['acme-app'], status: 'pending' },
      }),
    });
    renderAt(`/join/${CODE}`);
    const link = await screen.findByRole('link', { name: 'Continue with GitHub' });
    expect(link).toHaveAttribute('href', `/auth/github/start?return_to=${encodeURIComponent(`/join/${CODE}`)}`);
  });
});

describe('An account without an email address', () => {
  it('is named by its GitHub login in the navigation', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, account: { ...ME.account, emails: [] }, github: { login: 'octo' } }) });
    renderAt('/');
    expect(await screen.findByRole('link', { name: 'Account: @octo' })).toBeInTheDocument();
  });
});

describe('GitHub done page', () => {
  it.each([
    ['denied', 'GitHub sign-in cancelled', /nothing changed/],
    ['state_invalid', 'This sign-in expired', /Start again from this browser/],
    ['account_unavailable', 'This account is not available', /was deleted/],
    ['nonsense', 'GitHub sign-in did not finish', /Something went wrong/],
  ])('explains %s in plain words', async (code, title, text) => {
    mockApi(out);
    renderAt(`/auth/github/done?error=${code}`);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

});

describe('Settings: GitHub', () => {
  it('maps github from /v1/dash/me', async () => {
    mockApi({ 'GET /v1/dash/me': ok({ ...ME, github: { login: 'octo' } }) });
    expect((await api.me()).github).toEqual({ login: 'octo' });
    mockApi({ 'GET /v1/dash/me': ok(ME) });
    expect((await api.me()).github).toBeNull();
  });

  it('shows the GitHub user and the notice address, with nothing to edit', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, github: { login: 'octo' } }) });
    renderAt('/settings/security');
    expect(await screen.findByText('@octo')).toBeInTheDocument();
    expect(screen.getByText('ada@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});
