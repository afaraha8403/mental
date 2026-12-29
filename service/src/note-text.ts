/** Reads what a list or a page shows of a note from its text. The CLI writes the text, but a person can edit the file. */

/** One line of a list of notes. `at` is a time (ISO), or only a day (YYYY-MM-DD) for a journal entry. */
export interface NoteRow {
  key: string;
  kind: string;
  title: string;
  status: string | null;
  at: string;
  /** When it was written, in milliseconds, for the order of a list. */
  written_at: number;
  tags: string[];
  /** Of an attention item: `question`, `concern`, `direction` or `thread`. */
  topic: string | null;
  /** The first words of the text, or in a search the words around the first match. */
  excerpt: string;
}

/** The text of one note without what Mental adds to it. */
export interface NoteText {
  /** Markdown. */
  text: string;
  /** The app that wrote it. */
  via: string | null;
  /** The files that it is about. */
  paths: string[];
  /** Of a journal entry: the next step. */
  resume: string | null;
}

/** Characters of a body that are enough for a {@link NoteRow}. The frontmatter that the CLI writes is shorter. */
export const HEAD_LENGTH = 8000;
const EXCERPT = 180;
const MAX_TAGS = 10;

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"')) return /^"((?:[^"\\]|\\.)*)/.exec(value)![1].replace(/\\(.)/g, "$1");
  if (value.startsWith("'")) return value.slice(1).split("'")[0];
  return value.split(" #")[0].trim();
}

const isDay = (day: string) => /^\d{4}-\d\d-\d\d$/.test(day) && new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8))).toISOString().startsWith(day);

/** Splits a record into its frontmatter and the rest. `cut`: the text can end inside the frontmatter. */
function split(text: string, cut: boolean): { front: string; rest: string } {
  const [, start, after] = /^(\uFEFF?\s*---[ \t]*\r?\n)([\s\S]*)$/.exec(text) ?? [];
  if (!start) return { front: "", rest: text };
  const end = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(after);
  if (end) return { front: after.slice(0, end.index), rest: after.slice(end.index + end[0].length) };
  // Without an end it is frontmatter only when the text stops inside it.
  return cut ? { front: after, rest: "" } : { front: "", rest: text };
}

/** The value of a frontmatter field. Of a line that is there twice, the CLI reads the last. */
const field = (front: string, name: string) => unquote([...front.matchAll(new RegExp(`^${name}:(.*)$`, "gm"))].at(-1)?.[1] ?? "") || null;

/** A frontmatter list, on one line (`[a, b]`) or with a line for each item. */
function list(front: string, name: string): string[] {
  const [, inline, lines] = new RegExp(`^${name}:[ \\t]*(.*)((?:\\r?\\n[ \\t]*- .*)*)`, "m").exec(front) ?? [];
  if (inline === undefined) return [];
  const items = inline.trim() ? inline.trim().replace(/^\[|\]$/g, "").split(",") : lines.split("\n").map((l) => l.trim().replace(/^- /, ""));
  return items.map(unquote).filter(Boolean);
}

/** The lines that Mental adds to a journal entry by itself. */
const ADDED = /^(Via|Head|Paths|Ref|Hop|Against|Track|Resume):[ \t]*(.*)$/;

/** Markdown as one line of plain text. No pattern may look further than its line, because a body can have 1 MiB. */
const flat = (text: string) =>
  text
    .replace(/^#[ \t].*$/m, "")
    .replace(/^(#{2,6}[ \t].*[^\s:.!?])[ \t]*$/gm, "$1:")
    .replace(/^[ \t|:-]+$/gm, "")
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d{1,9}\.)[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
    .replace(/^[ \t]*\||(?<!\\)\|[ \t]*$/gm, "")
    .replace(/(?<!\\)\|/g, " · ")
    .replace(/\\\|/g, "|")
    .replace(/\[([^[\]\n]{0,500})\]\([^()\n]{0,2000}\)/g, "$1")
    .replace(/[`*]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The words around the first of `words` that is in `text`, else its start. */
function around(text: string, words: string[]): string {
  const lower = text.toLowerCase();
  const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0));
  if (!Number.isFinite(at) || at < EXCERPT / 2) return clip(text, EXCERPT);
  const from = text.indexOf(" ", at - EXCERPT / 3) + 1;
  return `…${clip(text.slice(from), EXCERPT)}`;
}

interface Stored {
  key: string;
  kind: string;
  updated_at: number;
}

const HOUR = 60 * 60 * 1000;

/**
 * When a note was written, for the order of a list. A journal entry says only its day and the time on the
 * clock of its author, so the time of its sync counts when that is close to the day.
 */
function writtenAt(at: string, title: string, updatedAt: number): number {
  if (at.length > 10) return Date.parse(at);
  const day = Date.parse(at);
  if (updatedAt > day - 14 * HOUR && updatedAt < day + 38 * HOUR) return updatedAt;
  const [, h = "0", m = "0"] = /^(\d{1,2}):(\d\d)/.exec(title) ?? [];
  return day + +h * HOUR + +m * 60 * 1000;
}

/** The {@link NoteRow} of a record, from its first {@link HEAD_LENGTH} characters or all of them. */
export function noteRow({ key, kind, updated_at }: Stored, head: string, words: string[] = []): NoteRow {
  const stored = new Date(updated_at).toISOString();
  const common = { key, kind };
  if (kind === "hop") {
    const [day, heading = "", ...rest] = head.split("\n");
    const text = rest.filter((l) => !ADDED.test(l) || l.startsWith("Resume:")).join("\n").replace(/^Resume:/m, "Next step:");
    const title = heading.replace(/^#+\s*/, "").trim() || "Journal entry";
    const at = isDay(day) ? day : stored;
    return {
      ...common,
      title,
      status: null,
      at,
      written_at: writtenAt(at, title, updated_at),
      tags: [],
      topic: null,
      excerpt: around(flat(text), words),
    };
  }
  const { front, rest } = split(head, head.length >= HEAD_LENGTH);
  const time = Date.parse(field(front, "timestamp") ?? "");
  const written = Number.isNaN(time) ? updated_at : time;
  return {
    ...common,
    title: field(front, "title") ?? key.slice(key.lastIndexOf("/") + 1).replace(/\.md$/, ""),
    status: field(front, "status"),
    at: new Date(written).toISOString(),
    written_at: written,
    tags: list(front, "tags").slice(0, MAX_TAGS),
    topic: kind === "attention" ? field(front, "kind") : null,
    excerpt: around(flat(rest), words),
  };
}

/** What a search looks through, in lower case: the title, the tags and the text, without the other frontmatter. */
export function searchText(row: NoteRow, body: string): string {
  const text = row.kind === "hop" ? body.split("\n").slice(1).filter((l) => !ADDED.test(l) || l.startsWith("Resume:")).join("\n") : split(body, false).rest;
  return `${row.title}\n${row.tags.join(" ")}\n${text}`.toLowerCase();
}

/** What a page shows of one record. */
export function noteText(kind: string, body: string): NoteText {
  if (kind === "hop") {
    const lines = body.split("\n").slice(2);
    const added = new Map(lines.flatMap((l) => (ADDED.test(l) ? [[ADDED.exec(l)![1], ADDED.exec(l)![2].trim()] as const] : [])));
    return {
      text: lines.filter((l) => !ADDED.test(l)).join("\n").trim(),
      via: added.get("Via") || null,
      paths: (added.get("Paths") ?? "").split(",").map((p) => p.trim()).filter(Boolean),
      resume: added.get("Resume") || null,
    };
  }
  const { front, rest } = split(body, false);
  // The first heading repeats the title.
  return { text: rest.replace(/^\s*#\s.*(?:\r?\n|$)/, "").trim(), via: field(front, "via"), paths: list(front, "paths"), resume: null };
}
