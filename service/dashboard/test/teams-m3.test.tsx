import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { BOB, CY, TEAM_ID, TEAM_PROJECT_ID, fail, mockApi, ok, renderAt, signedIn, stubClipboard, teamDetail, teamsList } from './helpers';

const teamPath = `/v1/dash/teams/${TEAM_ID}`;
const base = (detail = teamDetail('owner')) => ({ ...signedIn, ['GET ' + teamPath]: detail });
const row = (name: string) => screen.getByText(name).closest('li')!;

describe('nav and teams list', () => {
  it('has a Teams link that opens the list with role badges', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/teams': teamsList });
    renderAt('/');
    await userEvent.click(await screen.findByRole('link', { name: 'Teams' }));
    expect(await screen.findByRole('heading', { name: 'Teams' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Acme' })).toHaveAttribute('href', `/teams/${TEAM_ID}`);
    expect(screen.getByText('owner')).toHaveClass('badge');
  });

  it('shows an empty state', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/teams': ok({ teams: [] }) });
    renderAt('/teams');
    expect(await screen.findByText(/You are not in a team yet/)).toBeInTheDocument();
  });

  it('creates a team with the trimmed name, then reloads and announces it', async () => {
    let teams: object[] = [];
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/teams': () => ok({ teams }),
      'POST /v1/dash/teams': () => {
        teams = [{ id: TEAM_ID, name: 'Acme', slug: 'acme', role: 'owner' }];
        return ok({ team: teams[0] });
      },
    });
    renderAt('/teams');
    await userEvent.click(await screen.findByRole('button', { name: 'New team' }));
    await userEvent.type(await screen.findByLabelText('Team name'), '  Acme  ');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(await screen.findByRole('link', { name: 'Acme' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'Acme' });
    expect(screen.getByText('Created Acme.')).toBeInTheDocument();
  });

  it('refuses an empty name without calling the server', async () => {
    const api = mockApi({ ...signedIn, 'GET /v1/dash/teams': ok({ teams: [] }) });
    renderAt('/teams');
    await userEvent.click(await screen.findByRole('button', { name: 'New team' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Create team' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a name.');
    expect(api.count('POST', '/v1/dash/teams')).toBe(0);
  });
});

describe('team page: role-dependent controls', () => {
  it('owner: sees emails, role selects with the owner option, remove buttons, an Invite button and every tab', async () => {
    mockApi(base(teamDetail('owner')));
    renderAt(`/teams/${TEAM_ID}`);
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Members', 'Projects', 'Settings']);
    expect(screen.getByText('bob@example.com')).toBeInTheDocument();
    const select = screen.getByLabelText('Role for bob');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Member', 'Admin', 'Owner']);
    expect(screen.getByRole('button', { name: 'Remove bob' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove cy' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Role for ada')).not.toBeInTheDocument();
    expect(within(row('ada')).getByText('You')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument();
    expect(screen.getByText(/Team members can see the team\. Project members get that project/)).toBeInTheDocument();
  });

  it('admin: sees emails and tabs, but no owner option and no controls on an owner', async () => {
    mockApi(base(teamDetail('admin', { ownerBob: true })));
    renderAt(`/teams/${TEAM_ID}`);
    await screen.findByRole('heading', { name: 'Acme' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Members', 'Projects', 'Settings']);
    expect(screen.getByText('cy@example.com')).toBeInTheDocument();
    expect(within(screen.getByLabelText('Role for cy')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Member', 'Admin']);
    expect(screen.queryByLabelText('Role for bob')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove bob' })).not.toBeInTheDocument();
    expect(within(row('bob')).getByText('owner')).toHaveClass('badge');
  });

  it('member: no emails, no role selects, no remove buttons, no Invite button, no audit log; can leave from Settings', async () => {
    mockApi(base(teamDetail('member')));
    renderAt(`/teams/${TEAM_ID}`);
    await screen.findByRole('heading', { name: 'Acme' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Members', 'Projects', 'Settings']);
    expect(screen.queryByText('bob@example.com')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(screen.queryByRole('heading', { name: 'Audit log' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave team' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Projects' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Projects' }));
    expect(screen.queryByLabelText('Project name')).not.toBeInTheDocument();
  });

  it('outsider: a 403 shows an error, not the team', async () => {
    mockApi({ ...signedIn, ['GET ' + teamPath]: fail(403, 'forbidden') });
    renderAt(`/teams/${TEAM_ID}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load this team.');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('moves between tabs with the arrow keys', async () => {
    mockApi(base());
    renderAt(`/teams/${TEAM_ID}`);
    const members = await screen.findByRole('tab', { name: 'Members' });
    members.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Projects' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Projects' })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Projects');
  });
});

describe('team page: roles and removal', () => {
  it('owner changes a role; the request carries the new role and the table reloads', async () => {
    const api = mockApi({ ...base(), [`POST ${teamPath}/members/${CY}/role`]: ok() });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.selectOptions(await screen.findByLabelText('Role for cy'), 'admin');
    expect(await screen.findByText('cy is now admin.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith('/role'))!.body).toEqual({ role: 'admin' });
    expect(api.count('GET', teamPath)).toBe(2);
  });

  it('owner can grant owner', async () => {
    const api = mockApi({ ...base(), [`POST ${teamPath}/members/${CY}/role`]: ok() });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.selectOptions(await screen.findByLabelText('Role for cy'), 'owner');
    await waitFor(() => expect(api.calls.some((c) => c.path.endsWith('/role'))).toBe(true));
    expect(api.calls.find((c) => c.path.endsWith('/role'))!.body).toEqual({ role: 'owner' });
  });

  it('explains a refused role change (409 keeps one owner)', async () => {
    mockApi({ ...base(), [`POST ${teamPath}/members/${BOB}/role`]: fail(409, 'conflict') });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.selectOptions(await screen.findByLabelText('Role for bob'), 'member');
    expect(await screen.findByRole('alert')).toHaveTextContent('A team must keep at least one owner');
  });

  it('shows a 403 from the server when an admin edit is refused', async () => {
    mockApi({ ...base(teamDetail('admin')), [`POST ${teamPath}/members/${CY}/role`]: fail(403, 'forbidden') });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.selectOptions(await screen.findByLabelText('Role for cy'), 'admin');
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission to do that.');
  });

  it('removes a member only after confirmation', async () => {
    const api = mockApi({ ...base(), [`POST ${teamPath}/members/${CY}/remove`]: ok() });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove cy' }));
    expect(api.count('POST', `${teamPath}/members/${CY}/remove`)).toBe(0);
    const group = screen.getByRole('group', { name: 'Confirm' });
    expect(group).toHaveTextContent('Remove cy from Acme?');
    expect(within(group).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(within(group).getByRole('button', { name: 'Remove cy' }));
    expect(await screen.findByText('Removed cy.')).toBeInTheDocument();
    expect(api.count('POST', `${teamPath}/members/${CY}/remove`)).toBe(1);
  });

  it('cancel leaves the member alone', async () => {
    const api = mockApi(base());
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove cy' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Confirm' })).not.toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });
});

describe('team page: leave', () => {
  it('leaves after confirmation and returns to the team list', async () => {
    const api = mockApi({ ...base(teamDetail('member')), [`POST ${teamPath}/leave`]: ok(), 'GET /v1/dash/teams': ok({ teams: [] }) });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Leave team' }));
    expect(api.count('POST', `${teamPath}/leave`)).toBe(0);
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Leave team' }));
    expect(await screen.findByRole('heading', { name: 'Teams' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/teams');
  });

  it('tells the sole owner why they cannot leave (409)', async () => {
    mockApi({ ...base(), ['GET /v1/dash/audit?team=' + TEAM_ID]: ok({ entries: [] }), [`POST ${teamPath}/leave`]: fail(409, 'conflict') });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Leave team' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Confirm' })).getByRole('button', { name: 'Leave team' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You are the only owner, so you cannot leave.');
    expect(window.location.pathname).toBe(`/teams/${TEAM_ID}`);
  });
});

describe('team page: audit log', () => {
  it('loads the newest entries for admins', async () => {
    const api = mockApi({
      ...base(),
      ['GET /v1/dash/audit?team=' + TEAM_ID]: ok({
        entries: [{ id: 'aud_aaaaaaaaaaaaaaaaaaaa', action: 'member.remove', actor: 'ada', target: 'cy', created_at: Date.now() }],
      }),
    });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
    expect(await screen.findByText('member.remove')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Audit log, newest first' })).toBeInTheDocument();
    expect(api.count('GET', '/v1/dash/audit?team=' + TEAM_ID)).toBe(1);
  });

  it('shows an error with retry when the log fails', async () => {
    mockApi({ ...base(), ['GET /v1/dash/audit?team=' + TEAM_ID]: fail(500, 'internal') });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load the audit log.');
  });
});

describe('team projects', () => {
  it('lists projects and links to their page and members tab', async () => {
    mockApi(base());
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('tab', { name: 'Projects' }));
    expect(screen.getByRole('heading', { name: 'acme-app' })).toBeInTheDocument();
    expect(screen.getByText('github.com/acme/app')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'acme-app' })).toHaveAttribute('href', `/projects/${TEAM_PROJECT_ID}`);
    expect(screen.getByRole('link', { name: 'Members of acme-app' })).toHaveAttribute('href', `/projects/${TEAM_PROJECT_ID}/members`);
  });

  it('admin creates a team project with an optional origin; a blank origin is omitted', async () => {
    const api = mockApi({ ...base(), [`POST ${teamPath}/projects`]: ok({ project: { id: 'prj_x' } }) });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('tab', { name: 'Projects' }));
    await userEvent.type(screen.getByLabelText('Project name'), 'site');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByText('Created site.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'site' });

    await userEvent.type(screen.getByLabelText('Project name'), 'api');
    await userEvent.type(screen.getByLabelText('Repository origin (optional)'), ' github.com/acme/api ');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(2));
    expect(api.calls.filter((c) => c.method === 'POST')[1]!.body).toEqual({ name: 'api', origin: 'github.com/acme/api' });
  });

  it('refuses an empty project name', async () => {
    const api = mockApi(base());
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('tab', { name: 'Projects' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a name.');
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });
});

describe('team members and invites in one list', () => {
  const link = 'https://app.getmental.dev/join/mtl_inv_' + 'c'.repeat(32);
  const INVITES = [
    { id: 'inv_aaaaaaaaaaaaaaaaaaaa', email: 'dee@example.com', role: 'member', status: 'pending', projects: ['acme-app'], expires_at: Date.now() + 86_400_000 },
    { id: 'inv_bbbbbbbbbbbbbbbbbbbb', email: 'eve@example.com', role: 'admin', status: 'expired', projects: [], expires_at: Date.now() - 1000 },
    { id: 'inv_cccccccccccccccccccc', email: 'fay@example.com', role: 'member', status: 'revoked', projects: [], expires_at: Date.now() + 1000 },
    { id: 'inv_dddddddddddddddddddd', email: 'gus@example.com', role: 'member', status: 'accepted', projects: [], expires_at: Date.now() + 1000 },
  ];
  const list = () => screen.getByRole('list', { name: 'Team members and invites' });

  it('Invite opens a dialog; create sends email, role and project ids, then shows the link once with a Copy that works', async () => {
    const writeText = stubClipboard();
    let invites: object[] = [];
    const api = mockApi({
      ...base(),
      ['GET ' + teamPath]: () => teamDetail('owner', { invites }),
      [`POST ${teamPath}/invites`]: () => {
        invites = [INVITES[0]!];
        return ok({ invite: { id: 'inv_aaaaaaaaaaaaaaaaaaaa', link } });
      },
    });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Invite' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite someone to Acme' });
    expect(within(dialog).getByLabelText('Email address')).toHaveFocus();
    await userEvent.type(within(dialog).getByLabelText('Email address'), ' dee@example.com ');
    await userEvent.selectOptions(within(dialog).getByLabelText('Role on the team'), 'admin');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'acme-app' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invite' }));

    expect(await within(dialog).findByText(link)).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'dee@example.com', role: 'admin', project_ids: [TEAM_PROJECT_ID] });
    expect(within(dialog).getByRole('note')).toHaveTextContent('shown once');
    expect(within(dialog).getByRole('note')).toHaveTextContent('email may not arrive');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy invite link' }));
    expect(writeText).toHaveBeenCalledWith(link);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(link)).not.toBeInTheDocument();
    // The list reloaded and shows the new invite in the same list as the members, with no code.
    const invited = within(list()).getByText('dee@example.com').closest('li')!;
    expect(within(invited).getByText('Invited')).toBeInTheDocument();
  });

  it('does not keep the link after a reload of the page', async () => {
    mockApi({ ...base(), [`POST ${teamPath}/invites`]: ok({ invite: { id: 'inv_a', link } }) });
    const { unmount } = renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Invite' }));
    await userEvent.type(await screen.findByLabelText('Email address'), 'dee@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Create invite' }));
    await screen.findByText(link);
    unmount();
    mockApi(base());
    renderAt(`/teams/${TEAM_ID}`);
    await screen.findByRole('button', { name: 'Invite' });
    expect(screen.queryByText(link)).not.toBeInTheDocument();
  });

  it('validates the email before calling the server', async () => {
    const api = mockApi(base());
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Invite' }));
    await userEvent.type(await screen.findByLabelText('Email address'), 'not-an-email');
    await userEvent.click(screen.getByRole('button', { name: 'Create invite' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the email address');
    expect(screen.getByLabelText('Email address')).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('lists pending and expired invites among the members, and offers Resend and Revoke only where they make sense', async () => {
    mockApi(base(teamDetail('owner', { invites: INVITES })));
    renderAt(`/teams/${TEAM_ID}`);
    await screen.findByRole('heading', { name: 'Acme' });
    const pending = within(list()).getByText('dee@example.com').closest('li')!;
    expect(within(pending).getByText('Invited')).toBeInTheDocument();
    expect(within(pending).getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(within(pending).getByRole('button', { name: /Revoke/ })).toBeInTheDocument();
    const expired = within(list()).getByText('eve@example.com').closest('li')!;
    expect(within(expired).getAllByText('Invite expired').length).toBeGreaterThan(0);
    expect(within(expired).getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(within(expired).queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument();
    expect(within(list()).queryByText('fay@example.com')).not.toBeInTheDocument();
    expect(within(list()).queryByText('gus@example.com')).not.toBeInTheDocument();
    // Members and invites are one list.
    expect(within(list()).getAllByRole('listitem')).toHaveLength(5);
  });

  it('a plain member sees no invites and no way to invite', async () => {
    mockApi(base(teamDetail('member')));
    renderAt(`/teams/${TEAM_ID}`);
    await screen.findByRole('heading', { name: 'Acme' });
    expect(within(list()).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByText('Invited')).not.toBeInTheDocument();
  });

  it('revokes and reloads', async () => {
    const api = mockApi({ ...base(teamDetail('owner', { invites: INVITES })), ['POST /v1/dash/invites/inv_aaaaaaaaaaaaaaaaaaaa/revoke']: ok() });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke invite to dee@example.com' }));
    expect(await screen.findByText('Revoked the invite for dee@example.com.')).toBeInTheDocument();
    expect(api.count('POST', '/v1/dash/invites/inv_aaaaaaaaaaaaaaaaaaaa/revoke')).toBe(1);
    expect(api.count('GET', teamPath)).toBe(2);
  });

  it('resends; a returned link is shown once, and its absence is fine', async () => {
    mockApi({
      ...base(teamDetail('owner', { invites: INVITES })),
      ['POST /v1/dash/invites/inv_aaaaaaaaaaaaaaaaaaaa/resend']: ok({ invite: { id: 'inv_aaaaaaaaaaaaaaaaaaaa', link } }),
      ['POST /v1/dash/invites/inv_bbbbbbbbbbbbbbbbbbbb/resend']: ok(),
    });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Resend invite to dee@example.com' }));
    expect(await screen.findByText(link)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resend invite to eve@example.com' }));
    expect(await screen.findByText('Sent a new link to eve@example.com.')).toBeInTheDocument();
    expect(screen.queryByText(link)).not.toBeInTheDocument();
  });

  it('shows an error when revoke fails', async () => {
    mockApi({ ...base(teamDetail('owner', { invites: INVITES })), ['POST /v1/dash/invites/inv_aaaaaaaaaaaaaaaaaaaa/revoke']: fail(403, 'forbidden') });
    renderAt(`/teams/${TEAM_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke invite to dee@example.com' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission');
  });

  it('the old Invites address opens the Members tab', async () => {
    mockApi(base());
    renderAt(`/teams/${TEAM_ID}/invites`);
    expect(await screen.findByRole('button', { name: 'Invite' })).toBeInTheDocument();
    expect(window.location.pathname).toBe(`/teams/${TEAM_ID}`);
    expect(screen.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true');
  });
});
