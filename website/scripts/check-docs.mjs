#!/usr/bin/env node
/**
 * Proves the docs in a browser against a running build: every page opens without an error and fits a phone, and
 * search, the sidebar, tabs, copy buttons and the old addresses work.
 */
import {chromium} from 'playwright';

const origin = process.env.SITE_ORIGIN || 'http://127.0.0.1:4321';
const failures = [];
const fail = (message) => failures.push(message);
/** The sections of each page, and each link to a section, to compare when all pages were open. */
const sections = new Map();
const sectionLinks = [];

const browser = await chromium.launch();

async function open(viewport) {
  const context = await browser.newContext({viewport, permissions: ['clipboard-read', 'clipboard-write']});
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => fail(`${page.url()}: ${error.message}`));
  return page;
}

async function phone(addresses) {
  const page = await open({width: 390, height: 844});
  for (const address of addresses) {
    const answer = await page.goto(origin + address, {waitUntil: 'load'});
    if (answer?.status() !== 200) fail(`${address} answered ${answer?.status()}`);
    if ((await page.locator('article h1').count()) !== 1) fail(`${address} needs one h1`);
    const {overflow, broken, ids, links} = await page.evaluate(async () => {
      const images = [...document.querySelectorAll('article img')];
      images.forEach((image) => (image.loading = 'eager'));
      await Promise.all(images.filter((image) => image.offsetParent).map((image) => image.decode().catch(() => {})));
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        broken: images.filter((image) => image.offsetParent && !image.naturalWidth).map((image) => image.src),
        ids: [...document.querySelectorAll('[id]')].map((node) => node.id),
        links: [...document.querySelectorAll('article a[href*="#"]')].filter((link) => link.origin === location.origin).map((link) => link.pathname + link.hash),
      };
    });
    if (overflow > 1) fail(`${address} is ${overflow}px too wide on a phone`);
    sections.set(address, new Set(ids));
    sectionLinks.push(...links.map((link) => ({address, link})));
    for (const src of broken) fail(`${address}: picture ${src} does not load`);
  }
  await page.close();
}

async function desktop() {
  const page = await open({width: 1440, height: 900});
  await page.goto(`${origin}/docs`, {waitUntil: 'networkidle'});

  await page.keyboard.press('Control+k');
  await page.keyboard.type('new computer');
  const hits = page.getByRole('dialog').getByRole('option');
  await hits.filter({hasText: /new computer/i}).first().waitFor();
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/docs\/./);

  // Pictures above the section must not push it away.
  await page.goto(`${origin}/docs/pro/team#take-a-note-back-or-leave-team-sync`, {waitUntil: 'networkidle'});
  const top = await page.locator('#take-a-note-back-or-leave-team-sync').evaluate((node) => node.getBoundingClientRect().top);
  if (top < 70 || top > 130) fail(`a link to a section stops at ${Math.round(top)}px, not below the top bar`);
  if ((await page.locator('.docs-toc-active').innerText()) !== 'Take a note back or leave team sync') fail('the page outline does not mark the section');

  await page.goto(`${origin}/docs/install`, {waitUntil: 'networkidle'});
  if ((await page.locator('.docs-nav-current:visible').innerText()) !== 'Install and upgrade') fail('the sidebar does not mark Install');
  const tabs = page.locator('article [role="tab"]');
  await tabs.nth(1).click();
  if ((await tabs.nth(1).getAttribute('aria-selected')) !== 'true') fail('a tab does not open');
  await page.locator('article pre:visible').first().hover();
  await page.locator('article .code-copy:visible').first().click();
  if (!(await page.evaluate(() => navigator.clipboard.readText()))) fail('Copy leaves the clipboard empty');

  const moved = await page.request.get(`${origin}/docs/hosts`, {maxRedirects: 0});
  if (moved.status() === 301 && new URL(moved.headers().location, origin).pathname !== '/docs/agents') fail(`/docs/hosts goes to ${moved.headers().location}`);
  await page.close();
}

try {
  const index = await (await fetch(`${origin}/llms.txt`)).text();
  const addresses = [...index.matchAll(/getmental\.dev(\/docs[\w/-]*)\.md/g)].map(([, address]) => address.replace(/\/index$/, ''));
  if (addresses.length < 40) fail(`llms.txt lists ${addresses.length} pages`);
  const part = Math.ceil(addresses.length / 4);
  await Promise.all([desktop(), ...[0, 1, 2, 3].map((i) => phone(addresses.slice(i * part, (i + 1) * part)))]);
  for (const {address, link} of sectionLinks) {
    const [page, id] = link.split('#');
    if (sections.has(page) && !sections.get(page).has(decodeURIComponent(id))) fail(`${address} links to ${link}, and that section does not exist`);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('Docs check passed');
