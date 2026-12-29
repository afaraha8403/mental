import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { hostOf } from '../src/icons';
import { noteDay } from '../src/notes';
import { RepoPicture } from '../src/people';
import { lastWeek } from '../src/week';
import { fail, feed, feedNote, HOME, ME, mockApi, NOW, ok, PROJECTS, renderAt, REPOSITORIES, repositoryList, signedIn, stubMedia } from './helpers';

const PROJECT = PROJECTS[0]!.id;
const REPO = REPOSITORIES[0]!;
const BEN = { id: 'acc_b', name: 'ben', avatar: 'https://avatars.githubusercontent.com/u/2?s=96', me: false };
const full = (note: object, extra: object = {}) => ok({ note, text: 'The **text** of it', via: 'claude-code', paths: [], resume: null, ...extra });
const own = (key: string, note: object, extra?: object) => ({ [`GET /v1/dash/projects/${PROJECT}/note?key=${key}`]: full(note, extra) });
const rows = () => within(screen.getByRole('main')).getAllByRole('listitem').map((li) => li.textContent);

describe('Notes page on a wide screen', () => {
  beforeEach(() => stubMedia(true));

  it('opens the first note next to the list, as text and not as HTML', async () => {
    const hostile = feedNote('a', { title: '<img src=x onerror=alert(1)>', kind: 'decision', status: 'accepted' });
    mockApi({ ...signedIn, 'GET /v1/dash/notes': feed([hostile]), ...own('a', hostile, { text: 'See <img src=x onerror=alert(1)> here', resume: 'Write the test' }) });
    renderAt('/notes');
    const reader = within(await screen.findByRole('article', { name: 'Note' }));
    expect(await reader.findByText(/See <img src=x/)).toBeInTheDocument();
    expect(reader.getByText('Write the test')).toBeInTheDocument();
    expect(reader.getByText('Claude Code')).toBeInTheDocument();
    expect(document.querySelector('main img')).toBeNull();
    expect(rows()[0]).toMatch(/Decision: <img src=x onerror=alert\(1\)>.*accepted$/);
  });

  it('keeps every filter in the address, and one button clears them', async () => {
    const summary = { total: 9, kinds: { hop: 2, decision: 7 }, statuses: { open: 1 }, tags: [{ tag: 'cart', count: 3 }], people: [{ ...HOME.recent[0]!.author, count: 5 }, { ...BEN, count: 4 }] };
    const some = feed([feedNote('a')], { summary });
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/notes': some,
      'GET /v1/dash/notes?kind=decision': some,
      [`GET /v1/dash/notes?kind=decision&by=${BEN.id}`]: some,
      [`GET /v1/dash/notes?kind=decision&tag=cart&by=${BEN.id}`]: some,
      ...own('a', feedNote('a')),
    });
    renderAt('/notes');
    await userEvent.click(await screen.findByRole('button', { name: /Decisions/ }));
    await userEvent.click(screen.getByRole('button', { name: 'ben' }));
    await userEvent.selectOptions(screen.getByLabelText('Tag'), 'cart');
    await waitFor(() => expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({ kind: 'decision', by: BEN.id, tag: 'cart' }));
    expect(screen.getByRole('button', { name: /Decisions/ })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('1 of 9 notes')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(window.location.search).toBe('');
    expect(await screen.findByText('9 notes')).toBeInTheDocument();
    expect(api.calls.filter((c) => c.path.startsWith('/v1/dash/notes')).length).toBeGreaterThan(3);
  });

  it('waits until the person stops typing, marks the words, and says when nothing matches', async () => {
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/notes': feed([feedNote('a')]),
      'GET /v1/dash/notes?q=card': feed([feedNote('b', { title: 'Refund to the card' })], { summary: { total: 2 } }),
      'GET /v1/dash/notes?q=cardx': feed([], { summary: { total: 2 } }),
      ...own('a', feedNote('a')),
      ...own('b', feedNote('b')),
    });
    renderAt('/notes');
    await screen.findByText('1 note');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search notes' }), 'card');
    await waitFor(() => expect([...document.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['card']));
    expect(api.calls.filter((c) => c.path.includes('?q=')).map((c) => c.path)).toEqual(['/v1/dash/notes?q=card']);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search notes' }), 'x');
    expect(await screen.findByRole('heading', { name: 'No note matches' })).toBeInTheDocument();
  });

  it('loads the next page and moves the focus to its first note', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/notes': feed([feedNote('a'), feedNote('b')], { next: '7', summary: { total: 3 } }),
      'GET /v1/dash/notes?before=7': feed([feedNote('c')], { summary: { total: 3 } }),
      ...own('a', feedNote('a')),
    });
    renderAt('/notes');
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getByText('Title c').closest('a')).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('reads the note of a teammate from the team, and says when it is gone', async () => {
    const theirs = feedNote('hop:1', { author: BEN, team: REPO.id, title: 'Theirs' });
    const gone = feedNote('x', { author: BEN, team: REPO.id, title: 'Gone' });
    mockApi({
      ...signedIn,
      'GET /v1/dash/notes': feed([theirs, gone]),
      [`GET /v1/dash/repositories/${REPO.id}/team/note?author=${BEN.id}&key=hop%3A1`]: full(theirs, { text: 'Words of Ben' }),
      [`GET /v1/dash/repositories/${REPO.id}/team/note?author=${BEN.id}&key=x`]: fail(404, 'not_found'),
    });
    renderAt('/notes');
    expect(await screen.findByText('Words of Ben')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Gone'));
    expect(await screen.findByRole('heading', { name: 'This note is not here any more' })).toBeInTheDocument();
  });
});

describe('Notes page on a phone', () => {
  it('shows the list or the note, and gives the focus back to the line', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/notes': feed([feedNote('a'), feedNote('b')]), ...own('b', feedNote('b')) });
    renderAt('/notes');
    await userEvent.click(await screen.findByText('Title b'));
    expect(await screen.findByRole('heading', { name: 'Title b' })).toHaveFocus();
    expect(window.location.search).toContain('note=');
    await userEvent.click(screen.getByRole('button', { name: 'All notes' }));
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(screen.getByText('Title b').closest('a')).toHaveFocus();
  });
});

describe('Notes of a repository', () => {
  it('has only its own notes and says who gets them', async () => {
    const at = `GET /v1/dash/notes?in=${PROJECT}`;
    mockApi({
      ...signedIn,
      'GET /v1/dash/repositories': repositoryList([{ ...REPO, team: 'joined' }]),
      [at]: feed([feedNote('one', { sharing: 'team' }), feedNote('two', { sharing: 'private' }), feedNote('three'), feedNote('four', { author: BEN, team: REPO.id })]),
    });
    renderAt(`/repositories/${PROJECT}`);
    await screen.findByText('Title one');
    expect(screen.queryByLabelText('Repository')).not.toBeInTheDocument();
    const of = (title: string) => screen.getByText(title).closest('li')!.textContent;
    expect(of('Title one')).toMatch(/You.*Shared$/);
    expect(of('Title two')).toMatch(/You.*Private$/);
    expect(of('Title three')).not.toMatch(/Shared|Private/);
    expect(of('Title four')).toMatch(/ben/);
  });

  it('shows an empty project, and a failed load with a retry', async () => {
    let up = false;
    mockApi({ ...signedIn, [`GET /v1/dash/notes?in=${PROJECT}`]: () => (up ? feed([]) : fail(500, 'internal')) });
    renderAt(`/repositories/${PROJECT}`);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    up = true;
    await userEvent.click(retry);
    expect(await screen.findByRole('heading', { name: 'No notes here yet' })).toBeInTheDocument();
  });

  it('says which team notes are missing, and why', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/notes': feed([feedNote('a')], { missing: [{ id: 'repo_x', name: 'acme/x', reason: 'sign_in_again' }] }) });
    renderAt('/notes');
    expect(await screen.findByText(/are not here now\. Your GitHub sign-in ended/)).toBeInTheDocument();
  });
});

describe('Home', () => {
  it('shows what the team works on, what is open and what happened, each with a way there', async () => {
    const place = HOME.repositories[0]!;
    const open = feedNote('q', { kind: 'attention', status: 'open', title: 'Who owns it?' });
    mockApi({
      ...signedIn,
      'GET /v1/dash/me': ok({ ...ME, notices: [] }),
      'GET /v1/dash/home': ok({
        ...HOME,
        open: { total: 7, notes: [open] },
        working: [{ person: BEN, repository: { id: place.id, name: place.name, avatar: null, icon: null, origin: null }, text: 'The refund handler', branch: 'refunds', via: 'cursor', at: NOW - 60_000 }],
      }),
    });
    renderAt('/');
    expect(await screen.findByText('1 new note in 1 repository in the last 7 days. 7 items are open.')).toBeInTheDocument();
    const block = (name: string) => within(screen.getByRole('region', { name }));
    expect(block('Your team works on').getByText('The refund handler')).toBeInTheDocument();
    expect(block('Your team works on').getByText('refunds')).toBeInTheDocument();
    expect(block('Needs an answer').getByRole('link', { name: 'See all 7' })).toHaveAttribute('href', '/notes?status=open');
    expect(block('Needs an answer').getByText('Who owns it?').closest('a')).toHaveAttribute('href', `/notes?note=${encodeURIComponent(`own:${PROJECT}:q`)}`);
    expect(block('What happened').getByText('Title a')).toBeInTheDocument();
    expect(within(block('Notes in the last 7 days').getByRole('list')).getAllByRole('listitem').at(-1)).toHaveTextContent('1Today');
    expect(block('Repositories').getByRole('link', { name: /mental/ })).toHaveAttribute('href', `/repositories/${PROJECT}`);
  });
});

describe('the time of a journal entry', () => {
  const entry = (title: string, written: number) => new Date(noteDay({ ...feedNote('j'), kind: 'hop', at: '2026-12-29', title, written_at: written }));

  it('is not later than its sync when the writer is in another time zone', () => {
    expect(entry('19:56 — Backfilled', new Date(2026, 11, 29, 15, 22).getTime())).toEqual(new Date(2026, 11, 29, 14, 56));
  });

  it('is the clock of the entry when it was synced after that, or when nobody knows the sync', () => {
    const clock = new Date(2026, 11, 29, 19, 56);
    expect(entry('19:56 — Shipped', clock.getTime() + 40_000)).toEqual(clock);
    expect(entry('19:56 — Shipped', Date.UTC(2026, 11, 29, 19, 56))).toEqual(clock);
  });
});

describe('the last 7 days', () => {
  it('end today, and count nothing older', () => {
    const week = lastWeek({ '2026-03-10': 2, '2026-03-04': 1, '2026-03-03': 9 }, Date.UTC(2026, 2, 10, 23, 59));
    expect(week.map((d) => d.count)).toEqual([1, 0, 0, 0, 0, 0, 2]);
  });
});

describe('where the code is', () => {
  it.each([
    ['github.com/acme/app', 'GitHub', 'https://github.com/acme/app'],
    ['gitlab.com/acme/tools/deploy', 'GitLab', 'https://gitlab.com/acme/tools/deploy'],
    ['gitlab.acme.example/ops/x', 'GitLab', 'https://gitlab.acme.example/ops/x'],
    ['bitbucket.org/acme/app', 'Bitbucket', 'https://bitbucket.org/acme/app'],
    // Not a known service: Mental does not guess the address of its web page.
    ['git.acme.example/ops/x', 'git.acme.example', null],
    ['notgithub.com/a/b', 'notgithub.com', null],
  ])('%s is %s', (origin, name, url) => {
    expect(hostOf(origin)).toMatchObject({ name, url });
  });

  it('is nowhere for a folder without a remote', () => expect(hostOf(null)).toBeNull());
});

describe('the picture of a repository', () => {
  it('is its icon, else the picture of its owner, else a letter', () => {
    const { container } = render(<RepoPicture repository={{ name: 'acme/shop', icon: '/icon', avatar: '/owner', origin: 'gitlab.com/acme/shop' }} named />);
    const src = () => container.querySelector('img')?.getAttribute('src');
    expect(src()).toBe('/icon');
    expect(container).toHaveTextContent('GitLab');
    fireEvent.error(container.querySelector('img')!);
    expect(src()).toBe('/owner');
    fireEvent.error(container.querySelector('img')!);
    expect(src()).toBeUndefined();
    expect(container).toHaveTextContent(/^S/);
  });
});
