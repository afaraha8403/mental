import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { feed, feedNote, ME, NOW, mockApi, ok, PROJECTS, renderAt, REPOSITORIES, signedIn } from './helpers';

const proNone = { active: false, source: null, ends_at: null, grace_until: null };
const meWith = (extra: object = {}) => ok({ ...ME, pro: { active: true, source: 'account', ends_at: null, grace_until: null }, notices: [], ...extra });

describe('account menu', () => {
  it('opens and closes with aria-expanded, closes on Escape with focus back on the button, outside and on navigation', async () => {
    mockApi(signedIn);
    renderAt('/devices');
    const button = await screen.findByRole('button', { name: 'Account: ada@example.com' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();

    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();

    await userEvent.click(button);
    await userEvent.click(screen.getByRole('main'));
    expect(button).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(button);
    await userEvent.click(screen.getByRole('link', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('navigation', () => {
  it('marks where the person is in both rows, and keeps the skip link and main landmark', async () => {
    mockApi(signedIn);
    renderAt(`/repositories/${PROJECTS[0]!.id}/settings`);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Repositories' })).toHaveAttribute('aria-current', 'true');
    expect(within(nav).getByRole('link', { name: 'Devices' })).not.toHaveAttribute('aria-current');
    const places = await screen.findByRole('navigation', { name: 'Your repositories' });
    // acme/app has no notes, so it is only on the Repositories page.
    expect(within(places).getAllByRole('link').map((l) => l.textContent)).toEqual([expect.stringContaining('mental')]);
    expect(within(places).getByRole('link')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });

  it('searches every note from a page without a list, also with the / key', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/notes?q=card+limit': feed([feedNote('b')]) });
    renderAt('/devices');
    const box = await screen.findByRole('searchbox', { name: 'Search all notes' });
    await userEvent.keyboard('/');
    expect(box).toHaveFocus();
    await userEvent.keyboard('card limit{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Notes' })).toBeInTheDocument();
    expect(await screen.findByRole('searchbox', { name: 'Search notes' })).toHaveValue('card limit');
    expect(screen.queryByRole('searchbox', { name: 'Search all notes' })).not.toBeInTheDocument();
  });
});

describe('a dialog', () => {
  it('closes on Escape and on its cancel button without calling the server, and gives the focus back', async () => {
    const api = mockApi(signedIn);
    renderAt(`/repositories/${REPOSITORIES[0]!.id}/settings`);
    const open = await screen.findByRole('button', { name: 'Delete synced notes' });
    await userEvent.click(open);
    expect(screen.getByRole('dialog', { name: 'Delete synced notes' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(open).toHaveFocus();

    await userEvent.click(open);
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(open).toHaveFocus();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('status area', () => {
  it('renders one status area holding both the Pro line and the security notice', async () => {
    const notices = [{ id: 'n1', kind: 'device.cloned', at: NOW - 60_000, detail: {} }];
    mockApi({ ...signedIn, 'GET /v1/dash/me': meWith({ pro: proNone, notices }) });
    renderAt('/devices');
    const area = await screen.findByRole('group', { name: 'Account status' });
    expect(screen.getAllByRole('group', { name: 'Account status' })).toHaveLength(1);
    expect(within(area).getByRole('complementary', { name: 'Pro status' })).toHaveAttribute('data-pro', 'none');
    expect(within(area).getByRole('region', { name: 'Security notices' })).toHaveTextContent('A security notice needs your attention.');
    expect(screen.getAllByRole('complementary')).toHaveLength(1);
    expect(screen.getAllByRole('region', { name: 'Security notices' })).toHaveLength(1);
  });
});
