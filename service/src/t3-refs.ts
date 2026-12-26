const THREADS = "https://app.t3.codes/threads/";
const REF_LINE = /^Ref:[ \t]*https:\/\/app\.t3\.codes\/threads\/\S+[ \t]*(?:\r?\n|$)/gm;
/** A link up to its end. Mental encodes its links, so they hold no space, comma, double quote or bracket, but they can hold a `'`. */
const URL_TEXT = String.raw`https://app\.t3\.codes/threads/(?:[^\s,"'\]]|'(?=[^\s,"'\]]))*`;
const LINK = new RegExp(URL_TEXT, "g");
const ITEM = `["']?${URL_TEXT}["']?`;
const LINE_END = String.raw`[ \t]*(?:#[^\n]*)?\r?\n`;
/** A link that is an item of a block list, also on the line after its `-`. */
const BLOCK_ITEM = new RegExp(String.raw`^[ \t]*-[ \t]*(?:\r?\n[ \t]+)?${ITEM}${LINE_END}`, "gm");
/** A link that is an item of a list in brackets, but not the first one. */
const NEXT_ITEM = new RegExp(String.raw`,\s*${ITEM}(?=\s*[,\]])`, "g");
const FIRST_ITEM = new RegExp(String.raw`(\[\s*)${ITEM}\s*(?:,\s*|(?=\]))`, "g");
const ONLY_VALUE = new RegExp(String.raw`^(refs:[ \t]*)${ITEM}(?=${LINE_END})`, "gm");
/** `refs` with nothing in it: the next line that says something is another field, or there is none. */
const EMPTY_REFS = new RegExp(String.raw`^refs:(?:\s*\[\s*\][^\n]*\n|${LINE_END}(?=(?:${LINE_END})*(?:[^\s#\[-]|(?![\s\S]))))`, "m");

/**
 * The body of a record without the T3 thread links that Mental adds: the `Ref:` lines of a journal
 * entry and those in the front matter of a note. A link names a computer and a thread that only its author can open.
 * A link that a person wrote into the text stays.
 *
 * The result for a journal entry (`hop`) is normalized like the CLI does it (`hopIdentity`), so that
 * its hash is the key a teammate's computer works out for it.
 *
 * The CLI does the same for `handoff --share` (`bin/lib/t3.mjs`). Change both together.
 */
export function withoutT3Refs(kind: string, raw: string): string {
  if (!raw.includes(THREADS)) return raw;
  const text = withoutFrontLinks(raw.replace(REF_LINE, ""));
  if (kind !== "hop" || text === raw) return text;
  const [day, heading = "", ...rest] = text.split("\n");
  const body = rest.join("\n").trim();
  // Trimmed to the start of a line, this would turn into a heading or an import mark.
  if (/^(?:## |Via: import )/.test(body)) return `${day}\n${heading}\nRef: T3 Code thread\n${rest.join("\n").trimEnd()}`;
  return `${day}\n${heading}\n${body}`;
}

/**
 * A front matter without its T3 thread links. Every one goes, in any field and any form: an item of a
 * list as a whole, and a link inside other text by name. So no form that nobody thought of keeps its link.
 */
function withoutFrontLinks(text: string): string {
  const front = /^\uFEFF?\s*---[ \t]*\r?\n[\s\S]*?\n(?=---[ \t]*(?:\r?\n|$))/.exec(text)?.[0];
  if (!front?.includes(THREADS)) return text;
  const left = front.replace(BLOCK_ITEM, "").replace(NEXT_ITEM, "").replace(FIRST_ITEM, "$1").replace(ONLY_VALUE, "$1").replace(LINK, "T3 Code thread");
  const rest = left.replace(EMPTY_REFS, "");
  // Two fences with nothing between them are no front matter.
  return (/^\uFEFF?\s*---\s*$/.test(rest) ? left : rest) + text.slice(front.length);
}
