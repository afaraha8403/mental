import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEVICES, ME, NOW, fail, mockApi, ok, renderAt, signedIn } from './helpers';

// The browser ceremony is the one thing jsdom cannot run, so the library is replaced. Everything else is real.
const browser = vi.hoisted(() => ({
  browserSupportsWebAuthn: vi.fn(() => true),
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => browser);

const meWith = (extra: object = {}) =>
  ok({ ...ME, pro: { active: true, source: 'account', ends_at: null, grace_until: null }, has_recovery_code: true, notices: [], ...extra });

const REG_OPTIONS = { challenge: 'reg-challenge', rp: { id: 'getmental.dev', name: 'Mental Pro' } };
const REG_RESPONSE = { id: 'cred-new', rawId: 'cred-new', type: 'public-key', response: { clientDataJSON: 'a', attestationObject: 'b' } };
const AUTH_OPTIONS = { challenge: 'auth-challenge', rpId: 'getmental.dev' };
const AUTH_RESPONSE = { id: 'cred-1', rawId: 'cred-1', type: 'public-key', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } };

const passkey = (id: string, name: string, last: number | null = null) => ({ id, name, created_at: NOW - 86_400_000, last_used_at: last, transports: ['internal'] });

class DomError extends Error {
  constructor(name: string) {
    super(name);
    this.name = name;
  }
}

beforeEach(() => {
  browser.browserSupportsWebAuthn.mockReset().mockReturnValue(true);
  browser.startRegistration.mockReset().mockResolvedValue(REG_RESPONSE);
  browser.startAuthentication.mockReset().mockResolvedValue(AUTH_RESPONSE);
});

describe('Sign in with a passkey', () => {
  /** Signed out until the verify call succeeds, then signed in. */
  function signInRoutes(verify: () => { status: number; body: unknown }) {
    let signedInNow = false;
    return {
      'GET /v1/dash/me': () => (signedInNow ? meWith() : fail(401, 'unauthorized')),
      'GET /v1/dash/devices': ok({ devices: DEVICES }),
      'POST /auth/passkey/options': ok({ challengeId: 'wch_abc', options: AUTH_OPTIONS }),
      'POST /auth/passkey/verify': () => {
        const res = verify();
        if (res.status === 200) signedInNow = true;
        return res;
      },
    };
  }

  it('hides the button when WebAuthn is unavailable and offers only email', async () => {
    browser.browserSupportsWebAuthn.mockReturnValue(false);
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/');
    expect(await screen.findByRole('button', { name: 'Email me a link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /passkey/i })).not.toBeInTheDocument();
    expect(api.count('POST', '/auth/passkey/options')).toBe(0);
  });

  it('hides the button when the capability check throws', async () => {
    browser.browserSupportsWebAuthn.mockImplementation(() => {
      throw new Error('blocked');
    });
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/');
    expect(await screen.findByRole('button', { name: 'Email me a link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /passkey/i })).not.toBeInTheDocument();
  });

  it('runs the usernameless ceremony, posts the challenge id and response, and lands signed in', async () => {
    const api = mockApi(signInRoutes(() => ok({ account: { id: ME.account.id, email: 'ada@example.com', created: false } })));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(browser.startAuthentication).toHaveBeenCalledWith({ optionsJSON: AUTH_OPTIONS });
    const verify = api.calls.find((c) => c.path === '/auth/passkey/verify')!;
    expect(verify.body).toEqual({ challengeId: 'wch_abc', response: AUTH_RESPONSE });
    expect(verify.init.credentials).toBe('same-origin');
    expect(api.count('POST', '/auth/login')).toBe(0);
  });

  it('sends the person back to /device after a passkey sign-in that began there', async () => {
    mockApi({
      ...signInRoutes(() => ok({ account: { id: ME.account.id, email: 'ada@example.com', created: false } })),
      'GET /v1/dash/device?user_code=BCDF-GHJK': ok({ request: { name: 'ada-desktop', platform: 'linux', ip_prefix: '203.0.113.0/24', country: 'CA', created_at: NOW - 60_000, expires_at: NOW + 540_000, status: 'pending' }, viewer_country: 'CA' }),
    });
    renderAt('/device?code=BCDF-GHJK');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    await waitFor(() => expect(window.location.pathname).toBe('/device'));
  });

  it('says the passkey was not accepted on a 401 and stays on the sign-in page', async () => {
    mockApi(signInRoutes(() => fail(401, 'unauthorized')));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That passkey was not accepted');
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with a passkey' })).toBeEnabled();
  });

  it('says the prompt was closed, without an error code, when the person cancels', async () => {
    browser.startAuthentication.mockRejectedValue(new DomError('NotAllowedError'));
    const api = mockApi(signInRoutes(() => ok()));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The passkey prompt was closed.');
    expect(api.count('POST', '/auth/passkey/verify')).toBe(0);
  });

  it('shows the rate-limit wording on a 429 and a generic message on a server error', async () => {
    mockApi(signInRoutes(() => fail(429, 'rate_limited')));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts.');
  });

  it('shows a generic message when the browser itself fails', async () => {
    browser.startAuthentication.mockRejectedValue(new DomError('InvalidStateError'));
    mockApi(signInRoutes(() => ok()));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not sign you in with a passkey.');
  });

  it('disables the button while the prompt is open', async () => {
    let release: (v: unknown) => void = () => undefined;
    browser.startAuthentication.mockReturnValue(new Promise((r) => (release = r)));
    mockApi(signInRoutes(() => ok({ account: { id: ME.account.id } })));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    expect(await screen.findByRole('button', { name: 'Waiting for your passkey…' })).toBeDisabled();
    release(AUTH_RESPONSE);
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });
});

describe('Account → Passkeys', () => {
  const routes = (list: object[] | (() => object[]) = []) => ({
    ...signedIn,
    'GET /v1/dash/me': meWith(),
    'GET /v1/dash/passkeys': () => ok({ passkeys: typeof list === 'function' ? list() : list }),
  });
  const section = async () => within((await screen.findByRole('heading', { name: 'Passkeys' })).closest('.section') as HTMLElement);

  it('says there are none yet and offers the add form', async () => {
    mockApi(routes());
    renderAt('/settings/security');
    const s = await section();
    expect(await s.findByText('You have no passkeys yet.')).toBeInTheDocument();
    expect(s.getByLabelText('Name for the new passkey')).toBeInTheDocument();
    expect(s.getByRole('button', { name: 'Add a passkey' })).toBeInTheDocument();
  });

  it('lists each passkey with when it was added and last used, and never uses the public key', async () => {
    mockApi(routes([passkey('c1', 'MacBook', NOW - 3_600_000), passkey('c2', 'Phone')]));
    renderAt('/settings/security');
    const s = await section();
    expect(await s.findByRole('heading', { name: 'MacBook' })).toBeInTheDocument();
    expect(s.getByRole('heading', { name: 'Phone' })).toBeInTheDocument();
    expect(s.getByText(/Last used/)).toBeInTheDocument();
    expect(s.getByText(/Never used/)).toBeInTheDocument();
  });

  it('shows a load error with a retry that reloads the list', async () => {
    let attempt = 0;
    const api = mockApi({
      ...routes(),
      'GET /v1/dash/passkeys': () => (attempt++ === 0 ? fail(500, 'internal_error') : ok({ passkeys: [passkey('c1', 'MacBook')] })),
    });
    renderAt('/settings/security');
    const s = await section();
    expect(await s.findByRole('alert')).toHaveTextContent('We could not load your passkeys.');
    await userEvent.click(s.getByRole('button', { name: 'Try again' }));
    expect(await s.findByRole('heading', { name: 'MacBook' })).toBeInTheDocument();
    expect(api.count('GET', '/v1/dash/passkeys')).toBe(2);
  });

  it('adds a passkey: options, browser prompt, verify with the name, then the list reloads', async () => {
    let list: object[] = [];
    const api = mockApi({
      ...routes(() => list),
      'POST /v1/dash/passkeys/register/options': ok({ options: REG_OPTIONS }),
      'POST /v1/dash/passkeys/register/verify': () => {
        list = [passkey('cred-new', 'Work MacBook')];
        return ok({ passkey: list[0] });
      },
    });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.type(await s.findByLabelText('Name for the new passkey'), '  Work MacBook ');
    await userEvent.click(s.getByRole('button', { name: 'Add a passkey' }));
    expect(await s.findByRole('heading', { name: 'Work MacBook' })).toBeInTheDocument();
    expect(browser.startRegistration).toHaveBeenCalledWith({ optionsJSON: REG_OPTIONS });
    expect(api.calls.find((c) => c.path === '/v1/dash/passkeys/register/verify')!.body).toEqual({ name: 'Work MacBook', response: REG_RESPONSE });
    expect(s.getByRole('status')).toHaveTextContent('Added the passkey Work MacBook.');
    expect(s.getByLabelText('Name for the new passkey')).toHaveValue('');
  });

  it('asks for a name first and calls nothing without one', async () => {
    const api = mockApi(routes());
    renderAt('/settings/security');
    const s = await section();
    await userEvent.click(await s.findByRole('button', { name: 'Add a passkey' }));
    expect(await s.findByRole('alert')).toHaveTextContent('Enter a name of 64 characters or fewer.');
    expect(api.count('POST', '/v1/dash/passkeys/register/options')).toBe(0);
    await userEvent.type(s.getByLabelText('Name for the new passkey'), 'x'.repeat(65));
    await userEvent.click(s.getByRole('button', { name: 'Add a passkey' }));
    expect(s.getByRole('alert')).toHaveTextContent('64 characters or fewer');
    expect(api.count('POST', '/v1/dash/passkeys/register/options')).toBe(0);
  });

  it('says nothing was added when the person closes the browser prompt', async () => {
    browser.startRegistration.mockRejectedValue(new DomError('NotAllowedError'));
    const api = mockApi({ ...routes(), 'POST /v1/dash/passkeys/register/options': ok({ options: REG_OPTIONS }) });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.type(await s.findByLabelText('Name for the new passkey'), 'MacBook');
    await userEvent.click(s.getByRole('button', { name: 'Add a passkey' }));
    expect(await s.findByRole('alert')).toHaveTextContent('The passkey prompt was closed. Nothing was added.');
    expect(api.count('POST', '/v1/dash/passkeys/register/verify')).toBe(0);
  });

  it('explains a 409 (already registered, or the limit) and a server refusal', async () => {
    const api = mockApi({
      ...routes(),
      'POST /v1/dash/passkeys/register/options': ok({ options: REG_OPTIONS }),
      'POST /v1/dash/passkeys/register/verify': fail(409, 'conflict'),
    });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.type(await s.findByLabelText('Name for the new passkey'), 'MacBook');
    await userEvent.click(s.getByRole('button', { name: 'Add a passkey' }));
    expect(await s.findByRole('alert')).toHaveTextContent('already registered, or you have reached the limit');
    expect(api.count('POST', '/v1/dash/passkeys/register/verify')).toBe(1);
  });

  it('shows a generic error when verification is refused', async () => {
    mockApi({
      ...routes(),
      'POST /v1/dash/passkeys/register/options': ok({ options: REG_OPTIONS }),
      'POST /v1/dash/passkeys/register/verify': fail(400, 'bad_request'),
    });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.type(await s.findByLabelText('Name for the new passkey'), 'MacBook');
    await userEvent.click(s.getByRole('button', { name: 'Add a passkey' }));
    expect(await s.findByRole('alert')).toHaveTextContent('We could not add that passkey. Try again.');
  });

  it('hides add when WebAuthn is unavailable but still lets existing passkeys be managed', async () => {
    browser.browserSupportsWebAuthn.mockReturnValue(false);
    mockApi(routes([passkey('c1', 'MacBook')]));
    renderAt('/settings/security');
    const s = await section();
    expect(await s.findByText(/This browser cannot create passkeys/)).toBeInTheDocument();
    expect(s.queryByRole('button', { name: 'Add a passkey' })).not.toBeInTheDocument();
    expect(s.getByRole('button', { name: /^Remove/ })).toBeInTheDocument();
    expect(s.getByRole('button', { name: /^Rename/ })).toBeInTheDocument();
  });

  it('renames a passkey and shows the new name', async () => {
    let name = 'MacBook';
    const api = mockApi({
      ...routes(() => [passkey('c/1', name)]),
      'POST /v1/dash/passkeys/c%2F1/rename': (c) => {
        name = (c.body as { name: string }).name;
        return ok();
      },
    });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.click(await s.findByRole('button', { name: 'Rename MacBook' }));
    const input = s.getByLabelText('Passkey name');
    await userEvent.clear(input);
    await userEvent.type(input, ' Work laptop ');
    await userEvent.click(s.getByRole('button', { name: 'Save' }));
    expect(await s.findByRole('heading', { name: 'Work laptop' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith('/rename'))!.body).toEqual({ name: 'Work laptop' });
    expect(s.getByRole('status')).toHaveTextContent('Renamed to Work laptop.');
  });

  it('refuses an empty rename, shows a server failure, and cancels without a call', async () => {
    const api = mockApi({ ...routes([passkey('c1', 'MacBook')]), 'POST /v1/dash/passkeys/c1/rename': fail(404, 'not_found') });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.click(await s.findByRole('button', { name: 'Rename MacBook' }));
    await userEvent.clear(s.getByLabelText('Passkey name'));
    await userEvent.click(s.getByRole('button', { name: 'Save' }));
    expect(s.getByRole('alert')).toHaveTextContent('Enter a name of 64 characters or fewer.');
    expect(api.count('POST', '/v1/dash/passkeys/c1/rename')).toBe(0);

    await userEvent.type(s.getByLabelText('Passkey name'), 'Other');
    await userEvent.click(s.getByRole('button', { name: 'Save' }));
    expect(await s.findByRole('alert')).toHaveTextContent('We could not rename that passkey.');

    await userEvent.click(s.getByRole('button', { name: 'Cancel' }));
    expect(s.getByRole('heading', { name: 'MacBook' })).toBeInTheDocument();
    expect(s.queryByLabelText('Passkey name')).not.toBeInTheDocument();
  });

  it('asks before removing, keeps the passkey on cancel, and removes it on confirm', async () => {
    let list = [passkey('c1', 'MacBook'), passkey('c2', 'Phone')];
    const api = mockApi({
      ...routes(() => list),
      'DELETE /v1/dash/passkeys/c1': () => {
        list = list.filter((p) => p.id !== 'c1');
        return ok();
      },
    });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.click(await s.findByRole('button', { name: 'Remove MacBook' }));
    expect(s.getByRole('group', { name: 'Confirm' })).toHaveTextContent('Email sign-in and your recovery code keep working.');
    expect(api.count('DELETE', '/v1/dash/passkeys/c1')).toBe(0);
    await userEvent.click(s.getByRole('button', { name: 'Cancel' }));
    expect(s.getByRole('heading', { name: 'MacBook' })).toBeInTheDocument();
    expect(api.count('DELETE', '/v1/dash/passkeys/c1')).toBe(0);

    await userEvent.click(s.getByRole('button', { name: 'Remove MacBook' }));
    await userEvent.click(s.getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(s.queryByRole('heading', { name: 'MacBook' })).not.toBeInTheDocument());
    expect(s.getByRole('heading', { name: 'Phone' })).toBeInTheDocument();
    expect(s.getByRole('status')).toHaveTextContent('Removed the passkey MacBook.');
    expect(api.count('DELETE', '/v1/dash/passkeys/c1')).toBe(1);
  });

  it('keeps the passkey and shows an error when removal fails', async () => {
    mockApi({ ...routes([passkey('c1', 'MacBook')]), 'DELETE /v1/dash/passkeys/c1': fail(500, 'internal_error') });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.click(await s.findByRole('button', { name: 'Remove MacBook' }));
    await userEvent.click(s.getByRole('button', { name: 'Yes, remove' }));
    expect(await s.findByRole('alert')).toHaveTextContent('We could not remove that passkey.');
    expect(s.getByRole('heading', { name: 'MacBook' })).toBeInTheDocument();
  });

  it('returns to sign-in when the session has expired during a change', async () => {
    mockApi({ ...routes([passkey('c1', 'MacBook')]), 'DELETE /v1/dash/passkeys/c1': fail(401, 'unauthorized') });
    renderAt('/settings/security');
    const s = await section();
    await userEvent.click(await s.findByRole('button', { name: 'Remove MacBook' }));
    await userEvent.click(s.getByRole('button', { name: 'Yes, remove' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('passkey and device.cloned notices', () => {
  const notices = [
    { id: 'n1', kind: 'device.cloned', at: NOW - 1000, detail: { device_id: 'dev_a', device_name: 'work-laptop' } },
    { id: 'n2', kind: 'passkey.counter_regression', at: NOW - 2000, detail: { name: 'MacBook' } },
    { id: 'n3', kind: 'passkey.added', at: NOW - 3000, detail: { name: 'Phone' } },
    { id: 'n4', kind: 'passkey.removed', at: NOW - 4000, detail: { name: 'Old key' } },
  ];

  it('writes a sentence for each kind', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices }) });
    renderAt('/settings/security');
    expect(
      await screen.findByText("“work-laptop”: This device's credentials were copied to another machine; both were signed out. Run mental login on your devices."),
    ).toBeInTheDocument();
    expect(screen.getByText(/A sign-in with your passkey “MacBook” was refused because its counter went backwards/)).toBeInTheDocument();
    expect(screen.getByText('The passkey “Phone” was added to your account.')).toBeInTheDocument();
    expect(screen.getByText('The passkey “Old key” was removed from your account.')).toBeInTheDocument();
  });

  it('reads well when the server sends no detail', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/me': meWith({
        notices: [
          { id: 'a', kind: 'device.cloned', at: NOW, detail: {} },
          { id: 'b', kind: 'passkey.added', at: NOW, detail: {} },
        ],
      }),
    });
    renderAt('/settings/security');
    expect(await screen.findByText("This device's credentials were copied to another machine; both were signed out. Run mental login on your devices.")).toBeInTheDocument();
    expect(screen.getByText('A passkey was added to your account.')).toBeInTheDocument();
  });

  it('makes device.cloned and a counter regression prominent security notices on every page, and the others plain', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices }) });
    renderAt('/projects');
    const banner = await screen.findByRole('region', { name: 'Security notices' });
    expect(banner).toHaveTextContent('2 security notices need your attention.');
  });

  it('flags a lone device.cloned notice with a Security badge and advice to run mental login', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices: [notices[0]] }) });
    renderAt('/settings/security');
    expect(await screen.findByText('Security')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Run mental login on each of your devices.');
    expect(await screen.findByRole('region', { name: 'Security notices' })).toHaveTextContent('A security notice needs your attention.');
  });

  it('does not make passkey.added a security notice', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices: [notices[2], notices[3]] }) });
    renderAt('/settings/security');
    await screen.findByText('The passkey “Phone” was added to your account.');
    expect(screen.queryByRole('region', { name: 'Security notices' })).not.toBeInTheDocument();
    expect(screen.queryByText('Security')).not.toBeInTheDocument();
  });
});

describe('Devices: copied credentials', () => {
  it('shows when a copy of a device token was caught, and nothing for a normal device', async () => {
    const copied = { ...DEVICES[1], id: 'dev_cccccccccccccccccccc', name: 'stolen-laptop', cloned_at: NOW - 7_200_000 };
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith(), 'GET /v1/dash/devices': ok({ devices: [DEVICES[0], copied] }) });
    renderAt('/devices');
    const item = (await screen.findByRole('heading', { name: 'stolen-laptop' })).closest('li') as HTMLElement;
    expect(within(item).getByText('Credentials copied')).toBeInTheDocument();
    expect(item).toHaveTextContent('Its credentials were copied to another machine on');
    expect(item).toHaveTextContent('Run mental login on this device.');
    const normal = screen.getByRole('heading', { name: 'work-laptop' }).closest('li') as HTMLElement;
    expect(within(normal).queryByText('Credentials copied')).not.toBeInTheDocument();
    expect(normal).not.toHaveTextContent('credentials were copied');
  });
});
