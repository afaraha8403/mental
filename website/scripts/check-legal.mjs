#!/usr/bin/env node
/**
 * Prove the Privacy and Terms pages in the built site: they are final, name the contact, can be found, and
 * the footer links to both. Runs after `astro build`.
 */
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
const failures = [];
const read = (path) => readFileSync(join(dist, path), 'utf8');

for (const page of ['privacy', 'terms']) {
  let html;
  try {
    html = read(`${page}.html`);
  } catch {
    failures.push(`dist/${page}.html is missing`);
    continue;
  }
  if (/\bdraft\b|TBD|\[LEGAL/i.test(html.replace(/<script[\s\S]*?<\/script>/g, ''))) failures.push(`/${page} still has draft text or a blank`);
  if (html.includes('content="noindex"')) failures.push(`/${page} is hidden from search engines`);
  if (!html.includes('href="mailto:hello@balacode.io"')) failures.push(`/${page} has no contact address`);
  if (!/In force from \d{1,2} \w+ \d{4}/.test(html)) failures.push(`/${page} has no date`);
  if (!html.includes('href="/privacy"') || !html.includes('href="/terms"')) {
    failures.push(`/${page} footer does not link to both pages`);
  }
}

const home = read('index.html');
for (const href of ['/privacy', '/terms']) {
  if (!home.includes(`href="${href}"`)) failures.push(`home footer does not link to ${href}`);
}

const sitemap = readdirSync(dist).filter((file) => /^sitemap-\d+\.xml$/.test(file)).map(read).join('');
for (const page of ['privacy', 'terms']) {
  if (!sitemap.includes(`/${page}<`)) failures.push(`the sitemap does not list /${page}`);
}

if (failures.length > 0) {
  console.error(failures.map((message) => `check-legal: ${message}`).join('\n'));
  process.exit(1);
}
console.log('check-legal: ok');
