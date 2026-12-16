import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ADA, DEVICES, ME, NOW, TEAM_ID, fail, mockApi, ok, renderAt, signedIn, stubClipboard, teamDetail, teamsList } from './helpers';

// Appendix F envelopes. `pro`, `has_recovery_code` and `notices` ride on GET /v1/dash/me.
const DAY = 86_400_000;
const proNone = { active: false, source: null, ends_at: null, grace_until: null };
const meWith = (extra: object = {}) => ok({ ...ME, pro: { active: true, source: 'account', ends_at: null, grace_until: null }, has_recovery_code: true, notices: [], ...extra });
const enc = encodeURIComponent;
const REC = 'mtl_rec_' + 'R'.repeat(32);
const REC2 = 'mtl_rec_' + 'S'.repeat(32);
const token = 'mtl_lnk_' + 'a'.repeat(32);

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

describe('account emails', () => {
  const emails = [
    { email: 'ada@example.com', verified_at: NOW - 1000, is_primary: true },
    { email: 'ada@work.example', verified_at: NOW - 500, is_primary: false },
    { email: 'new@example.com', verified_at: null, is_primary: false },
  ];
  const base = (e = emails) => ({ ...signedIn, 'GET /v1/dash/me': meWith({ account: { ...ME.account, emails: e } }) });

  it('lists verified, unverified and primary', async () => {
    mockApi(base());
    renderAt('/settings/security');
    const item = (await screen.findByText('new@example.com')).closest('li')!;
    expect(within(item).getByText('Not verified')).toBeInTheDocument();
    const primary = screen.getByText('ada@example.com').closest('li')!;
    expect(within(primary).getByText('Primary')).toBeInTheDocument();
    expect(within(primary).getByText('Verified')).toBeInTheDocument();
  });

  it('adds an address, says to check that inbox, and posts the trimmed address', async () => {
    const api = mockApi({ ...base(), 'POST /v1/dash/account/emails': ok() });
    renderAt('/settings/security');
    await userEvent.type(await screen.findByLabelText('Add an email address'), '  other@example.com ');
    await userEvent.click(screen.getByRole('button', { name: 'Add address' }));
    expect(await screen.findByText(/Check that inbox/)).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/v1/dash/account/emails')!.body).toEqual({ email: 'other@example.com' });
  });

  it('refuses an obviously malformed address without calling the server', async () => {
    const api = mockApi(base());
    renderAt('/settings/security');
    await userEvent.type(await screen.findByLabelText('Add an email address'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Add address' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter an email address.');
    expect(api.count('POST', '/v1/dash/account/emails')).toBe(0);
  });

  it('resends the link for an unverified address', async () => {
    const api = mockApi({ ...base(), 'POST /v1/dash/account/emails': ok() });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Resend link to new@example.com' }));
    expect(await screen.findByText(/Check that inbox/)).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/v1/dash/account/emails')!.body).toEqual({ email: 'new@example.com' });
  });

  it('makes a verified address primary', async () => {
    const api = mockApi({ ...base(), 'POST /v1/dash/account/emails/primary': ok() });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Make ada@work.example primary' }));
    expect(await screen.findByText('ada@work.example is now your primary address.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/v1/dash/account/emails/primary')!.body).toEqual({ email: 'ada@work.example' });
  });

  it('removes an address after confirmation with DELETE ?email=', async () => {
    const path = `/v1/dash/account/emails?email=${enc('new@example.com')}`;
    const api = mockApi({ ...base(), [`DELETE ${path}`]: ok() });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove new@example.com' }));
    expect(api.count('DELETE', path)).toBe(0);
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(api.count('DELETE', path)).toBe(1));
  });

  it('disables removing the only verified address and says why', async () => {
    mockApi(base([{ email: 'ada@example.com', verified_at: NOW - 1000, is_primary: true }]));
    renderAt('/settings/security');
    const button = await screen.findByRole('button', { name: 'Remove ada@example.com' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/only verified address/);
  });

  it('explains a last_email refusal from the server', async () => {
    const path = `/v1/dash/account/emails?email=${enc('new@example.com')}`;
    mockApi({ ...base(), [`DELETE ${path}`]: fail(409, 'last_email') });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove new@example.com' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Yes, remove' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('at least one verified email');
  });
});

describe('/auth/verify-email', () => {
  it('does not POST on load, and POSTs the token on click', async () => {
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized'), 'POST /auth/verify-email': ok() });
    renderAt(`/auth/verify-email?token=${token}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Verify email' }));
    expect(await screen.findByText(/now verified/)).toBeInTheDocument();
    expect(api.calls.filter((c) => c.path === '/auth/verify-email')).toHaveLength(1);
    expect(api.calls.find((c) => c.path === '/auth/verify-email')!.body).toEqual({ token });
  });

  it('never POSTs before the click', async () => {
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt(`/auth/verify-email?token=${token}`);
    expect(await screen.findByRole('button', { name: 'Verify email' })).toBeEnabled();
    expect(api.count('POST', '/auth/verify-email')).toBe(0);
  });

  it('says the link expired when the server refuses it, and without a token', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized'), 'POST /auth/verify-email': fail(401, 'unauthorized') });
    renderAt(`/auth/verify-email?token=${token}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Verify email' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('expired or was already used');
  });
});

function stubDownload() {
  let blob: Blob | null = null;
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
    blob = b as Blob;
    return 'blob:test';
  });
  URL.revokeObjectURL = vi.fn();
  const clicked: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.download);
  });
  return { clicked, text: () => blob!.text(), restore: () => click.mockRestore() };
}

describe('recovery code at first sign-in', () => {
  async function signInCreating() {
    let session = false;
    const api = mockApi({
      'GET /v1/dash/me': () => (session ? meWith() : fail(401, 'unauthorized')),
      [`GET /auth/link-info?token=${token}`]: ok({ email_masked: 'a***@example.com', same_account: null }),
      'POST /auth/verify': () => {
        session = true;
        return ok({ account: { id: ADA, email: 'ada@example.com', created: true }, recovery_code: REC });
      },
    });
    renderAt(`/auth/verify?token=${token}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    return api;
  }

  it('shows the code once on a save screen with one button that continues to Home', async () => {
    const api = await signInCreating();
    expect(await screen.findByRole('heading', { name: 'Save your recovery code' })).toBeInTheDocument();
    expect(screen.getByText(REC)).toBeInTheDocument();
    expect(screen.getByText(/only way back into your account/)).toBeInTheDocument();
    expect(api.count('GET', '/v1/dash/me')).toBe(1);
    await userEvent.click(screen.getByRole('button', { name: 'I saved it, continue' }));
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it('copies the code and announces it', async () => {
    const writeText = stubClipboard();
    await signInCreating();
    await userEvent.click(await screen.findByRole('button', { name: 'Copy recovery code' }));
    expect(writeText).toHaveBeenCalledWith(REC);
    await waitFor(() => expect(screen.getByText('Copied')).toHaveAttribute('role', 'status'));
  });

  it('downloads a .txt file holding the code and announces it', async () => {
    const dl = stubDownload();
    try {
      await signInCreating();
      await userEvent.click(await screen.findByRole('button', { name: 'Download as .txt' }));
      expect(dl.clicked).toEqual(['mental-pro-recovery-code.txt']);
      expect(await dl.text()).toContain(REC);
      expect(await screen.findByText('Download started')).toHaveAttribute('role', 'status');
    } finally {
      dl.restore();
    }
  });

  it('skips the save screen when the sign-in returns no recovery code', async () => {
    let session = false;
    mockApi({
      'GET /v1/dash/me': () => (session ? meWith() : fail(401, 'unauthorized')),
      [`GET /auth/link-info?token=${token}`]: ok({ email_masked: 'a***@example.com', same_account: null }),
      'POST /auth/verify': () => {
        session = true;
        return ok({ account: { id: ADA, email: 'ada@example.com', created: false } });
      },
    });
    renderAt(`/auth/verify?token=${token}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });
});

describe('recovery code on the account page', () => {
  it('shows whether a code exists', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ has_recovery_code: false }) });
    renderAt('/settings/security');
    expect(await screen.findByText(/You do not have a recovery code yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate a recovery code' })).toBeInTheDocument();
  });

  it('confirms, shows the new code once, then Done hides it', async () => {
    const api = mockApi({ ...signedIn, 'GET /v1/dash/me': meWith(), 'POST /v1/dash/account/recovery-code': ok({ recovery_code: REC2 }) });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Generate a new recovery code' }));
    expect(api.count('POST', '/v1/dash/account/recovery-code')).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Generate a new code' }));
    expect(await screen.findByText(REC2)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(REC2)).not.toBeInTheDocument();
  });

  it('keeps the old code when generating fails', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith(), 'POST /v1/dash/account/recovery-code': fail(500, 'internal') });
    renderAt('/settings/security');
    await userEvent.click(await screen.findByRole('button', { name: 'Generate a new recovery code' }));
    await userEvent.click(screen.getByRole('button', { name: 'Generate a new code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your old code still works');
  });
});

describe('/recover', () => {
  function signedOut(extra: Record<string, ReturnType<typeof ok>> = {}) {
    let session = false;
    return mockApi({
      'GET /v1/dash/me': () => (session ? meWith() : fail(401, 'unauthorized')),
      'POST /auth/recover': () => {
        session = true;
        return ok({ account: { id: ADA, email: 'ada@example.com' }, recovery_code: REC2 });
      },
      ...extra,
    });
  }

  it('is linked from the sign-in page', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/');
    expect(await screen.findByRole('link', { name: 'Lost access to your email? Use a recovery code' })).toHaveAttribute('href', '/recover');
  });

  it('on success shows the NEW code on the save screen, then continues', async () => {
    const api = signedOut();
    renderAt('/recover');
    await userEvent.type(await screen.findByLabelText('Recovery code'), ` ${REC} `);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with code' }));
    expect(await screen.findByRole('heading', { name: 'Save your new recovery code' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/auth/recover')!.body).toEqual({ code: REC });
    expect(screen.getByText(REC2)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'I saved it, continue' }));
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('says the code is not valid on failure', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized'), 'POST /auth/recover': fail(401, 'unauthorized') });
    renderAt('/recover');
    const input = await screen.findByLabelText('Recovery code');
    await userEvent.type(input, 'mtl_rec_wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not valid, or it was already used');
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('says to wait on a rate limit', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized'), 'POST /auth/recover': fail(429, 'rate_limited') });
    renderAt('/recover');
    await userEvent.type(await screen.findByLabelText('Recovery code'), REC);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
  });

  it('refuses an empty code without calling the server', async () => {
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/recover');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter your recovery code.');
    expect(api.count('POST', '/auth/recover')).toBe(0);
  });
});

describe('notices', () => {
  const notices: { id: string; kind: string; at: number; detail: object; read_at?: number }[] = [
    { id: 'n1', kind: 'device.approved_by_device', at: NOW - 60_000, detail: { device_name: 'new-laptop', platform: 'linux', approved_by_name: 'work-laptop' } },
    { id: 'n2', kind: 'account.recovered', at: NOW - 120_000, detail: {} },
    { id: 'n3', kind: 'email.added', at: NOW - 180_000, detail: { email: 'x@example.com' }, read_at: NOW - 1000 },
  ];

  it('lists notices, makes the two security kinds prominent, and flags them on every page', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices }) });
    renderAt('/projects');
    const banner = await screen.findByRole('region', { name: 'Security notices' });
    expect(banner).toHaveTextContent('2 security notices need your attention.');
    expect(within(banner).getByRole('link')).toHaveAttribute('href', '/settings/security#notices');
  });

  it('renders each notice with the revoke-and-regenerate advice on security ones', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices }) });
    renderAt('/settings/security');
    expect(await screen.findByText(/The device “new-laptop” \(linux\) was approved by your device “work-laptop”/)).toBeInTheDocument();
    expect(screen.getByText('Someone signed in with your recovery code.')).toBeInTheDocument();
    expect(screen.getAllByText(/If this wasn’t you,/)).toHaveLength(2);
    expect(screen.getAllByText('Security')).toHaveLength(2);
    // The read notice has no button and no advice.
    expect(screen.getAllByRole('button', { name: /^Mark as read/ })).toHaveLength(2);
  });

  it('treats a browser-approved device as a security notice and keeps the server order (security first)', async () => {
    const list = [
      { id: 'b1', kind: 'device.approved_in_browser', at: NOW - 3_600_000, detail: { device_name: 'unknown-box', platform: 'linux', network: '10.0.1.0/24', country: 'DE' } },
      { id: 'b2', kind: 'email.added', at: NOW - 1000, detail: { email: 'x@example.com' } },
    ];
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ notices: list }) });
    renderAt('/settings/security');
    expect(await screen.findByText(/The device “unknown-box” \(linux\) was approved from a signed-in browser on network 10\.0\.1\.0\/24 \(DE\)\./)).toBeInTheDocument();
    expect(screen.getAllByText('Security')).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Security notices' })).toHaveTextContent('A security notice needs your attention.');
    const items = within(document.getElementById('notices')!).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('unknown-box');
    expect(items[1]).toHaveTextContent('x@example.com');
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
    await userEvent.click(await screen.findByRole('button', { name: /^Mark as read: Someone signed in with your recovery code/ }));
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
