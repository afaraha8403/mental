import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DEVICE_REQUEST, DEVICES, ME, NOW, PROJECTS, TEAM_ID, fail, mockApi, ok, renderAt, signedIn, stubClipboard, teamDetail, teamsList } from './helpers';

const pro = (active: boolean) => ({ active, source: active ? 'account' : null, ends_at: null, grace_until: null });
const me = (extra: object = {}) => ok({ ...ME, pro: pro(true), has_recovery_code: true, notices: [], access_request: null, ...extra });
const none = { 'GET /v1/dash/devices': ok({ devices: [] }), 'GET /v1/dash/projects': ok({ projects: [] }), 'GET /v1/dash/teams': ok({ teams: [] }) };
const stepItem = (name: string) => screen.getByRole('heading', { name: new RegExp(`^${name}`) }).closest('li')!;

describe('Home: Get started checklist', () => {
  it('with nothing done, shows four steps with their commands and the first as the next action', async () => {
    mockApi({ ...signedIn, ...none, 'GET /v1/dash/me': me() });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Get started' })).toBeInTheDocument();
    expect(screen.getByText('0 of 4 steps done.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent?.trim())).toEqual([
      'Install Mental',
      'Connect this computer',
      'Sync a repository',
      'Invite your team',
    ]);
    expect(screen.getByText('npm i -g @balacode/mental')).toBeInTheDocument();
    expect(screen.getByText('mental login')).toBeInTheDocument();
    expect(screen.getByText('mental sync')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Enter the code' })).toHaveAttribute('href', '/device');
    expect(screen.getByRole('link', { name: 'Go to Teams' })).toHaveAttribute('href', '/teams');
    expect(screen.queryByText('Done')).not.toBeInTheDocument();
    expect(stepItem('Install Mental')).toHaveClass('current');
  });

  it('ticks Install and Connect once a computer is connected, and ignores revoked devices', async () => {
    mockApi({
      ...signedIn,
      ...none,
      'GET /v1/dash/me': me(),
      'GET /v1/dash/devices': ok({ devices: DEVICES }),
    });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Get started' });
    expect(screen.getByText('2 of 4 steps done.')).toBeInTheDocument();
    expect(within(stepItem('Install Mental')).getByText('Done')).toBeInTheDocument();
    expect(within(stepItem('Connect this computer')).getByText('1 computer is connected.')).toBeInTheDocument();
    expect(within(stepItem('Sync a repository')).queryByText('Done')).not.toBeInTheDocument();
    expect(stepItem('Sync a repository')).toHaveClass('current');
  });

  it('does not tick Install while the only device is revoked', async () => {
    mockApi({ ...signedIn, ...none, 'GET /v1/dash/me': me(), 'GET /v1/dash/devices': ok({ devices: [DEVICES[1]] }) });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Get started' });
    expect(screen.getByText('0 of 4 steps done.')).toBeInTheDocument();
  });

  it('ticks Invite only for a team with another member or a pending invite', async () => {
    const alone = ok({ team: { id: TEAM_ID, name: 'Acme', slug: 'acme', role: 'owner' }, members: [{ account_id: 'a', handle: 'ada', role: 'owner', status: 'active' }], projects: [], invites: [] });
    mockApi({ ...signedIn, ...none, 'GET /v1/dash/me': me(), 'GET /v1/dash/teams': teamsList, [`GET /v1/dash/teams/${TEAM_ID}`]: alone });
    const { unmount } = renderAt('/');
    await screen.findByRole('heading', { name: 'Get started' });
    expect(within(stepItem('Invite your team')).queryByText('Done')).not.toBeInTheDocument();
    unmount();

    mockApi({ ...signedIn, ...none, 'GET /v1/dash/me': me(), 'GET /v1/dash/teams': teamsList, [`GET /v1/dash/teams/${TEAM_ID}`]: teamDetail('owner') });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Get started' });
    expect(within(stepItem('Invite your team')).getByText('Done')).toBeInTheDocument();
  });

  it('collapses to a summary with quick links when everything is done', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/me': me(),
      'GET /v1/dash/devices': ok({ devices: DEVICES }),
      'GET /v1/dash/projects': ok({ projects: PROJECTS }),
      'GET /v1/dash/teams': teamsList,
      [`GET /v1/dash/teams/${TEAM_ID}`]: teamDetail('owner'),
    });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'You are all set' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Get started' })).not.toBeInTheDocument();
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects');
    expect(main.getByRole('link', { name: 'Teams' })).toHaveAttribute('href', '/teams');
    expect(main.getByRole('link', { name: 'Devices' })).toHaveAttribute('href', '/devices');
    expect(main.getByText('2 projects')).toBeInTheDocument();
  });

  it('offers a retry when the progress cannot be loaded', async () => {
    mockApi({ ...signedIn, ...none, 'GET /v1/dash/me': me(), 'GET /v1/dash/projects': fail(500, 'internal') });
    renderAt('/');
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('copy button', () => {
  it('copies the command and announces it through a status region', async () => {
    const writeText = stubClipboard();
    mockApi({ ...signedIn, ...none, 'GET /v1/dash/me': me() });
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Copy install command' }));
    expect(writeText).toHaveBeenCalledWith('npm i -g @balacode/mental');
    expect(await screen.findByText('Copied')).toHaveAttribute('role', 'status');
  });

  it('says so when the clipboard is blocked', async () => {
    stubClipboard(true);
    mockApi({ ...signedIn, ...none, 'GET /v1/dash/me': me() });
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Copy login command' }));
    expect(await screen.findByText(/Copy failed/)).toHaveAttribute('role', 'status');
  });
});

describe('/device next step', () => {
  const lookup = '/v1/dash/device?user_code=BCDF-GHJK';

  it('says which step this is, and after approval shows mental sync and a link to Home', async () => {
    const writeText = stubClipboard();
    const api = mockApi({ ...signedIn, ['GET ' + lookup]: ok({ request: DEVICE_REQUEST }), 'POST /v1/dash/device/approve': ok() });
    renderAt('/device');
    expect(await screen.findByText('Step 2 of 4: Connect this computer')).toBeInTheDocument();
    expect(screen.getByText(/Approving gives that computer access to your Mental Pro account/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Code from your terminal'), 'bcdfghjk');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(await screen.findByRole('heading', { name: 'Device approved' })).toBeInTheDocument();
    expect(screen.getByText(/go back to your terminal/)).toBeInTheDocument();
    expect(screen.getByText('mental sync')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copy sync command' }));
    expect(writeText).toHaveBeenCalledWith('mental sync');
    expect(screen.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/');
    // The approval wrote a notice, so the account is re-read for the status area.
    await waitFor(() => expect(api.count('GET', '/v1/dash/me')).toBe(2));
  });

  it('shows no next step after a denial', async () => {
    mockApi({ ...signedIn, ['GET ' + lookup]: ok({ request: DEVICE_REQUEST }), 'POST /v1/dash/device/deny': ok() });
    renderAt('/device');
    await userEvent.type(await screen.findByLabelText('Code from your terminal'), 'bcdfghjk');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    expect(await screen.findByRole('heading', { name: 'Request denied' })).toBeInTheDocument();
    expect(screen.queryByText('mental sync')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Go to Home' })).not.toBeInTheDocument();
  });
});

describe('Request access', () => {
  const noPro = { 'GET /v1/dash/me': () => me({ pro: pro(false) }) };

  it('explains Pro on Home with one Request access button; after the click it reads Access requested with the date', async () => {
    let request: object | null = null;
    const api = mockApi({
      ...signedIn,
      ...none,
      'GET /v1/dash/me': () => me({ pro: pro(false), access_request: request }),
      'POST /v1/pro/access-request': () => {
        request = { created_at: NOW, message: null };
        return ok({ request });
      },
    });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Mental Pro is not active yet' })).toBeInTheDocument();
    expect(screen.getByText(/syncing your notes between your computers/)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Request access' });
    expect(screen.getAllByRole('button', { name: 'Request access' })).toHaveLength(1);
    await userEvent.click(button);

    const done = await screen.findByRole('button', { name: 'Access requested' });
    expect(done).toBeDisabled();
    expect(screen.getByText(/Requested on/)).toBeInTheDocument();
    expect(api.count('POST', '/v1/pro/access-request')).toBe(1);
    expect(api.calls.find((c) => c.path === '/v1/pro/access-request')!.body).toEqual({});
  });

  it('shows the same button in the status area on other pages', async () => {
    mockApi({ ...signedIn, ...noPro });
    renderAt('/projects');
    const banner = await screen.findByRole('complementary', { name: 'Pro status' });
    expect(within(banner).getByRole('button', { name: 'Request access' })).toBeInTheDocument();
  });

  it('starts as Access requested when a request is already open', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': () => me({ pro: pro(false), access_request: { created_at: NOW - 86_400_000, message: null } }) });
    renderAt('/projects');
    const banner = await screen.findByRole('complementary', { name: 'Pro status' });
    expect(within(banner).getByRole('button', { name: 'Access requested' })).toBeDisabled();
    expect(within(banner).queryByRole('button', { name: 'Request access' })).not.toBeInTheDocument();
  });

  it('shows an error and keeps the button when the request fails', async () => {
    mockApi({ ...signedIn, ...noPro, 'POST /v1/pro/access-request': fail(500, 'internal') });
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: 'Request access' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not send your request');
    expect(screen.getByRole('button', { name: 'Request access' })).toBeEnabled();
  });

  it('does not offer it when Pro is active', async () => {
    mockApi({ ...signedIn, ...none, 'GET /v1/dash/me': me() });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Get started' });
    expect(screen.queryByRole('button', { name: /access/i })).not.toBeInTheDocument();
  });
});

describe('security notice tone', () => {
  const approval = (extra: object = {}) => ({ id: 'ntc_1', kind: 'device.approved_in_browser', at: NOW, detail: { device_name: 'ada-laptop', platform: 'linux' }, ...extra });
  const status = () => screen.findByRole('group', { name: 'Account status' });

  it('shows a calm line, not the alarm, for a device this browser approved', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': () => me({ notices: [approval({ by_this_session: true })] }) });
    renderAt('/projects');
    const area = await status();
    expect(within(area).getByText(/New computer ada-laptop connected/)).toBeInTheDocument();
    expect(within(area).getByRole('link', { name: 'Review' })).toHaveAttribute('href', '/settings/security#notices');
    expect(screen.queryByText(/security notice needs your attention/)).not.toBeInTheDocument();
  });

  it('keeps the red alarm for a device approved by another session', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': () => me({ notices: [approval({ by_this_session: false })] }) });
    renderAt('/projects');
    expect(await screen.findByText('A security notice needs your attention.')).toBeInTheDocument();
    expect(screen.queryByText(/New computer ada-laptop/)).not.toBeInTheDocument();
  });

  it('keeps the alarm when any unread security notice is not an own approval', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/me': () =>
        me({ notices: [approval({ by_this_session: true }), { id: 'ntc_2', kind: 'account.recovered', at: NOW, detail: {}, by_this_session: false }] }),
    });
    renderAt('/projects');
    expect(await screen.findByText('2 security notices need your attention.')).toBeInTheDocument();
  });

  it('keeps the alarm when the server does not say which session did it', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': () => me({ notices: [approval()] }) });
    renderAt('/projects');
    expect(await screen.findByText('A security notice needs your attention.')).toBeInTheDocument();
  });
});

describe('join steps', () => {
  const CODE = 'mtl_inv_' + 'e'.repeat(32);
  const summary = ok({ invite: { team_name: 'Acme', inviter_handle: 'ada', email_masked: 'b***@example.com', projects: ['acme-app'], status: 'pending' } });
  const accepted = ok({ join_ticket: 'mtl_join_' + 'd'.repeat(32), team: { id: TEAM_ID, name: 'Acme' }, projects: [{ id: 'prj_t', name: 'acme-app', origins: [] }] });
  const labels = () => within(screen.getByRole('list', { name: 'Joining steps' })).getAllByRole('listitem');

  it('signed out: Sign in is the current step of four', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized'), [`GET /v1/invites/${CODE}`]: summary });
    renderAt(`/join/${CODE}`);
    await screen.findByRole('heading', { name: 'Join Acme' });
    expect(labels().map((li) => li.textContent?.replace(/\s+/g, ' ').replace(/^\d/, ''))).toEqual([
      'Sign in',
      'Accept',
      'Install Mental',
      'Run mental join in the repository',
    ]);
    expect(labels().map((li) => li.getAttribute('aria-current'))).toEqual(['step', null, null, null]);
  });

  it('signed in: Accept is current with Sign in done; after accepting, Install Mental is current', async () => {
    mockApi({ ...signedIn, [`GET /v1/invites/${CODE}`]: summary, [`POST /v1/dash/invites/${CODE}/accept`]: accepted });
    renderAt(`/join/${CODE}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept invite' }));
    await screen.findByRole('heading', { name: 'Connect your computer' });
    expect(labels().map((li) => li.getAttribute('aria-current'))).toEqual([null, null, 'step', null]);
    expect(within(labels()[0]!).getByText('(done)')).toBeInTheDocument();
    expect(screen.getByText(/mental join mtl_join_/)).toBeInTheDocument();
  });

  it('signed in, before accepting: Accept is the current step', async () => {
    mockApi({ ...signedIn, [`GET /v1/invites/${CODE}`]: summary });
    renderAt(`/join/${CODE}`);
    await screen.findByRole('button', { name: 'Accept invite' });
    expect(labels().map((li) => li.getAttribute('aria-current'))).toEqual([null, 'step', null, null]);
  });
});
