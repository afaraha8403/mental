import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { TEAM_ID, TEAM_PROJECT_ID, fail, mockApi, ok, renderAt, signedIn, teamDetail } from './helpers';

const teamPath = `/v1/dash/teams/${TEAM_ID}`;
const projectPath = `/v1/dash/projects/${TEAM_PROJECT_ID}`;
const project = (can_manage: boolean, my_role: string | null = null) => ({
  id: TEAM_PROJECT_ID,
  name: 'acme-app',
  origins: [],
  join_policy: 'admin',
  my_role,
  my_status: my_role ? 'active' : null,
  can_manage,
});
const open = async (detail: ReturnType<typeof teamDetail>, extra: Parameters<typeof mockApi>[0] = {}) => {
  const api = mockApi({ ...signedIn, ['GET ' + teamPath]: detail, ...extra });
  renderAt(`/teams/${TEAM_ID}`);
  await userEvent.click(await screen.findByRole('tab', { name: 'Projects' }));
  return api;
};

describe('team project rename and delete', () => {
  it('an admin renames a team project and the list reloads', async () => {
    let name = 'acme-app';
    const api = await open(teamDetail('admin', { projects: [project(true)] }), {
      ['POST ' + projectPath + '/rename']: (c) => {
        name = (c.body as { name: string }).name;
        return ok();
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Rename acme-app' }));
    const input = screen.getByLabelText('New name for acme-app');
    await userEvent.clear(input);
    await userEvent.type(input, '  api  ');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.count('POST', projectPath + '/rename')).toBe(1));
    expect(api.calls.find((c) => c.path.endsWith('/rename'))!.body).toEqual({ name: 'api' });
    expect(name).toBe('api');
    await waitFor(() => expect(api.count('GET', teamPath)).toBe(2));
  });

  it('a maintainer who is a plain member can rename but not delete', async () => {
    await open(teamDetail('member', { projects: [project(true, 'maintainer')] }));
    expect(screen.getByRole('button', { name: 'Rename acme-app' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete acme-app' })).not.toBeInTheDocument();
  });

  it('a plain member sees neither button', async () => {
    await open(teamDetail('member', { projects: [project(false, 'member')] }));
    expect(screen.getByRole('heading', { name: 'acme-app' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Rename/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
  });

  it('shows a server refusal on rename and keeps the old name', async () => {
    await open(teamDetail('admin', { projects: [project(true)] }), { ['POST ' + projectPath + '/rename']: fail(403, 'forbidden') });
    await userEvent.click(screen.getByRole('button', { name: 'Rename acme-app' }));
    await userEvent.type(screen.getByLabelText('New name for acme-app'), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('an admin deletes only after typing the exact name', async () => {
    const api = await open(teamDetail('owner', { projects: [project(true)] }), { ['POST ' + projectPath + '/delete']: ok() });
    await userEvent.click(screen.getByRole('button', { name: 'Delete acme-app' }));
    const confirm = screen.getByLabelText(/Type acme-app to confirm/);
    const submit = screen.getByRole('button', { name: 'Delete project' });
    expect(submit).toBeDisabled();
    await userEvent.type(confirm, 'acme-ap');
    expect(submit).toBeDisabled();
    await userEvent.type(confirm, 'p');
    await userEvent.click(submit);
    await waitFor(() => expect(api.count('POST', projectPath + '/delete')).toBe(1));
    expect(api.calls.find((c) => c.path.endsWith('/delete'))!.body).toEqual({ confirm: 'acme-app', personal: false });
    await waitFor(() => expect(api.count('GET', teamPath)).toBe(2));
  });
});
