import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fail, ME, mockApi, NOW, ok, PROJECTS, renderAt, REPOSITORIES, repositoryList, signedIn } from './helpers';

const REPO = REPOSITORIES[1]!;
const PROJECT = PROJECTS[0]!.id;
const NOTES = `GET /v1/dash/projects/${PROJECT}/notes`;
const note = (i: number, extra: object = {}) => ({ key: `notes/n${i}.md`, kind: 'note', title: `Note ${i}`, status: null, at: '2026-03-02T10:00:00.000Z', ...extra });
const withRepo = (extra: object, list: object = {}) => ({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([{ ...REPO, ...extra }], list) });
const main = () => within(screen.getByRole('main'));
const rows = async () => within(await screen.findByRole('list', { name: 'Repositories' })).getAllByRole('link');

describe('Repositories page', () => {
  it('lists repositories with notes first and links each to its page', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([REPO, REPOSITORIES[0]!]) });
    renderAt('/');
    const links = await rows();
    expect(links.map((l) => l.textContent)).toEqual(['balacode/mentalYour notes', 'acme/appNo notes yet']);
    expect(links.map((l) => l.getAttribute('href'))).toEqual([`/repositories/${PROJECT}`, `/repositories/${REPO.id}`]);
    expect(screen.getByRole('link', { name: 'Add repositories' })).toHaveAttribute('href', '/v1/dash/repositories/install');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('labels what is not as usual', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/repositories': repositoryList([
        { ...REPO, id: 'repo_1', name: 'a/frozen', frozen: 'new_owner', archived: true },
        { ...REPO, id: 'repo_2', name: 'b/suspended', app: 'suspended' },
        { id: null, name: 'c/none', app: 'not_installed', permission: null, archived: false, frozen: null, team: null, project: { id: 'prj_1', name: 'c' } },
        { id: null, name: 'd/lost', app: 'not_installed', permission: null, archived: false, frozen: null, team: null, take_back: 'repo_3', project: { id: 'prj_3', name: 'd' } },
        { id: null, name: 'folder', app: null, permission: null, archived: false, frozen: null, team: null, project: { id: 'prj_2', name: 'folder' } },
      ]),
    });
    renderAt('/');
    expect((await rows()).map((l) => l.textContent)).toEqual([
      'c/noneYour notesApp not installed',
      'd/lostYour notesNo access on GitHub',
      'folderYour notes',
      'a/frozenNo notes yetTeam sync stoppedArchived',
      'b/suspendedNo notes yetApp suspended',
    ]);
  });

  it('filters a long list by name', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList(Array.from({ length: 12 }, (_, i) => ({ ...REPO, id: `repo_${i}`, name: `acme/r${i}` }))) });
    renderAt('/');
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Filter' }), 'R11');
    expect((await rows()).map((l) => l.textContent)).toEqual(['acme/r11No notes yet']);
    await userEvent.type(screen.getByRole('searchbox'), 'x');
    expect(main().getByText('No repository matches.')).toHaveAttribute('role', 'status');
  });

  it('keeps the filter field while it filters, also when the list got short', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ ...REPO, id: `repo_${i}`, name: `acme/r${i}` }));
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList(many), 'POST /v1/dash/repositories/refresh': repositoryList(many.slice(0, 9)) });
    renderAt('/');
    await userEvent.type(await screen.findByRole('searchbox'), 'r9');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('No repository matches.');
    await userEvent.clear(screen.getByRole('searchbox'));
    expect(await rows()).toHaveLength(9);
  });

  it('says what to do when there is nothing', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([]) });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'No repositories yet' })).toBeInTheDocument();
  });

  it('asks GitHub again on Refresh, and keeps the list when that fails', async () => {
    let refreshed = false;
    mockApi({
      ...signedIn,
      'POST /v1/dash/repositories/refresh': () => {
        if (refreshed) return fail(500, 'internal');
        refreshed = true;
        return repositoryList([{ ...REPO, name: 'acme/new' }]);
      },
    });
    renderAt('/');
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(async () => expect((await rows()).map((l) => l.textContent)).toEqual(['acme/newNo notes yet']));
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not refresh the list');
    expect(await rows()).toHaveLength(1);
  });

  it.each([
    ['install', /what you chose on GitHub/],
    ['request', /asked an owner of the organization to approve/],
  ])('reads the list again after GitHub sends the person back (%s)', async (action, text) => {
    const api = mockApi({ ...signedIn, 'POST /v1/dash/repositories/refresh': repositoryList() });
    renderAt(`/?installation_id=1&setup_action=${action}`);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(api.count('GET', '/v1/dash/repositories')).toBe(0);
  });

  it.each([
    ['a new GitHub sign-in', { status: 'sign_in_again' }, /Your GitHub sign-in ended.*team sync and repositories that a repository plan pays for can stop/s, 'Sign in with GitHub again', '/auth/github/start?return_to=%2F'],
    [
      'a new single sign-on',
      { problems: [{ owner: 'acme', reason: 'sign_in', url: 'https://github.com/orgs/acme/sso?x=1' }] },
      /asks for a new single sign-on session/,
      'Sign in to acme on GitHub',
      'https://github.com/orgs/acme/sso?x=1',
    ],
  ])('asks for %s and keeps the known list', async (_what, extra, text, link, href) => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList(REPOSITORIES, extra) });
    renderAt('/');
    expect(await rows()).toHaveLength(2);
    expect(main().getByText(text)).toBeInTheDocument();
    expect(main().getByRole('link', { name: link })).toHaveAttribute('href', href);
  });

  it.each([
    ['GitHub is down', { status: 'unavailable' }, /GitHub did not answer/],
    ['the app is suspended', { problems: [{ owner: 'acme', reason: 'suspended', url: null }] }, /The Mental app is suspended for/],
    ['there are more than fit', { truncated: true }, /more repositories than this list can hold/],
  ])('says so when %s', async (_what, extra, text) => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList(REPOSITORIES, extra) });
    renderAt('/');
    expect(await rows()).toHaveLength(2);
    expect(main().getAllByRole('status').some((n) => text.test(n.textContent!))).toBe(true);
  });
});

describe('Repository page', () => {
  it('without notes, says how to sync', async () => {
    mockApi(withRepo({}));
    renderAt(`/repositories/${REPO.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'acme/app' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No notes yet' })).toBeInTheDocument();
    expect(screen.getByText('mental sync')).toBeInTheDocument();
  });

  it('lists my notes as text and loads more', async () => {
    mockApi({
      ...signedIn,
      [NOTES]: ok({ notes: [note(1, { title: '<img src=x onerror=alert(1)>', kind: 'decision', status: 'accepted' }), note(2, { kind: 'hop', at: '2026-03-01' })], next: 7 }),
      [`${NOTES}?before=7`]: ok({ notes: [note(3)], next: null }),
    });
    renderAt(`/repositories/${PROJECT}`);
    const list = await screen.findByRole('list', { name: 'Notes' });
    const items = () => within(list).getAllByRole('listitem').map((n) => n.textContent);
    expect(items()[0]).toMatch(/^<img src=x onerror=alert\(1\)>Decision · .*accepted$/);
    expect(document.querySelector('main img')).toBeNull();
    expect(items()[1]).toMatch(/Journal · .*\b1\b.*2026|Journal · .*2026.*\b1\b/);
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(items()).toHaveLength(3));
    expect(within(list).getAllByRole('listitem')[2]).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('shows an empty project, and a failed load with a retry', async () => {
    let up = false;
    mockApi({ ...signedIn, [NOTES]: () => (up ? ok({ notes: [], next: null }) : fail(500, 'internal')) });
    renderAt(`/repositories/${PROJECT}`);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    up = true;
    await userEvent.click(retry);
    expect(await screen.findByRole('heading', { name: 'No notes here yet' })).toBeInTheDocument();
  });

  it.each([
    ['new_owner', /has a new owner, so team sync stopped/],
    ['app_removed', /app was removed from this repository, so team sync stopped/],
    ['deleted', /was deleted on GitHub, so team sync stopped/],
  ])('says why team sync stopped: %s', async (frozen, text) => {
    mockApi(withRepo({ frozen }));
    renderAt(`/repositories/${REPO.id}`);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('shows only the problems of its own owner', async () => {
    const problems = [
      { owner: 'Acme', reason: 'suspended', url: null },
      { owner: 'other', reason: 'suspended', url: null },
    ];
    mockApi(withRepo({ app: 'suspended' }, { problems }));
    renderAt(`/repositories/${REPO.id}`);
    await screen.findByRole('heading', { level: 1, name: 'acme/app' });
    expect(main().getAllByText(/is suspended for/)).toHaveLength(1);
  });

  it('returns to the same tab after a new GitHub sign-in', async () => {
    mockApi(withRepo({}, { status: 'sign_in_again' }));
    renderAt(`/repositories/${REPO.id}/settings`);
    expect(await screen.findByRole('link', { name: 'Sign in with GitHub again' })).toHaveAttribute(
      'href',
      `/auth/github/start?return_to=${encodeURIComponent(`/repositories/${REPO.id}/settings`)}`,
    );
  });

  it('offers to install the app for this one repository, and warns about "All repositories"', async () => {
    mockApi(withRepo({ id: null, app: 'not_installed', permission: null, project: { id: PROJECT, name: 'mental' } }));
    renderAt(`/repositories/${PROJECT}/settings`);
    expect(await screen.findByRole('link', { name: 'Install the app on GitHub' })).toHaveAttribute('href', `/v1/dash/repositories/install?project=${PROJECT}`);
    expect(screen.getByText('Only select repositories')).toBeInTheDocument();
  });

  it('shows my access, and deletes my synced notes after I typed the name', async () => {
    const api = mockApi({ ...signedIn, [`POST /v1/dash/projects/${PROJECT}/delete`]: ok() });
    renderAt(`/repositories/${PROJECT}/settings`);
    expect(await screen.findByText('Admin')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete synced notes' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('button', { name: 'Delete synced notes' })).toBeDisabled();
    await userEvent.type(dialog.getByRole('textbox'), 'mental');
    await userEvent.click(dialog.getByRole('button', { name: 'Delete synced notes' }));
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(api.calls.find((c) => c.method === 'POST')!.body).toEqual({ confirm: 'mental' });
  });

  it('keeps the tab in the address and shows the plan once, with its end date', async () => {
    const pro = { active: false, source: 'account', ends_at: Date.UTC(2026, 4, 1, 12), grace_until: Date.UTC(2026, 4, 15, 12) };
    mockApi({ ...withRepo({}), 'GET /v1/dash/me': ok({ ...ME, pro }), [`GET /v1/dash/repositories/${REPO.id}/team`]: fail(403, 'team_no_access') });
    renderAt(`/repositories/${REPO.id}`);
    expect(await screen.findByText(/syncing is read-only until/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('tab', { name: 'Plan' }));
    expect(window.location.pathname).toBe(`/repositories/${REPO.id}/plan`);
    expect(await screen.findAllByRole('button', { name: 'Request access' })).toHaveLength(1);
    expect(screen.getAllByText(/syncing is read-only until/)).toHaveLength(1);
  });

  it('explains a repository that is not in the list, and does not know other addresses', async () => {
    mockApi(signedIn);
    const { unmount } = renderAt('/repositories/repo_gone');
    expect(await screen.findByRole('heading', { name: 'Repository not in your list' })).toBeInTheDocument();
    unmount();
    renderAt(`/repositories/${REPO.id}/people`);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('asks for the GitHub sign-in also when the repository is no longer known', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([], { status: 'sign_in_again' }) });
    renderAt(`/repositories/${REPO.id}`);
    expect(await screen.findByRole('link', { name: 'Sign in with GitHub again' })).toBeInTheDocument();
  });

  it('ends the session on a 401', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': fail(401, 'unauthorized'), 'GET /v1/dash/me': ok({ ...ME, notices: [], at: NOW }) });
    renderAt(`/repositories/${REPO.id}`);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
