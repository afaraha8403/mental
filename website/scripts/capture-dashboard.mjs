#!/usr/bin/env node
/**
 * Takes the pictures of the local dashboard for the docs, in light and dark: `node scripts/capture-dashboard.mjs`.
 * Tells the sample story of the docs in a throwaway home: Ada works on `acme/shop`.
 * Writes `public/docs/dashboard-<view>-<light|dark>.webp`.
 */
import {execFileSync, spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import sharp from 'sharp';

const OUT = fileURLToPath(new URL('../public/docs/', import.meta.url));
const CLI = fileURLToPath(new URL('../../bin/cli.mjs', import.meta.url));
const VIEWS = ['today', 'attention', 'decisions', 'library', 'map'];
const SIZE = {width: 1280, height: 800};

const home = mkdtempSync(join(tmpdir(), 'mental-docs-'));
const shop = join(home, 'shop');
const env = {
  PATH: process.env.PATH,
  HOME: home,
  USERPROFILE: home,
  MENTAL_SKIP_UPDATE_CHECK: '1',
  MENTAL_SKIP_HOST_PLUGIN_CHECK: '1',
  MENTAL_NO_HINTS: '1',
};
const run = (command, args) => execFileSync(command, args, {cwd: shop, env, encoding: 'utf8'});
const git = (...args) => run('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args]);
const mental = (name, ...args) => run(process.execPath, [CLI, name, ...args, ...(name === 'note' ? [] : ['--via', 'claude-code'])]);

function commit(file, text, message) {
  writeFileSync(join(shop, file), text);
  git('add', file);
  git('commit', '-qm', message);
}

mkdirSync(shop);
mkdirSync(OUT, {recursive: true});
git('init', '-qb', 'main');
git('remote', 'add', 'origin', 'git@github.com:acme/shop.git');
commit('README.md', '# Shop\n', 'First commit');

mental('decide', '--status', 'decided', '--title', 'Use Postgres for orders', '--tag', 'database', '--body', 'Orders need transactions. The team already runs Postgres for accounts.');
mental('note', '--title', 'The payment sandbox needs TLS 1.2', '--tag', 'payments', '--body', 'Older clients get a connection reset without a message. Set the minimum version in the HTTP agent.');
mental('attention', '--title', 'Ask Ben who owns the refund webhook', '--kind', 'thread', '--tag', 'payments', '--body', 'Refunds arrive twice in the log. Nobody on the shop side has the webhook in their list.');
mental('attention', '--title', 'Refund totals not checked by a person', '--kind', 'verify', '--tag', 'payments');
mental('attention', '--title', 'Try the new address form', '--kind', 'thread', '--status', 'later', '--tag', 'checkout');
commit('retry.js', 'export const retries = 1;\n', 'Log every payment attempt');
mental('journal', '--title', 'Found the double charge in checkout', '--body', 'A slow answer from the payment service makes the browser send the form again. Both requests reach POST /charges.', '--resume', 'Decide how to make a second request harmless');
mental('decide', '--status', 'decided', '--title', 'Use idempotency keys for payments', '--tag', 'payments', '--body', 'A retry with the same key must return the first charge. A lock in the database would also stop two real orders of one customer. See [the sandbox note](../notes/the-payment-sandbox-needs-tls-1-2.md).');
commit('charges.js', 'export const key = (cart) => `cart-${cart.id}`;\n', 'Build the idempotency key from the cart');
mental('journal', '--title', 'Built the idempotency key', '--body', 'The key comes from the cart, so two tabs share it. POST /charges does not read it yet.', '--resume', 'Add the idempotency key to POST /charges, then run the checkout tests');

const server = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '--port', '0', '--json'], {cwd: shop, env});
const browser = await chromium.launch();
try {
  const url = await new Promise((resolve, reject) => {
    let text = '';
    server.stdout.on('data', (chunk) => {
      text += chunk;
      const found = /http:\/\/127\.0\.0\.1:\d+/.exec(text);
      if (found) resolve(found[0]);
    });
    server.on('exit', () => reject(new Error(`the dashboard ended: ${text}`)));
  });
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({viewport: SIZE, deviceScaleFactor: 2, colorScheme: theme, reducedMotion: 'reduce'});
    await page.addInitScript((value) => localStorage.setItem('mental-dashboard-theme', value), theme);
    for (const view of VIEWS) {
      await page.goto(`${url}/#/${view}`, {waitUntil: 'networkidle'});
      await page.reload({waitUntil: 'networkidle'});
      await page.waitForTimeout(view === 'map' ? 2500 : 600);
      await sharp(await page.screenshot()).resize({width: SIZE.width * 1.5}).webp({quality: 88}).toFile(join(OUT, `dashboard-${view}-${theme}.webp`));
    }
    await page.close();
  }
} finally {
  await browser.close();
  server.kill('SIGINT');
  rmSync(home, {recursive: true, force: true});
}
