#!/usr/bin/env node
/**
 * Prove the homepage order and the sample dashboard against a running preview.
 */
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const origin = process.env.SITE_ORIGIN || 'http://127.0.0.1:4321';
const {version} = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
);
const RESUME = 'Ship the pointer, not the dump';

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: {width: 1440, height: 900},
  permissions: ['clipboard-read', 'clipboard-write'],
});
const page = await context.newPage();
const failures = [];

function fail(message) {
  failures.push(message);
}

try {
  await page.goto(origin, {waitUntil: 'networkidle'});
  const order = await page.evaluate(() => {
    const y = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      return el.getBoundingClientRect().top + window.scrollY;
    };
    return {
      h1: document.querySelector('#top h1')?.textContent?.trim() ?? '',
      lead: document.querySelector('.hero-lead')?.textContent?.trim() ?? '',
      leadCount: document.querySelectorAll('.hero-lead').length,
      heroGap: getComputedStyle(document.querySelector('.hero-copy')).rowGap,
      installCount: document.querySelectorAll('#install').length,
      install: y('#install'),
      iframe: y('#top iframe'),
      pulse: y('#pulse'),
      installText: document.querySelector('#install')?.textContent ?? '',
      body: document.body.innerText,
      sessionFrames: [...document.querySelectorAll('#session iframe')].map(
        (node) => node.getAttribute('src') ?? '',
      ),
    };
  });

  if (order.h1 !== 'Never reconstruct where you left off') {
    fail(`h1 was ${JSON.stringify(order.h1)}`);
  }
  if (order.leadCount !== 1 || order.lead !== 'Git records what changed. Mental records the resume.') {
    fail(`hero lead was ${JSON.stringify(order.lead)} (count ${order.leadCount})`);
  }
  if (order.heroGap === 'normal' || parseFloat(order.heroGap) < 16) {
    fail(`hero copy gap was ${JSON.stringify(order.heroGap)}`);
  }
  if (order.installCount !== 1) fail(`expected one #install, found ${order.installCount}`);
  if (order.install == null || order.iframe == null || order.install > order.iframe + 8) {
    fail('#install starts below the demo iframe');
  }
  if (order.iframe == null || order.pulse == null || order.iframe >= order.pulse) {
    fail('demo iframe is not above #pulse');
  }
  if (order.body.includes('your agents remember')) fail('page still says agents remember');
  if (order.body.includes('marketing-website-aac0')) fail('page still shows the leaked branch');
  if (!order.body.includes(`v${version}`)) fail(`page missing v${version}`);
  if (!order.body.includes(`Release ${version}`)) fail(`pulse missing Release ${version}`);
  if (order.body.includes('0.14.0')) fail('page still shows 0.14.0');
  if (order.sessionFrames.length !== 2) {
    fail(`expected two #session iframes, found ${order.sessionFrames.length}`);
  }
  if (!order.sessionFrames.some((src) => src.includes('embed=1') && src.includes('#/attention'))) {
    fail(`attention embed missing: ${JSON.stringify(order.sessionFrames)}`);
  }
  if (!order.sessionFrames.some((src) => src.includes('embed=1') && src.includes('#/decisions'))) {
    fail(`decisions embed missing: ${JSON.stringify(order.sessionFrames)}`);
  }
  for (const command of [
    'curl -fsSL https://getmental.dev/install.sh | sh',
    'irm https://getmental.dev/install.ps1 | iex',
    'npm i -g @balacode/mental',
  ]) {
    if (!order.installText.includes(command)) fail(`#install missing ${command}`);
  }

  const chapters = await page.locator('.chapter').evaluateAll((nodes) =>
    nodes.map((node) => ({
      id: node.id,
      index: node.querySelector('.chapter-index')?.textContent?.trim() ?? '',
      label: node.querySelector('.chapter-label')?.textContent?.trim() ?? '',
    })),
  );
  const expectedChapters = [
    ['pulse', '01', 'The pulse'],
    ['session', '02', 'One session'],
    ['surfaces', '03', 'In the tools'],
    ['privacy', '04', 'Privacy'],
    ['glance', '05', 'At a glance'],
    ['why', '06', 'The measurement'],
    ['faq', '07', 'FAQ'],
  ];
  const chapterKey = chapters.map((chapter) => `${chapter.id}:${chapter.index}:${chapter.label}`).join('|');
  const expectedKey = expectedChapters.map((chapter) => chapter.join(':')).join('|');
  if (chapterKey !== expectedKey) fail(`chapters were ${chapterKey}`);

  const figures = (await page.locator('.stat-figure').allTextContents()).map((text) => text.trim());
  if (figures.join(',') !== '+20%,−19%,74%') fail(`stat figures were ${figures.join(',')}`);

  const hosts = await page.locator('.marquee').innerText();
  for (const host of ['Claude Code', 'Cursor', 'GitHub Copilot']) {
    if (!hosts.includes(host)) fail(`host strip missing ${host}`);
  }

  const states = (await page.locator('.ledger-state').allTextContents()).map((text) => text.trim());
  if (states.join(',') !== 'Stays here,Optional,Opt-in') fail(`ledger states were ${states.join(',')}`);
  const privacyHref = await page.locator('#privacy a').getAttribute('href');
  if (privacyHref !== '/docs/identity') fail(`privacy href was ${JSON.stringify(privacyHref)}`);

  const finale = (await page.locator('.finale-word').innerText()).trim();
  if (finale !== 'mental') fail(`finale was ${JSON.stringify(finale)}`);
  const finaleLead = (await page.locator('.finale-lead').innerText()).trim();
  if (finaleLead !== 'One command. Then the next session can pick up.') {
    fail(`finale lead was ${JSON.stringify(finaleLead)}`);
  }

  await page.locator('#install').getByRole('button', {name: 'Copy'}).first().click();
  try {
    await page.waitForFunction(
      () => navigator.clipboard.readText().then((text) => text === 'npm i -g @balacode/mental'),
      null,
      {timeout: 3000},
    );
  } catch {
    fail('copy did not put the install command on the clipboard');
  }
  const demoSrc = await page.locator('#top iframe').getAttribute('src');
  if (!demoSrc?.includes('theme=light')) fail(`demo src was ${JSON.stringify(demoSrc)}`);

  const iframe = page.locator('#top iframe');
  const frame = page.frames().find((entry) => {
    const url = entry.url();
    // Cloudflare redirects /demo/index.html to /demo/ and keeps the query.
    return /\/demo\/(?:index\.html)?(?:\?|#|$)/.test(url) && !url.includes('embed');
  });
  if (!frame) fail('demo iframe document did not load');
  else {
    await frame.locator('.hero-resume').waitFor({timeout: 15000});
    const resume = await frame.locator('.hero-resume').innerText();
    if (!resume.includes(RESUME)) fail(`resume was ${JSON.stringify(resume)}`);
    const banner = frame.locator('#net-banner');
    if (await banner.isVisible()) fail('offline banner is visible');
    const body = await frame.locator('body').innerText();
    if (body.includes("Can't reach the dashboard server")) fail('offline copy is in the demo');

    const views = [
      ['attention', 'Resolver tests not reviewed'],
      ['library', 'Identity is a UUID in bindings.json'],
      ['decisions', 'Heartbeat only, no standing TUI'],
    ];
    for (const [id, needle] of views) {
      await iframe.evaluate((el) => el.scrollIntoView({block: 'start'}));
      await frame.locator(`[data-nav="${id}"]`).first().click();
      try {
        await frame.waitForFunction(
          ({viewId, expected}) => {
            const el = document.querySelector(`#view-${viewId}`);
            if (!el || el.hidden) return false;
            // The sample verify item is older than the dashboard's 7-day fold, so its title sits in a closed disclosure.
            const folded = el.querySelector('details.aging');
            if (folded && !folded.open) folded.open = true;
            return (el.innerText || '').includes(expected);
          },
          {viewId: id, expected: needle},
          {timeout: 10000},
        );
      } catch {
        fail(`${id} did not show ${needle}`);
      }
      if (await banner.isVisible()) fail(`offline banner after opening ${id}`);
    }
  }
  if ((await iframe.count()) !== 1) fail('expected one demo iframe');

  await page.setViewportSize({width: 390, height: 844});
  await page.goto(origin, {waitUntil: 'networkidle'});
  const mobileBox = await page.locator('#top iframe').boundingBox();
  if (!mobileBox || mobileBox.height < 400) {
    fail(`mobile iframe height ${mobileBox ? mobileBox.height : 'missing'}`);
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (overflow > 1) fail(`mobile home overflows by ${overflow}px`);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('Landing check passed');
