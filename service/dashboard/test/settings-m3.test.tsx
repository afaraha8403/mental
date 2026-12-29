import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { validateDisplayName } from '../src/pages/Settings';
import { ME, fail, mockApi, ok, renderAt, signedIn } from './helpers';

describe('validateDisplayName', () => {
  it('accepts 1 to 40 characters of letters, digits, space, dot, underscore, hyphen', () => {
    for (const n of ['a', 'Ada Lovelace', 'ada_l-1.0', 'x'.repeat(40)]) expect(validateDisplayName(n)).toBeNull();
  });
  it('rejects empty, too long and other characters', () => {
    expect(validateDisplayName('   ')).toBe('Enter a name.');
    expect(validateDisplayName('x'.repeat(41))).toBe('Use 40 characters or fewer.');
    for (const n of ['ada@home', 'ada<b>', 'añ', 'a/b']) expect(validateDisplayName(n)).toMatch(/Use only letters/);
  });
});

describe('account: display name', () => {
  it('posts the trimmed name, reloads the account and announces it', async () => {
    let name: string | null = null;
    const api = mockApi({
      ...signedIn,
      'GET /v1/dash/me': () => ok({ ...ME, account: { ...ME.account, display_name: name } }),
      'POST /v1/dash/account/name': (c) => {
        name = (c.body as { display_name: string }).display_name;
        return ok();
      },
    });
    renderAt('/settings');
    const input = await screen.findByLabelText(/^Display name/);
    expect(input).toHaveValue('');
    await userEvent.type(input, '  Ada L  ');
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Name saved.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/v1/dash/account/name')!.body).toEqual({ display_name: 'Ada L' });
    expect(api.count('GET', '/v1/dash/me')).toBe(2);
    expect(screen.getByLabelText(/^Display name/)).toHaveValue('Ada L');
  });

  it('prefills the current name', async () => {
    mockApi({ ...signedIn, 'GET /v1/dash/me': ok({ ...ME, account: { ...ME.account, display_name: 'ada' } }) });
    renderAt('/settings');
    expect(await screen.findByLabelText(/^Display name/)).toHaveValue('ada');
  });

  it('refuses an invalid name without calling the server and ties the error to the field', async () => {
    const api = mockApi(signedIn);
    renderAt('/settings');
    const input = await screen.findByLabelText(/^Display name/);
    await userEvent.type(input, 'ada@home');
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Use only letters');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/Use only letters/);
    expect(api.count('POST', '/v1/dash/account/name')).toBe(0);
  });

  it('shows a server refusal', async () => {
    mockApi({ ...signedIn, 'POST /v1/dash/account/name': fail(400, 'bad_request') });
    renderAt('/settings');
    await userEvent.type(await screen.findByLabelText(/^Display name/), 'ada');
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not save your name');
  });
});
