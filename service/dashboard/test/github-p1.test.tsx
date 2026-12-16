import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { leaveFor } from '../src/pages/Settings';
import { ME, NOW, fail, mockApi, ok, renderAt, signedIn } from './helpers';

const out = { 'GET /v1/dash/me': fail(401, 'unauthorized') };
const CODE = 'mtl_inv_' + 'e'.repeat(32);

afterEach(() => vi.restoreAllMocks());

describe('Continue with GitHub', () => {
  it('the sign-in page links to GitHub and returns to / afterwards', async () => {
    mockApi(out);
    renderAt('/');
    const link = await screen.findByRole('link', { name: 'Continue with GitHub' });
    expect(link).toHaveAttribute('href', '/auth/github/start?return_to=%2F');
    expect(screen.getByText(/Never your code/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email me a link' })).toBeInTheDocument();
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

describe('GitHub done page', () => {
  it.each([
    ['email_in_use', 'You already have a Mental account', /link GitHub in Settings/],
    ['denied', 'GitHub sign-in cancelled', /nothing changed/],
    ['state_invalid', 'This sign-in expired', /Start again from this browser/],
    ['github_email_unverified', 'GitHub has no verified email for you', /verified, primary email/],
    ['use_link', 'Link GitHub from Settings', /already signed in/],
    ['nonsense', 'GitHub sign-in did not finish', /Something went wrong/],
  ])('explains %s in plain words', async (code, title, text) => {
    mockApi(out);
    renderAt(`/auth/github/done?error=${code}`);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it('names the other account only when the server sent a masked address', async () => {
    mockApi(out);
    const { unmount } = renderAt('/auth/github/done?error=github_in_use&other=b***%40example.com');
    expect(await screen.findByText('That account uses b***@example.com.')).toBeInTheDocument();
    unmount();
    renderAt('/auth/github/done?error=github_in_use&other=attacker%20text%20here');
    expect(await screen.findByRole('heading', { name: 'This GitHub user belongs to another account' })).toBeInTheDocument();
    expect(screen.queryByText(/That account uses/)).not.toBeInTheDocument();
  });
});

describe('Settings: link GitHub', () => {
  it('maps github from /v1/dash/me', async () => {
    mockApi({ 'GET /v1/dash/me': ok({ ...ME, github: { login: 'octo' } }) });
    expect((await api.me()).github).toEqual({ login: 'octo' });
    mockApi({ 'GET /v1/dash/me': ok(ME) });
    expect((await api.me()).github).toBeNull();
  });

  it('shows the linked GitHub user and no link button', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, github: { login: 'octo' } }) });
    renderAt('/settings/security');
    expect(await screen.findByText('@octo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Link GitHub' })).not.toBeInTheDocument();
  });

  it('Link GitHub asks the server for the GitHub address and opens it', async () => {
    const assign = vi.spyOn(leaveFor, 'assign').mockImplementation(() => {});
    const calls = mockApi({ ...signedIn, 'POST /v1/dash/github/link': ok({ url: 'https://github.com/login/oauth/authorize?x=1' }) });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Link GitHub' }));
    expect(calls.count('POST', '/v1/dash/github/link')).toBe(1);
    expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?x=1');
  });

  it('an old session is told to sign in again instead of a generic error', async () => {
    const assign = vi.spyOn(leaveFor, 'assign').mockImplementation(() => {});
    mockApi({ ...signedIn, 'POST /v1/dash/github/link': fail(403, 'reauth_required') });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Link GitHub' }));
    expect(await screen.findByText(/sign-in from the last 15 minutes/)).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('the github.linked notice stands out as a security notice', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/me': ok({
        ...ME,
        github: { login: 'octo' },
        notices: [{ id: 'ntc_1', kind: 'github.linked', detail: { login: 'octo' }, created_at: NOW - 1000, read_at: null }],
      }),
    });
    renderAt('/settings/security');
    expect(await screen.findByText(/The GitHub user @octo was linked to your account/)).toBeInTheDocument();
    expect(screen.getByText(/If you did not link it/)).toBeInTheDocument();
  });
});
