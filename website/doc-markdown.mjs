import {readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {imageMetadata} from 'astro/assets/utils';
import {renderMermaidSVG} from 'beautiful-mermaid';

const GITHUB_BLOB = 'https://github.com/afaraha8403/mental/blob/main/';
const DOCS = fileURLToPath(new URL('../docs/', import.meta.url));

/**
 * The width and height of each picture in `public/docs/`, as attributes by site path. With them a page keeps the room for
 * a picture that still loads, so a link to a section lands in the right place.
 *
 * @returns {Promise<Map<string, string>>}
 */
export async function pictureSizes() {
  const folder = new URL('./public/docs/', import.meta.url);
  const sizes = readdirSync(folder).map(async (name) => {
    const {width, height} = await imageMetadata(readFileSync(new URL(name, folder)), name);
    return /** @type {[string, string]} */ ([`/docs/${name}`, `width="${width}" height="${height}"`]);
  });
  return new Map(await Promise.all(sizes));
}

/**
 * The address on the site for a link in `docs/<from>.md`. A link to another docs page becomes `/docs/…`, a link to a
 * picture in the site's `public/` folder becomes its path, and any other file of the repository stays on GitHub.
 *
 * @param {string} url
 * @param {string} from The id of the page that holds the link, such as `pro/sync`.
 * @returns {string}
 */
export function mapDocUrl(url, from) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#') || url.startsWith('/')) return url;
  const {pathname, hash} = new URL(url, `file:///docs/${from}.md`);
  const page = /^\/docs\/(.+)\.md$/.exec(pathname)?.[1].toLowerCase();
  if (page) return `/docs${page === 'readme' ? '' : `/${page}`}${hash}`;
  const asset = /^\/website\/public(\/.+)$/.exec(pathname)?.[1];
  return asset ?? `${GITHUB_BLOB}${pathname.slice(1)}${hash}`;
}

const pageId = (context) => fileURLToPath(context.fileURL).slice(DOCS.length).replace(/\\/g, '/').replace(/\.md$/i, '');

function mapLink(node, context) {
  if (typeof node.url !== 'string') return;
  const url = mapDocUrl(node.url, pageId(context));
  if (url !== node.url) context.setProperty(node, 'url', url);
}

/** A screenshot `<name>-light.png` also shows `<name>-dark.png` when the site is dark. */
function picture(node, context, sizes) {
  mapLink(node, context);
  const src = mapDocUrl(node.url, pageId(context));
  if (!src.includes('-light.')) return;
  const img = (mode) => {
    const file = src.replace('-light.', `-${mode}.`);
    if (!sizes.has(file)) throw new Error(`docs/${pageId(context)}.md: there is no picture website/public${file}`);
    return `<img class="only-${mode}" src="${file}" alt="${escape(node.alt ?? '')}" ${sizes.get(file)} loading="lazy">`;
  };
  context.replaceNode(node, {type: 'html', value: img('light') + img('dark')});
}

const CALLOUTS = {NOTE: 'Note', TIP: 'Tip', IMPORTANT: 'Important', WARNING: 'Warning', CAUTION: 'Caution'};

/** `> [!NOTE]` and the other GitHub alerts become a callout. */
function callout(node, context) {
  const first = node.children[0]?.children?.[0];
  const kind = first?.type === 'text' && /^\[!([A-Z]+)\]\s*/.exec(first.value);
  if (!kind || !CALLOUTS[kind[1]]) return;
  context.setProperty(node, 'data', {hName: 'aside', hProperties: {className: ['callout', `callout-${kind[1].toLowerCase()}`]}});
  context.setProperty(first, 'value', first.value.slice(kind[0].length));
  context.prependChild(node, {type: 'html', value: `<p class="callout-title">${CALLOUTS[kind[1]]}</p>`});
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const COLORS = {
  bg: 'var(--color-background-card)',
  fg: 'var(--color-text-primary)',
  accent: 'var(--color-accent)',
  muted: 'var(--color-text-secondary)',
  line: 'var(--color-border-emphasized)',
  border: 'var(--color-border-emphasized)',
  surface: 'var(--color-background-muted)',
  font: 'Inter Variable',
  transparent: true,
};

/**
 * Draws a Mermaid diagram as SVG in the colors of the site. `accTitle` is the caption, `accDescr` the text for people
 * who do not see the picture.
 *
 * @param {string} source
 * @param {string} id Makes the ids in the SVG unique on the page.
 * @throws When the diagram has no `accTitle` or `accDescr`, or does not parse.
 */
export function drawDiagram(source, id) {
  const text = {};
  const diagram = source.replace(/^\s*(accTitle|accDescr)\s*:\s*(.+)\n?/gm, (_, key, value) => ((text[key] = value.trim()), ''));
  if (!text.accTitle || !text.accDescr) throw new Error('A diagram needs an accTitle and an accDescr line');
  const svg = renderMermaidSVG(diagram, COLORS)
    // The page has the font, and must not ask Google for it.
    .replace(/@import url\([^)]*\);/, '')
    .replace(/'Inter Variable'/g, "'Inter Variable', Inter")
    .replace(/\bid="(arrow[\w-]*)"/g, `id="${id}-$1"`)
    .replace(/url\(#(arrow[\w-]*)\)/g, `url(#${id}-$1)`)
    .replace('<svg ', `<svg role="img" aria-label="${escape(text.accDescr)}" `);
  const width = Math.round(Number(/ width="([\d.]+)"/.exec(svg)?.[1]));
  return `<figure class="diagram" style="--natural-width:${width}px" data-pagefind-ignore><div class="diagram-scroll" tabindex="0">${svg}</div><figcaption>${escape(text.accTitle)}</figcaption></figure>`;
}

/**
 * Markdown extras of the docs. Each one also reads well as plain Markdown on GitHub.
 *
 * @param {Map<string, string>} sizes From {@link pictureSizes}.
 */
export const docMarkdownPlugin = (sizes) => {
  let diagrams = 0;
  return {
    name: 'mental-doc-markdown',
    link: mapLink,
    definition: mapLink,
    image: (node, context) => picture(node, context, sizes),
    blockquote: callout,
    code(node, context) {
      if (node.lang !== 'mermaid') return;
      try {
        context.replaceNode(node, {type: 'html', value: drawDiagram(node.value, `d${++diagrams}`)});
      } catch (error) {
        throw new Error(`docs/${pageId(context)}.md: ${error.message}\n${node.value}`);
      }
    },
    // A short command such as `mental sync --json` must not break after a hyphen. Astro takes the address of a heading
    // from its text, and does not see text in HTML.
    inlineCode(node, context) {
      if (node.value.length <= 24 && context.parent(node).type !== 'heading') context.replaceNode(node, {type: 'html', value: `<code class="short">${escape(node.value)}</code>`});
    },
    html(node, context) {
      const value = node.value.trim();
      if (value === '<!-- tabs -->') context.setProperty(node, 'value', '<div class="tabs">');
      if (value === '<!-- /tabs -->') context.setProperty(node, 'value', '</div>');
    },
  };
};
