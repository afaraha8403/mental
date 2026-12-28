/**
 * Finds sentences in finished work that look like lasting facts: rules, limits and surprises that the
 * next person needs, and that nobody will look for in an old journal day. It only proposes. The agent
 * decides which ones become notes.
 */
import { splitLines } from "./extract.mjs";
import { listConcepts, looseTokens } from "./index.mjs";
import { redact } from "./jev-assist.mjs";
import { journalHops } from "./okf.mjs";
import { itemTimeMs } from "./paging.mjs";
import { isStale } from "./supersede.mjs";

const TITLE_CHARS = 80;
const CONTEXT_CHARS = 600;
/** Lowest score worth a look. One lasting word alone is not enough. */
const MIN_SCORE = 3;
/** Above this share of its words in one note or decision, a sentence is already recorded. */
const KNOWN_SHARE = 0.7;
/** One long hop must not fill the whole list. */
const PER_SOURCE = 2;

/** @typedef {{ path: string, from: string, text: string, time: number }} Source `from` says in words where the text comes from. */

/** Words that make a sentence a fact about how something works, with how much each one says. */
const LASTING = [
  [3, /\b(?:always|never|only (?:when|if|works?|on|in|for|after)|must(?: not)?|cannot|can't|does(?: not|n't)|do(?: not|n't)|is not|isn't|are not|aren't|won't|will not)\b/i],
  [3, /\b(?:surpris\w+|turns? out|gotcha|beware|note that|root cause|it is not)\b/i],
  [2, /\b(?:because|so that|unless|otherwise|instead of|even (?:when|if|though)|by default|silently|limits?|limited|requires?|needs?|depends? on|means|ignores?|refuses?|rejects?|returns?|treats?|counts?|still (?!open|waiting|needs?\b)\w+s)\b/i],
  [1, /\b\d+(?:\.\d+)? ?(?:ms|s|seconds?|minutes?|hours?|days?|KB|MB|GB|bytes|characters|%)(?!\w)/i],
  [1, /`[^`]+`|\b\w+\(\)|\b[A-Z][a-z]+[A-Z]\w*|\b[A-Z]{3,}\b|\b[\w-]+\.(?:m?js|ts|json|md|ya?ml|toml|sql|sh|py)\b/],
];

/** Signs of a report about one day, which is what the journal is for. */
const PASSING = [
  [3, /^(?:fixed|added|merged|released|shipped|wrote|built|updated|moved|removed|ran|tested|checked|committed|pushed|deployed|reviewed|started|finished|renamed|changed|made|resume|next|then|now|also|done|found|decide|solve|should|check|confirm|verify|ask|rule changed)\b/i],
  [3, /\b(?:today|yesterday|tomorrow|tonight|this (?:session|turn|chat|hop|week|morning)|so far|not yet|still (?:open|waiting|needs?)|waiting (?:for|on)|to do|todo|next step|pending|in progress)\b/i],
  [2, /\b(?:was|were|had been|has been|have been)\b/i],
  [2, /\b(?:I|we|he|she) \w+ed\b/],
  [2, /\bv?\d+\.\d+\.\d+\b|#\d+\b|\bPR \d+|\b[0-9a-f]{7,40}\b|\b\d+\/\d+\b|\b\d{4}-\d{2}-\d{2}\b/],
  [2, /\?$/],
];

/** @param {string} sentence */
export function lastingScore(sentence) {
  const sum = (table) => table.reduce((n, [weight, re]) => n + (re.test(sentence) ? weight : 0), 0);
  return sum(LASTING) - sum(PASSING);
}

/** @param {ReturnType<typeof listConcepts>} concepts @returns {Source[]} */
function sourcesOf(concepts) {
  return concepts.flatMap((c) => {
    if (c.type === "Attention" && c.status === "resolved") {
      const text = c.body.replace(/^#\s+.+$/m, "").replace(/^## Related\b[\s\S]*$/m, "");
      return [{ path: c.path, from: `closed ${c.kind || "item"} "${c.title}"`, text, time: itemTimeMs(c) }];
    }
    if (c.type !== "Journal") return [];
    return journalHops(c.body).map((h) => ({
      path: c.path,
      from: `${c.path.slice(8, 18)} "${h.title}"`,
      text: h.body.replace(/^[A-Z][a-z]+: .*$/gm, ""),
      time: itemTimeMs(c),
    }));
  });
}

/**
 * Sentences worth a note, best first.
 * @param {{ root: string, sinceMs: number, limit: number, judged: (item: import("./plan.mjs").Proposal) => boolean }} o
 *   `judged` tells whether the agent already decided about a proposal.
 * @returns {{ items: import("./plan.mjs").Proposal[], choices: { type: string[], tag: string[] }, note: string }}
 */
export function distillItems({ root, sinceMs, limit, judged }) {
  const concepts = listConcepts(root);
  const known = concepts
    .filter((c) => (c.type === "Note" || c.type === "Decision") && !isStale(c.status))
    .map((c) => new Set(looseTokens(`${c.title} ${c.body}`)));
  const isKnown = (words) => known.some((k) => words.filter((w) => k.has(w)).length / words.length >= KNOWN_SHARE);

  const sources = sourcesOf(concepts).filter((s) => s.time >= sinceMs);
  const seen = new Set();
  const found = sources.flatMap((s) =>
    splitLines(s.text)
      .map((sentence) => sentence.replace(/^\(\d+\)\s*/, ""))
      .map((line) => ({ line, score: lastingScore(line), words: looseTokens(line) }))
      .filter(({ line, score, words }) => {
        if (score < MIN_SCORE || words.length < 4 || seen.has(line) || isKnown(words)) return false;
        seen.add(line);
        return true;
      })
      .map(({ line, score }) => ({ s, score, item: proposal(s, line) }))
      .filter(({ item }) => !judged(item))
      .sort((a, b) => b.score - a.score)
      .slice(0, PER_SOURCE),
  );
  found.sort((a, b) => b.score - a.score || b.s.time - a.s.time);
  const tags = new Map();
  for (const t of concepts.flatMap((c) => (c.type === "Journal" ? [] : c.tags))) tags.set(t, (tags.get(t) ?? 0) + 1);
  return {
    items: found.slice(0, limit).map((f) => f.item),
    choices: { type: ["note", "decision"], tag: [...tags].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([t]) => t) },
    note: `Read ${sources.length} journal entries and closed items.`,
  };
}

/** @param {Source} s @param {string} line @returns {import("./plan.mjs").Proposal} */
function proposal(s, line) {
  return {
    op: "record",
    type: "note",
    title: line.slice(0, TITLE_CHARS),
    body: line,
    tag: "",
    from: [s.path],
    why: redact(s.from),
    context: redact(s.text).slice(0, CONTEXT_CHARS),
  };
}
