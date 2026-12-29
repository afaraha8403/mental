import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DEVICE_REQUEST, fail, mockApi, ok, renderAt, signedIn } from './helpers';

const lookup = '/v1/dash/device?user_code=BCDF-GHJK';

async function openDeviceRequest(extra: object = {}) {
  await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'bcdfghjk');
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
  return extra;
}

describe('S5 device approval page', () => {
  it('shows who the browser is signed in as and that the request came from another machine', async () => {
    mockApi({ ...signedIn, ['GET ' + lookup]: ok({ request: DEVICE_REQUEST, viewer_country: 'CA' }) });
    renderAt('/device');
    await openDeviceRequest();
    expect(await within(screen.getByRole('main')).findByText('ada@example.com')).toBeInTheDocument();
    expect(screen.getByText(/Signed in as/)).toBeInTheDocument();
    expect(screen.getByText(/came from another machine/)).toBeInTheDocument();
    expect(screen.queryByText(/differs from your browser/)).not.toBeInTheDocument();
  });

  it('flags a country that differs from the browser own country', async () => {
    mockApi({ ...signedIn, ['GET ' + lookup]: ok({ request: DEVICE_REQUEST, viewer_country: 'DE' }) });
    renderAt('/device');
    await openDeviceRequest();
    expect(await screen.findByText(/differs from your browser/)).toHaveTextContent('Germany (DE)');
  });

  it('renders a hostile device name as plain text', async () => {
    const name = '<img src=x onerror=alert(1)>';
    mockApi({ ...signedIn, ['GET ' + lookup]: ok({ request: { ...DEVICE_REQUEST, name }, viewer_country: null }) });
    const { container } = renderAt('/device');
    await openDeviceRequest();
    expect(await screen.findByText(name)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('S14 sign out everywhere', () => {
  it('posts to revoke-all and returns to sign in', async () => {
    const api = mockApi({ ...signedIn, 'POST /v1/dash/sessions/revoke-all': ok() });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out everywhere' }));
    await waitFor(() => expect(api.count('POST', '/v1/dash/sessions/revoke-all')).toBe(1));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows an error and stays signed in when the call fails', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/sessions/revoke-all': fail(500, 'internal_error') });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out everywhere' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not sign you out everywhere');
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  });
});
