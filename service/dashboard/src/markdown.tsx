import { Fragment, type ReactNode } from 'react';

/**
 * The Markdown that people and agents write in notes, as React elements: headings, paragraphs, lists, task
 * lists, tables, quotes, code, rules, links, bold, italic and strikethrough. It never writes HTML from the text, so
 * a note of a teammate cannot run anything here. A link opens only a web address.
 */
export function Markdown({ text }: { text: string }) {
  const rest = text.slice(MAX_TEXT);
  return (
    <div className="prose">
      {blocks(text.slice(0, MAX_TEXT).replace(/\r\n?/g, '\n').split('\n'), 0)}
      {rest && <pre>{rest}</pre>}
    </div>
  );
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** Deeper lists and quotes than this are shown as text. */
const MAX_DEPTH = 6;
/** Longer pieces are shown as they are, and so is the rest of a longer note: a note of a teammate must not stop the page. */
const MAX_INLINE = 10_000;
const MAX_TEXT = 200_000;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

const isTable = (lines: string[], i: number) => lines[i]!.includes('|') && lines[i + 1] !== undefined && lines[i + 1]!.includes('-') && DIVIDER.test(lines[i + 1]!) && cells(lines[i]!).length === cells(lines[i + 1]!).length;

function blocks(lines: string[], depth: number): ReactNode[] {
  const out: ReactNode[] = [];
  const add = (node: ReactNode) => out.push(<Fragment key={out.length}>{node}</Fragment>);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) body.push(lines[i]!);
      i++;
      add(
        <pre tabIndex={0} aria-label={fence[2] ? `Code, ${fence[2]}` : 'Code'}>
          <code>{body.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      // The page has the h1, and the title of the note is the h2.
      const Tag = `h${Math.max(3, Math.min(heading[1]!.length + 1, 6))}` as 'h3';
      add(<Tag>{inline(heading[2]!)}</Tag>);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      add(<hr />);
      i++;
      continue;
    }
    if (depth < MAX_DEPTH && QUOTE.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && (QUOTE.test(lines[i]!) || body.length > 0); i++) body.push(QUOTE.exec(lines[i]!)?.[1] ?? lines[i]!);
      add(<blockquote>{blocks(body, depth + 1)}</blockquote>);
      continue;
    }
    if (isTable(lines, i)) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.trim() && lines[i]!.includes('|'); i++) rows.push(cells(lines[i]!));
      add(
        <div className="table-scroll" tabIndex={0} role="group" aria-label="Table">
          <table>
            <thead>
              <tr>
                {head.map((c, n) => (
                  <th key={n} scope="col">
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, n) => (
                <tr key={n}>
                  {head.map((_, m) => (
                    <td key={m}>{inline(r[m] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (depth < MAX_DEPTH && ITEM.test(line)) {
      const [node, next] = list(lines, i, depth);
      add(node);
      i = next;
      continue;
    }
    const body: string[] = [line.trim()];
    for (i++; i < lines.length && lines[i]!.trim() && !starts(lines, i); i++) body.push(lines[i]!.trim());
    add(<p>{body.flatMap((l, n) => (n === 0 ? [inline(l)] : [' ', <Fragment key={n}>{inline(l)}</Fragment>]))}</p>);
  }
  return out;
}

const starts = (lines: string[], i: number) => FENCE.test(lines[i]!) || HEADING.test(lines[i]!) || QUOTE.test(lines[i]!) || ITEM.test(lines[i]!) || RULE.test(lines[i]!) || isTable(lines, i);

/** A list from line `i` on. Lines that are indented deeper than its marks belong to the item above them. */
function list(lines: string[], i: number, depth: number): [ReactNode, number] {
  const first = ITEM.exec(lines[i]!)!;
  const indent = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const items: string[][] = [];
  while (i < lines.length) {
    const line = lines[i]!;
    const item = ITEM.exec(line);
    const deep = /^\s*/.exec(line)![0].length > indent;
    if (item && !deep) {
      if (item[1]!.length < indent || /\d/.test(item[2]!) !== ordered || RULE.test(line)) break;
      items.push([item[3]!]);
    } else if (!line.trim()) {
      // An empty line ends the list, unless the list goes on after it.
      let at = i + 1;
      while (at < lines.length && !lines[at]!.trim()) at++;
      const next = lines[at];
      if (next === undefined || !(/^\s*/.exec(next)![0].length > indent || ITEM.exec(next)?.[1]!.length === indent)) break;
      items.at(-1)!.push('');
      i = at;
      continue;
    } else if (deep) items.at(-1)!.push(line.slice(Math.min(/^\s*/.exec(line)![0].length, indent + 2)));
    else if (starts(lines, i)) break;
    else items.at(-1)!.push(line);
    i++;
  }
  const tasks = items.every((l) => /^\[[ xX]\]\s/.test(l[0]!));
  const Tag = ordered ? 'ol' : 'ul';
  return [
    <Tag className={tasks ? 'tasks' : undefined} start={ordered && parseInt(first[2]!, 10) !== 1 ? parseInt(first[2]!, 10) : undefined}>
      {items.map((l, n) => {
        const done = /^\[[xX]\]/.test(l[0]!);
        const [head, ...rest] = tasks ? [l[0]!.slice(4), ...l.slice(1)] : l;
        const loose = rest.some((r) => !r.trim());
        const end = loose ? 0 : rest.findIndex((_, m) => starts(rest, m));
        const own = rest.splice(0, end < 0 ? rest.length : end);
        return (
          <li key={n}>
            {tasks && (
              <>
                <span className={done ? 'task done' : 'task'} aria-hidden="true">
                  {done && '✓'}
                </span>
                <span className="sr-only">{done ? 'Done: ' : 'To do: '}</span>
              </>
            )}
            {inline([head, ...own.map((r) => r.trim())].join(' '))}
            {blocks(rest, depth + 1)}
          </li>
        );
      })}
    </Tag>,
    i,
  ];
}

/** Code first, because nothing inside it means anything else. Then links, then emphasis. */
const INLINE = /(`+)(.+?)\1(?!`)|!?\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|(?<![\w*])\*(?!\s)([^*]+?)(?<!\s)\*(?![\w*])|(?<![\w_])_(?!\s)([^_]+?)(?<!\s)_(?![\w_])|\\([\\`*_{}[\]()#+.!|~>-])/;

const isWeb = (address: string) => /^https?:\/\//i.test(address);

function inline(text: string, depth = 0): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  while (rest) {
    const m = depth > MAX_DEPTH || text.length > MAX_INLINE ? null : INLINE.exec(rest);
    if (!m) {
      out.push(rest);
      break;
    }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const key = out.length;
    const [all, , code, label, address, bare, strong, strong2, gone, em, em2, escaped] = m;
    const inner = (t: string) => inline(t, depth + 1);
    if (code !== undefined) out.push(<code key={key}>{code.trim()}</code>);
    else if (address !== undefined) out.push(isWeb(address) ? link(key, address, inner(label || address)) : <Fragment key={key}>{inner(label || address)}</Fragment>);
    else if (bare !== undefined) out.push(link(key, bare, bare));
    else if (strong ?? strong2) out.push(<strong key={key}>{inner((strong ?? strong2)!)}</strong>);
    else if (gone !== undefined) out.push(<del key={key}>{inner(gone)}</del>);
    else if (em ?? em2) out.push(<em key={key}>{inner((em ?? em2)!)}</em>);
    else out.push(escaped);
    rest = rest.slice(m.index + all.length);
  }
  return out;
}

const link = (key: number, address: string, children: ReactNode) => (
  <a key={key} href={address} target="_blank" rel="noopener noreferrer nofollow">
    {children}
  </a>
);
