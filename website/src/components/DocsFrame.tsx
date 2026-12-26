import {AppShell} from '@astryxdesign/core/AppShell';
import {HStack} from '@astryxdesign/core/HStack';
import {Icon} from '@astryxdesign/core/Icon';
import {Link} from '@astryxdesign/core/Link';
import {Text} from '@astryxdesign/core/Text';
import {VStack} from '@astryxdesign/core/VStack';
import {ArrowLeftIcon, ArrowRightIcon, PencilSquareIcon} from '@heroicons/react/24/outline';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {copy, enhanceDocs} from '../enhance-docs';
import {DOC_GROUPS, DOC_PAGES, GITHUB_URL, docHref, type DocPage} from '../site';
import {AstryxRoot} from './AstryxRoot';
import {DocsSearch} from './DocsSearch';
import {SiteFooter} from './SiteFooter';
import {SiteHeader} from './SiteHeader';

/** A heading Astro extracted from the rendered markdown. */
export type DocHeading = {depth: number; slug: string; text: string};

function sourceUrl(id: string): string {
  return `${GITHUB_URL}/blob/main/docs/${id === 'readme' ? 'README' : id}.md`;
}

/** The section that the reader is in: the last heading at or above the place where a link to a section stops. */
function useActiveHeading(slugs: string[]): string | null {
  const [active, setActive] = useState<string | null>(slugs[0] ?? null);

  useEffect(() => {
    const headings = slugs.map((slug) => document.getElementById(slug)).filter((node) => node !== null);
    if (headings.length === 0) return;
    const update = () => {
      const {scrollTop, clientHeight, scrollHeight} = document.documentElement;
      const stop = parseFloat(getComputedStyle(headings[0]).scrollMarginTop) + 8;
      const atEnd = scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 2;
      const current = atEnd ? headings.at(-1) : headings.findLast((node) => node.getBoundingClientRect().top <= stop);
      setActive((current ?? headings[0]).id);
    };
    update();
    addEventListener('scroll', update, {passive: true});
    return () => removeEventListener('scroll', update);
  }, [slugs.join('|')]);

  return active;
}

function NavLink({page, current}: {page: DocPage; current: string}) {
  const isCurrent = page.id === current;
  return (
    <li>
      <a
        className={isCurrent ? 'docs-nav-item docs-nav-current' : 'docs-nav-item'}
        href={docHref(page.id)}
        aria-current={isCurrent ? 'page' : undefined}
      >
        {page.label}
      </a>
      {page.pages && (isCurrent || page.pages.some((child) => child.id === current)) ? (
        <ul className="docs-nav-children">
          {page.pages.map((child) => (
            <NavLink key={child.id} page={child} current={current} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function Nav({current}: {current: string}) {
  return (
    <nav aria-label="Docs" className="docs-nav-groups">
      {DOC_GROUPS.map(({label, badge, pages}) => (
        <section key={label} aria-label={label}>
          <p className="docs-nav-heading">
            {label}
            {badge ? <span className="docs-badge">{badge}</span> : null}
          </p>
          <ul>
            {pages.map((page) => (
              <NavLink key={page.id} page={page} current={current} />
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/** Shell for a docs page. `current` is the id of the markdown file (`readme`, `pro/sync`, …). */
export function DocsFrame({
  current: id,
  headings = [],
  children,
}: {
  current: string;
  headings?: DocHeading[];
  children?: ReactNode;
}) {
  const position = DOC_PAGES.findIndex((page) => page.id === id);
  const page = DOC_PAGES[position]!;
  const prev = DOC_PAGES[position - 1];
  const next = DOC_PAGES[position + 1];
  const outline = headings.filter(({depth}) => depth === 2 || depth === 3);
  const active = useActiveHeading(outline.map((heading) => heading.slug));
  const body = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const article = body.current?.querySelector<HTMLElement>('.docs-prose');
    if (article) enhanceDocs(article);
    // Show the current page in a long sidebar without moving the page itself.
    const item = nav.current?.querySelector<HTMLElement>('[aria-current]');
    if (item && nav.current) nav.current.scrollTop = item.offsetTop - nav.current.clientHeight / 2;
  }, []);

  const markdown = `/docs/${id === 'readme' ? 'index' : id}.md`;
  return (
    <AstryxRoot>
      <AppShell variant="surface" contentPadding={6} height="auto" topNav={<SiteHeader atHome={false} />}>
        <VStack width="100%" hAlign="center">
          <VStack className="docs-page" gap={8} width="100%">
            <HStack className="docs-frame" gap={8} width="100%" vAlign="start">
              <VStack className="docs-nav" gap={5} ref={nav}>
                <DocsSearch />
                <VStack className="docs-nav-wide">
                  <Nav current={id} />
                </VStack>
                <details className="docs-nav-small">
                  <summary>
                    {page.group}: {page.label}
                  </summary>
                  <Nav current={id} />
                </details>
              </VStack>

              <VStack className="docs-body" gap={10} width="100%" ref={body}>
                <HStack className="docs-top" gap={4} vAlign="center" hAlign="between" width="100%">
                  <Text className="docs-eyebrow">
                    {page.group}
                    {page.parent ? <> / <a href={docHref(page.parent.id)}>{page.parent.label}</a></> : null}
                  </Text>
                  <HStack gap={3} vAlign="center" className="docs-actions">
                    <button
                      type="button"
                      aria-live="polite"
                      onClick={(event) => void copy(event.currentTarget, fetch(markdown).then((answer) => answer.text()))}
                    >
                      Copy page
                    </button>
                    <a href={markdown}>Markdown</a>
                  </HStack>
                </HStack>
                {children}
                <HStack className="docs-pager" gap={4} width="100%">
                  {prev ? (
                    <VStack className="docs-pager-card" gap={1} hAlign="start">
                      <HStack gap={2} vAlign="center">
                        <Icon icon={ArrowLeftIcon} size="sm" color="secondary" />
                        <Text className="docs-pager-hint">Previous</Text>
                      </HStack>
                      <Link href={docHref(prev.id)}>{prev.label}</Link>
                    </VStack>
                  ) : null}
                  {next ? (
                    <VStack className="docs-pager-card docs-pager-next" gap={1} hAlign="end">
                      <HStack gap={2} vAlign="center">
                        <Text className="docs-pager-hint">Next</Text>
                        <Icon icon={ArrowRightIcon} size="sm" color="secondary" />
                      </HStack>
                      <Link href={docHref(next.id)}>{next.label}</Link>
                    </VStack>
                  ) : null}
                </HStack>
                <SiteFooter />
              </VStack>

              <VStack className="docs-toc" gap={4}>
                {outline.length > 0 ? (
                  <nav aria-label="On this page">
                    <p className="docs-nav-heading">On this page</p>
                    <VStack className="docs-toc-list" gap={0}>
                      {outline.map((heading) => (
                        <a
                          key={heading.slug}
                          href={`#${heading.slug}`}
                          className={[
                            'docs-toc-link',
                            heading.depth === 3 && 'docs-toc-deep',
                            heading.slug === active && 'docs-toc-active',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        >
                          {heading.text}
                        </a>
                      ))}
                    </VStack>
                  </nav>
                ) : null}
                <HStack gap={2} vAlign="center">
                  <Icon icon={PencilSquareIcon} size="sm" color="secondary" />
                  <Link href={sourceUrl(id)} isExternalLink>
                    Edit on GitHub
                  </Link>
                </HStack>
              </VStack>
            </HStack>
          </VStack>
        </VStack>
      </AppShell>
    </AstryxRoot>
  );
}
