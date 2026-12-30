import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api, type FeedNote } from './api';
import { icons } from './icons';
import { Byline, KindIcon, noteRef, noteTitle } from './notes';
import { RepoPicture } from './people';
import { useRepositories } from './repositories';
import { useRouter } from './router';
import { useSession } from './session';
import { isSynced, repositoryPath } from './places';

const TYPING_MS = 180;
const REPOSITORIES = 6;
const NOTES = 8;
/** Most notes in one answer of the server. */
const PAGE = 50;

interface Item {
  id: string;
  group: string;
  icon: ReactNode;
  label: ReactNode;
  hint?: ReactNode;
  run: () => void;
}

/** A page or an action that the palette offers, found by its name or by one of `also`. */
export interface Command {
  label: string;
  also?: string;
  icon: ReactNode;
  run: () => void;
}

const has = (text: string, words: string[]) => words.every((w) => text.toLowerCase().includes(w));

/** The notes that match, once the person stops typing. Null while nothing is known about `text`, and 'failed' without an answer. */
function useFound(text: string): FeedNote[] | 'failed' | null {
  const [found, setFound] = useState<{ text: string; notes: FeedNote[] | 'failed' } | null>(null);
  const { expire } = useSession();
  useEffect(() => {
    if (!text) return;
    let live = true;
    const timer = setTimeout(() => {
      api.feed({ q: text }).then(
        ({ notes }) => live && setFound({ text, notes }),
        (e: { status?: number }) => live && (e.status === 401 ? expire() : setFound({ text, notes: 'failed' })),
      );
    }, TYPING_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [text, expire]);
  return text && found?.text === text ? found.notes : null;
}

function foundText(found: FeedNote[] | 'failed' | null): string {
  if (found === null) return 'Searching the text of your notes…';
  if (found === 'failed') return 'The search did not work. Try it on the Notes page.';
  if (found.length === 0) return 'No note has all of these words.';
  return `${found.length}${found.length >= PAGE ? '+' : ''} ${found.length === 1 ? 'note' : 'notes'}`;
}

/** Finds a page, an action, a repository or a note, and goes there. It opens over any page. */
export function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const { navigate } = useRouter();
  const { load } = useRepositories();
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useId();
  const close = useRef(onClose);
  close.current = onClose;
  const query = text.trim();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const answer = useFound(query);
  const found = answer === 'failed' ? [] : answer;

  useEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    el.querySelector('input')!.focus();
    return () => {
      if (el.open) el.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  const repositories = load.status === 'ready' ? load.data.repositories.filter((r) => (query ? true : isSynced(r)) && has(r.name, words)) : [];
  const items: Item[] = [
    ...commands.filter((c) => has(`${c.label} ${c.also ?? ''}`, words)).map((c) => ({ id: c.label, group: 'Go to', icon: c.icon, label: c.label, run: c.run })),
    ...repositories.slice(0, REPOSITORIES).map((r) => ({
      id: repositoryPath(r),
      group: 'Repositories',
      icon: <RepoPicture repository={r} size={24} />,
      label: r.name,
      run: () => navigate(repositoryPath(r)),
    })),
    ...(query ? [{ id: 'all', group: 'Notes', icon: icons.search, label: <>Search all notes for “{query}”</>, run: () => navigate(`/notes?q=${encodeURIComponent(query)}`) }] : []),
    ...(found ?? []).slice(0, NOTES).map((n) => ({
      id: noteRef(n),
      group: 'Notes',
      icon: <KindIcon kind={n.kind} label />,
      label: noteTitle(n),
      hint: <Byline note={n} place style="ago" />,
      run: () => navigate(`/notes?q=${encodeURIComponent(query)}&note=${encodeURIComponent(noteRef(n))}`),
    })),
  ];
  const chosen = Math.min(at, items.length - 1);

  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [chosen, items.length]);

  function choose(item: Item | undefined) {
    if (!item) return;
    close.current();
    item.run();
  }

  function onKeyDown(e: KeyboardEvent) {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step && items.length > 0) {
      e.preventDefault();
      setAt((chosen + step + items.length) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items[chosen]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close.current();
    }
  }

  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Search and go to"
      onCancel={(e) => {
        e.preventDefault();
        close.current();
      }}
      onClick={(e) => e.target === dialog.current && close.current()}
    >
      <div className="palette-field">
        {icons.search}
        <input
          type="text"
          role="combobox"
          aria-label="Search all notes"
          aria-expanded="true"
          aria-controls={list}
          aria-activedescendant={items[chosen] ? `${list}-${chosen}` : undefined}
          aria-autocomplete="list"
          placeholder="Find a note, a repository or a page"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
          }}
          onKeyDown={onKeyDown}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
        />
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => close.current()}>
          {icons.close}
        </button>
      </div>
      <div className="palette-list" role="listbox" id={list} aria-label="Results" aria-busy={query !== '' && found === null}>
        {items.map((item, i) => (
          <div key={item.id} className="palette-item">
            {(i === 0 || items[i - 1]!.group !== item.group) && (
              <p className="overline" role="presentation">
                {item.group}
              </p>
            )}
            {/* The keyboard moves in the field, so the options need no key handler of their own. */}
            <div id={`${list}-${i}`} role="option" aria-selected={i === chosen} className="palette-option" onPointerMove={() => at !== i && setAt(i)} onClick={() => choose(item)}>
              <span className="palette-icon">{item.icon}</span>
              <span className="palette-label">{item.label}</span>
              {item.hint}
            </div>
          </div>
        ))}
      </div>
      <p className="palette-foot">
        <span role="status">{query && foundText(answer)}</span>
        <span className="keys" aria-hidden="true">
          <kbd>↑</kbd>
          <kbd>↓</kbd> move <kbd>↵</kbd> open <kbd>esc</kbd> close
        </span>
      </p>
    </dialog>
  );
}
