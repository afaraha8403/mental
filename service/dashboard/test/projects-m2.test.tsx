import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { NOW, PROJECTS, fail, mockApi, ok, renderAt, signedIn } from './helpers';

const item = (name: string) => screen.getByRole('heading', { name }).closest('li')!;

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
    await userEvent.type(await screen.findByLabelText('Project name'), '  new-repo  ');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('heading', { name: 'new-repo' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/v1/dash/projects' && c.method === 'POST')!.body).toEqual({ name: 'new-repo', kind: 'repo' });
    expect(screen.getByText('Created new-repo.')).toBeInTheDocument();
    expect(screen.getByLabelText('Project name')).toHaveValue('');
  });

  it('can create a personal project', async () => {
    const api = mockApi({ ...signedIn, 'POST /v1/dash/projects': ok({ project: {} }) });
    renderAt('/projects');
    await userEvent.type(await screen.findByLabelText('Project name'), 'me');
    await userEvent.click(screen.getByRole('radio', { name: /Personal/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(api.calls.some((c) => c.method === 'POST')).toBe(true));
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'me', kind: 'personal' });
  });

  it('refuses an empty or too long name without calling the server, and ties the error to the field', async () => {
    const api = mockApi(signedIn);
    renderAt('/projects');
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
    await userEvent.type(await screen.findByLabelText('Project name'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('falls back to sign in on 401', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/projects': fail(401, 'unauthorized') });
    renderAt('/projects');
    await userEvent.type(await screen.findByLabelText('Project name'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('rename project', () => {
  it('renames inline, trimmed, and reloads', async () => {
    let name = 'mental';
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/projects': () => ok({ projects: [{ ...PROJECTS[0], name }, PROJECTS[1]] }),
      'POST /v1/dash/projects/prj_aaaaaaaaaaaaaaaaaaaa/rename': (c) => {
        name = (c.body as { name: string }).name;
        return ok();
      },
    });
    renderAt('/projects');
    await screen.findByRole('heading', { name: 'mental' });
    await userEvent.click(screen.getByRole('button', { name: /Rename mental/ }));
    const input = screen.getByLabelText('Project name', { selector: '#name-prj_aaaaaaaaaaaaaaaaaaaa' });
    expect(input).toHaveFocus();
    await userEvent.clear(input);
    await userEvent.type(input, '  mental-core  ');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'mental-core' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith('/rename'))!.body).toEqual({ name: 'mental-core' });
  });

  it('does not call the server for an unchanged or empty name, and Cancel restores the old one', async () => {
    const api = mockApi(signedIn);
    renderAt('/projects');
    await screen.findByRole('heading', { name: 'mental' });
    await userEvent.click(screen.getByRole('button', { name: /Rename mental/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('heading', { name: 'mental' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Rename mental/ }));
    const input = screen.getByLabelText('Project name', { selector: '#name-prj_aaaaaaaaaaaaaaaaaaaa' });
    await userEvent.clear(input);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a name.');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'mental' })).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows a failure and keeps the form open', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/projects/prj_aaaaaaaaaaaaaaaaaaaa/rename': fail(500, 'internal') });
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: /Rename mental/ }));
    await userEvent.type(screen.getByLabelText('Project name', { selector: '#name-prj_aaaaaaaaaaaaaaaaaaaa' }), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not rename');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});

describe('delete project', () => {
  it('stays disabled until the exact name is typed, then deletes and reloads', async () => {
    let projects = [...PROJECTS];
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/projects': () => ok({ projects }),
      'POST /v1/dash/projects/prj_aaaaaaaaaaaaaaaaaaaa/delete': () => {
        projects = [PROJECTS[1]!];
        return ok();
      },
    });
    renderAt('/projects');
    await screen.findByRole('heading', { name: 'mental' });
    await userEvent.click(screen.getByRole('button', { name: /Delete mental/ }));
    const form = screen.getByRole('form', { name: 'Confirm deleting mental' });
    const input = within(form).getByLabelText(/Type mental to confirm/);
    expect(input).toHaveFocus();
    const button = within(form).getByRole('button', { name: 'Delete project' });
    for (const wrong of ['Mental', 'mental ', 'ment', 'MENTAL']) {
      await userEvent.clear(input);
      await userEvent.type(input, wrong);
      expect(button).toBeDisabled();
    }
    await userEvent.clear(input);
    await userEvent.type(input, 'mental');
    expect(button).toBeEnabled();
    await userEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'mental' })).not.toBeInTheDocument());
    expect(api.calls.find((c) => c.path.endsWith('/delete'))!.body).toEqual({ confirm: 'mental' });
    expect(screen.getByRole('heading', { name: 'Personal' })).toBeInTheDocument();
  });

  it('submits with the keyboard (Enter) only when the name matches', async () => {
    const api = mockApi({ ...signedIn, 'POST /v1/dash/projects/prj_aaaaaaaaaaaaaaaaaaaa/delete': ok() });
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: /Delete mental/ }));
    await userEvent.keyboard('menta{Enter}');
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.keyboard('l{Enter}');
    await waitFor(() => expect(api.calls.some((c) => c.path.endsWith('/delete'))).toBe(true));
  });

  it('Keep it closes the form without calling the server', async () => {
    const api = mockApi(signedIn);
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: /Delete mental/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('form', { name: /Confirm deleting/ })).not.toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('says nothing was deleted when the call fails, and keeps the project', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/projects/prj_aaaaaaaaaaaaaaaaaaaa/delete': fail(500, 'internal') });
    renderAt('/projects');
    await userEvent.click(await screen.findByRole('button', { name: /Delete mental/ }));
    await userEvent.type(screen.getByLabelText(/Type mental to confirm/), 'mental');
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was deleted');
    expect(screen.getByRole('heading', { name: 'mental' })).toBeInTheDocument();
  });

  it('offers no rename or delete for a team-owned project', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/projects': ok({ projects: [{ ...PROJECTS[0], name: 'shared', owner_type: 'team' }] }),
    });
    renderAt('/projects');
    await screen.findByRole('heading', { name: 'shared' });
    expect(within(item('shared')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(item('shared')).getByText('Managed by your team.')).toBeInTheDocument();
  });
});

describe('origins list', () => {
  it('lists every origin of a project, and None when there is none', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/projects': ok({
        projects: [{ ...PROJECTS[0], origins: ['github.com/a/b', 'gitlab.com/a/b'] }, PROJECTS[1]],
      }),
    });
    renderAt('/projects');
    await screen.findByRole('heading', { name: 'mental' });
    expect(within(item('mental')).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['github.com/a/b', 'gitlab.com/a/b']);
    expect(within(item('Personal')).getByText('None')).toBeInTheDocument();
  });
});

describe('export my data', () => {
  it('is a plain download link to the export route on the account page', async () => {
    mockApi(signedIn);
    renderAt('/account');
    const link = await screen.findByRole('link', { name: 'Export my data' });
    expect(link).toHaveAttribute('href', '/v1/dash/export');
    expect(link).toHaveAttribute('download');
  });
});
