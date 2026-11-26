import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { normalizeUserCode } from '../src/pages/Device';
import { DEVICE_REQUEST, ME, fail, mockApi, ok, renderAt, signedIn } from './helpers';

const lookupPath = '/v1/dash/device?user_code=BCDF-GHJK';

describe('normalizeUserCode', () => {
  it('accepts either case, with or without the dash and spaces', () => {
    for (const raw of ['bcdfghjk', 'BCDF-GHJK', 'bcdf-ghjk', ' bcdf ghjk ']) expect(normalizeUserCode(raw)).toBe('BCDF-GHJK');
  });
  it('rejects wrong length and letters outside the code alphabet', () => {
    for (const raw of ['', 'BCDF', 'BCDF-GHJKL', 'AEIO-UBCD', 'BCDF-GHJ1']) expect(normalizeUserCode(raw)).toBeNull();
  });
});

describe('/device', () => {
  it('normalizes the typed code, shows details and the warning', async () => {
    const api = mockApi({ ...signedIn, ['GET ' + lookupPath]: ok({ request: DEVICE_REQUEST }) });
    renderAt('/device');
    await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'bcdfghjk');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('ada-desktop')).toBeInTheDocument();
    expect(api.count('GET', lookupPath)).toBe(1);
    expect(screen.getByText('203.0.113.0/24')).toBeInTheDocument();
    expect(screen.getByText(/Canada \(CA\)/)).toBeInTheDocument();
    expect(screen.getByText('linux')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(
      'Only approve if you just ran mental login on this device yourself.',
    );
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });

  it('does not prefill the code from ?code=', async () => {
    mockApi(signedIn);
    renderAt('/device?code=BCDF-GHJK');
    expect(await screen.findByLabelText('Code from your terminal')).toHaveValue('');
  });

  it('rejects a malformed code without calling the server', async () => {
    const api = mockApi(signedIn);
    renderAt('/device');
    await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not a valid code');
    expect(api.calls.filter((c) => c.path.startsWith('/v1/dash/device'))).toHaveLength(0);
  });

  it('shows a clear message for an unknown code (404)', async () => {
    mockApi({ ...signedIn, ['GET ' + lookupPath]: fail(404, 'not_found') });
    renderAt('/device');
    await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'BCDF-GHJK');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not find that code');
  });

  it('approve posts the normalized code and confirms', async () => {
    const api = mockApi({
      ...signedIn,
      ['GET ' + lookupPath]: ok({ request: DEVICE_REQUEST }),
      'POST /v1/dash/device/approve': ok(),
    });
    renderAt('/device');
    await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'bcdf ghjk');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('heading', { name: 'Device approved' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/v1/dash/device/approve')!.body).toEqual({ user_code: 'BCDF-GHJK' });
  });

  it('deny posts to the deny endpoint', async () => {
    const api = mockApi({
      ...signedIn,
      ['GET ' + lookupPath]: ok({ request: DEVICE_REQUEST }),
      'POST /v1/dash/device/deny': ok(),
    });
    renderAt('/device');
    await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'BCDFGHJK');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    expect(await screen.findByRole('heading', { name: 'Request denied' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/v1/dash/device/deny')!.body).toEqual({ user_code: 'BCDF-GHJK' });
    expect(api.count('POST', '/v1/dash/device/approve')).toBe(0);
  });

  it('reports a 409 on approve as already handled', async () => {
    mockApi({
      ...signedIn,
      ['GET ' + lookupPath]: ok({ request: DEVICE_REQUEST }),
      'POST /v1/dash/device/approve': fail(409, 'conflict'),
    });
    renderAt('/device');
    await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'BCDFGHJK');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already handled');
  });

  it('offers no actions for a request that is not pending', async () => {
    mockApi({ ...signedIn, ['GET ' + lookupPath]: ok({ request: { ...DEVICE_REQUEST, status: 'approved' } }) });
    renderAt('/device');
    await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'BCDFGHJK');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already approved');
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('round-trips through sign-in when signed out', async () => {
    let signedInNow = false;
    const api = mockApi({
      'GET /v1/dash/me': () => (signedInNow ? ok(ME) : fail(401, 'unauthorized')),
      'POST /auth/login': ok(),
      'POST /auth/verify': () => {
        signedInNow = true;
        return ok({ account: { id: ME.account.id, email: 'ada@example.com', created: false } });
      },
    });
    renderAt('/device');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByText(/approve your device/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Email address'), 'ada@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a link' }));
    await screen.findByRole('heading', { name: 'Check your email' });

    // The mailed link opens in a fresh page load.
    window.history.pushState({}, '', '/auth/verify?token=mtl_lnk_' + 'b'.repeat(32));
    window.dispatchEvent(new PopStateEvent('popstate'));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(window.location.pathname).toBe('/device'));
    expect(await screen.findByLabelText('Code from your terminal')).toBeInTheDocument();
    expect(api.count('POST', '/auth/verify')).toBe(1);
  });

  it('never returns anywhere but /device after sign-in', async () => {
    localStorage.setItem('mental.returnTo', 'https://evil.example/');
    mockApi({
      'GET /v1/dash/me': fail(401, 'unauthorized'),
      'POST /auth/verify': ok({ account: { id: 'x', email: 'a@b.c', created: false } }),
    });
    renderAt('/auth/verify?token=mtl_lnk_' + 'c'.repeat(32));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });
});
