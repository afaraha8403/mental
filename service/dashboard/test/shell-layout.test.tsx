import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ME, NOW, mockApi, ok, renderAt, REPOSITORIES, signedIn } from './helpers';

const proNone = { active: false, source: null, ends_at: null, grace_until: null };
const meWith = (extra: object = {}) => ok({ ...ME, pro: { active: true, source: 'account', ends_at: null, grace_until: null }, notices: [], ...extra });

describe('mobile menu', () => {
  it('opens and closes with aria-expanded, closes on Escape with focus back on the button, and closes on navigation', async () => {
    mockApi(signedIn);
    renderAt('/');
    const button = await screen.findByRole('button', { name: 'Menu' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveAttribute('aria-controls');

    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Repositories' })).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();

    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(within(nav).getByRole('link', { name: 'Devices' }));
    expect(await screen.findByRole('heading', { name: 'Devices' })).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('marks the current page and keeps the skip link and main landmark', async () => {
    mockApi(signedIn);
    renderAt('/repositories/repo_bbbbbbbbbbbbbbbbbbbb/settings');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Repositories' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Devices' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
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
