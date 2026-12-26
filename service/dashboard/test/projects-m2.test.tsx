import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { NOW, PROJECTS, fail, mockApi, ok, renderAt, signedIn } from './helpers';

describe('create project', () => {
  it('sends the trimmed name and kind, then reloads and announces it', async () => {
    let projects = [...PROJECTS];
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/projects': () => ok({ projects }),
      'POST /v1/dash/projects': () => {
        projects = [...projects, { id: 'prj_cccccccccccccccccccc', name: 'new-repo', kind: 'repo', owner_type: 'account', origins: [], created_at: NOW }];
        return ok({ project: projects[2]! });
      },
    });
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: 'New project' }));
    await userEvent.type(await screen.findByLabelText('Project name'), '  new-repo  ');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('link', { name: /new-repo/ })).toHaveAttribute('href', '/projects/prj_cccccccccccccccccccc');
    expect(api.calls.find((c) => c.path === '/v1/dash/projects' && c.method === 'POST')!.body).toEqual({ name: 'new-repo', kind: 'repo' });
    expect(screen.getByText('Created new-repo.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('can create a personal project', async () => {
    const api = mockApi({ ...signedIn, 'POST /v1/dash/projects': ok({ project: {} }) });
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: 'New project' }));
    await userEvent.type(await screen.findByLabelText('Project name'), 'me');
    await userEvent.click(screen.getByRole('radio', { name: /Personal/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(api.calls.some((c) => c.method === 'POST')).toBe(true));
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'me', kind: 'personal' });
  });

  it('refuses an empty or too long name without calling the server, and ties the error to the field', async () => {
    const api = mockApi(signedIn);
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: 'New project' }));
    const input = await screen.findByLabelText('Project name');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a name.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a name.');
    await userEvent.type(input, 'x'.repeat(101));
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('100 characters or fewer');
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it.each([
    ['conflict', 409, 'You already have a personal project'],
    ['project_limit', 409, 'limit of 50 projects'],
  ])('explains a %s answer', async (code, status, text) => {
    mockApi({ ...signedIn, 'POST /v1/dash/projects': fail(status, code) });
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: 'New project' }));
    await userEvent.type(await screen.findByLabelText('Project name'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('falls back to sign in on 401', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/projects': fail(401, 'unauthorized') });
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: 'New project' }));
    await userEvent.type(await screen.findByLabelText('Project name'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});

const TEAM_ROW = {
  id: 'prj_tttttttttttttttttttt',
  name: 'acme-app',
  kind: 'repo',
  owner_type: 'team',
  origins: ['github.com/acme/app'],
  created_at: NOW,
  team: { id: 'team_aaaaaaaaaaaaaaaaaaaa', name: 'Acme' },
  member_count: 3,
  my_role: 'maintainer',
  team_role: 'member',
  join_policy: 'admin',
};

describe('projects list', () => {
  it('shows personal and team projects as rows with owner, members and role, each linking to its page', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/projects': ok({ projects: [{ ...PROJECTS[0], member_count: 1, my_role: null, team: null }, PROJECTS[1], TEAM_ROW] }),
    });
    renderAt('/projects');
    const list = await screen.findByRole('list', { name: 'Projects' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const mental = within(list).getByRole('link', { name: /^mental/ });
    expect(mental).toHaveAttribute('href', '/projects/prj_aaaaaaaaaaaaaaaaaaaa');
    expect(mental).toHaveTextContent('github.com/balacode/mental');
    expect(mental).toHaveTextContent('Personal');
    expect(mental).toHaveTextContent('1 member');
    expect(mental).toHaveTextContent('Owner');
    expect(within(list).getByRole('link', { name: /^Personal/ })).toHaveTextContent('No repository linked');
    const team = within(list).getByRole('link', { name: /^acme-app/ });
    expect(team).toHaveAttribute('href', '/projects/prj_tttttttttttttttttttt');
    expect(team).toHaveTextContent('Acme');
    expect(team).toHaveTextContent('3 members');
    expect(team).toHaveTextContent('Maintainer');
  });

  it('says "Team admin" for an admin who has not joined a project, and narrows the list by owner', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/projects': ok({ projects: [PROJECTS[0], { ...TEAM_ROW, my_role: null, team_role: 'admin' }] }),
    });
    renderAt('/projects');
    const list = await screen.findByRole('list', { name: 'Projects' });
    expect(within(list).getByRole('link', { name: /^acme-app/ })).toHaveTextContent('Team admin');
    const show = screen.getByLabelText('Show');
    expect(within(show).getAllByRole('option').map((o) => o.textContent)).toEqual(['All projects', 'Personal', 'Acme']);
    await userEvent.selectOptions(show, 'personal');
    expect(within(list).queryByRole('link', { name: /^acme-app/ })).not.toBeInTheDocument();
    expect(within(list).getByRole('link', { name: /^mental/ })).toBeInTheDocument();
    await userEvent.selectOptions(show, 'team_aaaaaaaaaaaaaaaaaaaa');
    expect(within(list).queryByRole('link', { name: /^mental/ })).not.toBeInTheDocument();
    expect(within(list).getByRole('link', { name: /^acme-app/ })).toBeInTheDocument();
  });

  it('has no filter when the account has no team projects, and a clear empty state', async () => {
    mockApi(signedIn);
    renderAt('/projects');
    await screen.findByRole('list', { name: 'Projects' });
    expect(screen.queryByLabelText('Show')).not.toBeInTheDocument();
    mockApi({ ...signedIn, 'GET /v1/dash/projects': ok({ projects: [] }) });
    renderAt('/projects');
    expect(await screen.findByText('No projects yet')).toBeInTheDocument();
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
