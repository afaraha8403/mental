import {CommandPalette, CommandPaletteInput} from '@astryxdesign/core/CommandPalette';
import {Icon} from '@astryxdesign/core/Icon';
import {Kbd} from '@astryxdesign/core/Kbd';
import {Text} from '@astryxdesign/core/Text';
import {VStack} from '@astryxdesign/core/VStack';
import {MagnifyingGlassIcon} from '@heroicons/react/24/outline';
import {useEffect, useState, type KeyboardEvent as ReactKeyboardEvent} from 'react';
import {DOC_PAGES, docHref} from '../site';

/** `id` is the address to open. `excerpt` is HTML from Pagefind: escaped text with `<mark>` around the words found. */
type Hit = {id: string; label: string; auxiliaryData: {group: string; excerpt?: string}};

type PagefindResult = {
  url: string;
  excerpt: string;
  meta: {title: string; group: string};
  sub_results: {title: string; url: string; excerpt: string}[];
};
type Pagefind = {
  options: (options: object) => Promise<void>;
  debouncedSearch: (query: string) => Promise<{results: {data: () => Promise<PagefindResult>}[]} | null>;
};

let loading: Promise<Pagefind> | undefined;
/** The search index exists only in a built site, so its address is hidden from the bundler. */
function pagefind(): Promise<Pagefind> {
  const address = '/pagefind/pagefind.js';
  loading ??= import(/* @vite-ignore */ address).then(async (module: Pagefind) => {
    await module.options({excerptLength: 18, ranking: {metaWeights: {title: 6}}});
    return module;
  });
  return loading;
}

const clean = (url: string) => url.replace(/\.html(?=#|$)/, '').replace(/\/(?=#|$)/, '');

const START: Hit[] = ['quickstart', 'install', 'daily', 'backup', 'pro/start', 'pro/team', 'troubleshooting', 'cli'].flatMap((id) => {
  const page = DOC_PAGES.find((item) => item.id === id);
  return page ? [{id: docHref(id), label: page.label, auxiliaryData: {group: 'Often read'}}] : [];
});

const SOURCE = {
  bootstrap: () => START,
  async search(query: string): Promise<Hit[]> {
    const found = await (await pagefind()).debouncedSearch(query);
    if (!found) return [];
    const pages = await Promise.all(found.results.slice(0, 12).map((result) => result.data()));
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    // Most words found in the heading first; of two such headings, the shorter one.
    const inTitle = ({title}: {title: string}) => {
      const found = words.filter((word) => title.toLowerCase().includes(word)).length;
      return found + found / (title.split(' ').length + 1);
    };
    return pages
      .map((page) => ({page, parts: [...page.sub_results].sort((a, b) => inTitle(b) - inTitle(a)).slice(0, 3)}))
      .sort((a, b) => Math.max(0, ...b.parts.map(inTitle)) - Math.max(0, ...a.parts.map(inTitle)))
      .slice(0, 7)
      .flatMap(({page, parts}) =>
        parts.map((part) => ({
          id: clean(part.url),
          label: part.title,
          auxiliaryData: {group: page.meta.group, excerpt: part.excerpt},
        })),
      );
  },
};

/** Without this, Enter does nothing until an arrow key chose a result. */
function openFirst(event: ReactKeyboardEvent<HTMLInputElement>) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.currentTarget.getAttribute('aria-activedescendant')) return;
  const first = event.currentTarget.closest('dialog')?.querySelector<HTMLElement>('[role="option"]');
  if (!first) return;
  event.preventDefault();
  first.click();
}

/** The search button of the docs, with its dialog. Opens with Ctrl K, ⌘ K or `/`. */
export function DocsSearch() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const typing = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]');
      if ((event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey)) {
        event.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <button type="button" className="docs-search" onClick={() => setOpen(true)} onPointerEnter={() => void pagefind().catch(() => {})}>
        <Icon icon={MagnifyingGlassIcon} size="sm" color="secondary" />
        <span>Search the docs</span>
        <Kbd keys="mod+k" />
      </button>
      <CommandPalette
        label="Search the docs"
        isOpen={open}
        onOpenChange={setOpen}
        searchSource={SOURCE}
        input={<CommandPaletteInput label="Search the docs" placeholder="Search the docs" onKeyDown={openFirst} />}
        emptySearchText="Nothing found. Try one word, or the name of a command."
        onValueChange={(address) => {
          setOpen(false);
          location.assign(address);
        }}
        renderItem={(hit) => (
          <VStack gap={0} className="docs-hit">
            <Text>{hit.label}</Text>
            {hit.auxiliaryData.excerpt ? (
              <span className="docs-hit-text" dangerouslySetInnerHTML={{__html: hit.auxiliaryData.excerpt}} />
            ) : null}
          </VStack>
        )}
      />
    </>
  );
}
