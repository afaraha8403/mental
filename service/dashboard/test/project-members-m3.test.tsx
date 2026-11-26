import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ADA, BOB, CY, TEAM_ID, TEAM_PROJECT_ID, fail, mockApi, ok, renderAt, signedIn, teamDetail } from './helpers';

const membersPath = `/v1/dash/projects/${TEAM_PROJECT_ID}/members`;
const teamPath = `/v1/dash/teams/${TEAM_ID}`;
const page = `/projects/${TEAM_PROJECT_ID}/members`;

type PM = { account_id: string; handle: string; role: 'maintainer' | 'member'; status: string };
const pm = (members: PM[], join_policy: 'admin' | 'request' = 'admin') =>
  ok({ project: { id: TEAM_PROJECT_ID, name: 'acme-app', team_id: TEAM_ID, join_policy }, members });
const ada = (role: 'maintainer' | 'member', status = 'active'): PM => ({ account_id: ADA, handle: 'ada', role, status });
const bob: PM = { account_id: BOB, handle: 'bob', role: 'member', status: 'active' };

describe('project members: role-dependent controls', () => {
  it('team owner/admin manage even without a project row', async () => {
    for (const viewer of ['owner', 'admin'] as const) {
      mockApi({ ...signedIn, ['GET ' + membersPath]: pm([bob]), ['GET ' + teamPath]: teamDetail(viewer) });
      const { unmount } = renderAt(page);
      expect(await screen.findByRole('heading', { name: 'acme-app: members' })).toBeInTheDocument();
      expect(screen.getByLabelText('How team members join this project')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove bob' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Admit a team member' })).toBeInTheDocument();
      unmount();
    }
  });

  it('a maintainer manages; the team member list excludes people already in the project', async () => {
    mockApi({ ...signedIn, ['GET ' + membersPath]: pm([ada('maintainer'), bob]), ['GET ' + teamPath]: teamDetail('member') });
    renderAt(page);
    await screen.findByRole('heading', { name: 'acme-app: members' });
    const options = within(screen.getByLabelText('Team member')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Choose someone…', 'cy']);
    expect(screen.getByRole('button', { name: 'Remove bob' })).toBeInTheDocument();
  });

  it('a plain admitted member sees no management controls', async () => {
    mockApi({ ...signedIn, ['GET ' + membersPath]: pm([ada('member'), bob]), ['GET ' + teamPath]: teamDetail('member') });
    renderAt(page);
    await screen.findByRole('heading', { name: 'acme-app: members' });
    expect(screen.getByText('You are a member of this project.')).toBeInTheDocument();
    expect(screen.queryByLabelText('How team members join this project')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request to join' })).not.toBeInTheDocument();
  });

  it('a plain member outside an admin-only project sees no request button', async () => {
    mockApi({ ...signedIn, ['GET ' + membersPath]: pm([bob], 'admin'), ['GET ' + teamPath]: teamDetail('member') });
    renderAt(page);
    expect(await screen.findByText(/An admin admits people to it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request to join' })).not.toBeInTheDocument();
  });
});

describe('project members: request to join', () => {
  it('a plain member of a request-policy project requests, and sees the confirmation', async () => {
    let requested = false;
    const api = mockApi({
      ...signedIn,
      ['GET ' + membersPath]: () => pm(requested ? [ada('member', 'requested'), bob] : [bob], 'request'),
      ['GET ' + teamPath]: teamDetail('member'),
      [`POST /v1/dash/projects/${TEAM_PROJECT_ID}/request`]: () => {
        requested = true;
        return ok();
      },
    });
    renderAt(page);
    await userEvent.click(await screen.findByRole('button', { name: 'Request to join' }));
    expect(await screen.findByText('Request sent. A maintainer or admin will review it.')).toBeInTheDocument();
    expect(api.count('POST', `/v1/dash/projects/${TEAM_PROJECT_ID}/request`)).toBe(1);
    expect(await screen.findByText('Your request to join is waiting for a maintainer or admin.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request to join' })).not.toBeInTheDocument();
  });

  it('shows a refusal from the server', async () => {
    mockApi({
      ...signedIn,
      ['GET ' + membersPath]: pm([bob], 'request'),
      ['GET ' + teamPath]: teamDetail('member'),
      [`POST /v1/dash/projects/${TEAM_PROJECT_ID}/request`]: fail(409, 'conflict'),
    });
    renderAt(page);
    await userEvent.click(await screen.findByRole('button', { name: 'Request to join' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not send your request');
  });
});

describe('project members: admin actions', () => {
  it('admits a team member with a role', async () => {
    const api = mockApi({
      ...signedIn,
      ['GET ' + membersPath]: pm([bob]),
      ['GET ' + teamPath]: teamDetail('owner'),
      ['POST ' + membersPath]: ok(),
    });
    renderAt(page);
    await userEvent.selectOptions(await screen.findByLabelText('Team member'), CY);
    await userEvent.selectOptions(screen.getByLabelText('Project role'), 'maintainer');
    await userEvent.click(screen.getByRole('button', { name: 'Admit' }));
    expect(await screen.findByText('Admitted cy.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ account_id: CY, role: 'maintainer' });
    expect(api.count('GET', membersPath)).toBe(2);
  });

  it('keeps Admit disabled until someone is chosen', async () => {
    mockApi({ ...signedIn, ['GET ' + membersPath]: pm([bob]), ['GET ' + teamPath]: teamDetail('owner') });
    renderAt(page);
    expect(await screen.findByRole('button', { name: 'Admit' })).toBeDisabled();
  });

  it('removes a member after confirmation', async () => {
    const api = mockApi({
      ...signedIn,
      ['GET ' + membersPath]: pm([bob]),
      ['GET ' + teamPath]: teamDetail('owner'),
      [`POST ${membersPath}/${BOB}/remove`]: ok(),
    });
    renderAt(page);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove bob' }));
    expect(api.count('POST', `${membersPath}/${BOB}/remove`)).toBe(0);
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Remove bob' }));
    expect(await screen.findByText('Removed bob.')).toBeInTheDocument();
    expect(api.count('POST', `${membersPath}/${BOB}/remove`)).toBe(1);
  });

  it('offers "Erase records" for removed members to team admins only, after a confirm', async () => {
    const gone: PM = { account_id: CY, handle: 'cy', role: 'member', status: 'removed' };
    const api = mockApi({
      ...signedIn,
      ['GET ' + membersPath]: pm([bob, gone]),
      ['GET ' + teamPath]: teamDetail('admin'),
      [`POST ${membersPath}/${CY}/erase-records`]: ok({ erased: 3 }),
    });
    renderAt(page);
    await userEvent.click(await screen.findByRole('button', { name: 'Erase records by cy' }));
    expect(api.count('POST', `${membersPath}/${CY}/erase-records`)).toBe(0);
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Erase records by cy' }));
    expect(await screen.findByText('Erased 3 records by cy.')).toBeInTheDocument();
    expect(api.count('POST', `${membersPath}/${CY}/erase-records`)).toBe(1);
  });

  it('shows no erase control to a project maintainer who is not a team admin, or for active members', async () => {
    const gone: PM = { account_id: CY, handle: 'cy', role: 'member', status: 'removed' };
    mockApi({ ...signedIn, ['GET ' + membersPath]: pm([ada('maintainer'), bob, gone]), ['GET ' + teamPath]: teamDetail('member') });
    renderAt(page);
    await screen.findByRole('heading', { name: 'acme-app: members' });
    expect(screen.queryByRole('button', { name: /^Erase records/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Removed members' })).not.toBeInTheDocument();
  });

  it('changes the join policy', async () => {
    const api = mockApi({
      ...signedIn,
      ['GET ' + membersPath]: pm([bob], 'admin'),
      ['GET ' + teamPath]: teamDetail('admin'),
      [`POST /v1/dash/projects/${TEAM_PROJECT_ID}/join_policy`]: ok(),
    });
    renderAt(page);
    await userEvent.selectOptions(await screen.findByLabelText('How team members join this project'), 'request');
    expect(await screen.findByText('People can now ask to join.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith('/join_policy'))!.body).toEqual({ join_policy: 'request' });
  });

  it('lists pending requests and approves one', async () => {
    const cy: PM = { account_id: CY, handle: 'cy', role: 'member', status: 'requested' };
    const api = mockApi({
      ...signedIn,
      ['GET ' + membersPath]: pm([bob, cy], 'request'),
      ['GET ' + teamPath]: teamDetail('owner'),
      [`POST ${membersPath}/${CY}/approve`]: ok(),
    });
    renderAt(page);
    expect(await screen.findByRole('heading', { name: 'Requests to join' })).toBeInTheDocument();
    // A requested person is not an admitted member, and cannot be admitted twice.
    expect(within(screen.getByRole('table')).queryByText('cy')).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('Team member')).queryByRole('option', { name: 'cy' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve cy' }));
    expect(await screen.findByText('Approved cy.')).toBeInTheDocument();
    expect(api.count('POST', `${membersPath}/${CY}/approve`)).toBe(1);
  });

  it('shows a server refusal', async () => {
    mockApi({
      ...signedIn,
      ['GET ' + membersPath]: pm([bob]),
      ['GET ' + teamPath]: teamDetail('owner'),
      [`POST ${membersPath}/${BOB}/remove`]: fail(403, 'forbidden'),
    });
    renderAt(page);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove bob' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Remove bob' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('You do not have permission'));
  });
});

describe('project members: loading and links', () => {
  it('shows an error when the project cannot be loaded', async () => {
    mockApi({ ...signedIn, ['GET ' + membersPath]: fail(403, 'forbidden'), 'GET /v1/dash/teams': ok({ teams: [] }) });
    renderAt(page);
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load this project.');
  });

  it('is reachable from a team-owned project on the Projects page', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/projects': ok({
        projects: [{ id: TEAM_PROJECT_ID, name: 'acme-app', kind: 'repo', owner_type: 'team', origins: [], created_at: Date.now() }],
      }),
    });
    renderAt('/projects');
    expect(await screen.findByRole('link', { name: 'Members of acme-app' })).toHaveAttribute('href', page);
  });
});
