/**
 * Jev-assisted helpers (search recovery, similar-to, link suggestions).
 *
 * Shape of every helper: free pre-filter proposes candidates, Jev gates each with a Noul,
 * the result is advisory. Failure of Jev (network, auth, timeout) returns the baseline
 * behaviour. Nothing here writes a file except `applyLinks`, which only runs on `relink --apply`.
 */
import { readFileSync } from "node:fs";
import { writeAtomic } from "./atomic.mjs";
import { listConceptHeads, listConcepts, searchBundle, tokenizeQuery, extractLinks, linkTo, looseTokens } from "./index.mjs";
import { THRESHOLDS, choice, pick } from "./jev.mjs";
import { redactForModel, SECRETISH as SECRETISH_PATTERN } from "./redact.mjs";

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "are", "was", "not", "but", "you", "all", "can",
  "has", "have", "will", "its", "our", "your", "use", "using", "new", "add", "fix", "mental",
]);
const SEARCH_CANDIDATES = 12;
const BROAD_CANDIDATES = 24;
const SIMILAR_CANDIDATES = 8;
const LINK_CANDIDATES = 10;
const BODY_CHARS = 500;

/** @param {string} s */
export function oneLine(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

/** Known credential shapes and high-entropy runs. Slugs and paths stay. */
export function redact(s) {
  return redactForModel(oneLine(s));
}

/** Loose pre-filter only. A hit means "worth asking", never "is a secret". */
export const SECRETISH = SECRETISH_PATTERN;

/** @param {string} s */
export function sigTokens(s) {
  return [
    ...new Set(
      tokenizeQuery(String(s || "").toLowerCase()).filter((t) => t.length >= 4 && !STOP.has(t)),
    ),
  ];
}

/** @param {string} a @param {string} b @param {number} max */
function withinEdits(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return false;
    prev = cur;
  }
  return prev[b.length] <= max;
}

/** Non-journal concepts: journal files are append-only history, not subjects. */
function subjects(root) {
  return listConcepts(root).filter((c) => c.type !== "Journal");
}

/**
 * Free query variants: bundle words within a typo of a query word, or sharing a stem prefix.
 * @param {ReturnType<typeof listConcepts>} concepts
 * @param {string[]} tokens
 */
export function queryVariants(concepts, tokens) {
  const vocab = new Set();
  for (const c of concepts) {
    for (const t of sigTokens(`${c.title} ${c.description} ${c.tags.join(" ")}`)) vocab.add(t);
  }
  const out = new Set();
  for (const t of tokens) {
    if (t.length < 4) continue;
    const maxEdits = t.length >= 8 ? 2 : 1;
    const stem = t.length >= 6 ? t.slice(0, 5) : "";
    for (const w of vocab) {
      if (w === t) continue;
      if ((stem && w.startsWith(stem)) || withinEdits(t, w, maxEdits)) out.add(w);
    }
  }
  return [...out];
}

/**
 * What the model reads of one record. Redacted before the cut, because half a key no longer looks like one.
 * @param {{ title: string, description?: string, body?: string }} c
 * @param {(text: string) => string} [clean]
 */
function brief(c, clean = redact) {
  return {
    title: clean(c.title),
    description: clean(c.description || "") || undefined,
    excerpt: clean(c.body || "").slice(0, BODY_CHARS) || undefined,
  };
}

/**
 * #64: when a search finds nothing, widen it for free and let Jev gate each candidate.
 * Returns null when there is nothing to offer or Jev is unavailable (baseline behaviour wins).
 *
 * @param {{ jev: { gate: Function }, root: string, id: string | null, home: string | null, env: NodeJS.ProcessEnv,
 *   queries: string[], filters: { type?: string, status?: string, tag?: string, kind?: string } }} o
 */
export async function recoverSearch({ jev, root, id, home, env, queries, filters }) {
  const concepts = subjects(root);
  const base = [...new Set(queries.flatMap((q) => tokenizeQuery(q.toLowerCase())))];
  const variants = queryVariants(concepts, base.filter((t) => t.length >= 4));
  const widened = [...new Set([...base, ...variants])];
  if (widened.length === 0) return null;
  const found = searchBundle({ root, id, home, env, q: widened.join(" "), any: true, limit: SEARCH_CANDIDATES, ...filters });
  let cand = found.hits.filter((h) => h.type !== "Journal").slice(0, SEARCH_CANDIDATES);
  let broad = false;
  if (cand.length === 0) {
    // No word overlap at all: let the model read the freshest files instead. This is the only way to find
    // a paraphrase ("auth" vs "login"), so it stays small and respects the same filters.
    const lc = (s) => String(s || "").toLowerCase();
    cand = concepts
      .filter((c) => (!filters.type || lc(c.type) === lc(filters.type)) && (!filters.status || lc(c.status) === lc(filters.status)))
      .filter((c) => (!filters.tag || c.tags.map(lc).includes(lc(filters.tag))) && (!filters.kind || lc(c.kind) === lc(filters.kind)))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, BROAD_CANDIDATES)
      .map((c) => ({ path: c.path, type: c.type, title: c.title, snippet: "" }));
    broad = true;
  }
  if (cand.length === 0) return null;

  const byPath = new Map(concepts.map((c) => [c.path, c]));
  const state = {
    query: queries.join(" | "),
    candidates: Object.fromEntries(
      cand.map((h, i) => {
        const c = byPath.get(h.path);
        return [`c${i}`, c ? brief(c, jev.clean) : { title: h.title }];
      }),
    ),
  };
  const questions = Object.fromEntries(
    cand.map((_, i) => [
      `c${i}`,
      `Would someone searching for \`query\` want to see \`candidates.c${i}\`? Answer yes if it covers the same subject even when worded differently.`,
    ]),
  );
  const r = await jev.gate(state, questions);
  if (!r.ok && Object.values(r.scores).every((s) => s == null)) return { ok: false, reason: r.reason || "unavailable", hits: [], variants };
  const hits = cand
    .map((h, i) => ({ ...h, score: r.scores[`c${i}`] }))
    .filter((h) => typeof h.score === "number" && h.score >= (broad ? THRESHOLDS.similar : THRESHOLDS.relevant))
    .sort((a, b) => b.score - a.score);
  return { ok: true, hits, variants, broad };
}

/**
 * #64: before a write, find existing files the new title+body probably duplicates.
 * Exact title matches are updates, not duplicates.
 *
 * @param {{ jev: { gate: Function }, root: string, title: string, body?: string, type?: string }} o
 * @returns {Promise<Array<{ path: string, type: string, title: string, score: number }>>}
 */
export async function findSimilar({ jev, root, title, body = "" }) {
  const want = sigTokens(title);
  if (want.length === 0) return [];
  const norm = title.trim().toLowerCase();
  const scored = [];
  for (const c of subjects(root)) {
    if (c.title.trim().toLowerCase() === norm) continue;
    if (c.status === "superseded" || c.status === "obsolete") continue;
    const have = new Set(sigTokens(`${c.title} ${c.description}`));
    const shared = want.filter((t) => have.has(t)).length;
    if (shared === 0) continue;
    scored.push({ c, rank: shared / Math.min(want.length, have.size || 1) + shared * 0.1 });
  }
  scored.sort((a, b) => b.rank - a.rank);
  const cand = scored.slice(0, SIMILAR_CANDIDATES).map((s) => s.c);
  if (cand.length === 0) return [];
  const state = {
    new: brief({ title, body }, jev.clean),
    candidates: Object.fromEntries(cand.map((c, i) => [`c${i}`, brief(c, jev.clean)])),
  };
  const criteria = Object.fromEntries([
    ...cand.map((_, i) => [`c${i}`, null]),
    ["none", "none of the candidates records the same thing"],
  ]);
  const r = await jev.decide(state, {
    dup: choice(
      "Which candidate already records essentially the same thing as `new`, so the author should update it instead of adding another? Answer none if no candidate is the same.",
      criteria,
    ),
  });
  const a = r.answers?.dup;
  const picked = a ? pick(a, THRESHOLDS.similar) : null;
  const m = picked && /^c(\d+)$/.exec(picked);
  const c = m ? cand[Number(m[1])] : null;
  if (!c) return [];
  return [{ path: c.path, type: c.type, title: c.title, score: a.confidence }];
}

/** Share of title words two records must have in common to look like the same record. */
const TWIN_SHARE = 0.35;
/** Attention items are follow-ups. One that is worded like a decision is normal, not a duplicate. */
const TWIN_TYPES = { attention: ["Attention"], park: ["Attention"], decide: ["Decision", "Note"], note: ["Decision", "Note"] };

/** @param {string} title */
const titleWords = (title) => new Set(looseTokens(title).filter((t) => !STOP.has(t)));

/**
 * Records whose title says nearly the same as a new title. Needs no model. Returns nothing when the
 * title already exists, because that write is an update.
 * @param {{ root: string, kind: string, title: string }} o `kind` is the command that writes.
 * @returns {Array<{ path: string, type: string, title: string, status: string, score: number }>}
 */
export function titleTwins({ root, kind, title }) {
  const types = TWIN_TYPES[kind];
  const want = titleWords(title);
  if (!types || want.size < 2) return [];
  const norm = title.trim().toLowerCase();
  const pool = listConceptHeads(root).filter((c) => types.includes(c.type));
  if (pool.some((c) => c.title.trim().toLowerCase() === norm)) return [];
  return pool
    .filter((c) => c.status !== "superseded" && c.status !== "obsolete")
    .map((c) => {
      const have = titleWords(c.title);
      const shared = [...want].filter((t) => have.has(t)).length;
      return { path: c.path, type: c.type, title: c.title, status: c.status, shared, score: shared / (want.size + have.size - shared) };
    })
    .filter((c) => c.shared >= 2 && c.score >= TWIN_SHARE)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ shared, ...c }) => c);
}

/** @param {string} a @param {string} b */
function linked(a, b, srcA, srcB) {
  return extractLinks(srcA, a).some((l) => l.dest === srcB) || extractLinks(srcB, b).some((l) => l.dest === srcA);
}

export const RELATIONS = {
  related: "same thread of work or topic, no stronger relationship",
  supports: "gives evidence or reasoning that backs the file",
  supersedes: "replaces or overrules the file, which is now out of date",
  contradicts: "conflicts with the file without replacing it",
  depends_on: "the file builds on it or cannot work without it",
};

/**
 * Label each kept row with how the candidate relates to the file. Advisory: any failure or low
 * confidence leaves the row as plain `related`, so this never drops a link.
 * @param {{ decide?: Function }} jev
 */
async function typeLinks(jev, state, cand, rows) {
  for (const row of rows) row.relation = "related";
  if (rows.length === 0 || typeof jev.decide !== "function") return;
  const idx = new Map(cand.map((c, i) => [c.path, i]));
  const questions = Object.fromEntries(
    rows.map((row) => [
      `r${idx.get(row.path)}`,
      choice(`How does \`candidates.c${idx.get(row.path)}\` relate to \`file\`?`, RELATIONS),
    ]),
  );
  try {
    const r = await jev.decide(state, questions);
    for (const row of rows) {
      const a = r.answers?.[`r${idx.get(row.path)}`];
      const rel = a ? pick(a, THRESHOLDS.pick) : null;
      if (rel && Object.hasOwn(RELATIONS, rel)) row.relation = rel;
    }
  } catch {
    /* labels are optional */
  }
}

/**
 * #65: files that probably relate to `target` but are not linked yet.
 * Propose at >= link, maybe at >= linkMaybe, silent below.
 *
 * @param {{ jev: { gate: Function }, root: string, path: string }} o
 * @returns {Promise<{ ok: boolean, reason?: string, proposed: Array<{ path: string, type: string, title: string, score: number }>, maybe: Array<{ path: string, type: string, title: string, score: number }> }>}
 */
export async function suggestLinks({ jev, root, path }) {
  const empty = { ok: true, proposed: [], maybe: [] };
  const all = subjects(root);
  const target = all.find((c) => c.path === path);
  if (!target) return empty;
  const cand = linkCandidates(all, target).slice(0, LINK_CANDIDATES).map((s) => s.c);
  if (cand.length === 0) return empty;

  const state = {
    file: { type: target.type, ...brief(target, jev.clean) },
    candidates: Object.fromEntries(cand.map((c, i) => [`c${i}`, { type: c.type, ...brief(c, jev.clean) }])),
  };
  const questions = Object.fromEntries(
    cand.map((_, i) => [
      `c${i}`,
      `Does \`candidates.c${i}\` have a direct relationship to \`file\` (decided because of it, blocks it, same thread of work, supersedes it, or is evidence for it) rather than merely sharing a topic?`,
    ]),
  );
  const r = await jev.gate(state, questions);
  const rows = cand
    .map((c, i) => ({ path: c.path, type: c.type, title: c.title, score: r.scores[`c${i}`] }))
    .filter((s) => typeof s.score === "number" && s.score >= THRESHOLDS.linkMaybe)
    .sort((a, b) => b.score - a.score);
  await typeLinks(jev, state, cand, rows);
  return {
    ok: r.ok,
    reason: r.reason,
    proposed: rows.filter((s) => s.score >= THRESHOLDS.link),
    maybe: rows.filter((s) => s.score < THRESHOLDS.link),
  };
}

/**
 * Records that share enough with `target` to ask about a link, best first. Linked ones are left out.
 * @param {ReturnType<typeof listConcepts>} all
 * @param {ReturnType<typeof listConcepts>[number]} target
 */
function linkCandidates(all, target) {
  const tTags = new Set(target.tags.map((t) => t.toLowerCase()));
  const tTokens = new Set(sigTokens(`${target.title} ${target.description}`));
  const tBody = new Set(sigTokens(target.body.slice(0, BODY_CHARS)));
  const scored = [];
  for (const c of all) {
    if (c.path === target.path) continue;
    if (linked(target.body, c.body, target.path, c.path)) continue;
    const tags = c.tags.filter((t) => tTags.has(t.toLowerCase()));
    const words = sigTokens(`${c.title} ${c.description}`).filter((t) => tTokens.has(t));
    const body = sigTokens(c.body.slice(0, BODY_CHARS)).filter((t) => tBody.has(t));
    const sameAgainst = target.against && c.against === target.against ? 1 : 0;
    const rank = tags.length * 2 + words.length + body.length / 2 + sameAgainst;
    if (rank >= 2) scored.push({ c, rank, shared: [...new Set([...tags, ...words, ...body])] });
  }
  return scored.sort((a, b) => b.rank - a.rank || b.c.mtime - a.c.mtime);
}

/** An agent reads both files of every pair, so it gets fewer of them than the model. */
const PLAN_LINKS = 5;

/**
 * Pairs of records that may belong together, for an agent to judge. Needs no model.
 * @param {{ root: string, paths: string[] }} o
 * @returns {Array<{ op: "link", path: string, to: string, relation: string, why: string }>}
 */
export function linkItems({ root, paths }) {
  const all = subjects(root);
  const seen = new Set();
  return paths.flatMap((path) => {
    const target = all.find((c) => c.path === path);
    if (!target) return [];
    return linkCandidates(all, target)
      .filter(({ c }) => c.status !== "superseded" && c.status !== "obsolete" && !seen.has([path, c.path].sort().join("\n")))
      .slice(0, PLAN_LINKS)
      .map(({ c, shared }) => {
        seen.add([path, c.path].sort().join("\n"));
        return { op: /** @type {const} */ ("link"), path, to: c.path, relation: "related", why: `shared: ${shared.slice(0, 6).join(", ")}` };
      });
  });
}

/**
 * Append accepted links as ordinary markdown. Caller reindexes.
 * @param {string} abs file to edit
 * @param {string} src bundle-relative path of that file
 * @param {Array<{ path: string, title: string, relation?: string, label?: string }>} links `label` overrides the relation word (e.g. "superseded by").
 */
export function applyLinks(abs, src, links) {
  let text = readFileSync(abs, "utf8");
  const have = new Set(extractLinks(src, text).map((l) => l.dest));
  const fresh = links.filter((l) => !have.has(l.path));
  if (fresh.length === 0) return 0;
  const bullets = fresh
    .map((l) => {
      const rel = l.label
        ? `${l.label}: `
        : l.relation && l.relation !== "related" && Object.hasOwn(RELATIONS, l.relation)
          ? `${l.relation}: `
          : "";
      return `- ${rel}[${l.title.replace(/[[\]\\]/g, "").trim()}](${linkTo(src, l.path)})`;
    })
    .join("\n");
  const headings = [...text.matchAll(/^## .*$/gm)];
  const idx = headings.findIndex((h) => /^## Related\b/.test(h[0]));
  if (idx >= 0) {
    const next = headings[idx + 1];
    const end = next ? next.index : text.length;
    const section = text.slice(headings[idx].index, end).replace(/\s*$/, "");
    const tail = next ? `\n\n${text.slice(end)}` : "\n";
    text = `${text.slice(0, headings[idx].index)}${section}\n${bullets}${tail}`;
  } else {
    text = `${text.replace(/\s*$/, "\n")}\n## Related\n\n${bullets}\n`;
  }
  writeAtomic(abs, text);
  return fresh.length;
}
