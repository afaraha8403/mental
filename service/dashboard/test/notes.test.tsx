import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { hostOf } from '../src/icons';
import { noteDay } from '../src/notes';
import { RepoPicture } from '../src/people';
import { lastDays } from '../src/activity';
import { refreshed } from '../src/feed';
import { forAgent } from '../src/pages/Reader';
import { fail, feed, feedNote, HOME, ME, mockApi, NOW, ok, PROJECTS, renderAt, REPOSITORIES, repositoryList, signedIn, stubClipboard, stubMedia } from './helpers';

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
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    await userEvent.click(screen.getByRole('button', { name: /^ben/ }));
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

  it('steps through the notes with j and k, but not while the person types', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/notes': feed([feedNote('a'), feedNote('b')]), ...own('a', feedNote('a')), ...own('b', feedNote('b')) });
    renderAt('/notes');
    const title = (name: string) => screen.findByRole('heading', { level: 2, name });
    await title('Title a');
    await userEvent.keyboard('j');
    await title('Title b');
    await userEvent.keyboard('k');
    await title('Title a');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search notes' }), 'j{Backspace}');
    await title('Title a');
  });

  it('steps from the last loaded note into the next page', async () => {
    mockApi({
      ...signedIn,
      'GET /v1/dash/notes': feed([feedNote('a')], { next: '7', summary: { total: 2 } }),
      'GET /v1/dash/notes?before=7': feed([feedNote('b')], { summary: { total: 2 } }),
      ...own('a', feedNote('a')),
      ...own('b', feedNote('b')),
    });
    renderAt('/notes');
    await screen.findByRole('heading', { level: 2, name: 'Title a' });
    await userEvent.click(screen.getByRole('button', { name: 'Next note' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Title b' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next note' })).toBeDisabled();
  });

  it('clears every filter at once', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/notes': feed([feedNote('a')]), 'GET /v1/dash/notes?q=x&kind=hop': feed([]), ...own('a', feedNote('a')) });
    renderAt('/notes?q=x&kind=hop');
    await userEvent.click(await screen.findByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Title a' })).toBeInTheDocument();
    expect(window.location.search).toBe('');
    expect(screen.getByRole('searchbox', { name: 'Search notes' })).toHaveValue('');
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
    expect(await screen.findByRole('heading', { name: 'You cannot open this note' })).toBeInTheDocument();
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
    renderAt(`/repositories/${PROJECT}/notes`);
    await screen.findByText('Title one');
    expect(screen.queryByLabelText('Repository')).not.toBeInTheDocument();
    const of = (title: string) => screen.getByText(title).closest('li')!.textContent;
    expect(of('Title one')).toMatch(/You.*Shared/);
    expect(of('Title two')).toMatch(/You.*Private/);
    expect(of('Title three')).not.toMatch(/Shared|Private/);
    expect(of('Title four')).toMatch(/ben/);
  });

  it('shows an empty project, and a failed load with a retry', async () => {
    let up = false;
    mockApi({ ...signedIn, [`GET /v1/dash/notes?in=${PROJECT}`]: () => (up ? feed([]) : fail(500, 'internal')) });
    renderAt(`/repositories/${PROJECT}/notes`);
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
        recent: [open, ...HOME.recent],
        working: [{ person: BEN, repository: { id: place.id, name: place.name, avatar: null, icon: null, origin: null }, text: 'The refund handler', branch: 'refunds', via: 'cursor', at: NOW - 60_000 }],
      }),
    });
    renderAt('/');
    expect(await screen.findByRole('link', { name: '7 items need' })).toHaveAttribute('href', '/notes?status=open');
    expect(screen.getByRole('link', { name: '1 new note' }).closest('p')).toHaveTextContent('7 items need an answer. 1 teammate is at work. 1 new note this week in 1 repository.');
    const block = (name: string) => within(screen.getByRole('region', { name }));
    expect(block('At work now').getByText('The refund handler')).toBeInTheDocument();
    expect(block('At work now').getByText('refunds')).toBeInTheDocument();
    expect(block('Needs an answer').getByRole('link', { name: 'See all 7' })).toHaveAttribute('href', '/notes?status=open');
    expect(block('Needs an answer').getByText('Who owns it?').closest('a')).toHaveAttribute('href', `/notes?note=${encodeURIComponent(`own:${PROJECT}:q`)}`);
    expect(block('What happened').getByText('Title a')).toBeInTheDocument();
    expect(screen.getAllByText('Who owns it?')).toHaveLength(1);
    expect(block('Repositories').getByRole('link', { name: /mental/ })).toHaveAttribute('href', `/repositories/${PROJECT}`);
  });
});

describe('what is new since the last visit', () => {
  beforeEach(() => localStorage.clear());
  const recent = [feedNote('new', { author: BEN, at: new Date(NOW - 3_600_000).toISOString(), written_at: NOW - 3_600_000 }), feedNote('old', { author: BEN })];
  const visit = (before: number | null, seen: number) => localStorage.setItem('mental-last-visit', JSON.stringify({ before, seen }));

  it('counts what teammates wrote after it, and says nothing on the first visit', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/home': ok({ ...HOME, recent }) });
    const { unmount } = renderAt('/');
    await screen.findByText('Title new');
    expect(screen.queryByText(/since your last visit/)).not.toBeInTheDocument();
    unmount();
    visit(null, NOW - 86_400_000);
    renderAt('/');
    expect((await screen.findByRole('link', { name: '1 new note' })).closest('p')).toHaveTextContent('1 new note from your team since your last visit.');
  });
});

describe('the overview of a repository', () => {
  const hop = feedNote('h', { kind: 'hop', title: 'Moved the handler' });
  const at = `GET /v1/dash/notes?in=${PROJECT}`;

  it('starts with the next step of the newest journal entry, and copies it for an agent', async () => {
    const writeText = stubClipboard();
    mockApi({ ...signedIn, [at]: feed([feedNote('a'), hop], { summary: { total: 2, kinds: { hop: 1, note: 1 } } }), ...own('h', hop, { resume: 'Delete the old one' }) });
    renderAt(`/repositories/${PROJECT}`);
    const pick = within(await screen.findByRole('region', { name: 'Pick up here' }));
    expect(pick.getByText('Delete the old one')).toBeInTheDocument();
    await userEvent.click(pick.getByRole('button', { name: 'Copy for agent' }));
    expect(writeText.mock.calls[0]![0]).toMatch(/^From my Mental notes\. Journal in balacode\/mental.*# Moved the handler.*Next step: Delete the old one$/s);
  });

  it('finds the last entry and what is open when they are older than the first page', async () => {
    const open = feedNote('q', { kind: 'attention', status: 'open', title: 'Who owns it?' });
    mockApi({
      ...signedIn,
      'GET /v1/dash/home': ok({ ...HOME, open: { total: 1, notes: [open] } }),
      [at]: feed([feedNote('a')], { summary: { total: 60, kinds: { hop: 1 }, statuses: { open: 1 } } }),
      [`${at}&kind=hop`]: feed([hop]),
      ...own('h', hop, { resume: 'Delete the old one' }),
    });
    renderAt(`/repositories/${PROJECT}`);
    expect(await screen.findByText('Delete the old one')).toBeInTheDocument();
    expect(await screen.findByText('Who owns it?')).toBeInTheDocument();
  });

  it('sends an old link to a filtered list or a note on to the Notes tab', async () => {
    mockApi({ ...signedIn, [`GET /v1/dash/notes?kind=hop&in=${PROJECT}`]: feed([hop]) });
    renderAt(`/repositories/${PROJECT}?kind=hop`);
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe(`/repositories/${REPO.id}/notes?kind=hop`));
    expect(await screen.findByText('Moved the handler')).toBeInTheDocument();
  });
});

describe('the board', () => {
  it('has a column for each status, and opens a note over it', async () => {
    const note = (key: string, status: string) => feedNote(key, { kind: 'decision', status, title: `Is ${key}` });
    const open = note('a', 'open');
    const done = note('b', 'decided');
    mockApi({
      ...signedIn,
      'GET /v1/dash/notes': feed([open, done], { summary: { total: 2, statuses: { open: 1, decided: 1 } } }),
      'GET /v1/dash/notes?kind=decision%2Cattention&status=open': feed([open]),
      'GET /v1/dash/notes?kind=decision%2Cattention&status=decided': feed([done]),
      ...own('b', done),
    });
    renderAt('/notes');
    await userEvent.click(await screen.findByRole('button', { name: 'Board' }));
    expect(await within(await screen.findByRole('region', { name: /^Open/ })).findByText('Is a')).toBeInTheDocument();
    await userEvent.click(await within(screen.getByRole('region', { name: /^Decided/ })).findByText('Is b'));
    expect(await screen.findByRole('article', { name: 'Note' })).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get('view')).toBe('board');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(screen.getByText('Is b').closest('a')).toHaveFocus();
  });
});

describe('a note for an agent', () => {
  it('says who wrote it, where, and what comes next', () => {
    const line = feedNote('a', { author: BEN, kind: 'decision', status: 'decided' });
    const text = forAgent({ note: line, text: 'We use cents.\n', via: null, paths: ['src/a.ts'], resume: 'Migrate' } as never, line);
    expect(text).toMatch(/^From my Mental notes\. Decision in balacode\/mental, by ben, .*status: decided\.\n\n# Title a\n\nWe use cents\.\n\nNext step: Migrate\n\nFiles: src\/a\.ts$/);
  });
});

describe('an open note', () => {
  const ask = feedNote('q', { kind: 'attention', status: 'open', title: "Who's `$(whoami)`?" });

  it('says how to answer it, and copies the command that closes it for an agent', async () => {
    stubMedia(true);
    const writeText = stubClipboard();
    mockApi({ ...signedIn, 'GET /v1/dash/notes': feed([ask]), ...own('q', ask) });
    renderAt('/notes');
    await userEvent.click(within(await screen.findByRole('region', { name: 'Needs an answer' })).getByRole('button'));
    expect(writeText.mock.calls[0]![0]).toContain(`mental attention --title 'Who'\\''s \`$(whoami)\`?' --status resolved`);
  });

  it('of a teammate asks for an own decision, because only its author can close it', () => {
    const text = forAgent({ note: ask, text: 'x', via: null, paths: [], resume: null } as never, { author: BEN });
    expect(text).toMatch(/ben wrote it.*mental decide/s);
    expect(text).not.toContain('--status');
  });

  it('that a link opens says where it is from, also when the list does not have it', async () => {
    stubMedia(true);
    mockApi({ ...signedIn, 'GET /v1/dash/notes': feed([feedNote('a')]), ...own('q', ask) });
    renderAt(`/notes?note=${encodeURIComponent(`own:${PROJECT}:q`)}`);
    const reader = within(await screen.findByRole('article', { name: 'Note' }));
    expect(await reader.findByRole('link', { name: /mental/ })).toHaveAttribute('href', `/repositories/${PROJECT}`);
    expect(reader.getByText('You')).toBeInTheDocument();
  });
});

describe('a link to a note of a teammate', () => {
  beforeEach(() => stubMedia(true));
  const theirs = 'prj_cccccccccccccccccccc';
  const at = `/notes?note=${encodeURIComponent(`own:${theirs}:q`)}`;
  const link = (shared: { status: number; body: object }) => ({
    ...signedIn,
    'GET /v1/dash/notes': feed([feedNote('a')]),
    [`GET /v1/dash/projects/${theirs}/note?key=q`]: fail(403, 'forbidden'),
    [`GET /v1/dash/projects/${theirs}/note/team?key=q`]: shared,
  });
  const reader = async () => within(await screen.findByRole('article', { name: 'Note' }));

  it('opens the copy that the team has', async () => {
    mockApi({
      ...link(ok({ repository: REPO.id, author: BEN.id, key: 'q' })),
      [`GET /v1/dash/repositories/${REPO.id}/team/note?author=${BEN.id}&key=q`]: full(feedNote('q', { author: BEN })),
    });
    renderAt(at);
    expect(await screen.findByText('text')).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get('note')).toBe(`team:${REPO.id}:${BEN.id}:q`);
    expect((await reader()).getByText('ben')).toBeInTheDocument();
  });

  it('asks to join the team sync first', async () => {
    mockApi(link({ status: 403, body: { ok: false, error: { code: 'team_not_joined', message: 'join', repository: REPO.id } } }));
    renderAt(at);
    expect(await (await reader()).findByRole('link', { name: 'Join on the Team tab' })).toHaveAttribute('href', `/repositories/${REPO.id}/team`);
  });

  it('says that a note which was not shared is private or gone', async () => {
    mockApi(link(fail(404, 'not_found')));
    renderAt(at);
    expect(await (await reader()).findByRole('heading', { name: 'You cannot open this note' })).toBeInTheDocument();
  });

  it('is copied with the note and its repository, also when the address does not name them', async () => {
    const written = stubClipboard();
    mockApi({ ...signedIn, 'GET /v1/dash/notes': feed([feedNote('a')]), ...own('a', feedNote('a')) });
    renderAt('/notes');
    await userEvent.click(await (await reader()).findByRole('button', { name: 'Copy link' }));
    expect(written).toHaveBeenCalledWith(`${window.location.origin}/repositories/${REPO.id}/notes?note=${encodeURIComponent(`own:${PROJECT}:a`)}`);
  });
});

describe('a list that is read again', () => {
  const page = (keys: string[], next: string | null) => ({ notes: keys.map((k) => feedNote(k)), next, summary: {}, missing: [] }) as never;
  const keys = (p: ReturnType<typeof refreshed>) => p.notes.map((n) => n.key).join('');

  it('gets the new notes on top and keeps the pages that are open', () => {
    const now = refreshed(page(['b', 'c', 'd', 'e'], '9'), page(['a', 'b'], '1'));
    expect(keys(now)).toBe('abcde');
    expect(now.next).toBe('9');
  });

  it('loses a note that is gone', () => {
    expect(keys(refreshed(page(['a', 'b', 'c', 'd'], '9'), page(['a', 'c'], '1')))).toBe('acd');
    expect(keys(refreshed(page(['a', 'b'], null), page(['b'], null)))).toBe('b');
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
    const week = lastDays({ '2026-03-10': 2, '2026-03-04': 1, '2026-03-03': 9 }, 7, Date.UTC(2026, 2, 10, 23, 59));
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
