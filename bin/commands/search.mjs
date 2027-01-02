/**
 * `mental search` — query the derived index (sqlite) or scan OKF files.
 */
import { resolveBundle } from "../lib/resolve.mjs";
import { resolveScope } from "../lib/scope.mjs";
import { collectBlendedCandidates, looseTokens, mergeSearchResults, rankBlendedPool, searchBundle, tokenizeQuery } from "../lib/index.mjs";
import { printResult, EXIT_USAGE } from "../lib/output.mjs";
import { getJev, jevHint, formatJevHint } from "../lib/jev.mjs";
import { recoverSearch } from "../lib/jev-assist.mjs";
import { rerankHits } from "../lib/rerank.mjs";
import { isStale, supersededByMap } from "../lib/supersede.mjs";
import { checkRecordEvidenceLocal, detectUnlinkedSupersessions } from "../lib/evidence.mjs";
import { primeBundleMeta, tryReadConcept, withBundleMeta } from "../lib/meta-cache.mjs";
import { trustFields, trustLabel } from "../lib/trust.mjs";
import { pageMeta, parseDateWindow, parsePaging } from "../lib/paging.mjs";

/**
 * Stale notes/decisions stay findable but rank after current ones and say what replaced them.
 * Works across single-project and `--all-projects` results. An explicit `--status superseded|obsolete`
 * filter keeps its own order. Fields are additive.
 */
function demoteStaleHits(targets, hits, statusFilter) {
  let annotated = hits;
  if (hits.some((h) => isStale(h.status))) {
    const roots = new Map(targets.filter((t) => t.root).map((t) => [t.id ?? null, t.root]));
    /** @type {Map<string, any[]>} */
    const byRoot = new Map();
    for (const h of hits) {
      if (!isStale(h.status)) continue;
      const r = roots.get(h.project ?? null);
      if (!r) continue;
      const list = byRoot.get(r);
      if (list) list.push(h);
      else byRoot.set(r, [h]);
    }
    /** @type {Map<string, string>} */
    const supByKey = new Map();
    for (const [r, group] of byRoot) {
      const map = supersededByMap(r, group);
      for (const h of group) {
        if (map.has(h.path)) supByKey.set(`${h.project ?? ""}:${h.path}`, map.get(h.path));
      }
    }
    annotated = hits.map((h) => {
      const by = supByKey.get(`${h.project ?? ""}:${h.path}`);
      return by ? { ...h, supersededBy: by } : h;
    });
  }
  if (isStale(statusFilter)) return annotated;
  const current = [];
  const maybeSup = [];
  const retired = [];
  for (const h of annotated) {
    if (isStale(h.status)) retired.push(h);
    else if (h.possibleSupersession) maybeSup.push(h);
    else current.push(h);
  }
  return [...current, ...maybeSup, ...retired];
}

/**
 * Adds age, confirmation/trust state, unlinked-supersession flags, and local evidence warnings
 * for the records on this page. Never runs network checks.
 */
function withTrustAndEvidence(targets, hits, { home, env, gitRoot = null }) {
  return withBundleMeta({ home, env }, () => {
    const roots = new Map(targets.filter((t) => t.root).map((t) => [t.id ?? null, t.root]));
    const rootFor = (h) => roots.get(h.project ?? null);
    for (const r of new Set(roots.values())) {
      const rels = hits
        .filter((h) => rootFor(h) === r && !h.path.includes("#"))
        .map((h) => h.path);
      if (rels.length) primeBundleMeta(r, rels);
    }
    /** @type {Map<string, ReturnType<typeof detectUnlinkedSupersessions>>} */
    const unlinkedByRoot = new Map();
    const getUnlinked = (r) => {
      if (!unlinkedByRoot.has(r)) unlinkedByRoot.set(r, detectUnlinkedSupersessions(r));
      return unlinkedByRoot.get(r);
    };
    const evidenceCache = {
      fileText: new Map(),
      gitChanged: new Map(),
      gitOrigin: new Map(),
      gitCommits: new Map(),
      gitReverts: new Map(),
      gitPrMerges: new Map(),
    };
    return hits.map((h) => {
      const r = rootFor(h);
      const basePath = String(h.path || "").split("#")[0];
      const isMarkable = /^(notes|decisions)\//.test(basePath);
      const c = r ? tryReadConcept(r, basePath) : null;
      const tf = trustFields({
        staleAfter: isMarkable ? c?.data.stale_after : undefined,
        trust: isMarkable ? c?.trust : null,
        timestamp: c?.data.timestamp ?? h.timestamp,
        mtime: h.mtime,
        verified: isMarkable ? c?.data.verified : undefined,
        type: c?.data.type ?? h.type,
        path: basePath,
      });
      /** @type {Record<string, unknown>} */
      const next = { ...h, ...tf };
      if (r && isMarkable && !isStale(h.status)) {
        const sup = getUnlinked(r).byOld.get(basePath);
        if (sup) next.possibleSupersession = sup;
      }
      if (c && gitRoot && targets.length === 1 && !isStale(h.status) && h.status !== "resolved") {
        const dependsOn = Array.isArray(c.data.depends_on) ? c.data.depends_on.map(String) : [];
        const refs = Array.isArray(c.data.refs) ? c.data.refs.map(String) : [];
        const warnings = checkRecordEvidenceLocal(
          {
            dependsOn,
            refs,
            head: c.data.head ? String(c.data.head) : "",
            verified: c.data.verified,
            claimValues: c.claimValues ?? null,
            bodyFiles: c.bodyFiles ?? [],
          },
          { gitRoot, env, cache: evidenceCache },
        );
        if (warnings.length) next.evidenceWarnings = warnings;
      }
      return next;
    });
  });
}

/** Page size of a second try with loose words. A weak list must stay short. */
const LOOSE_LIMIT = 10;

/**
 * The snippet on one line, without the title that the line above it shows.
 *
 * The indexed text of a record is its title, description, tags and body, and the body starts with
 * the title again. So a match in the title can give a snippet that holds nothing but titles.
 * @param {{ title: string, description?: string, tags?: string[], snippet?: string }} h
 */
function snippetLine({ title, description, tags, snippet }) {
  const flat = (/** @type {unknown} */ s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const name = flat(title);
  const about = flat(description);
  const topics = flat((tags ?? []).join(" "));
  let text = flat(snippet);
  const heading = text.indexOf(`# ${name} `);
  if (heading >= 0) return text.slice(heading + name.length + 3);
  const inner = text.replace(/^…|…$/g, "").trim();
  if ([name, about, topics, `# ${name}`].filter(Boolean).join(" ").includes(inner)) return about === name ? "" : about;
  for (const part of [name, about, topics]) {
    if (part && text.startsWith(`${part} `)) text = text.slice(part.length + 1);
  }
  return text;
}

function emptyFound(q, any) {
  const tokens = tokenizeQuery(String(q).trim().toLowerCase());
  return { backend: "scan", hits: [], total: 0, tokens, op: any ? "or" : "and" };
}

export function cmdSearch(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const paging = parsePaging(args.flags);
  if (!paging.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: paging.message });
    return EXIT_USAGE;
  }
  const win = parseDateWindow(args.flags);
  if (!win.ok) {
    printResult(stdout, args, false, undefined, { code: "usage", message: win.message });
    return EXIT_USAGE;
  }
  const fromRest = args.rest.join(" ").trim();
  const queries = Array.isArray(args.queries)
    ? args.queries.map((s) => String(s).trim()).filter(Boolean)
    : fromRest
      ? [fromRest]
      : [];
  if (queries.length === 0) {
    printResult(stdout, args, false, undefined, {
      code: "usage",
      message: "mental search requires a query",
    });
    return EXIT_USAGE;
  }
  const scopedFlags = args.flags?.project !== undefined || args.flags?.["all-projects"] === true;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  let resolved = resolveBundle({
    cwd: args.cwd ?? process.cwd(),
    home,
    env: args.env ?? process.env,
    dir: args.dir ?? null,
    write: false,
  });
  if (!resolved.ok && scopedFlags) resolved = { ok: true, data: {} };
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  const scope = resolveScope(args.flags, resolved, home);
  if (!scope.ok) {
    printResult(stdout, args, false, undefined, scope.error);
    return EXIT_USAGE;
  }
  const type = typeof args.flags?.type === "string" ? args.flags.type : undefined;
  const status = typeof args.flags?.status === "string" ? args.flags.status : undefined;
  const tag = typeof args.flags?.tag === "string" ? args.flags.tag : undefined;
  const kind = typeof args.flags?.kind === "string" ? args.flags.kind : undefined;
  const any = args.flags?.any === true;
  const env = args.env ?? process.env;
  const { limit, offset } = paging;
  const multi = scope.scope === "all";
  const baseOf = (t) => ({
    root: t.root,
    id: t.id,
    home,
    env,
    type,
    status,
    tag,
    kind,
    sinceMs: win.sinceMs,
    untilMs: win.untilMs,
  });
  const searchOne = (t, unbounded, keepText = false) => {
    const base = baseOf(t);
    const lim = unbounded ? Infinity : limit;
    const off = unbounded ? 0 : offset;
    if (!t.root) {
      return queries.length === 1
        ? emptyFound(queries[0], any)
        : mergeSearchResults(queries.map((q) => emptyFound(q, false)));
    }
    return queries.length === 1
      ? searchBundle({ ...base, q: queries[0], any, limit: lim, offset: off, keepText })
      : mergeSearchResults(
          queries.map((q) => searchBundle({ ...base, q, any: false, limit: Infinity, offset: 0, keepRank: true })),
          lim,
          off,
        );
  };
  const isMultiWord = queries.length === 1 && !any && tokenizeQuery(queries[0].toLowerCase()).length >= 3;
  let found;
  /** @type {Array<Record<string, unknown>>} */
  let hits;
  /** @type {Array<Record<string, unknown>>} */
  let strictAll = [];
  if (scope.targets.length === 1) {
    const t = scope.targets[0];
    found = searchOne(t, isMultiWord, isMultiWord);
    strictAll = found.hits.map((h) => ({ ...h, project: t.id ?? null }));
    hits = isMultiWord ? strictAll.slice(offset, offset + limit).map(({ text, ...h }) => h) : strictAll;
  } else {
    const batches = scope.targets.map((t) => ({ t, r: searchOne(t, true, isMultiWord) }));
    strictAll = batches.flatMap(({ t, r }) => r.hits.map((h) => ({ ...h, project: t.id ?? null })));
    const first = batches[0]?.r ?? emptyFound(queries[0], any);
    found = {
      backend: batches.some(({ r }) => r.backend === "scan") ? "scan" : (first.backend ?? "scan"),
      tokens: first.tokens,
      op: first.op,
      total: strictAll.length,
      offset,
    };
    hits = strictAll.slice(offset, offset + limit).map(({ text, ...h }) => h);
  }
  const q = queries.length === 1 ? queries[0] : queries;
  found = { ...found, hits };
  const single = scope.targets.length === 1 ? scope.targets[0] : null;
  const root = single?.root ?? null;
  const finish = (/** @type {typeof found} */ f0, extra = {}) => {
    const enrichedHits = withTrustAndEvidence(scope.targets, f0.hits, {
      home,
      env,
      gitRoot: scope.scope === "current" ? (resolved.data?.gitRoot ?? null) : null,
    });
    const f = { ...f0, hits: demoteStaleHits(scope.targets, enrichedHits, status) };
    const meta = pageMeta({ total: f.total, offset: extra.recovered ? 0 : offset, limit: extra.partial ? looseLimit : limit, returned: f.hits.length });
    const data = {
      ...resolved.data,
      q,
      any: queries.length > 1 ? true : any,
      ...f,
      ...meta,
      scope: scope.scope,
      projects: scope.scope === "current" ? undefined : scope.targets.map((t) => t.id),
      since: win.since ?? null,
      on: win.on ?? null,
      ...extra,
    };
    printResult(stdout, args, true, data, undefined, (d) => {
      const label = Array.isArray(d.q) ? d.q.join(" | ") : d.q;
      if (d.hits.length === 0) {
        const line = `no hits for ${label} (${d.backend})`;
        return d.jev && d.jev.text ? `${line}\n${formatJevHint(d.jev)}` : line;
      }
      const lines = d.hits.map((h) => {
        const tag = isStale(h.status) ? ` - ${h.status}${h.supersededBy ? ` by ${h.supersededBy}` : ""}` : "";
        const where = multi ? `${h.project}:${h.path}` : h.path;
        const line = `[${h.type}] ${h.title} (${where})${tag}${trustLabel(h)}`;
        const snippet = snippetLine(h);
        return snippet ? `${line}\n  ${snippet}` : line;
      });
      if (d.partial) lines.unshift(`no record has every word; ${d.total} with some of them, best first:`);
      if (d.recovered) lines.unshift(`no exact hits; ${d.hits.length} related via jev${d.broad ? " (broad read of recent files)" : ""}:`);
      if (d.truncated) lines.push(`… ${d.returned} of ${d.total}; more: --offset ${d.nextOffset} (or --all)`);
      return lines.join("\n");
    });
    return 0;
  };

  const looseLimit = args.flags?.limit == null && !paging.all ? LOOSE_LIMIT : limit;

  /**
   * Collect and globally rank blended candidates across all targets with one comparable BM25 IDF,
   * then demote stale records BEFORE slicing the requested page.
   */
  const runGlobalBlended = (strictRows, pageLimit) => {
    const targets = scope.targets.filter((t) => t.root);
    const tokens = [...new Set(queries.flatMap(looseTokens))];
    if (!targets.length || tokens.length === 0) return null;
    const batches = targets.map((t) => ({
      t,
      c: collectBlendedCandidates({
        ...baseOf(t),
        queries,
        strictHits: strictRows.filter((h) => (h.project ?? null) === (t.id ?? null)),
      }),
    }));
    const pool = batches.flatMap(({ t, c }) => c.pool.map((h) => ({ ...h, project: t.id ?? null })));
    if (pool.length === 0) return null;
    const strictKeys = new Set(strictRows.map((h) => (h.project != null ? `${h.project}:${h.path}` : String(h.path))));
    const ranked = rankBlendedPool({ tokens, pool, strictKeys, limit: Infinity, offset: 0 });
    if (ranked.total === 0) return null;
    const demoted = demoteStaleHits(scope.targets, ranked.hits, status);
    const page = demoted.slice(offset, offset + pageLimit).map(({ score, ...h }) => h);
    const backend = batches.some(({ c }) => c.backend === "scan") ? "scan" : (batches[0].c.backend ?? "scan");
    return { backend, tokens, op: "or", hits: page, total: demoted.length, offset };
  };

  // Agents ask in sentences. When no record holds every word, records with some of them are a better
  // answer than nothing, as long as the result says so.
  const finishLoose = (extra = {}) => {
    if (any || found.total > 0) return finish(found, extra);
    const loose = runGlobalBlended([], looseLimit);
    if (!loose) return finish(found, extra);
    return finish(loose, { ...extra, partial: true });
  };

  // Blend strict AND hits with stemmed/synonym partial candidates on multi-word plain-language queries
  // so 1–5 body-only distractors cannot bury the answering record.
  if (isMultiWord && found.total > 0) {
    const blended = runGlobalBlended(strictAll, limit);
    if (blended) {
      const extra = { blended: true };
      if (args.flags?.rank === true && root && blended.hits.length > 1) {
        const rj = getJev(home, env, { cwd: args.cwd, root });
        if (rj?.mayRead(root)) {
          return rerankHits({ jev: rj, root, queries, hits: blended.hits })
            .catch(() => null)
            .then((r) => (r && r.ok ? finish({ ...blended, hits: r.hits }, { ...extra, ranked: true, via: "jev", ...(r.intent ? { intent: r.intent } : {}) }) : finish(blended, extra)));
        }
      }
      return finish(blended, extra);
    }
  }

  if (found.total === 0 && !root) return finishLoose();
  if (found.hits.length > 0 || !root) {
    if (args.flags?.rank === true && root && found.hits.length > 1) {
      const rj = getJev(home, env, { cwd: args.cwd, root });
      if (rj?.mayRead(root)) {
        return rerankHits({ jev: rj, root, queries, hits: found.hits })
          .catch(() => null)
          .then((r) => (r && r.ok ? finish({ ...found, hits: r.hits }, { ranked: true, via: "jev", ...(r.intent ? { intent: r.intent } : {}) }) : finish(found)));
      }
    }
    return finish(found);
  }

  const jev = getJev(home, env, { cwd: args.cwd, root });
  if (!jev) {
    const hint = jevHint({ home, env, surface: "search" });
    return finishLoose(hint ? { jev: hint } : {});
  }
  if (found.total > 0 || !jev.mayRead(root)) return finishLoose();
  // Async only on this path so keyless and hit-bearing searches stay synchronous.
  return recoverSearch({
    jev,
    root,
    id: single.id,
    home,
    env,
    queries,
    filters: { type, status, tag, kind },
  })
    .catch(() => null)
    .then((r) => {
      if (!r || !r.ok || r.hits.length === 0) return finishLoose();
      const hits = r.hits.map(({ score, ...h }) => ({ ...h, jevScore: Math.round(score * 100) / 100 }));
      return finish({ ...found, hits, total: hits.length }, { recovered: true, via: "jev", variants: r.variants, ...(r.broad ? { broad: true } : {}) });
    });
}
