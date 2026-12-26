import {mapDocUrl} from '../doc-markdown.mjs';
import {SITE_URL} from './site';

/** The Markdown of a docs page with links that also work outside the site. */
export function plainMarkdown(id: string, body = ''): string {
  return body
    .replace(/^<!--.*?-->\n\n?/gm, '')
    .replace(/(\]\()([^)\s]+)/g, (_, open, url) => {
      const mapped = mapDocUrl(url, id);
      return `${open}${mapped.startsWith('/') ? SITE_URL + mapped : mapped}`;
    });
}
