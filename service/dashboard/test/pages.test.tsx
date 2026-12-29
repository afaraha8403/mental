import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DEVICES, ME, NOW, fail, mockApi, ok, renderAt, signedIn } from './helpers';

describe('devices', () => {
  it('lists devices with when they were seen last and the revoked ones', async () => {
    mockApi(signedIn);
    renderAt('/devices');
    await screen.findByRole('heading', { name: 'old-mac' });
    const items = screen.getAllByRole('listitem');
    const laptop = items.find((i) => within(i).queryByRole('heading', { name: 'work-laptop' }))!;
    const mac = items.find((i) => within(i).queryByRole('heading', { name: 'old-mac' }))!;
    expect(within(laptop).getByText('Connected')).toBeInTheDocument();
    expect(within(laptop).getByText(/^Last seen/)).toHaveTextContent(/Last seen 2 (hours|hr\.?|h) ago/);
    expect(within(laptop).queryByText('Revoked')).not.toBeInTheDocument();
    expect(within(laptop).getByRole('button', { name: /Revoke/ })).toBeInTheDocument();
    expect(within(mac).getAllByText('Revoked').length).toBeGreaterThan(0);
    expect(within(mac).queryByRole('button', { name: /Revoke|Rename/ })).not.toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/devices': ok({ devices: [] }) });
    renderAt('/devices');
    expect(await screen.findByText(/No devices yet/)).toBeInTheDocument();
  });

  it('renames inline with a trimmed name, then reloads the list', async () => {
    let name = 'work-laptop';
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/devices': () => ok({ devices: [{ ...DEVICES[0]!, name }] }),
      'POST /v1/dash/devices/dev_aaaaaaaaaaaaaaaaaaaa/rename': (c) => {
        name = (c.body as { name: string }).name;
        return ok();
      },
    });
    renderAt('/devices');
    await userEvent.click(await screen.findByRole('button', { name: /Rename/ }));
    const input = screen.getByLabelText('Device name');
    await userEvent.clear(input);
    await userEvent.type(input, '  desk  ');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'desk' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith('/rename'))!.body).toEqual({ name: 'desk' });
  });

  it('validates the name is 1 to 64 characters before calling the server', async () => {
    const api = mockApi(signedIn);
    renderAt('/devices');
    await userEvent.click(await screen.findByRole('button', { name: /Rename/ }));
    const input = screen.getByLabelText('Device name');
    await userEvent.clear(input);
    await userEvent.type(input, '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a name.');

    await userEvent.clear(input);
    await userEvent.click(input);
    await userEvent.paste('x'.repeat(65));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('64 characters or fewer');
    expect(api.calls.filter((c) => c.path.endsWith('/rename'))).toHaveLength(0);

    await userEvent.clear(input);
    await userEvent.click(input);
    await userEvent.paste('x'.repeat(64));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls.some((c) => c.path.endsWith('/rename'))).toBe(true));
  });

  it('asks for confirmation before revoking, and Keep it cancels', async () => {
    const api = mockApi({ ...signedIn, 'POST /v1/dash/devices/dev_aaaaaaaaaaaaaaaaaaaa/revoke': ok() });
    renderAt('/devices');
    await userEvent.click(await screen.findByRole('button', { name: /^Revoke(?! all)/ }));
    expect(api.count('POST', '/v1/dash/devices/dev_aaaaaaaaaaaaaaaaaaaa/revoke')).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('button', { name: 'Yes, revoke' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^Revoke(?! all)/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(api.count('POST', '/v1/dash/devices/dev_aaaaaaaaaaaaaaaaaaaa/revoke')).toBe(1));
  });

  it('falls back to sign in when a call returns 401', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/devices': fail(401, 'unauthorized') });
    renderAt('/devices');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('account', () => {
  const openDelete = async () => userEvent.click(await screen.findByRole('button', { name: /^Delete (my )?account/ }));

  it('shows the notice address', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, pro: { active: true, source: 'account', ends_at: null, grace_until: null } }) });
    renderAt('/settings/security');
    await screen.findByRole('heading', { name: 'GitHub' });
    expect(within(screen.getByRole('main')).getByText('ada@example.com')).toBeInTheDocument();
  });

  it('shows the preview plan on the Plan section', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, pro: { active: true, source: 'account', ends_at: null, grace_until: null } }) });
    renderAt('/settings/plan');
    expect(await screen.findByRole('heading', { name: 'Plan' })).toBeInTheDocument();
    expect(screen.getAllByText('Pro is active (preview grant).').length).toBeGreaterThan(0);
  });

  it('says Pro is not active once the server reports it ended past grace', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/me': ok({
        account: { id: 'a', display_name: null, emails: [] },
        entitlements: [{ feature: 'pro', source: 'grant', starts_at: NOW - 9e9, ends_at: NOW - 1000 }],
        pro: { active: false, source: 'account', ends_at: NOW - 1000 - 20 * 86_400_000, grace_until: null },
      }),
    });
    renderAt('/settings/plan');
    expect((await screen.findAllByText(/Pro is not active on this account/)).length).toBeGreaterThan(0);
  });

  it('deletes only after the exact word DELETE, then returns to sign in', async () => {
    const api = mockApi({ ...signedIn, 'POST /v1/dash/account/delete': ok({ finished: true }) });
    renderAt('/settings/data');
    await openDelete();
    const button = within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete my account' });
    const input = screen.getByLabelText('Type DELETE to confirm');
    expect(button).toBeDisabled();
    for (const wrong of ['delete', 'DELETE ', 'DELET']) {
      await userEvent.clear(input);
      await userEvent.type(input, wrong);
      expect(button).toBeDisabled();
    }
    await userEvent.clear(input);
    await userEvent.type(input, 'DELETE');
    expect(button).toBeEnabled();
    await userEvent.click(button);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Your account and its data were deleted.');
    expect(api.calls.find((c) => c.path === '/v1/dash/account/delete')!.body).toEqual({ confirm: 'DELETE' });
  });

  it('says that the account is closed when some data is still to be deleted', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/account/delete': ok({ finished: false }) });
    renderAt('/settings/data');
    await openDelete();
    await userEvent.type(screen.getByLabelText('Type DELETE to confirm'), 'DELETE');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete my account' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/account is closed.*every hour until it is done/);
  });

  it('keeps the account screen and promises nothing when the call fails', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/account/delete': fail(500, 'internal') });
    renderAt('/settings/data');
    await openDelete();
    await userEvent.type(screen.getByLabelText('Type DELETE to confirm'), 'DELETE');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete my account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm that your account is deleted');
  });
});

describe('export my data', () => {
  it('is a plain download link to the export route on the account page', async () => {
    mockApi(signedIn);
    renderAt('/settings/data');
    const link = await screen.findByRole('link', { name: 'Export my data' });
    expect(link).toHaveAttribute('href', '/v1/dash/export');
    expect(link).toHaveAttribute('download');
  });
});
