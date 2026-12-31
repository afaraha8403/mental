import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fail, ME, mockApi, NOW, EMPTY_HOME, ok, PROJECTS, renderAt, REPOSITORIES, repositoryList, signedIn } from './helpers';

const REPO = REPOSITORIES[1]!;
const PROJECT = PROJECTS[0]!.id;
const withRepo = (extra: object, list: object = {}) => ({ ...signedIn, 'GET /v1/dash/home': ok(EMPTY_HOME), 'GET /v1/dash/repositories': repositoryList([{ ...REPO, ...extra }], list) });
const main = () => within(screen.getByRole('main'));
/** The rows of both lists, first the synced ones. */
const rows = async () => {
  await waitFor(() => main().getAllByRole('list'));
  return main().getAllByRole('list').flatMap((l) => within(l).getAllByRole('link'));
};

describe('Repositories page', () => {
  it('lists repositories with notes first and links each to its page', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([REPO, REPOSITORIES[0]!]) });
    renderAt('/repositories');
    const links = await rows();
    expect(links.map((l) => l.textContent)).toEqual([expect.stringMatching(/balacode\/mental.*Title aYou, .*1 Notes, .*1 new this week$/), 'AGitHub: acme/app']);
    expect(links.map((l) => l.getAttribute('href'))).toEqual([`/repositories/${REPOSITORIES[0]!.id}`, `/repositories/${REPO.id}`]);
    expect(screen.getByRole('link', { name: 'Add repositories' })).toHaveAttribute('href', '/v1/dash/repositories/install');
  });

  it('labels what is not as usual', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/repositories': repositoryList([
        { ...REPO, id: 'repo_1', name: 'a/frozen', frozen: 'new_owner', archived: true },
        { ...REPO, id: 'repo_2', name: 'b/suspended', app: 'suspended' },
        { id: null, name: 'c/none', origin: 'github.com/c/none', app: 'not_installed', permission: null, archived: false, frozen: null, team: null, project: { id: 'prj_1', name: 'c' } },
        { id: null, name: 'd/lost', origin: 'github.com/d/lost', app: 'not_installed', permission: null, archived: false, frozen: null, team: null, take_back: 'repo_3', project: { id: 'prj_3', name: 'd' } },
        { id: null, name: 'folder', origin: null, app: null, permission: null, archived: false, frozen: null, team: null, project: { id: 'prj_2', name: 'folder' } },
      ]),
    });
    renderAt('/repositories');
    expect((await rows()).map((l) => l.textContent)).toEqual([
      'NGitHub: c/noneYour notesApp not installed',
      'LGitHub: d/lostYour notesNo access on GitHub',
      'FfolderYour notes',
      'FGitHub: a/frozenTeam sync stoppedArchived',
      'SGitHub: b/suspendedApp suspended',
    ]);
  });

  it('filters a long list by name', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList(Array.from({ length: 12 }, (_, i) => ({ ...REPO, id: `repo_${i}`, name: `acme/r${i}` }))) });
    renderAt('/repositories');
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Find a repository' }), 'R11');
    expect((await rows()).map((l) => l.textContent)).toEqual(['RGitHub: acme/r11']);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Find a repository' }), 'x');
    expect(main().getByText('No repository matches.')).toHaveAttribute('role', 'status');
  });

  it('keeps the filter field while it filters, also when the list got short', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ ...REPO, id: `repo_${i}`, name: `acme/r${i}` }));
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList(many), 'POST /v1/dash/repositories/refresh': repositoryList(many.slice(0, 9)) });
    renderAt('/repositories');
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Find a repository' }), 'r9');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('No repository matches.');
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Find a repository' }));
    expect(await rows()).toHaveLength(9);
  });

  it('says what to do when there is nothing', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([]) });
    renderAt('/repositories');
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
    renderAt('/repositories');
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(async () => expect((await rows()).map((l) => l.textContent)).toEqual(['NGitHub: acme/new']));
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
    ['a new GitHub sign-in', { status: 'sign_in_again' }, /Your GitHub sign-in ended.*team sync and repositories that a repository plan pays for can stop/s, 'Sign in with GitHub again', '/auth/github/start?return_to=%2Frepositories'],
    [
      'a new single sign-on',
      { problems: [{ owner: 'acme', reason: 'sign_in', url: 'https://github.com/orgs/acme/sso?x=1' }] },
      /asks for a new single sign-on session/,
      'Sign in to acme on GitHub',
      'https://github.com/orgs/acme/sso?x=1',
    ],
  ])('asks for %s and keeps the known list', async (_what, extra, text, link, href) => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList(REPOSITORIES, extra) });
    renderAt('/repositories');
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
    renderAt('/repositories');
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
    await waitFor(() => expect(window.location.pathname).toBe('/repositories'));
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
    mockApi({ ...signedIn, 'GET /v1/dash/repositories/repo_gone': fail(404, 'not_found') });
    const { unmount } = renderAt('/repositories/repo_gone');
    expect(await screen.findByRole('heading', { name: 'Repository not in your list' })).toBeInTheDocument();
    unmount();
    renderAt(`/repositories/${REPO.id}/people`);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('opens a copied project address as the shared repository, also when the project belongs to a teammate', async () => {
    mockApi({
      ...signedIn,
      [`GET /v1/dash/notes?in=${PROJECT}`]: ok({ notes: [], next: null, missing: [], summary: { total: 0, kinds: {}, statuses: {}, tags: [], people: [] } }),
    });
    const { unmount } = renderAt(`/repositories/${PROJECT}/notes?view=board`);
    expect(await screen.findByRole('heading', { name: REPOSITORIES[0]!.name })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe(`/repositories/${REPOSITORIES[0]!.id}/notes?view=board`));
    unmount();

    mockApi({
      ...signedIn,
      'GET /v1/dash/repositories/prj_of_a_teammate': ok({ repository: REPOSITORIES[0]!.id, project: PROJECT }),
      [`GET /v1/dash/notes?in=${PROJECT}`]: ok({ notes: [], next: null, missing: [], summary: { total: 0, kinds: {}, statuses: {}, tags: [], people: [] } }),
    });
    renderAt('/repositories/prj_of_a_teammate/notes?view=board');
    expect(await screen.findByRole('heading', { name: REPOSITORIES[0]!.name })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe(`/repositories/${REPOSITORIES[0]!.id}/notes?view=board`));
  });

  it('opens the own notes for a repository address when the repository left the list', async () => {
    const lost = { ...REPOSITORIES[0]!, id: null, permission: null, app: 'not_installed' };
    mockApi({
      ...signedIn,
      'GET /v1/dash/repositories': repositoryList([lost]),
      'GET /v1/dash/repositories/repo_kept_in_a_bookmark': ok({ repository: 'repo_kept_in_a_bookmark', project: PROJECT }),
    });
    renderAt('/repositories/repo_kept_in_a_bookmark/notes');
    await waitFor(() => expect(window.location.pathname).toBe(`/repositories/${PROJECT}/notes`));
    expect(await screen.findByRole('heading', { name: lost.name })).toBeInTheDocument();
  });

  it('asks GitHub again for a person who was just given access', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/repositories': repositoryList([]),
      [`GET /v1/dash/repositories/${REPO.id}`]: fail(404, 'not_found'),
      'POST /v1/dash/repositories/refresh': repositoryList([REPO]),
    });
    renderAt(`/repositories/${REPO.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('heading', { name: REPO.name })).toBeInTheDocument();
  });

  it('says that only the own notes show to a person who did not join the team sync', async () => {
    mockApi({
      ...withRepo({ team: 'on' }),
      [`GET /v1/dash/notes?in=${REPO.id}`]: ok({ notes: [], next: null, missing: [], summary: { total: 0, kinds: {}, statuses: {}, tags: [], people: [] } }),
    });
    renderAt(`/repositories/${REPO.id}/notes?view=board`);
    expect(await screen.findByText(/until you join/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Join on the Team tab' })).toHaveAttribute('href', `/repositories/${REPO.id}/team`);
  });

  it('opens a linked note also for a person who has no notes of the repository yet', async () => {
    mockApi({
      ...withRepo({ team: 'on' }),
      [`GET /v1/dash/notes?in=${REPO.id}`]: ok({ notes: [], next: null, missing: [], summary: { total: 0, kinds: {}, statuses: {}, tags: [], people: [] } }),
      'GET /v1/dash/projects/prj_theirs/note?key=q': fail(403, 'forbidden'),
      'GET /v1/dash/projects/prj_theirs/note/team?key=q': { status: 403, body: { ok: false, error: { code: 'team_not_joined', message: 'join', repository: REPO.id } } },
    });
    renderAt(`/repositories/${REPO.id}/notes?note=${encodeURIComponent('own:prj_theirs:q')}`);
    expect(await screen.findByRole('heading', { name: 'Join the team sync first' })).toBeInTheDocument();
  });

  it('asks for the GitHub sign-in also when the repository is no longer known', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([], { status: 'sign_in_again' }), [`GET /v1/dash/repositories/${REPO.id}`]: fail(404, 'not_found') });
    renderAt(`/repositories/${REPO.id}`);
    expect(await screen.findByRole('link', { name: 'Sign in with GitHub again' })).toBeInTheDocument();
  });

  it('ends the session on a 401', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': fail(401, 'unauthorized'), 'GET /v1/dash/me': ok({ ...ME, notices: [], at: NOW }) });
    renderAt(`/repositories/${REPO.id}`);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
