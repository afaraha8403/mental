import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DEVICES, ME, NOW, TEAM_ID, fail, mockApi, ok, renderAt, signedIn, teamDetail, teamsList } from './helpers';

// Appendix F envelopes. `pro` and `notices` ride on GET /v1/dash/me.
const DAY = 86_400_000;
const proNone = { active: false, source: null, ends_at: null, grace_until: null };
const meWith = (extra: object = {}) => ok({ ...ME, pro: { active: true, source: 'account', ends_at: null, grace_until: null }, notices: [], ...extra });

describe('Pro state', () => {
  it('says what Pro unlocks and offers Request access, with no purchase flow', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ pro: proNone }) });
    renderAt('/projects');
    const banner = await screen.findByRole('complementary', { name: 'Pro status' });
    expect(banner).toHaveTextContent('Pro is not active on this account. Pro syncs your Mental notes between your computers and your team.');
    expect(within(banner).getByRole('button', { name: 'Request access' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /upgrade|buy|purchase/i })).not.toBeInTheDocument();
  });

  it('shows the source and end date when Pro is active', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ pro: { active: true, source: 'account', ends_at: NOW + 30 * DAY, grace_until: null } }) });
    renderAt('/projects');
    const banner = await screen.findByRole('complementary', { name: 'Pro status' });
    expect(banner).toHaveTextContent(/Pro is active \(preview grant, until .+\)\./);
  });

  it('says syncing is read-only until the grace date', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ pro: { active: false, source: 'account', ends_at: NOW - 2 * DAY, grace_until: NOW + 12 * DAY } }) });
    renderAt('/projects');
    const banner = await screen.findByRole('complementary', { name: 'Pro status' });
    expect(banner).toHaveTextContent(/Pro ended on .+; syncing is read-only until .+\./);
  });

  it('derives the state from entitlements when the server sends no pro field', async () => {
    mockApi(signedIn);
    renderAt('/projects');
    expect(await screen.findByRole('complementary', { name: 'Pro status' })).toHaveTextContent('Pro is active (preview grant).');
  });

  it('disables Create team without Pro and explains why', async () => {
    const api = mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ pro: proNone }), 'GET /v1/dash/teams': teamsList });
    renderAt('/teams');
    await userEvent.click(await screen.findByRole('button', { name: 'New team' }));
    const button = await screen.findByRole('button', { name: 'Create team' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/needs Mental Pro/);
    expect(api.count('POST', '/v1/dash/teams')).toBe(0);
  });

  it('shows a 402 pro_required from create team clearly', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith(), 'GET /v1/dash/teams': teamsList, 'POST /v1/dash/teams': fail(402, 'pro_required') });
    renderAt('/teams');
    await userEvent.click(await screen.findByRole('button', { name: 'New team' }));
    await userEvent.type(await screen.findByLabelText('Team name'), 'Acme 2');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mental Pro is required to do this. Ask the maintainer for a preview grant.');
  });

  it('shows team Pro state and disables Invite when the team has no Pro', async () => {
    const detail = teamDetail('owner');
    const body = detail.body as unknown as { team: object };
    body.team = { ...body.team, pro: false };
    const api = mockApi({ ...signedIn, 'GET /v1/dash/me': meWith(), [`GET /v1/dash/teams/${TEAM_ID}`]: detail });
    renderAt(`/teams/${TEAM_ID}`);
    expect(await screen.findByText('No team Pro')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Invite' }));
    const button = await screen.findByRole('button', { name: 'Create invite' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Invites need Pro on this team/);
    expect(api.count('POST', `/v1/dash/teams/${TEAM_ID}/invites`)).toBe(0);
  });

  it('shows a 402 pro_required from an invite', async () => {
    const detail = teamDetail('owner');
    const body = detail.body as unknown as { team: object };
    body.team = { ...body.team, pro: true };
    mockApi({
      ...signedIn,
      'GET /v1/dash/me': meWith(),
      [`GET /v1/dash/teams/${TEAM_ID}`]: detail,
      [`POST /v1/dash/teams/${TEAM_ID}/invites`]: fail(402, 'pro_required'),
    });
    renderAt(`/teams/${TEAM_ID}`);
    expect(await screen.findByText('Team Pro')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Invite' }));
    await userEvent.type(await screen.findByLabelText('Email address'), 'new@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Create invite' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mental Pro is required');
  });
});

describe('notices', () => {
  const notices: { id: string; kind: string; at: number; detail: object; read_at?: number }[] = [
    { id: 'n1', kind: 'device.approved_by_device', at: NOW - 60_000, detail: { device_name: 'new-laptop', platform: 'linux', approved_by_name: 'work-laptop' } },
    { id: 'n2', kind: 'device.cloned', at: NOW - 120_000, detail: { device_name: 'old-mac' } },
    { id: 'n3', kind: 'device.revoked_all', at: NOW - 180_000, detail: {}, read_at: NOW - 1000 },
  ];

  it('lists notices, makes the two security kinds prominent, and flags them on every page', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices }) });
    renderAt('/projects');
    const banner = await screen.findByRole('region', { name: 'Security notices' });
    expect(banner).toHaveTextContent('2 security notices need your attention.');
    expect(within(banner).getByRole('link')).toHaveAttribute('href', '/settings/security#notices');
  });

  it('renders each notice with what to do about it on security ones', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices }) });
    renderAt('/settings/security');
    expect(await screen.findByText(/The device “new-laptop” \(linux\) was approved by your device “work-laptop”/)).toBeInTheDocument();
    expect(screen.getByText(/^“old-mac”: This device's credentials were copied/)).toBeInTheDocument();
    expect(screen.getAllByText(/If this wasn’t you,/)).toHaveLength(1);
    expect(screen.getAllByText(/check your GitHub account/)).toHaveLength(2);
    expect(screen.getAllByText('Security')).toHaveLength(2);
    // The read notice has no button and no advice.
    expect(screen.getAllByRole('button', { name: /^Mark as read/ })).toHaveLength(2);
  });

  it('treats a browser-approved device as a security notice and keeps the server order (security first)', async () => {
    const list = [
      { id: 'b1', kind: 'device.approved_in_browser', at: NOW - 3_600_000, detail: { device_name: 'unknown-box', platform: 'linux', network: '10.0.1.0/24', country: 'DE' } },
      { id: 'b2', kind: 'pro.lapsed', at: NOW - 1000, detail: {} },
    ];
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices: list }) });
    renderAt('/settings/security');
    expect(await screen.findByText(/The device “unknown-box” \(linux\) was approved from a signed-in browser on network 10\.0\.1\.0\/24 \(DE\)\./)).toBeInTheDocument();
    expect(screen.getAllByText('Security')).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Security notices' })).toHaveTextContent('A security notice needs your attention.');
    const items = within(document.getElementById('notices')!).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('unknown-box');
    expect(items[1]).toHaveTextContent('Pro ended');
  });

  it('marks a notice read, reloads the account and announces it', async () => {
    let list = notices;
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/me': () => meWith({ notices: list }),
      'POST /v1/dash/notices/n2/read': () => {
        list = list.map((n) => (n.id === 'n2' ? { ...n, read_at: NOW } : n));
        return ok();
      },
    });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: /^Mark as read: “old-mac”/ }));
    expect(await screen.findByText('Marked as read.')).toBeInTheDocument();
    expect(api.count('POST', '/v1/dash/notices/n2/read')).toBe(1);
    expect(api.count('GET', '/v1/dash/me')).toBe(2);
    expect(screen.getAllByRole('button', { name: /^Mark as read/ })).toHaveLength(1);
  });

  it('says nothing when there are no notices', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith() });
    renderAt('/settings/security');
    expect(await screen.findByText('Nothing to report.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Security notices' })).not.toBeInTheDocument();
  });
});

describe('devices: lineage and revoke', () => {
  const A = 'dev_aaaaaaaaaaaaaaaaaaaa';
  const lineage = [
    { ...DEVICES[0]!, approved_by_device_id: null, approved_by_name: null, children: ['dev_cccccccccccccccccccc', 'dev_dddddddddddddddddddd', 'dev_bbbbbbbbbbbbbbbbbbbb'] },
    { ...DEVICES[1]! },
    { id: 'dev_cccccccccccccccccccc', name: 'child-one', platform: 'linux', created_at: NOW - DAY, revoked_at: null, approved_by_device_id: A, approved_by_name: 'work-laptop', children: [] },
    { id: 'dev_dddddddddddddddddddd', name: 'child-two', platform: 'darwin', created_at: NOW - DAY, revoked_at: null, approved_by_device_id: A, approved_by_name: 'work-laptop', children: [] },
  ];

  it('shows who approved each device', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/devices': ok({ devices: lineage }) });
    renderAt('/devices');
    const parent = (await screen.findByRole('heading', { name: 'work-laptop' })).closest('li')!;
    expect(within(parent).getByText('Approved in browser')).toBeInTheDocument();
    const child = screen.getByRole('heading', { name: 'child-one' }).closest('li')!;
    expect(within(child).getByText('Approved by work-laptop')).toBeInTheDocument();
  });

  it('lists live children unchecked, and sends exactly the checked ones as `also`', async () => {
    const api = mockApi({ ...signedIn, 'GET /v1/dash/devices': ok({ devices: lineage }), [`POST /v1/dash/devices/${A}/revoke`]: ok() });
    renderAt('/devices');
    await userEvent.click(within((await screen.findByRole('heading', { name: 'work-laptop' })).closest('li')!).getByRole('button', { name: /^Revoke/ }));
    const group = screen.getByRole('group', { name: 'Confirm revoking work-laptop' });
    const boxes = within(group).getAllByRole('checkbox');
    // The revoked child (old-mac) is not offered.
    expect(boxes.map((b) => b.closest('label')!.textContent)).toEqual([expect.stringContaining('child-one'), expect.stringContaining('child-two')]);
    expect(boxes.every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    await userEvent.click(within(group).getByLabelText(/child-two/));
    await userEvent.click(within(group).getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(api.count('POST', `/v1/dash/devices/${A}/revoke`)).toBe(1));
    expect(api.calls.find((c) => c.path.endsWith('/revoke'))!.body).toEqual({ also: ['dev_dddddddddddddddddddd'] });
  });

  it('sends an empty `also` when nothing is checked', async () => {
    const api = mockApi({ ...signedIn, 'GET /v1/dash/devices': ok({ devices: lineage }), [`POST /v1/dash/devices/${A}/revoke`]: ok() });
    renderAt('/devices');
    await userEvent.click(within((await screen.findByRole('heading', { name: 'work-laptop' })).closest('li')!).getByRole('button', { name: /^Revoke/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(api.count('POST', `/v1/dash/devices/${A}/revoke`)).toBe(1));
    expect(api.calls.find((c) => c.path.endsWith('/revoke'))!.body).toEqual({ also: [] });
  });

  it('revoke all needs the exact typed text and explains every machine must log in again', async () => {
    const api = mockApi({ ...signedIn, 'GET /v1/dash/devices': ok({ devices: lineage }), 'POST /v1/dash/devices/revoke-all': ok() });
    renderAt('/devices');
    expect(await screen.findByText(/every machine must run/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Revoke all devices' }));
    const submit = screen.getByRole('button', { name: 'Revoke all devices' });
    expect(submit).toBeDisabled();
    const input = screen.getByLabelText('Type REVOKE ALL to confirm');
    await userEvent.type(input, 'revoke all');
    expect(submit).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, 'REVOKE ALL');
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    expect(await screen.findByText('All devices were revoked.')).toBeInTheDocument();
    expect(api.count('POST', '/v1/dash/devices/revoke-all')).toBe(1);
    expect(api.count('GET', '/v1/dash/devices')).toBe(2);
  });

  it('shows an error when revoke all fails', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/devices': ok({ devices: lineage }), 'POST /v1/dash/devices/revoke-all': fail(500, 'internal') });
    renderAt('/devices');
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke all devices' }));
    await userEvent.type(screen.getByLabelText('Type REVOKE ALL to confirm'), 'REVOKE ALL');
    await userEvent.click(screen.getByRole('button', { name: 'Revoke all devices' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not revoke your devices');
  });
});
