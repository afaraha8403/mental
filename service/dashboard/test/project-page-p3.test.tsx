import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ADA, BOB, CY, TEAM_ID, TEAM_PROJECT_ID, fail, mockApi, ok, personalProjectDetail, projectDetail, renderAt, signedIn, stubClipboard, teamDetail, type PM } from './helpers';

const projectPath = `/v1/dash/projects/${TEAM_PROJECT_ID}`;
const membersPath = `${projectPath}/members`;
const teamPath = `/v1/dash/teams/${TEAM_ID}`;
const page = `/projects/${TEAM_PROJECT_ID}`;
const personalPath = '/v1/dash/projects/prj_aaaaaaaaaaaaaaaaaaaa';

const ada = (role: 'maintainer' | 'member', status = 'active'): PM => ({ account_id: ADA, handle: 'ada', email: 'ada@example.com', role, status });
const bob: PM = { account_id: BOB, handle: 'bob', email: 'bob@example.com', role: 'member', status: 'active' };
const openTab = (name: string) => userEvent.click(screen.getByRole('tab', { name }));

describe('project page: header and tabs by role', () => {
  it('shows the owner, the viewer\'s role and Overview, Members and Settings to a team admin', async () => {
    mockApi({ ...signedIn, ['GET ' + projectPath]: projectDetail('admin', { members: [bob] }), ['GET ' + teamPath]: teamDetail('admin') });
    renderAt(page);
    expect(await screen.findByRole('heading', { level: 1, name: 'acme-app' })).toBeInTheDocument();
    expect(screen.getByText('Team: Acme')).toBeInTheDocument();
    expect(screen.getAllByText('Team admin').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Overview', 'Members', 'Settings']);
    expect(screen.getByText('github.com/acme/app')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Acme' })).toHaveAttribute('href', `/teams/${TEAM_ID}`);
  });

  it('a plain project member sees Overview and Members only, and no management controls', async () => {
    mockApi({ ...signedIn, ['GET ' + projectPath]: projectDetail('member', { projectRole: 'member', members: [ada('member'), bob] }) });
    renderAt(page + '/members');
    expect(await screen.findByRole('heading', { level: 1, name: 'acme-app' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Overview', 'Members']);
    expect(screen.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Team members can see the team. Project members get this project\'s notes.')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Project members and invites' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite by email' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Team member')).not.toBeInTheDocument();
    expect(screen.queryByText('bob@example.com')).not.toBeInTheDocument();
  });

  it('a maintainer manages members and may add from the team, but cannot invite by email or delete', async () => {
    mockApi({ ...signedIn, ['GET ' + projectPath]: projectDetail('member', { projectRole: 'maintainer', members: [ada('maintainer'), bob] }), ['GET ' + teamPath]: teamDetail('member') });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Overview', 'Members', 'Settings']);
    await openTab('Members');
    expect(within(screen.getByLabelText('Team member')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose someone…', 'cy']);
    expect(screen.getByRole('button', { name: 'Remove bob' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite by email' })).not.toBeInTheDocument();
    await openTab('Settings');
    expect(screen.getByLabelText('Project name')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete project' })).not.toBeInTheDocument();
  });

  it('shows the connect instructions for a team project', async () => {
    mockApi({ ...signedIn, ['GET ' + projectPath]: projectDetail('member', { projectRole: 'member', members: [ada('member')] }) });
    renderAt(page);
    expect(await screen.findByRole('heading', { name: 'Connect a computer' })).toBeInTheDocument();
    expect(screen.getByText('mental join <join code>')).toBeInTheDocument();
    expect(screen.getByText('mental sync')).toBeInTheDocument();
  });

  it('shows an error with retry when the project cannot be loaded', async () => {
    mockApi({ ...signedIn, ['GET ' + projectPath]: fail(403, 'forbidden') });
    renderAt(page);
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load this project.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('project page: members, requests and invites', () => {
  it('a team member outside a request-policy project asks to join', async () => {
    let requested = false;
    const api = mockApi({
      ...signedIn,
      ['GET ' + projectPath]: () => projectDetail('member', { projectRole: requested ? 'member' : null, status: requested ? 'requested' : null, join_policy: 'request', members: [bob] }),
      [`POST ${projectPath}/request`]: () => {
        requested = true;
        return ok();
      },
    });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    await userEvent.click(screen.getByRole('button', { name: 'Request to join' }));
    expect(await screen.findByText('Request sent. A maintainer or admin will review it.')).toBeInTheDocument();
    expect(api.count('POST', `${projectPath}/request`)).toBe(1);
    expect(await screen.findByText('Your request to join is waiting for a maintainer or admin.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request to join' })).not.toBeInTheDocument();
  });

  it('offers no request button when only admins admit people', async () => {
    mockApi({ ...signedIn, ['GET ' + projectPath]: projectDetail('member', { join_policy: 'admin' }) });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    expect(screen.getByText(/An admin adds people to it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request to join' })).not.toBeInTheDocument();
  });

  it('invites by email from the Members tab as a team invite plus this project, then shows the link once', async () => {
    const writeText = stubClipboard();
    const api = mockApi({
      ...signedIn,
      ['GET ' + projectPath]: projectDetail('owner', { members: [ada('maintainer')] }),
      ['GET ' + teamPath]: teamDetail('owner'),
      [`POST ${teamPath}/invites`]: ok({ invite: { id: 'inv_1', link: 'https://app.getmental.dev/join/mtl_inv_secret' } }),
    });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    await userEvent.click(screen.getByRole('button', { name: 'Invite by email' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite someone to acme-app' });
    expect(within(dialog).getByText(/join the team Acme and get access to acme-app/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Projects they can join' })).not.toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Email address'), 'new@example.com');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    expect(await within(dialog).findByText('https://app.getmental.dev/join/mtl_inv_secret')).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === `${teamPath}/invites`)!.body).toEqual({ email: 'new@example.com', role: 'member', project_ids: [TEAM_PROJECT_ID] });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy invite link' }));
    expect(writeText).toHaveBeenCalledWith('https://app.getmental.dev/join/mtl_inv_secret');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('lists a pending invite for this project as Invited, with Resend and Revoke', async () => {
    const api = mockApi({
      ...signedIn,
      ['GET ' + projectPath]: projectDetail('owner', { members: [ada('maintainer')] }),
      ['GET ' + teamPath]: teamDetail('owner', {
        invites: [
          { id: 'inv_a', email: 'dee@example.com', role: 'member', status: 'pending', project_ids: [TEAM_PROJECT_ID], expires_at: Date.now() + 86_400_000 },
          { id: 'inv_b', email: 'elsewhere@example.com', role: 'member', status: 'pending', project_ids: [], expires_at: Date.now() + 86_400_000 },
        ],
      }),
      '*': ok(),
      'POST /v1/dash/invites/inv_a/revoke': ok(),
    });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    const list = screen.getByRole('list', { name: 'Project members and invites' });
    const row = within(list).getByText('dee@example.com').closest('li')!;
    expect(within(row).getByText('Invited')).toBeInTheDocument();
    expect(within(list).queryByText('elsewhere@example.com')).not.toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: /Revoke/ }));
    expect(await screen.findByText('Revoked the invite for dee@example.com.')).toBeInTheDocument();
    expect(api.count('POST', '/v1/dash/invites/inv_a/revoke')).toBe(1);
  });

  it('adds a team member with a role', async () => {
    const api = mockApi({
      ...signedIn,
      ['GET ' + projectPath]: projectDetail('owner', { members: [bob] }),
      ['GET ' + teamPath]: teamDetail('owner'),
      ['POST ' + membersPath]: ok(),
    });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    expect(screen.getByRole('button', { name: 'Add to project' })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Team member'), CY);
    await userEvent.selectOptions(screen.getByLabelText('Project role'), 'maintainer');
    await userEvent.click(screen.getByRole('button', { name: 'Add to project' }));
    expect(await screen.findByText('Added cy.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ account_id: CY, role: 'maintainer' });
    expect(api.count('GET', projectPath)).toBe(2);
  });

  it('changes a member\'s project role', async () => {
    const api = mockApi({ ...signedIn, ['GET ' + projectPath]: projectDetail('owner', { members: [bob] }), ['GET ' + teamPath]: teamDetail('owner'), ['POST ' + membersPath]: ok() });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    await userEvent.selectOptions(screen.getByLabelText('Project role for bob'), 'maintainer');
    expect(await screen.findByText('bob is now maintainer.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ account_id: BOB, role: 'maintainer' });
  });

  it('removes a member after confirmation, and shows a refusal', async () => {
    let refuse = false;
    const api = mockApi({
      ...signedIn,
      ['GET ' + projectPath]: projectDetail('owner', { members: [bob] }),
      ['GET ' + teamPath]: teamDetail('owner'),
      [`POST ${membersPath}/${BOB}/remove`]: () => (refuse ? fail(403, 'forbidden') : ok()),
    });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    await userEvent.click(screen.getByRole('button', { name: 'Remove bob' }));
    expect(api.count('POST', `${membersPath}/${BOB}/remove`)).toBe(0);
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Remove bob' }));
    expect(await screen.findByText('Removed bob.')).toBeInTheDocument();
    refuse = true;
    await userEvent.click(screen.getByRole('button', { name: 'Remove bob' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Remove bob' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('You do not have permission'));
  });

  it('approves a request to join, and a requester is not offered as someone to add', async () => {
    const cy: PM = { account_id: CY, handle: 'cy', role: 'member', status: 'requested' };
    const api = mockApi({
      ...signedIn,
      ['GET ' + projectPath]: projectDetail('owner', { members: [bob, cy], join_policy: 'request' }),
      ['GET ' + teamPath]: teamDetail('owner'),
      [`POST ${membersPath}/${CY}/approve`]: ok(),
    });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    expect(await screen.findByRole('heading', { name: 'Requests to join' })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Project members and invites' })).queryByText('cy')).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('Team member')).queryByRole('option', { name: 'cy' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve cy' }));
    expect(await screen.findByText('Approved cy.')).toBeInTheDocument();
    expect(api.count('POST', `${membersPath}/${CY}/approve`)).toBe(1);
  });

  it('offers "Erase records" for removed members to team admins only, after a confirm', async () => {
    const gone: PM = { account_id: CY, handle: 'cy', role: 'member', status: 'removed' };
    const mk = (viewer: 'admin' | 'member') =>
      mockApi({
        ...signedIn,
        // The server lists a removed member's row to managers; projectDetail leaves it out, so put it back.
        ['GET ' + projectPath]: () => {
          const detail = projectDetail(viewer, { projectRole: viewer === "member" ? "maintainer" : null, members: [bob] }).body as unknown as { members: PM[] };
          return ok({ ...detail, members: [...detail.members, gone] });
        },
        ['GET ' + teamPath]: teamDetail(viewer),
        [`POST ${membersPath}/${CY}/erase-records`]: ok({ erased: 3 }),
      });
    let api = mk('admin');
    const first = renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    await userEvent.click(await screen.findByRole('button', { name: 'Erase records by cy' }));
    expect(api.count('POST', `${membersPath}/${CY}/erase-records`)).toBe(0);
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Erase records by cy' }));
    expect(await screen.findByText('Erased 3 records by cy.')).toBeInTheDocument();
    first.unmount();

    api = mk('member');
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Members');
    expect(screen.queryByRole('button', { name: /^Erase records/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Removed members' })).not.toBeInTheDocument();
  });
});

describe('project page: settings', () => {
  it('renames a team project and changes how people join', async () => {
    let policy = 'admin';
    const api = mockApi({
      ...signedIn,
      ['GET ' + projectPath]: () => projectDetail('admin', { members: [bob], join_policy: policy as 'admin' }),
      ['GET ' + teamPath]: teamDetail('admin'),
      [`POST ${projectPath}/rename`]: ok(),
      [`POST ${projectPath}/join_policy`]: (c) => {
        policy = (c.body as { join_policy: string }).join_policy;
        return ok();
      },
    });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Settings');
    await userEvent.selectOptions(screen.getByLabelText('How team members join this project'), 'request');
    expect(await screen.findByText('Team members can now ask to join.')).toBeInTheDocument();
    const name = screen.getByLabelText('Project name');
    await userEvent.clear(name);
    await userEvent.type(name, '  acme-core  ');
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Renamed to acme-core.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith('/rename'))!.body).toEqual({ name: 'acme-core' });
  });

  it('refuses an empty name without calling the server', async () => {
    const api = mockApi({ ...signedIn, ['GET ' + projectPath]: projectDetail('admin'), ['GET ' + teamPath]: teamDetail('admin') });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Settings');
    await userEvent.clear(screen.getByLabelText('Project name'));
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a name.');
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('deletes only after the exact name is typed, then returns to Projects', async () => {
    const api = mockApi({
      ...signedIn,
      ['GET ' + projectPath]: projectDetail('admin'),
      ['GET ' + teamPath]: teamDetail('admin'),
      [`POST ${projectPath}/delete`]: ok(),
    });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Settings');
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete project' });
    const input = within(dialog).getByLabelText(/Type acme-app to confirm/);
    const button = within(dialog).getByRole('button', { name: 'Delete project' });
    expect(input).toHaveFocus();
    for (const wrong of ['Acme-app', 'acme-ap', 'acme-app ']) {
      await userEvent.clear(input);
      await userEvent.type(input, wrong);
      expect(button).toBeDisabled();
    }
    await userEvent.clear(input);
    await userEvent.type(input, 'acme-app');
    await userEvent.click(button);
    await waitFor(() => expect(window.location.pathname).toBe('/projects'));
    expect(api.calls.find((c) => c.path.endsWith('/delete'))!.body).toEqual({ confirm: 'acme-app', personal: false });
  });

  it('says nothing was deleted when the delete fails', async () => {
    mockApi({ ...signedIn, ['GET ' + projectPath]: projectDetail('admin'), ['GET ' + teamPath]: teamDetail('admin'), [`POST ${projectPath}/delete`]: fail(500, 'internal') });
    renderAt(page);
    await screen.findByRole('heading', { level: 1, name: 'acme-app' });
    await openTab('Settings');
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Type acme-app to confirm/), 'acme-app');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Nothing was deleted');
  });
});

describe('personal project', () => {
  it('shows Only you and a Move to a team call to action on the Members tab', async () => {
    mockApi({ ...signedIn, ['GET ' + personalPath]: personalProjectDetail() });
    renderAt('/projects/prj_aaaaaaaaaaaaaaaaaaaa');
    expect(await screen.findByRole('heading', { level: 1, name: 'mental' })).toBeInTheDocument();
    expect(screen.getByText('Personal')).toBeInTheDocument();
    expect(screen.getAllByText('Owner').length).toBeGreaterThan(0);
    expect(screen.getByText('github.com/balacode/mental')).toBeInTheDocument();
    expect(screen.getByText('mental sync')).toBeInTheDocument();
    await openTab('Members');
    expect(screen.getByText('Only you.')).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Move to a team' })).toBeInTheDocument();
  });

  it('cannot move the project of notes that belong to no repository', async () => {
    mockApi({ ...signedIn, ['GET /v1/dash/projects/prj_bbbbbbbbbbbbbbbbbbbb']: ok({ ...(personalProjectDetail('personal').body as object) }) });
    renderAt('/projects/prj_bbbbbbbbbbbbbbbbbbbb');
    await screen.findByRole('heading', { level: 1, name: 'Personal' });
    await openTab('Members');
    expect(screen.getByText(/belong to no repository, so it cannot be shared/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move to a team' })).not.toBeInTheDocument();
  });

  it('renames and deletes from Settings', async () => {
    const api = mockApi({ ...signedIn, ['GET ' + personalPath]: personalProjectDetail(), [`POST ${personalPath}/rename`]: ok(), [`POST ${personalPath}/delete`]: ok() });
    renderAt('/projects/prj_aaaaaaaaaaaaaaaaaaaa');
    await screen.findByRole('heading', { level: 1, name: 'mental' });
    await openTab('Settings');
    expect(screen.queryByLabelText('How team members join this project')).not.toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Project name'));
    await userEvent.type(screen.getByLabelText('Project name'), 'mental-core');
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Renamed to mental-core.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Type mental to confirm/), 'mental');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));
    await waitFor(() => expect(api.count('POST', `${personalPath}/delete`)).toBe(1));
  });
});

describe('move to a team', () => {
  const teams = ok({ teams: [{ id: TEAM_ID, name: 'Acme', slug: 'acme', role: 'owner' }, { id: 'team_member_only00000000', name: 'Others', slug: 'others', role: 'member' }] });

  it('moves the project to a team the viewer owns, then shows the project as the team\'s', async () => {
    let moved = false;
    const api = mockApi({
      ...signedIn,
      ['GET ' + personalPath]: () =>
        moved ? ok({ ...(personalProjectDetail().body as object), project: { ...(personalProjectDetail().body as any).project, team: { id: TEAM_ID, name: 'Acme', pro: true }, owner_type: 'team' }, me: { ...(personalProjectDetail().body as any).me, can_move: false } }) : personalProjectDetail(),
      'GET /v1/dash/teams': teams,
      ['GET ' + teamPath]: teamDetail('owner'),
      [`POST ${personalPath}/move`]: () => {
        moved = true;
        return ok({ project: { id: 'prj_aaaaaaaaaaaaaaaaaaaa' } });
      },
    });
    renderAt('/projects/prj_aaaaaaaaaaaaaaaaaaaa');
    await screen.findByRole('heading', { level: 1, name: 'mental' });
    await userEvent.click(screen.getAllByRole('button', { name: 'Move to a team' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Move mental to a team' });
    // Only teams the viewer owns or administers are offered.
    await waitFor(() => expect(within(dialog).getByLabelText('Team')).toBeInTheDocument());
    expect(within(within(dialog).getByLabelText('Team')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a team…', 'Acme']);
    expect(within(dialog).getByText(/What was synced before the move stays private to you/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Move project' })).toBeDisabled();
    await userEvent.selectOptions(within(dialog).getByLabelText('Team'), TEAM_ID);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move project' }));
    expect(await screen.findByText('mental now belongs to Acme. Your computers keep syncing.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith('/move'))!.body).toEqual({ team_id: TEAM_ID });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Team: Acme')).toBeInTheDocument();
  });

  it('names the existing project when the team already has one for the repository', async () => {
    mockApi({
      ...signedIn,
      ['GET ' + personalPath]: personalProjectDetail(),
      'GET /v1/dash/teams': teams,
      ['GET ' + teamPath]: teamDetail('owner'),
      [`POST ${personalPath}/move`]: {
        status: 409,
        body: { ok: false, error: { code: 'origin_conflict', message: 'This team already has a project for github.com/balacode/mental: acme-app. Open that one, or delete it first.', project: { id: TEAM_PROJECT_ID, name: 'acme-app' }, origin: 'github.com/balacode/mental' } },
      },
    });
    renderAt('/projects/prj_aaaaaaaaaaaaaaaaaaaa');
    await screen.findByRole('heading', { level: 1, name: 'mental' });
    await userEvent.click(screen.getAllByRole('button', { name: 'Move to a team' })[0]!);
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(await within(dialog).findByLabelText('Team'), TEAM_ID);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move project' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This team already has a project for github.com/balacode/mental: acme-app');
    expect(within(dialog).getByRole('link', { name: 'Open acme-app' })).toHaveAttribute('href', `/projects/${TEAM_PROJECT_ID}`);
    expect(screen.getByRole('heading', { level: 1, name: 'mental' })).toBeInTheDocument();
  });

  it('disables a team without Pro and explains a refusal for Pro', async () => {
    mockApi({
      ...signedIn,
      ['GET ' + personalPath]: personalProjectDetail(),
      'GET /v1/dash/teams': teams,
      ['GET ' + teamPath]: ok({ ...(teamDetail('owner').body as any), team: { id: TEAM_ID, name: 'Acme', slug: 'acme', role: 'owner', pro: { active: false, source: null, ends_at: null, grace_until: null } } }),
    });
    renderAt('/projects/prj_aaaaaaaaaaaaaaaaaaaa');
    await screen.findByRole('heading', { level: 1, name: 'mental' });
    await userEvent.click(screen.getAllByRole('button', { name: 'Move to a team' })[0]!);
    const dialog = await screen.findByRole('dialog');
    const option = await within(dialog).findByRole('option', { name: 'Acme (no team Pro)' });
    expect(option).toBeDisabled();
  });

  it('sends a viewer with no team of their own to Teams', async () => {
    mockApi({ ...signedIn, ['GET ' + personalPath]: personalProjectDetail(), 'GET /v1/dash/teams': ok({ teams: [] }) });
    renderAt('/projects/prj_aaaaaaaaaaaaaaaaaaaa');
    await screen.findByRole('heading', { level: 1, name: 'mental' });
    await userEvent.click(screen.getAllByRole('button', { name: 'Move to a team' })[0]!);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('link', { name: 'Go to Teams' })).toHaveAttribute('href', '/teams');
  });
});
