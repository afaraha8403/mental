#!/usr/bin/env node
/**
 * Prove the draft Privacy and Terms pages in the built site: they exist, carry the draft
 * banner and noindex, and every built page's footer links to both. Runs after `astro build`.
 */
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
const failures = [];
const read = (path) => readFileSync(join(dist, path), 'utf8');

for (const page of ['privacy', 'terms']) {
  let html;
  try {
    html = read(`${page}/index.html`);
  } catch {
    failures.push(`dist/${page}/index.html is missing`);
    continue;
  }
  if (!html.includes('Draft — not legal advice. Pending review.')) failures.push(`/${page} has no draft banner`);
  if (!/<meta name="robots" content="noindex"/.test(html)) failures.push(`/${page} has no noindex meta`);
  if (!html.includes('[contact email — TBD]')) failures.push(`/${page} has no contact placeholder`);
  if (!html.includes('href="/privacy"') || !html.includes('href="/terms"')) {
    failures.push(`/${page} footer does not link to both pages`);
  }
}

const home = read('index.html');
for (const href of ['/privacy', '/terms']) {
  if (!home.includes(`href="${href}"`)) failures.push(`home footer does not link to ${href}`);
}

for (const file of readdirSync(dist)) {
  if (!file.startsWith('sitemap') || !statSync(join(dist, file)).isFile()) continue;
  const text = read(file);
  if (/\/(privacy|terms)</.test(text)) failures.push(`${file} lists a draft legal page`);
}

if (failures.length > 0) {
  console.error(failures.map((message) => `check-legal: ${message}`).join('\n'));
  process.exit(1);
}
console.log('check-legal: ok');
