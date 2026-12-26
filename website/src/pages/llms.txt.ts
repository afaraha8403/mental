import type {APIRoute} from 'astro';
import {DESCRIPTION, DOC_GROUPS, SITE_NAME, SITE_URL} from '../site';

const line = (page: {id: string; label: string; description: string}) =>
  `- [${page.label}](${SITE_URL}/docs/${page.id === 'readme' ? 'index' : page.id}.md): ${page.description}`;

/** The index of the docs for language models (https://llmstxt.org). */
export const GET: APIRoute = () =>
  new Response(
    [
      `# ${SITE_NAME}`,
      `> ${DESCRIPTION}`,
      `All pages in one file: ${SITE_URL}/llms-full.txt`,
      ...DOC_GROUPS.map(({label, badge, pages}) =>
        [`## ${label}${badge ? ` (${badge.toLowerCase()})` : ''}`, '', ...pages.flatMap((page) => [page, ...(page.pages ?? [])]).map(line)].join('\n'),
      ),
    ].join('\n\n') + '\n',
  );
