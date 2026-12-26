import type {APIRoute} from 'astro';
import {getCollection} from 'astro:content';
import {plainMarkdown} from '../plain-markdown';
import {DOC_PAGES, SITE_URL, docHref} from '../site';

/** All docs pages as Markdown in reading order. */
export const GET: APIRoute = async () => {
  const docs = new Map((await getCollection('docs')).map((entry) => [entry.id, entry.body]));
  const pages = DOC_PAGES.filter(({id}) => docs.has(id));
  return new Response(pages.map(({id}) => `Source: ${SITE_URL}${docHref(id)}\n\n${plainMarkdown(id, docs.get(id)).trim()}\n`).join('\n---\n\n'));
};
