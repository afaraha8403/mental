import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { api } from '../src/api';
import { ME, fail, mockApi, ok, renderAt, signedIn } from './helpers';

const out = { 'GET /v1/dash/me': fail(401, 'unauthorized') };

describe('Continue with GitHub', () => {
  it('the sign-in page links to GitHub and returns to / afterwards', async () => {
    mockApi(out);
    renderAt('/');
    const link = await screen.findByRole('link', { name: 'Continue with GitHub' });
    expect(link).toHaveAttribute('href', '/auth/github/start?return_to=%2F');
    expect(screen.getByText(/does not ask GitHub for your code/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Terms and Conditions' })).toHaveAttribute('href', 'https://getmental.dev/terms');
    expect(screen.getByRole('link', { name: 'Privacy notice' })).toHaveAttribute('href', 'https://getmental.dev/privacy');
  });

  it('a device approval sends the user back to /device', async () => {
    mockApi(out);
    renderAt('/device?user_code=ABCD-EFGH');
    const link = await screen.findByRole('link', { name: 'Continue with GitHub' });
    expect(link).toHaveAttribute('href', '/auth/github/start?return_to=%2Fdevice');
  });
});

describe('An account without an email address', () => {
  it('is named by its GitHub login in the navigation', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, account: { ...ME.account, emails: [] }, github: { login: 'octo' } }) });
    renderAt('/');
    expect(await screen.findByRole('button', { name: 'Account: @octo' })).toBeInTheDocument();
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
    mockApi({ 'GET /v1/dash/me': ok({ ...ME, github: { login: 'octo', avatar: 'https://avatars.githubusercontent.com/u/1?s=96' } }) });
    expect((await api.me()).github).toEqual({ login: 'octo', avatar: 'https://avatars.githubusercontent.com/u/1?s=96' });
    mockApi({ 'GET /v1/dash/me': ok(ME) });
    expect((await api.me()).github).toBeNull();
  });

  it('shows the GitHub user and the notice address, with nothing to edit', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, github: { login: 'octo' } }) });
    renderAt('/settings/security');
    await screen.findByRole('heading', { name: 'GitHub' });
    const main = within(screen.getByRole('main'));
    expect(main.getByText('@octo')).toBeInTheDocument();
    expect(main.getByText('ada@example.com')).toBeInTheDocument();
    expect(main.queryByRole('textbox')).not.toBeInTheDocument();
  });
});
