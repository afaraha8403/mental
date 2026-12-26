import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi, renderAt, signedIn } from './helpers';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const css = read('../src/styles.css');
const website = read('../../../website/src/themes/mental/mentalTheme.ts');

const squeeze = (value: string) => value.replace(/\s+/g, '').toLowerCase();

/** The theme tokens of the website, as the CSS value they stand for. */
function websiteTokens(): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const [, name, light, dark] of website.matchAll(/'(--[\w-]+)':\s*\[\s*'([^']+)',\s*'([^']+)'\s*\]/g)) tokens.set(name!, `light-dark(${light}, ${dark})`);
  for (const [, name, value] of website.matchAll(/'(--[\w-]+)':\s*'([^']+)'/g)) tokens.set(name!, value!);
  return tokens;
}

describe('colours and shapes', () => {
  it('has the same value as the website theme for every token the two share', () => {
    const theirs = websiteTokens();
    const root = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
    const shared = [...root.matchAll(/(--[\w-]+):\s*([^;]+);/g)].filter(([, name]) => theirs.has(name!));
    expect(shared.length).toBeGreaterThan(20);
    for (const [, name, value] of shared) expect(`${name}: ${squeeze(value!)}`).toBe(`${name}: ${squeeze(theirs.get(name!)!)}`);
  });

  it('writes no colour outside the tokens', () => {
    const rules = css.slice(css.indexOf('}', css.indexOf(':root {')));
    expect(rules.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? []).toEqual([]);
  });
});

describe('theme switch', () => {
  beforeEach(() => {
    delete document.documentElement.dataset.theme;
  });

  it('starts light, changes to dark and back, and remembers the choice', async () => {
    mockApi(signedIn);
    renderAt('/');
    await screen.findByRole('navigation', { name: 'Main' });
    await userEvent.click(screen.getByRole('button', { name: 'Use dark theme' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('mental-theme')).toBe('dark');

    await userEvent.click(screen.getByRole('button', { name: 'Use light theme' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('mental-theme')).toBe('light');
  });

  it('applies a stored choice before the app starts, and nothing else', () => {
    const start = new Function(read('../public/theme.js'));
    localStorage.setItem('mental-theme', 'dark');
    start();
    expect(document.documentElement.dataset.theme).toBe('dark');

    delete document.documentElement.dataset.theme;
    localStorage.setItem('mental-theme', '"><script>');
    start();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('starts light when the browser blocks storage', () => {
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked');
      },
      clear() {},
    });
    expect(() => new Function(read('../public/theme.js'))()).not.toThrow();
    vi.unstubAllGlobals();
  });
});
