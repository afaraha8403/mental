// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dashboard = fileURLToPath(new URL('..', import.meta.url));
const publicDir = join(dashboard, '..', 'public');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('production build', () => {
  it('writes index.html and hashed assets to ../public, with no local URLs', () => {
    execFileSync('npm', ['run', 'build'], { cwd: dashboard, stdio: 'pipe', env: { ...process.env, NODE_ENV: 'production' }, shell: process.platform === 'win32' });

    expect(existsSync(join(publicDir, 'index.html'))).toBe(true);
    const html = readFileSync(join(publicDir, 'index.html'), 'utf8');
    expect(html).toContain('<div id="root">');
    expect(html).not.toContain('/src/main.tsx');

    const assets = readdirSync(join(publicDir, 'assets'));
    expect(assets.some((f) => /^index-[\w-]{6,}\.js$/.test(f))).toBe(true);
    expect(assets.some((f) => /^index-[\w-]{6,}\.css$/.test(f))).toBe(true);
    expect(assets.some((f) => f.endsWith('.woff2'))).toBe(true);
    for (const ref of html.match(/\/assets\/[^"]+/g) ?? []) expect(existsSync(join(publicDir, ref))).toBe(true);

    for (const file of walk(publicDir).filter((f) => /\.(html|js|css)$/.test(f))) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/https?:\/\/(127\.0\.0\.1|localhost)/);
      expect(text, file).not.toContain('127.0.0.1');
    }
  }, 120_000);
});
