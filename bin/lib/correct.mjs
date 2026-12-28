/**
 * Finds places that still repeat what a newer decision or note replaced: other records, and the text
 * documents in the repository. It only looks. History stays as it is: journals, retired and closed
 * records, and changelogs say what was true then.
 */
import { lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isInsideDir, runGit } from "./git.mjs";
import { listConcepts, looseTokens } from "./index.mjs";
import { redact } from "./jev-assist.mjs";
import { parseFrontmatter } from "./okf.mjs";
import { isStale } from "./supersede.mjs";

const DOCS = ["*.md", "*.mdx", "*.mdc", "*.markdown", "*.txt", "*.rst", "*.adoc"];
const HISTORY_DOC = /^(?:changelog|changes|history|news|releases?|license|licence|copying|notice)\b/i;
const MAX_DOC_BYTES = 1024 * 1024;
const LINE_CHARS = 200;
/** Most words a new title may have dropped for the old one to be searched word by word. */
const MAX_WORDS = 4;
/** A line that says the old thing is over is right as it is. */
const PAST =
  /\b(?:used to|no longer|not any ?more|formerly|previously|earlier|originally|replaced|replaces|superseded?s?|instead of|rather than|moved (?:away )?from|migrated from|switched from|until|before|was|were|dropped|removed|deprecated|legacy|obsolete)\b/i;

/**
 * @typedef {{ phrase: string } | { words: string[], subject: string[], title: string }} OldClaim
 *   Exact words, or the title of a replaced record: `words` are the ones that the new title dropped,
 *   `subject` the ones that both titles share.
 * @typedef {{ where: "record" | "doc", path: string, line: number, text: string }} Spot
 */

/**
 * Old claims read from the titles of the records that `record` replaced. A title that lost many
 * words says several things, and no word search can tell which one is wrong now.
 * @param {ReturnType<typeof listConcepts>} concepts
 * @param {{ path: string, title: string }} record
 * @returns {{ claims: OldClaim[], unclear: string[] }} `unclear` holds the titles that need `--was`.
 */
export function claimsOfReplaced(concepts, record) {
  const now = new Set(looseTokens(record.title));
  const all = concepts
    .filter((c) => isStale(c.status) && parseFrontmatter(readFileSync(c.abs, "utf8")).data.superseded_by === record.path)
    .map((c) => {
      const old = looseTokens(c.title);
      return { words: old.filter((t) => !now.has(t)), subject: old.filter((t) => now.has(t)), title: c.title };
    })
    .filter((c) => c.words.length > 0);
  return { claims: all.filter((c) => c.words.length <= MAX_WORDS), unclear: all.filter((c) => c.words.length > MAX_WORDS).map((c) => c.title) };
}

/**
 * Finds exact words: not from the middle of a word, and no number that goes on.
 * @param {string} phrase in lower case
 */
function phrasePattern(phrase) {
  const text = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Some scripts put no spaces between words, so only a Latin letter or a digit has a clear start.
  return new RegExp(`${/^[a-z\d]/.test(phrase) ? "(?<![a-z\\d])" : ""}${text}${/\d$/.test(phrase) ? "(?!\\d)" : ""}`);
}

/** @param {string} line @param {string} around text that names the topic of the line: path, title and heading */
function repeats(line, around, claims) {
  const plain = line.toLowerCase().replace(/[`*_]/g, "").replace(/\s+/g, " ");
  const has = (list, t) => list.some((w) => w.startsWith(t));
  // One line of Markdown can be a whole paragraph, and words from both ends of it say nothing together.
  const sentences = line.split(/(?<=[.!?;|])\s+/).map(looseTokens);
  return claims.some((c) => {
    if ("phrase" in c) return phrasePattern(c.phrase).test(plain);
    if (!sentences.some((s) => c.words.filter((t) => has(s, t)).length >= Math.min(c.words.length, 3))) return false;
    // A dropped word such as `sqlite` alone is about anything. With the subject it is about this.
    const context = [...sentences.flat(), ...looseTokens(around)];
    return c.subject.length === 0 || c.subject.some((t) => has(context, t));
  });
}

/**
 * @param {{
 *   root: string, record: { path: string, title: string }, claims: OldClaim[],
 *   gitRoot?: string | null, env?: NodeJS.ProcessEnv,
 * }} o
 * @returns {{ claims: Spot[], past: Spot[], history: number, docs: number, notRead: string[] }} `claims` still say the old
 *   thing, `past` seem to say that it is over, `history` counts lines in files that must stay,
 *   `notRead` names the documents that are too large.
 */
export function findRepeats({ root, record, claims, gitRoot = null, env = process.env }) {
  const out = { claims: /** @type {Spot[]} */ ([]), past: /** @type {Spot[]} */ ([]), history: 0, docs: 0, notRead: /** @type {string[]} */ ([]) };
  const scan = ({ where, path, title, text, history }) => {
    let heading = "";
    let related = false;
    /** A record holds its title up to three times: `title`, `description` and the heading. */
    const said = new Set();
    let inHead = where === "record" && text.startsWith("---");
    for (const [i, raw] of text.split(/\r?\n/).entries()) {
      if (inHead) {
        if (i > 0 && raw === "---") inHead = false;
        if (!/^(?:title|description):/.test(raw)) continue;
      }
      if (/^#{1,6} /.test(raw)) {
        heading = raw;
        related = where === "record" && /^## Related\b/.test(raw);
      }
      // Links to the replaced record carry its title on purpose.
      if (related || !raw.trim() || !repeats(raw, `${path} ${title} ${heading}`, claims)) continue;
      const key = raw.replace(/^(?:title|description):\s*|^#+\s*|^"|"$/g, "").replace(/^"|"$/g, "");
      if (said.has(key)) continue;
      said.add(key);
      if (history) out.history++;
      else (PAST.test(raw) ? out.past : out.claims).push({ where, path, line: i + 1, text: redact(raw).slice(0, LINE_CHARS) });
    }
  };
  for (const c of listConcepts(root)) {
    if (c.path === record.path) continue;
    const history = c.type === "Journal" || isStale(c.status) || c.status === "resolved";
    scan({ where: "record", path: c.path, title: c.title, text: readFileSync(c.abs, "utf8"), history });
  }
  if (gitRoot) {
    const listed = runGit(gitRoot, ["ls-files", "-z", "--", ...DOCS], { env });
    for (const path of listed.status === 0 ? listed.stdout.split("\0").filter(Boolean) : []) {
      const abs = join(gitRoot, path);
      if (isInsideDir(root, abs)) continue;
      let text;
      try {
        const st = lstatSync(abs);
        // A link can lead out of the repository. The file it names is in the list itself when it does not.
        if (!st.isFile()) continue;
        if (st.size > MAX_DOC_BYTES) {
          out.notRead.push(path);
          continue;
        }
        text = readFileSync(abs, "utf8");
        if (text.includes("\0")) continue;
      } catch {
        continue; // deleted in the worktree
      }
      out.docs++;
      scan({ where: "doc", path, title: "", text, history: HISTORY_DOC.test(basename(path)) });
    }
  }
  return out;
}
