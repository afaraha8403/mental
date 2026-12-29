import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fail, mockApi, NOW, ok, PROJECTS, renderAt, REPOSITORIES, repositoryList, signedIn } from './helpers';

const REPO = REPOSITORIES[0]!;
const PROJECT = PROJECTS[0]!.id;
const TEAM = `/v1/dash/repositories/${REPO.id}/team`;
const PAGE = `/repositories/${REPO.id}/team`;

const ada = { id: 'acc_a', name: 'ada', login: 'ada', status: 'joined', joined_at: NOW, me: true };
const ben = { id: 'acc_b', name: 'Ben Oak', login: 'ben', status: 'joined', joined_at: NOW, me: false };
const state = (extra: object = {}) => ({
  on: true,
  frozen: null,
  archived: false,
  admin_lock: false,
  enabled: { at: NOW, by: 'ben' },
  disabled: null,
  permission: 'push',
  status: 'joined',
  waiting: null,
  plan: { active: true, grace_until: null },
  people: [ada, ben],
  ...extra,
});
const OFF = { on: false, enabled: null, status: null, people: [] };

/** A server that answers with `now.team`, which an action can change. */
function open(first: object, routes: Parameters<typeof mockApi>[0] = {}, row: object = {}) {
  const now = { team: state(first) };
  const api = mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([{ ...REPO, team: 'joined', ...row }]), [`GET ${TEAM}`]: () => ok({ team: now.team }), ...routes });
  renderAt(PAGE);
  return { api, now, sent: () => api.calls.filter((c) => c.method === 'POST').map((c) => [c.path.replace(TEAM, ''), c.body]) };
}
const button = (name: string | RegExp) => screen.findByRole('button', { name });

describe('Team tab: on, off and joining', () => {
  it('turns team sync on, then lets the person join, and says to sync', async () => {
    const { now, sent } = open(OFF, {
      [`POST ${TEAM}/on`]: () => ((now.team = state({ status: null, people: [] })), ok()),
      [`POST ${TEAM}/join`]: () => ((now.team = state()), ok()),
    });
    await userEvent.click(await button('Turn on team sync'));
    expect(await screen.findByText(/Nobody has joined yet, also not you/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What the team gets' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What stays with you' })).toBeInTheDocument();
    await userEvent.click(await button('Join team sync'));
    expect(await screen.findByText(/You joined. One step is left/)).toBeInTheDocument();
    expect(await screen.findByText('mental sync')).toBeInTheDocument();
    expect(sent()).toEqual([['/on', {}], ['/join', {}]]);
  });

  it.each([
    ['without a plan', { ...OFF, plan: { active: false, grace_until: null } }, /needs a plan for this repository/],
    ['after an admin turned it off', { ...OFF, admin_lock: true, disabled: { at: NOW, by: 'ben' } }, /Only an admin can turn it on again/],
    ['in an archived repository', { ...OFF, archived: true }, /is archived on GitHub/],
  ])('does not offer to turn it on %s', async (_what, team, text) => {
    open(team);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on team sync' })).not.toBeInTheDocument();
  });

  it('says why joining failed', async () => {
    open({ status: null, people: [] }, { [`POST ${TEAM}/join`]: fail(409, 'team_full') });
    await userEvent.click(await button('Join team sync'));
    expect(await screen.findByRole('alert')).toHaveTextContent('At most 50 people');
  });

  it('does not offer to join to a removed person', async () => {
    open({ status: 'removed', people: [ben] });
    expect(await screen.findByRole('heading', { name: 'An admin removed you' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join team sync' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take my notes back' })).toBeInTheDocument();
  });

  it.each([
    ['team_sign_in_again', {}, 'Sign in with GitHub again', `/auth/github/start?return_to=${encodeURIComponent(PAGE)}`],
    ['team_sign_in', { url: 'https://github.com/orgs/acme/sso?x=1' }, 'Sign in to it on GitHub', 'https://github.com/orgs/acme/sso?x=1'],
  ])('gives the way out of %s', async (code, extra, link, href) => {
    const refusal = fail(403, code);
    open({}, { [`GET ${TEAM}`]: { ...refusal, body: { ok: false, error: { ...refusal.body.error, ...extra } } } });
    expect(await screen.findByRole('link', { name: link })).toHaveAttribute('href', href);
  });

  it('finds the app that someone else installed a moment ago, without a wait for the stored list', async () => {
    const row = { ...REPO, team: null, project: PROJECTS[0] };
    const missing = repositoryList([{ ...row, id: null, app: 'not_installed', permission: null }]);
    let stored = missing;
    let onGitHub = missing;
    mockApi({
      ...signedIn,
      'GET /v1/dash/repositories': () => stored,
      'POST /v1/dash/repositories/refresh': () => (stored = onGitHub),
      [`GET ${TEAM}`]: ok({ team: state(OFF) }),
    });
    renderAt(`/repositories/${PROJECT}/team`);
    await userEvent.click(await button('Check again'));
    expect(await screen.findByText(/GitHub still does not show the app/)).toBeInTheDocument();
    onGitHub = repositoryList([row]);
    await userEvent.click(await button('Check again'));
    expect(await button('Turn on team sync')).toBeInTheDocument();
  });

  it('lets a person who lost their right on GitHub take their notes back', async () => {
    const { sent } = open({}, { [`POST ${TEAM}/leave`]: ok() }, { id: null, app: 'not_installed', permission: null, team: null, take_back: REPO.id });
    expect(await screen.findByText(/You cannot push to .* on GitHub now/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Install the app on GitHub' })).not.toBeInTheDocument();
    await userEvent.click(await button('Take my notes back'));
    await waitFor(() => expect(sent()).toEqual([['/leave', { withdraw: true }]]));
  });

  it.each([
    [REPO.id, true],
    [null, false],
  ])('offers to take notes back where GitHub refuses only to a person who once joined (%s)', async (take_back, offered) => {
    open({}, { [`GET ${TEAM}`]: fail(403, 'team_no_access') }, { take_back });
    await screen.findByText(/GitHub says that one of them is missing/);
    if (offered) expect(await screen.findByText(/If you are still in the team sync, you also leave it/)).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Take my notes back' })).toHaveLength(offered ? 1 : 0);
  });

  it('asks a signed-out person to sign in and comes back', async () => {
    mockApi({ 'GET /v1/dash/me': fail(401, 'unauthorized') });
    renderAt(PAGE);
    expect(await screen.findByRole('link', { name: 'Continue with GitHub' })).toHaveAttribute('href', `/auth/github/start?return_to=${encodeURIComponent(PAGE)}`);
  });
});

describe('Team tab: in the team sync', () => {
  it.each([
    [{ copies: 2, withdrawals: 1, reason: 'team_space_full' }, [/2 notes wait to be shared, because the team space is full/, /1 note waits to be removed from the team/]],
    [{ copies: 3, withdrawals: 0, reason: null }, []],
  ])('says what waits only when something stops it', async (waiting, texts) => {
    open({ waiting });
    await screen.findByRole('heading', { name: 'You are in this team sync' });
    for (const t of texts) expect(screen.getByText(t)).toBeInTheDocument();
    if (texts.length === 0) expect(screen.queryByText(/wait/)).not.toBeInTheDocument();
  });

  it('shares the older notes that the person ticks', async () => {
    const note = (key: string) => ({ key, kind: 'note', title: `Title ${key}`, status: null, at: '2026-03-02T10:00:00.000Z', sharing: key === 'b' ? 'earlier' : null });
    let left = ['a', 'b', 'c'];
    const { sent } = open(
      {},
      {
        [`GET /v1/dash/projects/${PROJECT}/notes?older=1`]: () => ok({ notes: left.map(note), next: null }),
        [`POST ${TEAM}/share`]: (c) => {
          const { keys } = c.body as { keys: string[] };
          left = left.filter((k) => !keys.includes(k));
          return ok({ shared: keys, refused: [] });
        },
      },
    );
    await userEvent.click(await button('Show my older notes'));
    expect(await button('Share with the team')).toBeDisabled();
    expect(screen.getByText(/Your team reads the whole text/)).toBeInTheDocument();
    expect(screen.getByText(/they stay private: notes marked private, concerns/)).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Older notes' })).getAllByRole('listitem').map((li) => /Shared earlier/.test(li.textContent!))).toEqual([false, true, false]);
    await userEvent.click(screen.getByRole('checkbox', { name: /Title a/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Title c/ }));
    await userEvent.click(await button('Share 2 notes with the team'));
    expect(await screen.findByText('2 notes are shared with the team now.')).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Older notes' })).getAllByRole('listitem')).toHaveLength(1));
    expect(sent()).toEqual([['/share', { keys: ['a', 'c'] }]]);
  });

  it.each([
    ['Leave them with the team', false],
    ['Take them back', true],
  ])('leaves: %s', async (choice, withdraw) => {
    const { sent } = open({}, { [`POST ${TEAM}/leave`]: ok() });
    await userEvent.click(await button('Leave team sync'));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('radio', { name: new RegExp(choice) }));
    await userEvent.click(dialog.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(sent()).toEqual([['/leave', { withdraw }]]));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the admin actions only to admins', async () => {
    open({});
    expect(await screen.findByText('Ben Oak')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove|Turn off/ })).not.toBeInTheDocument();
  });

  it('removes a person with their notes, and lets one back', async () => {
    const cy = { ...ben, id: 'acc_c', name: null, login: 'cy', status: 'removed' };
    const { sent } = open({ permission: 'admin', people: [ada, ben, cy] }, { [`POST ${TEAM}/people/acc_b/remove`]: ok(), [`POST ${TEAM}/people/acc_c/let-back`]: ok() });
    await userEvent.click(await button('Let cy join again'));
    expect(await screen.findByText('cy can join again.')).toBeInTheDocument();
    await userEvent.click(await button('Remove Ben Oak'));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('radio', { name: /Delete them for the team/ }));
    await userEvent.click(dialog.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(sent()).toEqual([['/people/acc_c/let-back', {}], ['/people/acc_b/remove', { delete_notes: true }]]));
  });

  it('turns team sync off and keeps the notes unless the admin says otherwise', async () => {
    const { sent } = open({ permission: 'admin' }, { [`POST ${TEAM}/off`]: ok() });
    await userEvent.click(await button('Turn off team sync'));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(sent()).toEqual([['/off', { delete_notes: false }]]));
  });

  it('lets an admin confirm the new owner first when team sync was off, and then turn it on', async () => {
    const { now, sent } = open({ ...OFF, permission: 'admin', frozen: 'new_owner', status: 'left' }, { [`POST ${TEAM}/confirm`]: () => ((now.team = state({ ...OFF, permission: 'admin' })), ok()) }, { frozen: 'new_owner', team: 'off' });
    const next = await button('Continue team sync');
    expect(screen.queryByRole('button', { name: 'Turn on team sync' })).not.toBeInTheDocument();
    await userEvent.click(next);
    expect(await button('Turn on team sync')).toBeEnabled();
    expect(sent()).toEqual([['/confirm', { start_empty: false }]]);
  });

  it('says that everyone is still in it when team sync comes back on', async () => {
    const { now } = open({ ...OFF, people: [ada, ben], status: 'joined', disabled: { at: NOW, by: 'ben' } }, { [`POST ${TEAM}/on`]: () => ((now.team = state()), ok()) });
    await userEvent.click(await button('Turn on team sync'));
    expect(await screen.findByText(/on again. Everyone who had joined is still in it/)).toBeInTheDocument();
    expect(screen.queryByText(/Nobody has joined yet/)).not.toBeInTheDocument();
  });

  it('continues after a new owner, and warns before the old team notes are deleted', async () => {
    let asked = 0;
    const { sent } = open({ permission: 'admin', frozen: 'new_owner', status: null, people: [] }, { [`POST ${TEAM}/confirm`]: () => (asked++ ? ok() : fail(409, 'start_empty')) }, { frozen: 'new_owner', team: 'on' });
    await userEvent.click(await button('Continue team sync'));
    await userEvent.click(await button('Delete the old team notes and continue'));
    expect(await screen.findByText(/continues with an empty team space/)).toBeInTheDocument();
    expect(sent()).toEqual([['/confirm', { start_empty: false }], ['/confirm', { start_empty: true }]]);
  });
});

describe('Notes tab in a team sync', () => {
  const note = (key: string, extra: object) => ({ key, kind: 'note', title: key, status: null, at: '2026-03-02T10:00:00.000Z', ...extra });

  it('marks what is shared, and switches to the notes of the team with their authors', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/repositories': repositoryList([{ ...REPO, team: 'joined' }]),
      [`GET /v1/dash/projects/${PROJECT}/notes`]: ok({ notes: [note('one', { sharing: 'team' }), note('two', { sharing: 'private' }), note('three', { sharing: null })], next: null }),
      [`GET ${TEAM}/notes`]: ok({ notes: [note('<b>theirs</b>', { author: { id: 'b', name: 'ben', me: false } }), note('one', { author: { id: 'a', name: 'ada', me: true } })], next: null }),
    });
    renderAt(`/repositories/${PROJECT}`);
    const items = async () => within(await screen.findByRole('list', { name: 'Notes' })).getAllByRole('listitem').map((n) => n.textContent);
    const own = await items();
    expect(own[0]).toMatch(/^one.*Shared$/);
    expect(own[1]).toMatch(/^two.*Private$/);
    expect(own[2]).not.toMatch(/Shared|Private/);
    await userEvent.click(screen.getByRole('button', { name: 'Team' }));
    await waitFor(async () => expect((await items())[0]).toMatch(/^<b>theirs<\/b>ben · Note/));
    expect((await items())[1]).toMatch(/^oneYou · Note/);
  });
});

describe('Plan tab', () => {
  it('says when the plan of the repository pays', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...(signedIn['GET /v1/dash/me'] as { body: object }).body, entitlements: [] }), [`GET ${TEAM}`]: ok({ team: state(OFF) }) });
    renderAt(`/repositories/${REPO.id}/plan`);
    expect(await screen.findByText(/This repository has a plan/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request access' })).not.toBeInTheDocument();
  });

  it.each([
    ['GitHub refuses', {}, { [`GET ${TEAM}`]: fail(403, 'team_no_access') }],
    ['the person can only read', { permission: 'read' }, {}],
  ])('does not say that there is no plan when %s', async (_what, row, routes) => {
    mockApi({ ...signedIn, 'GET /v1/dash/repositories': repositoryList([{ ...REPO, ...row }]), ...routes });
    renderAt(`/repositories/${REPO.id}/plan`);
    expect(await screen.findByText(/GitHub does not confirm now that you can/)).toBeInTheDocument();
    expect(screen.queryByText(/has no plan/)).not.toBeInTheDocument();
  });
});
