import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fail, mockApi, ok, renderAt, signedIn } from './helpers';

const TOKEN = 'mtl_lnk_' + 'm'.repeat(32);
const PREVIEW = '/v1/dash/account/merge/preview?token=' + TOKEN;

const preview = ok({
  from: {
    emails: [
      { email: 'bob@example.com', verified_at: 1 },
      { email: 'bob@work.example', verified_at: 2 },
    ],
    devices: [
      { id: 'dev_1', name: 'bob-laptop', platform: 'linux', revoked: false },
      { id: 'dev_2', name: 'old-pc', platform: 'win32', revoked: true },
    ],
    projects: [{ id: 'prj_1', name: 'bob-notes', kind: 'personal' }],
    teams: [
      { id: 'team_1', name: 'Acme', role: 'owner', becomes: 'owner', already_member: true },
      { id: 'team_2', name: 'Side', role: 'member', becomes: 'admin', already_member: true },
    ],
    entitlements: 1,
    invites_revoked: 2,
    display_name: null,
  },
  into: { emails: ['ada@example.com'] },
  resumable: false,
});

describe('Account → Merge another account into this one', () => {
  it('asks the other inbox for a link and says the same thing whatever the address is', async () => {
    const api = mockApi({ ...signedIn, 'POST /v1/dash/account/merge/start': ok() });
    renderAt('/settings/data');
    const form = (await screen.findByRole('heading', { name: 'Merge another account into this one' })).closest('form')!;
    await userEvent.type(within(form).getByLabelText('Email address of the other account'), 'bob@example.com');
    await userEvent.click(within(form).getByRole('button', { name: 'Send the merge link' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('If the address belongs to another Mental account');
    expect(api.calls.find((c) => c.path === '/v1/dash/account/merge/start')!.body).toEqual({ email: 'bob@example.com' });
    // The wording never claims the address exists.
    expect(form).not.toHaveTextContent(/we sent|was sent|found/i);
  });

  it('refuses an empty or malformed address without calling the server', async () => {
    const api = mockApi({ ...signedIn });
    renderAt('/settings/data');
    const form = (await screen.findByRole('heading', { name: 'Merge another account into this one' })).closest('form')!;
    await userEvent.click(within(form).getByRole('button', { name: 'Send the merge link' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Enter an email address.');
    expect(api.count('POST', '/v1/dash/account/merge/start')).toBe(0);
  });

  it('shows the server refusal for a malformed address', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/account/merge/start': fail(400, 'bad_request') });
    renderAt('/settings/data');
    const form = (await screen.findByRole('heading', { name: 'Merge another account into this one' })).closest('form')!;
    await userEvent.type(within(form).getByLabelText('Email address of the other account'), 'a@b');
    await userEvent.click(within(form).getByRole('button', { name: 'Send the merge link' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Enter a valid email address.');
  });
});

describe('/merge confirmation page', () => {
  it('lists exactly what moves and keeps the button disabled until MERGE is typed', async () => {
    const api = mockApi({ ...signedIn, [`GET ${PREVIEW}`]: preview });
    renderAt('/merge?token=' + TOKEN);
    const list = await screen.findByRole('list', { name: 'What moves' });
    expect(list).toHaveTextContent('2 email addresses: bob@example.com, bob@work.example');
    expect(list).toHaveTextContent('2 devices: bob-laptop, old-pc (revoked)');
    expect(list).toHaveTextContent('1 project: bob-notes');
    expect(list).toHaveTextContent('2 team memberships: Acme (owner), Side (member, you keep admin)');
    expect(list).toHaveTextContent('1 plan entitlement');
    expect(screen.getByRole('note')).toHaveTextContent('deleted and this cannot be undone');
    expect(screen.getByRole('note')).toHaveTextContent('2 pending invites');
    expect(screen.getByText('ada@example.com', { selector: 'strong' })).toBeInTheDocument();

    const button = screen.getByRole('button', { name: 'Merge accounts' });
    expect(button).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Type MERGE to confirm'), 'merge');
    expect(button).toBeDisabled();
    await userEvent.clear(screen.getByLabelText('Type MERGE to confirm'));
    await userEvent.type(screen.getByLabelText('Type MERGE to confirm'), 'MERGE');
    expect(button).toBeEnabled();
    expect(api.count('POST', '/auth/merge/confirm')).toBe(0);
  });

  it('runs the merge with the token, reloads the session and says what happened', async () => {
    const api = mockApi({
      ...signedIn,
      [`GET ${PREVIEW}`]: preview,
      'POST /auth/merge/confirm': ok({ account: { id: 'acc_aaaaaaaaaaaaaaaaaaaa' }, merged: { emails: ['bob@example.com', 'bob@work.example'], devices: 1, projects: 1, teams: 2 } }),
    });
    renderAt('/merge?token=' + TOKEN);
    await screen.findByRole('list', { name: 'What moves' });
    await userEvent.type(screen.getByLabelText('Type MERGE to confirm'), 'MERGE');
    const meBefore = api.count('GET', '/v1/dash/me');
    await userEvent.click(screen.getByRole('button', { name: 'Merge accounts' }));
    expect(await screen.findByRole('heading', { name: 'Accounts merged' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('2 addresses, 1 device, 1 project and 2 team memberships now belong to ada@example.com');
    expect(api.calls.find((c) => c.path === '/auth/merge/confirm')!.body).toEqual({ token: TOKEN });
    await waitFor(() => expect(api.count('GET', '/v1/dash/me')).toBeGreaterThan(meBefore));
  });

  it('says a link made for another signed-in account is refused, and offers no merge', async () => {
    const api = mockApi({ ...signedIn, [`GET ${PREVIEW}`]: fail(403, 'forbidden', 'This merge link was requested by a different account. Sign in to the account that asked for it, or ask for a new link.') });
    renderAt('/merge?token=' + TOKEN);
    expect(await screen.findByRole('alert')).toHaveTextContent('requested by a different account');
    expect(screen.queryByRole('button', { name: 'Merge accounts' })).not.toBeInTheDocument();
    expect(api.count('POST', '/auth/merge/confirm')).toBe(0);
  });

  it('explains an expired or used link', async () => {
    mockApi({ ...signedIn, [`GET ${PREVIEW}`]: fail(410, 'gone') });
    renderAt('/merge?token=' + TOKEN);
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid, expired or already used');
  });

  it('asks a signed-out visitor to sign in first and loads nothing about the other account', async () => {
    const api = mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt('/merge?token=' + TOKEN);
    expect(await screen.findByRole('heading', { name: 'Sign in to merge' })).toBeInTheDocument();
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(api.calls.some((c) => c.path.includes('merge'))).toBe(false);
  });

  it('shows a page that explains itself when the token is missing', async () => {
    const api = mockApi({ ...signedIn });
    renderAt('/merge');
    expect(await screen.findByRole('heading', { name: 'Merge link missing' })).toBeInTheDocument();
    expect(api.calls.some((c) => c.path.includes('merge'))).toBe(false);
  });

  it('tells the person a half-done merge can be finished with the same link, and lets them retry', async () => {
    let attempts = 0;
    const api = mockApi({
      ...signedIn,
      [`GET ${PREVIEW}`]: preview,
      'POST /auth/merge/confirm': () => (++attempts === 1 ? fail(500, 'internal_error') : ok({ account: { id: 'x' }, merged: { emails: [], devices: 0, projects: 0, teams: 0 } })),
    });
    renderAt('/merge?token=' + TOKEN);
    await screen.findByRole('list', { name: 'What moves' });
    await userEvent.type(screen.getByLabelText('Type MERGE to confirm'), 'MERGE');
    await userEvent.click(screen.getByRole('button', { name: 'Merge accounts' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('stopped part-way and nothing is lost');
    await userEvent.click(screen.getByRole('button', { name: 'Merge accounts' }));
    expect(await screen.findByRole('heading', { name: 'Accounts merged' })).toBeInTheDocument();
    expect(api.count('POST', '/auth/merge/confirm')).toBe(2);
  });

  it('shows the server message when another merge is running', async () => {
    mockApi({ ...signedIn, [`GET ${PREVIEW}`]: preview, 'POST /auth/merge/confirm': fail(409, 'conflict', 'This merge is already running. Wait a minute and check the dashboard.') });
    renderAt('/merge?token=' + TOKEN);
    await screen.findByRole('list', { name: 'What moves' });
    await userEvent.type(screen.getByLabelText('Type MERGE to confirm'), 'MERGE');
    await userEvent.click(screen.getByRole('button', { name: 'Merge accounts' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already running');
  });
});

describe('merge notices', () => {
  it('shows account.merged and account.merge_requested in plain words', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/me': ok({
        account: { id: 'acc_aaaaaaaaaaaaaaaaaaaa', display_name: null, emails: [{ email: 'ada@example.com', verified_at: 1, is_primary: true }] },
        entitlements: [],
        pro: { active: true, source: 'account', ends_at: null, grace_until: null },
        has_recovery_code: true,
        notices: [
          { id: 'n1', kind: 'account.merged', at: Date.now(), detail: { merged_account_id: 'acc_x', emails: ['bob@example.com'], devices: 2, projects: 3, teams: 1 } },
          { id: 'n2', kind: 'account.merge_requested', at: Date.now(), detail: { requested_by: 'a***@example.com' } },
        ],
      }),
    });
    renderAt('/settings/security');
    expect(await screen.findByText(/was merged into this one: 2 device\(s\), 3 project\(s\) and 1 address\(es\) now belong here/)).toBeInTheDocument();
    expect(screen.getByText(/The account a\*\*\*@example\.com asked to merge this account into it/)).toBeInTheDocument();
    expect(screen.getAllByText('Security').length).toBeGreaterThan(0);
  });
});
