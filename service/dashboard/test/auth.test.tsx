import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ME, fail, mockApi, ok, renderAt, signedIn } from './helpers';

describe('signed out', () => {
  it('shows sign in at / when /v1/dash/me returns 401', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email address')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('shows sign in instead of any protected page', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/account');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows a retry screen, not sign in, when the server is down', async () => {
    mockApi({ 'GET /v1/dash/me': fail(500, 'internal') });
    renderAt('/');
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument();
  });
});

describe('login', () => {
  it('posts the email and always shows the same check-your-email message', async () => {
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized'), 'POST /auth/login': ok() });
    renderAt('/');
    await userEvent.type(await screen.findByLabelText('Email address'), ' nobody@example.com ');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a link' }));
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('If that address can receive mail');
    const call = api.calls.find((c) => c.path === '/auth/login')!;
    expect(call.body).toEqual({ email: 'nobody@example.com' });
    expect(call.init.credentials).toBe('same-origin');
    expect(new Headers(call.init.headers).get('content-type')).toBe('application/json');
  });

  it('shows a friendly retry message on 429', async () => {
    mockApi({
      'GET /v1/dash/me': fail(401, 'unauthorized'),
      'POST /auth/login': fail(429, 'rate_limited', 'Too many requests'),
    });
    renderAt('/');
    await userEvent.type(await screen.findByLabelText('Email address'), 'a@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many sign-in attempts. Wait a few minutes');
    expect(screen.queryByRole('heading', { name: 'Check your email' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Email address')).toHaveAttribute('aria-invalid', 'true');
  });

  it('asks for a valid address on 400 and for an address when empty', async () => {
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized'), 'POST /auth/login': fail(400, 'bad_request') });
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Email me a link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter your email address.');
    expect(api.count('POST', '/auth/login')).toBe(0);
    await userEvent.type(screen.getByLabelText('Email address'), 'not-an-email');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a link' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address.'));
  });
});

describe('/auth/verify', () => {
  const token = 'mtl_lnk_' + 'a'.repeat(32);

  it('does not POST on load, and POSTs the token after the click', async () => {
    let signedInNow = false;
    const api = mockApi({
      'GET /v1/dash/me': () => (signedInNow ? ok(ME) : fail(401, 'unauthorized')),
      'POST /auth/verify': () => {
        signedInNow = true;
        return ok({ account: { id: ME.account.id, email: 'ada@example.com', created: false } });
      },
      'GET /v1/dash/devices': ok({ devices: [] }),
    });
    renderAt(`/auth/verify?token=${token}`);
    const button = await screen.findByRole('button', { name: 'Sign in' });
    await new Promise((r) => setTimeout(r, 50));
    expect(api.count('POST', '/auth/verify')).toBe(0);

    await userEvent.click(button);
    expect(await screen.findByRole('heading', { name: 'Devices' })).toBeInTheDocument();
    expect(api.count('POST', '/auth/verify')).toBe(1);
    expect(api.calls.find((c) => c.path === '/auth/verify')!.body).toEqual({ token });
    expect(window.location.pathname).toBe('/');
  });

  it('explains an expired or used link and links back to sign in', async () => {
    mockApi({
      'GET /v1/dash/me': fail(401, 'unauthorized'),
      'POST /auth/verify': fail(401, 'unauthorized', 'Link not valid'),
    });
    renderAt(`/auth/verify?token=${token}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This link has expired or was already used.');
    const back = screen.getByRole('link', { name: 'Back to sign in' });
    await userEvent.click(back);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('treats a missing token as an expired link without calling the server', async () => {
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/auth/verify');
    expect(await screen.findByRole('alert')).toHaveTextContent('expired or was already used');
    expect(api.count('POST', '/auth/verify')).toBe(0);
  });

  it('keeps the button available when the network fails', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized'), 'POST /auth/verify': fail(500, 'internal') });
    renderAt(`/auth/verify?token=${token}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in a moment');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });
});

describe('navigation and sign out', () => {
  it('shows the nav and calls /auth/logout on Sign out', async () => {
    const api = mockApi({ ...signedIn, 'POST /auth/logout': ok() });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Devices' });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(nav).toHaveTextContent('DevicesProjectsAccountSign out');
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(api.count('POST', '/auth/logout')).toBe(1);
  });

  it('moves between pages without reloading', async () => {
    mockApi(signedIn);
    renderAt('/');
    await userEvent.click(await screen.findByRole('link', { name: 'Projects' }));
    expect(await screen.findByRole('heading', { name: 'Projects' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/projects');
  });

  it('shows the placeholder at /join/* with or without a session', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/join/abc123');
    expect(await screen.findByText('Team invites arrive in a later release.')).toBeInTheDocument();
  });
});
