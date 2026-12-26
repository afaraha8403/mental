/** Text of a code block without the prompt of a terminal. */
const codeOf = (pre: HTMLElement) => (pre.textContent ?? '').replace(/\n$/, '');

/** Copies text and tells people, also those who use a screen reader, that it worked. */
export async function copy(button: HTMLButtonElement, text: string | Promise<string>): Promise<void> {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(await text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => (button.textContent = label), 1600);
}

function addCopyButtons(article: HTMLElement) {
  for (const pre of article.querySelectorAll<HTMLElement>('pre')) {
    const frame = document.createElement('div');
    frame.className = 'code-frame';
    pre.replaceWith(frame);
    frame.append(pre);
    // `text` blocks show what a command prints. Nobody pastes that.
    if (pre.dataset.language === 'text') continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'code-copy';
    button.textContent = 'Copy';
    button.setAttribute('aria-live', 'polite');
    button.addEventListener('click', () => void copy(button, codeOf(pre)));
    frame.append(button);
  }
}

const TAB_KEY = 'mental-docs-tab';

/** Turns `<!-- tabs -->` blocks (a bold line, then its content, repeated) into tabs. The choice holds on every page. */
function addTabs(article: HTMLElement) {
  const groups = [...article.querySelectorAll<HTMLElement>('.tabs')].map((box, index) => {
    const parts: {name: string; panel: HTMLElement}[] = [];
    for (const node of [...box.children]) {
      const title = node.matches('p') && node.children.length === 1 && node.firstElementChild?.matches('strong') && node.textContent;
      if (title) {
        const panel = document.createElement('div');
        panel.setAttribute('role', 'tabpanel');
        panel.id = `tabs-${index}-${parts.length}`;
        parts.push({name: title.trim(), panel});
        node.remove();
      } else parts.at(-1)?.panel.append(node);
    }
    const list = document.createElement('div');
    list.setAttribute('role', 'tablist');
    const tabs = parts.map(({name, panel}) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.textContent = name;
      tab.id = `${panel.id}-tab`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', panel.id);
      panel.setAttribute('aria-labelledby', tab.id);
      list.append(tab);
      return tab;
    });
    box.replaceChildren(list, ...parts.map(({panel}) => panel));
    const show = (name: string) => {
      if (!parts.some((part) => part.name === name)) return;
      parts.forEach((part, i) => {
        const on = part.name === name;
        part.panel.hidden = !on;
        tabs[i]!.setAttribute('aria-selected', String(on));
        tabs[i]!.tabIndex = on ? 0 : -1;
      });
    };
    list.addEventListener('keydown', (event) => {
      const step = {ArrowRight: 1, ArrowLeft: -1}[event.key];
      if (!step) return;
      const next = tabs[(tabs.indexOf(document.activeElement as HTMLButtonElement) + step + tabs.length) % tabs.length]!;
      next.focus();
      next.click();
    });
    return {parts, tabs, show};
  });
  for (const {parts, tabs, show} of groups) {
    const system = /Windows/.test(navigator.userAgent) ? 'Windows' : 'macOS and Linux';
    show(parts[0]?.name ?? '');
    show(system);
    show(localStorage.getItem(TAB_KEY) ?? '');
    tabs.forEach((tab) =>
      tab.addEventListener('click', () => {
        const name = tab.textContent ?? '';
        localStorage.setItem(TAB_KEY, name);
        groups.forEach((group) => group.show(name));
      }),
    );
  }
}

/** A link on every heading, so a reader can send somebody to the exact place. */
function addHeadingLinks(article: HTMLElement) {
  for (const heading of article.querySelectorAll<HTMLElement>('h2[id], h3[id]')) {
    const link = document.createElement('a');
    link.className = 'heading-link';
    link.href = `#${heading.id}`;
    link.setAttribute('aria-label', `Link to “${heading.textContent}”`);
    link.textContent = '#';
    heading.append(link);
  }
}

/** Adds copy buttons, tabs and heading links to a rendered docs page. Without JavaScript the page still shows everything. */
export function enhanceDocs(article: HTMLElement): void {
  if (article.dataset.enhanced) return;
  article.dataset.enhanced = 'true';
  addTabs(article);
  addCopyButtons(article);
  addHeadingLinks(article);
}
