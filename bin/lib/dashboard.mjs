/**
 * Optional localhost explorer. Loopback only. GET/HEAD. No writes.
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { PKG_ROOT } from "./pkg.mjs";
import { resolveBundle } from "./resolve.mjs";
import { catalogRoot, collectHeartbeat } from "./heartbeat.mjs";
import { bindingsPath, loadBindings, userMentalDir } from "./bindings.mjs";
import { collectPulseProjects, pulseRootForBinding } from "./pulse.mjs";
import { extractLinks, filterConcepts, listConcepts, listBacklinks, searchBundle } from "./index.mjs";
import { journalHops, latestJournalHandoff, parseFrontmatter, readBundleFile } from "./okf.mjs";
import { tryReadConcept } from "./meta-cache.mjs";
import { trustFields, trustOf } from "./trust.mjs";
import { whyQuery } from "./why.mjs";
import { isFeatureOn } from "./config.mjs";
import { glanceTime, listSessions } from "./time.mjs";

/** Loopback address the dashboard binds. Never 0.0.0.0. */
export const DASHBOARD_HOST = "127.0.0.1";
/** Default listen port. Busy without `--port` falls back to ephemeral 0. */
export const DASHBOARD_PORT = 3847;

const PAGE_CAP = 50;
const PAGE_MAX = 100;
const GRAPH_CAP = 400;
const ACTIVITY_DAYS = 14;
const ACTIVITY_DAYS_MAX = 90;
const ACTIVITY_CAP = 200;
/** Parallel boot requests within this window share one scan without re-statting the bundle. */
const MEMO_TTL_MS = 2000;

const STATIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "application/javascript; charset=utf-8" },
  "/ui.js": { file: "ui.js", type: "application/javascript; charset=utf-8" },
  "/inspector.js": { file: "inspector.js", type: "application/javascript; charset=utf-8" },
  "/palette.js": { file: "palette.js", type: "application/javascript; charset=utf-8" },
  "/today.js": { file: "today.js", type: "application/javascript; charset=utf-8" },
  "/boards.js": { file: "boards.js", type: "application/javascript; charset=utf-8" },
  "/library.js": { file: "library.js", type: "application/javascript; charset=utf-8" },
  "/explore.js": { file: "explore.js", type: "application/javascript; charset=utf-8" },
  "/markdown.js": { file: "markdown.js", type: "application/javascript; charset=utf-8" },
  "/map.js": { file: "map.js", type: "application/javascript; charset=utf-8" },
  "/map-data.js": { file: "map-data.js", type: "application/javascript; charset=utf-8" },
  "/vendor/mind-map.js": { file: "vendor/mind-map.js", type: "application/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "/favicon.png": { file: "favicon.png", type: "image/png" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  // Views set inline style attributes (bar widths, map node colours), so styles allow 'unsafe-inline'.
  // Scripts stay same-origin. Framing is limited to loopback pages and editor webviews (Claude Code panel,
  // VS Code); the port-pinned Host check in isAllowedHost remains the DNS-rebinding defence.
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; " +
    "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* http://[::1]:* vscode-webview: vscode-file:",
};

/**
 * @param {string | undefined} hostHeader
 * @param {number} port
 */
export function isAllowedHost(hostHeader, port) {
  const raw = String(hostHeader || "")
    .trim()
    .toLowerCase();
  if (!raw) return false;
  const allowed = new Set([
    "127.0.0.1",
    `127.0.0.1:${port}`,
    "localhost",
    `localhost:${port}`,
    "[::1]",
    `[::1]:${port}`,
  ]);
  return allowed.has(raw);
}

function dashboardAssetsDir() {
  return join(PKG_ROOT, "assets", "dashboard");
}

/**
 * @param {{ id?: string | null, mode?: string }} where
 * @param {Array<{ path: string }>} items
 */
function hideForeignSlices(where, items) {
  if (where?.mode !== "personal") return items;
  return items.filter((c) => !String(c.path).replace(/\\/g, "/").startsWith("projects/"));
}

function intParam(value, fallback, max) {
  if (value == null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return fallback;
  return Math.min(n, max);
}

const STOPWORDS = new Set([
  "about", "above", "across", "after", "again", "against", "all", "almost", "along", "already", "also",
  "although", "always", "among", "an", "and", "another", "any", "anyone", "anything", "are", "around",
  "as", "at", "away", "back", "be", "because", "become", "been", "before", "behind", "being", "between",
  "both", "but", "by", "came", "can", "cannot", "case", "certain", "clear", "come", "could", "did",
  "different", "do", "does", "done", "down", "during", "each", "either", "end", "even", "ever", "every",
  "everyone", "everything", "find", "first", "for", "from", "full", "further", "gave", "general", "get",
  "give", "given", "go", "going", "good", "got", "great", "had", "has", "have", "having", "he", "her",
  "here", "high", "him", "his", "how", "however", "if", "in", "into", "is", "it", "its", "just", "keep",
  "kind", "knew", "know", "known", "large", "last", "later", "latest", "least", "less", "let", "like",
  "long", "made", "make", "many", "may", "me", "might", "more", "most", "much", "must", "my", "near",
  "need", "never", "new", "next", "no", "not", "nothing", "now", "number", "of", "off", "often", "old",
  "on", "once", "one", "only", "open", "or", "other", "others", "our", "out", "over", "part", "per",
  "place", "point", "possible", "present", "put", "quite", "rather", "really", "right", "said", "same",
  "saw", "say", "saying", "see", "seem", "seemed", "seems", "several", "shall", "she", "should", "show",
  "shown", "shows", "side", "since", "small", "so", "some", "someone", "something", "still", "such",
  "sure", "take", "than", "that", "the", "their", "them", "then", "there", "therefore", "these", "they",
  "thing", "things", "think", "this", "those", "though", "three", "through", "thus", "to", "today",
  "together", "too", "took", "toward", "two", "under", "until", "up", "upon", "us", "use", "used", "uses",
  "very", "want", "was", "way", "we", "well", "went", "were", "what", "when", "where", "whether", "which",
  "while", "who", "whole", "whose", "why", "will", "with", "within", "without", "work", "would", "year",
  "yet", "you", "your",
]);

function extractKeywords(str) {
  return Array.from(
    new Set(
      String(str || "")
        .toLowerCase()
        .split(/[^a-z0-9_-]+/)
        .filter((w) => w.length >= 4 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    )
  );
}

/**
 * Nodes are files. Edges are markdown links, frontmatter references, and mentions whose dest is also in the catalog.
 * @param {ReturnType<typeof listConcepts>} concepts
 */
function catalogGraph(concepts) {
  const sorted = [...concepts].sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  const capped = sorted.slice(0, GRAPH_CAP);
  const nodes = capped.map((c) => {
    let description = c.description || "";
    let hopSummary = "";
    if (c.type === "Journal") {
      const hops = journalHops(c.body || "");
      if (hops.length > 0) {
        hopSummary = hops.slice(-3).reverse().map((h) => h.title).join(" · ");
        description = hopSummary;
      }
    }
    return {
      path: c.path,
      type: c.type,
      title: c.title,
      status: c.status,
      tags: c.tags || [],
      description,
      hopSummary,
      kind: c.kind || "",
      against: c.against || "",
      from: c.from || "",
    };
  });
  const known = new Set(nodes.map((n) => n.path));
  const slugToPath = new Map();
  const cleanSlugToPath = new Map();
  for (const n of nodes) {
    const slug = n.path.split("/").pop().replace(/\.md$/, "");
    if (slug.length >= 8) slugToPath.set(slug, n.path);
    const clean = slug.replace(/^\d{4}-\d{2}-\d{2}-/, "");
    if (clean.length >= 8 && clean !== slug) cleanSlugToPath.set(clean, n.path);
  }

  const edges = [];
  const seen = new Set();

  function addEdge(src, dest, rel = "link") {
    if (!known.has(dest) || dest === src) return;
    const key = `${src}\0${dest}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from: src, to: dest, rel });
  }

  for (const c of capped) {
    // 1. Markdown links
    for (const link of extractLinks(c.path, c.body || "")) {
      addEdge(link.src, link.dest, "markdown");
    }
    // 2. Frontmatter against
    if (c.against) {
      if (known.has(c.against)) addEdge(c.path, c.against, "against");
      else if (slugToPath.has(c.against)) addEdge(c.path, slugToPath.get(c.against), "against");
      else if (cleanSlugToPath.has(c.against)) addEdge(c.path, cleanSlugToPath.get(c.against), "against");
    }
    // 3. Frontmatter from
    if (c.from) {
      if (known.has(c.from)) addEdge(c.path, c.from, "from");
      else if (slugToPath.has(c.from)) addEdge(c.path, slugToPath.get(c.from), "from");
      else if (cleanSlugToPath.has(c.from)) addEdge(c.path, cleanSlugToPath.get(c.from), "from");
    }
    // 4. Body mentions of concept slugs or paths
    const body = c.body || "";
    for (const [slug, destPath] of slugToPath.entries()) {
      if (destPath === c.path) continue;
      if (body.includes(slug) || body.includes(destPath)) {
        addEdge(c.path, destPath, "mention");
      }
    }
    for (const [cleanSlug, destPath] of cleanSlugToPath.entries()) {
      if (destPath === c.path) continue;
      if (body.includes(cleanSlug)) {
        addEdge(c.path, destPath, "mention");
      }
    }
  }

  return {
    nodes,
    edges,
    total: concepts.length,
    truncated: concepts.length > capped.length,
  };
}

/**
 * Local clock time of a journal heading (`HH:MM`) on that file's date.
 * The instant is the end of that minute so a hop in the start minute still counts.
 * @param {string} day `YYYY-MM-DD`
 * @param {string} heading
 */
function hopInstant(day, heading) {
  const time = heading.match(/^(\d{1,2}):(\d{2})/);
  if (!time) return null;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date, Number(time[1]), Number(time[2]), 59).getTime();
}

/**
 * Files and journal hops whose time falls inside the sit-down.
 * Two minutes after the close still count, so the closing hop is on the timeline.
 * The window ends at `closed_at`, not `stopped`: a stale clock's wall ends at its
 * last activity, but the hop that closed it was written at close time.
 * @param {ReturnType<typeof listConcepts>} concepts
 * @param {{ started: string, stopped: string | null, closed_at?: string | null }} session
 */
function sessionEvents(concepts, session) {
  const start = Date.parse(session.started);
  const close = session.closed_at || session.stopped;
  let end = close ? Date.parse(close) : Date.now();
  if (!Number.isFinite(end)) end = Date.now();
  end += 2 * 60 * 1000;
  /** @type {Array<{ at: string, path: string, type: string, title: string }>} */
  const events = [];
  for (const concept of concepts) {
    const day = concept.path.match(/^journal\/(\d{4}-\d{2}-\d{2})\.md$/)?.[1];
    if (concept.type === "Journal" && day) {
      for (const hop of journalHops(concept.body)) {
        const ms = hopInstant(day, hop.heading);
        if (ms == null || ms < start || ms > end) continue;
        events.push({
          at: new Date(ms).toISOString(),
          path: `${concept.path}#${hop.fragment}`,
          type: "Journal",
          title: hop.title,
        });
      }
      continue;
    }
    const stamped = Date.parse(concept.timestamp || "");
    const ms = Number.isFinite(stamped) ? stamped : concept.mtime;
    if (!Number.isFinite(ms) || ms < start || ms > end) continue;
    events.push({
      at: new Date(ms).toISOString(),
      path: concept.path,
      type: concept.type,
      title: concept.title,
    });
  }
  events.sort((a, b) => a.at.localeCompare(b.at) || a.path.localeCompare(b.path));
  return events;
}

function summarize(c) {
  return {
    path: c.path,
    type: c.type,
    title: c.title,
    description: c.description || "",
    status: c.status,
    kind: c.kind || "",
    tags: c.tags,
  };
}

/**
 * Journal hops in the last `days` calendar days, newest first.
 * Each hop keeps its handoff lines (Via, Against, Resume) and a short summary.
 * @param {string | null} root
 * @param {number} days
 */
export function collectActivity(root, days) {
  /** @type {Array<{ at: string | null, date: string, time: string | null, title: string, kind: string, summary: string, via: string | null, against: string | null, resume: string | null, path: string }>} */
  const hops = [];
  if (!root) return { hops, days, truncated: false };
  const dir = join(root, "journal");
  if (!existsSync(dir)) return { hops, days, truncated: false };
  const now = new Date();
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  const pad = (n) => String(n).padStart(2, "0");
  const floor = `${cutoff.getFullYear()}-${pad(cutoff.getMonth() + 1)}-${pad(cutoff.getDate())}`;
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f) && f.slice(0, 10) >= floor)
    .sort()
    .reverse();
  for (const file of files) {
    const day = file.slice(0, 10);
    let body;
    try {
      body = parseFrontmatter(readFileSync(join(dir, file), "utf8")).body;
    } catch {
      continue;
    }
    const inDay = [];
    for (const hop of journalHops(body)) {
      const line = (re) => hop.body.match(re)?.[1]?.trim() || null;
      const time = hop.heading.match(/^(\d{1,2}:\d{2})/)?.[1] ?? null;
      const ms = hopInstant(day, hop.heading);
      const kind = line(/^Hop:\s*(.+)$/m);
      const summary = hop.body
        .split(/\r?\n/)
        .filter((l) => l.trim() && !/^(Hop|Via|Against|Plan|Resume|Files|Outcome):/i.test(l.trim()))
        .join(" ")
        .trim()
        .slice(0, 400);
      inDay.push({
        at: ms == null ? null : new Date(ms).toISOString(),
        date: day,
        time,
        title: hop.title,
        kind: kind || "journal",
        summary,
        via: line(/^Via:\s*(.+)$/m),
        against: line(/^Against:\s*(.+)$/m) || line(/^Plan:\s*(.+)$/m),
        resume: line(/^Resume:\s*(.+)$/m),
        path: `journal/${file}#${hop.fragment}`,
      });
    }
    hops.push(...inDay.reverse());
    if (hops.length >= ACTIVITY_CAP) break;
  }
  const truncated = hops.length > ACTIVITY_CAP;
  return { hops: hops.slice(0, ACTIVITY_CAP), days, truncated };
}

/**
 * Cheap change signature for a bundle: file count and summed mtimes, without reading any file.
 * Skips the same entries as `listConcepts` (dot files, `status/`, top-level `projects/`) so a
 * personal bundle is not invalidated by writes to project slices.
 * @param {string | null} root
 */
function treeSignature(root) {
  if (!root) return "none";
  let count = 0;
  let sum = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "status") continue;
      if (dir === root && (entry.name === "projects" || entry.name === "conflicts")) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }
      try {
        sum += statSync(abs).mtimeMs;
        count += 1;
      } catch {
        // Deleted between readdir and stat; the next request re-signs.
      }
    }
  };
  walk(root);
  return `${count}:${sum}`;
}

/**
 * Per-server memo. Reuses a value inside MEMO_TTL_MS, then only while `sign()` is unchanged.
 * @template T
 * @param {Map<string, { at: number, sig: string, value: T }>} store
 * @param {string} key
 * @param {() => string} sign
 * @param {() => T} compute
 * @returns {T}
 */
function memo(store, key, sign, compute) {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && now - hit.at < MEMO_TTL_MS) return hit.value;
  const sig = sign();
  if (hit && hit.sig === sig) {
    hit.at = now;
    return hit.value;
  }
  const value = compute();
  store.set(key, { at: now, sig, value });
  return value;
}

function fileStamp(abs) {
  try {
    return String(statSync(abs).mtimeMs);
  } catch {
    return "none";
  }
}

/**
 * Pulse rows plus when each project last handed off. Dashboard-only; `mental pulse` stays compact.
 * @param {string | null} home
 */
function dashboardProjects(home, env) {
  const projects = collectPulseProjects(home, env);
  if (!home || projects.length === 0) return projects;
  let bindings = [];
  try {
    bindings = loadBindings(home).bindings;
  } catch {
    return projects;
  }
  const byId = new Map(bindings.map((b) => [b.id, b]));
  return projects.map((p) => {
    const binding = byId.get(p.id);
    const root = binding ? pulseRootForBinding(home, binding) : null;
    const handoff = root ? latestJournalHandoff(root) : null;
    let lastTouched = null;
    if (handoff?.when?.date) {
      const ms = hopInstant(handoff.when.date, handoff.when.time || "00:00");
      lastTouched = ms == null ? null : new Date(ms).toISOString();
    }
    return { ...p, outcome: handoff?.outcome || "", lastTouched };
  });
}

/**
 * Pick the binding path to read git from. Bindings sync across machines, so `paths` can hold
 * checkouts from another PC (`/home/...` on Windows); only paths that exist here qualify.
 * The checkout containing `cwd` wins, so a dashboard started in a worktree shows that worktree.
 * @param {string[] | undefined} paths
 * @param {string} cwd
 * @returns {string | null}
 */
export function localCheckout(paths, cwd) {
  const present = (paths || []).filter((p) => p && existsSync(p));
  const here = resolve(cwd);
  const containing = present
    .filter((p) => {
      const rel = relative(resolve(p), here);
      return rel === "" || (!rel.startsWith("..") && !rel.split(sep).includes("..") && !/^[a-z]:/i.test(rel));
    })
    .sort((a, b) => b.length - a.length);
  return containing[0] || present[0] || null;
}

/**
 * @param {{ cwd?: string, home?: string | null, env?: NodeJS.ProcessEnv, dir?: string | null }} ctx
 * @param {string | null} projectId
 */
export function resolveDashboardProject(ctx, projectId) {
  const cwd = ctx.cwd ?? process.cwd();
  const home = ctx.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = ctx.env ?? process.env;
  const dir = ctx.dir ?? null;
  if (!projectId) {
    const resolved = resolveBundle({ cwd, home, env, dir, write: false });
    if (!resolved.ok) return { ok: false, status: 400, error: resolved.error };
    return { ok: true, where: resolved.data, root: catalogRoot(resolved.data) };
  }
  if (!home) {
    return { ok: false, status: 400, error: { code: "home", message: "HOME unset" } };
  }
  let bindings;
  try {
    bindings = loadBindings(home);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 400, error: { code: "bindings", message } };
  }
  const binding = bindings.bindings.find((b) => b.id === projectId);
  if (!binding) {
    return {
      ok: false,
      status: 404,
      error: { code: "not-found", message: `unknown project id: ${projectId}` },
    };
  }
  const root = pulseRootForBinding(home, binding);
  const where = {
    root: root || "",
    id: binding.id,
    mode: "home",
    reason: "dashboard-id",
    gitRoot: localCheckout(binding.paths, cwd),
  };
  return { ok: true, where, root: root && existsSync(root) ? root : null };
}

/**
 * @param {import("node:http").ServerResponse} res
 * @param {string} method
 * @param {number} status
 * @param {object} body
 * @param {Record<string, string>} [extra]
 */
function sendJson(res, method, status, body, extra = {}) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(buf.length),
    ...SECURITY_HEADERS,
    ...extra,
  });
  if (method === "HEAD") {
    res.end();
    return;
  }
  res.end(buf);
}

function sendBuffer(res, method, status, buf, contentType, extra = {}) {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": String(buf.length),
    ...SECURITY_HEADERS,
    ...extra,
  });
  if (method === "HEAD") {
    res.end();
    return;
  }
  res.end(buf);
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {{ cwd?: string, home?: string | null, env?: NodeJS.ProcessEnv, dir?: string | null, port: number }} ctx
 */
export function handleDashboardRequest(req, res, ctx) {
  const method = String(req.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    sendJson(res, method, 405, { ok: false, error: { code: "method", message: "GET or HEAD only" } }, {
      Allow: "GET, HEAD",
    });
    return;
  }
  if (!isAllowedHost(req.headers.host, ctx.port)) {
    sendJson(res, method, 403, { ok: false, error: { code: "host", message: "loopback Host only" } });
    return;
  }

  let url;
  try {
    url = new URL(req.url || "/", `http://${DASHBOARD_HOST}`);
  } catch {
    sendJson(res, method, 400, { ok: false, error: { code: "url", message: "bad request url" } });
    return;
  }

  const staticHit = STATIC_FILES[url.pathname];
  if (staticHit) {
    const abs = join(dashboardAssetsDir(), staticHit.file);
    if (!existsSync(abs)) {
      sendJson(res, method, 404, { ok: false, error: { code: "not-found", message: "dashboard assets missing" } });
      return;
    }
    sendBuffer(res, method, 200, readFileSync(abs), staticHit.type);
    return;
  }

  if (!url.pathname.startsWith("/api/")) {
    sendJson(res, method, 404, { ok: false, error: { code: "not-found", message: "not found" } });
    return;
  }

  const home = ctx.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = ctx.env ?? process.env;
  const cwd = ctx.cwd ?? process.cwd();
  const dir = ctx.dir ?? null;
  const id = url.searchParams.get("id") || null;
  if (!ctx.memo) ctx.memo = new Map();
  ctx.lastSeen = Date.now();
  const base = { cwd, home, env, dir, memo: ctx.memo };

  try {
    routeApi(method, url, res, base, id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, method, 500, { ok: false, error: { code: "internal", message } });
  }
}

/**
 * @typedef {{ cwd: string, home: string | null, env: NodeJS.ProcessEnv, dir: string | null, memo: Map<string, any> }} ApiBase
 */

/**
 * Parsed catalog for a bundle, memoised until a file in it changes.
 * @param {ApiBase} base
 * @param {string} root
 */
function concepts(base, root) {
  return memo(base.memo, `concepts:${root}`, () => treeSignature(root), () => listConcepts(root));
}

/**
 * Project rows (expensive: reads every bundle's attention and decisions) and the cwd's project id.
 * @param {ApiBase} base
 */
function projectsPayload(base) {
  const stamp = () => (base.home ? fileStamp(bindingsPath(base.home)) : "none");
  const projects = memo(
    base.memo,
    "projects",
    () => {
      if (!base.home) return "none";
      let bindings = [];
      try {
        bindings = loadBindings(base.home).bindings;
      } catch {
        return "bad";
      }
      return [stamp(), ...bindings.map((b) => treeSignature(pulseRootForBinding(base.home, b)))].join("|");
    },
    () => dashboardProjects(base.home, base.env),
  );
  const activeId = memo(base.memo, "active", stamp, () => {
    const resolved = resolveBundle({ cwd: base.cwd, home: base.home, env: base.env, dir: base.dir, write: false });
    return resolved.ok ? resolved.data.id : null;
  });
  return { projects, activeId };
}

/**
 * @param {ApiBase} base
 * @param {{ where: any, root: string | null }} session
 */
function heartbeatFor(base, session) {
  return collectHeartbeat(
    { cwd: base.cwd, home: base.home, env: base.env, dir: session.root },
    { pingTrack: false, where: session.where, team: false, full: true },
  );
}

/**
 * @param {string} method
 * @param {URL} url
 * @param {import("node:http").ServerResponse} res
 * @param {ApiBase} base
 * @param {string | null} id
 */
function routeApi(method, url, res, base, id) {
  const path = url.pathname;

  if (path === "/api/projects") {
    sendJson(res, method, 200, { ok: true, data: projectsPayload(base) });
    return;
  }

  // One round trip for first paint: the project list plus the heartbeat of the project being opened.
  if (path === "/api/boot") {
    const { projects, activeId } = projectsPayload(base);
    const wanted = id && projects.some((p) => p.id === id) ? id : activeId || null;
    const session = resolveDashboardProject(base, wanted);
    const hb = session.ok ? heartbeatFor(base, session) : { ok: false, error: session.error };
    sendJson(res, method, 200, {
      ok: true,
      data: { projects, activeId, id: wanted, heartbeat: hb.ok ? hb.data : null, heartbeatError: hb.ok ? null : hb.error },
    });
    return;
  }

  const session = resolveDashboardProject(base, id);
  if (!session.ok) {
    sendJson(res, method, session.status, { ok: false, error: session.error });
    return;
  }

  if (path === "/api/where") {
    sendJson(res, method, 200, { ok: true, data: session.where });
    return;
  }

  if (path === "/api/heartbeat") {
    const hb = heartbeatFor(base, session);
    if (!hb.ok) {
      sendJson(res, method, 400, hb);
      return;
    }
    sendJson(res, method, 200, hb);
    return;
  }

  if (path === "/api/list") {
    const type = url.searchParams.get("type") || undefined;
    const status = url.searchParams.get("status") || undefined;
    const tag = url.searchParams.get("tag") || undefined;
    const kind = url.searchParams.get("kind") || undefined;
    const offset = intParam(url.searchParams.get("offset"), 0, 1_000_000);
    const limit = intParam(url.searchParams.get("limit"), PAGE_CAP, PAGE_MAX);
    const all = session.root
      ? hideForeignSlices(
          session.where,
          filterConcepts(concepts(base, session.root), { type, status, tag, kind }),
        ).map(summarize)
      : [];
    const items = all.slice(offset, offset + limit).map((item) => {
      const c = tryReadConcept(session.root, item.path);
      return c ? { ...item, ...trustFields({ staleAfter: c.data.stale_after, trust: c.trust }) } : item;
    });
    sendJson(res, method, 200, {
      ok: true,
      data: {
        items,
        total: all.length,
        offset,
        limit,
        truncated: all.length > offset + items.length,
        type: type ?? null,
        status: status ?? null,
        tag: tag ?? null,
        kind: kind ?? null,
      },
    });
    return;
  }

  if (path === "/api/search") {
    const q = String(url.searchParams.get("q") || "").trim();
    const offset = intParam(url.searchParams.get("offset"), 0, 1_000_000);
    const limit = intParam(url.searchParams.get("limit"), PAGE_CAP, PAGE_MAX);
    if (!session.root || !q) {
      sendJson(res, method, 200, {
        ok: true,
        data: { q, hits: [], total: 0, offset, limit, truncated: false, tokens: [], op: "and", backend: "scan" },
      });
      return;
    }
    const found = searchBundle({
      root: session.root,
      id: session.where.id,
      home: base.home,
      env: base.env,
      q,
      type: url.searchParams.get("type") || undefined,
      status: url.searchParams.get("status") || undefined,
      tag: url.searchParams.get("tag") || undefined,
      kind: url.searchParams.get("kind") || undefined,
      limit: offset + limit,
      any: url.searchParams.get("any") === "1",
    });
    const visible = hideForeignSlices(session.where, found.hits);
    const hits = visible.slice(offset, offset + limit);
    sendJson(res, method, 200, {
      ok: true,
      data: {
        q,
        hits,
        total: visible.length,
        offset,
        limit,
        truncated: visible.length > offset + hits.length,
        tokens: found.tokens,
        op: found.op,
        backend: found.backend,
      },
    });
    return;
  }

  if (path === "/api/why") {
    const target = String(url.searchParams.get("path") || url.searchParams.get("target") || "").trim();
    if (!target) {
      sendJson(res, method, 400, { ok: false, error: { code: "usage", message: "path is required" } });
      return;
    }
    if (!session.root) {
      sendJson(res, method, 404, { ok: false, error: { code: "not-found", message: "no Mental bundle yet" } });
      return;
    }
    sendJson(res, method, 200, {
      ok: true,
      data: whyQuery({
        root: session.root,
        gitRoot: session.where.gitRoot,
        target,
        env: base.env,
      }),
    });
    return;
  }

  if (path === "/api/show") {
    const rel = String(url.searchParams.get("path") || "").trim();
    if (!rel) {
      sendJson(res, method, 400, { ok: false, error: { code: "usage", message: "path is required" } });
      return;
    }
    if (!session.root) {
      sendJson(res, method, 404, {
        ok: false,
        error: { code: "not-found", message: "no Mental bundle yet (home mode without a UUID)" },
      });
      return;
    }
    const relNorm = rel.replace(/\\/g, "/");
    if (session.where.mode === "personal" && relNorm.startsWith("projects/")) {
      sendJson(res, method, 404, { ok: false, error: { code: "not-found", message: `no such file: ${rel}` } });
      return;
    }
    const file = readBundleFile(session.root, rel);
    if (!file.ok) {
      sendJson(res, method, 404, { ok: false, error: file.error });
      return;
    }
    const backlinks = listBacklinks({
      root: session.root,
      path: file.data.path.split("#")[0],
      id: session.where.id,
      home: base.home,
      env: base.env,
    });
    sendJson(res, method, 200, {
      ok: true,
      data: {
        path: file.data.path,
        frontmatter: file.data.data,
        body: file.data.body,
        text: file.data.text,
        backlinks,
        ...trustFields({ staleAfter: file.data.data.stale_after, trust: trustOf(file.data.data, file.data.body) }),
      },
    });
    return;
  }

  if (path === "/api/graph") {
    const graph = session.root
      ? memo(
          base.memo,
          `graph:${session.where.mode}:${session.root}`,
          () => treeSignature(session.root),
          () => catalogGraph(hideForeignSlices(session.where, concepts(base, session.root))),
        )
      : catalogGraph([]);
    sendJson(res, method, 200, { ok: true, data: graph });
    return;
  }

  if (path === "/api/activity") {
    const days = Math.max(1, intParam(url.searchParams.get("days"), ACTIVITY_DAYS, ACTIVITY_DAYS_MAX) || ACTIVITY_DAYS);
    sendJson(res, method, 200, { ok: true, data: collectActivity(session.root, days) });
    return;
  }

  if (path === "/api/sessions") {
    const trackId = session.where.id || null;
    if (!base.home || !isFeatureOn(base.home, "track", trackId)) {
      sendJson(res, method, 404, { ok: false, error: { code: "track-disabled", message: "Time tracking is off for this project." } });
      return;
    }
    if (!session.root) {
      sendJson(res, method, 404, { ok: false, error: { code: "not-found", message: "no bundle" } });
      return;
    }
    const sessionId = url.searchParams.get("session") || undefined;
    const listed = listSessions(session.root, { id: sessionId });
    if (!listed.ok) {
      sendJson(res, method, 400, listed);
      return;
    }
    if (!sessionId) {
      sendJson(res, method, 200, listed);
      return;
    }
    const one = listed.data.sessions[0];
    if (!one) {
      sendJson(res, method, 404, { ok: false, error: { code: "not-found", message: "no such session" } });
      return;
    }
    const visible = hideForeignSlices(session.where, concepts(base, session.root));
    sendJson(res, method, 200, { ok: true, data: { session: one, events: sessionEvents(visible, one) } });
    return;
  }

  if (path === "/api/track/glance") {
    const trackId = session.where.id || null;
    if (!base.home || !isFeatureOn(base.home, "track", trackId)) {
      sendJson(res, method, 404, { ok: false, error: { code: "track-disabled", message: "Time tracking is off for this project." } });
      return;
    }
    if (!session.root) {
      sendJson(res, method, 404, { ok: false, error: { code: "not-found", message: "no bundle" } });
      return;
    }
    const glance = glanceTime(session.root);
    if (!glance.ok) {
      sendJson(res, method, 400, glance);
      return;
    }
    sendJson(res, method, 200, glance);
    return;
  }

  sendJson(res, method, 404, { ok: false, error: { code: "not-found", message: "not found" } });
}

/**
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void} handler
 * @param {number} port
 * @param {string} host
 * @returns {Promise<{ server: import("node:http").Server, port: number }>}
 */
function listenAddr(handler, port, host) {
  return new Promise((resolve, reject) => {
    const server = createServer(handler);
    const onErr = (err) => {
      server.off("listening", onListen);
      server.close();
      reject(err);
    };
    const onListen = () => {
      server.off("error", onErr);
      const addr = server.address();
      const actual = addr && typeof addr === "object" ? addr.port : port;
      resolve({ server, port: actual });
    };
    server.once("error", onErr);
    server.once("listening", onListen);
    const opts = { port, host };
    if (host === "::1") opts.ipv6Only = true;
    server.listen(opts);
  });
}

/**
 * Bind IPv4 loopback, then IPv6 loopback on the same port when the stack exists.
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void} handler
 * @param {number} port
 * @returns {Promise<{ server: import("node:http").Server, v6: import("node:http").Server | null, port: number }>}
 */
async function listenOnce(handler, port) {
  const v4 = await listenAddr(handler, port, DASHBOARD_HOST);
  let v6 = null;
  try {
    v6 = await listenAddr(handler, v4.port, "::1");
  } catch {
    v6 = null;
  }
  return { server: v4.server, v6: v6?.server ?? null, port: v4.port };
}

/**
 * Where a running dashboard advertises itself, so launchers (the Claude Desktop mod) can find a
 * server that fell back to an ephemeral port instead of assuming 3847.
 * @param {string} home
 */
export function dashboardPortFile(home) {
  return join(userMentalDir(home), "dashboard.json");
}

/**
 * @param {string | null} home
 * @param {{ port: number, url: string }} info
 * @returns {string | null} path written, or null when HOME is unknown or unwritable
 */
function writePortFile(home, info) {
  if (!home) return null;
  const file = dashboardPortFile(home);
  const body = { port: info.port, pid: process.pid, url: info.url, startedAt: new Date().toISOString() };
  try {
    mkdirSync(userMentalDir(home), { recursive: true });
    // Rename so a reader never sees a half-written file.
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`);
    renameSync(tmp, file);
    return file;
  } catch {
    return null;
  }
}

/** Remove the port file only if it still names this process; a newer dashboard may own it. */
function removePortFile(file) {
  if (!file) return;
  try {
    const current = JSON.parse(readFileSync(file, "utf8"));
    if (current?.pid === process.pid) rmSync(file, { force: true });
  } catch {
    // Missing or unreadable: nothing of ours to remove.
  }
}

/**
 * A plain loopback dashboard URL. Windows hands the URL to `cmd start`, where `&`, `|`, `^`, `%`
 * and quotes are shell syntax, so anything outside this conservative set is refused.
 * @param {string} url
 */
export function isLaunchableUrl(url) {
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/[\w\-./?=#:+~]*$/.test(String(url));
}

/**
 * @param {string} url
 * @returns {boolean} false when the URL is refused or the opener could not be spawned
 */
export function openBrowser(url) {
  if (!isLaunchableUrl(url)) return false;
  try {
    const platform = process.platform;
    if (platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      return true;
    }
    if (platform === "win32") {
      spawn("cmd.exe", ["/d", "/s", "/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      return true;
    }
    spawn("xdg-open", [url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Bind 127.0.0.1 and ::1. Default port 3847; if busy and fallbackOnBusy, retry port 0.
 * @param {{
 *   cwd?: string,
 *   home?: string | null,
 *   env?: NodeJS.ProcessEnv,
 *   dir?: string | null,
 *   port?: number | null,
 *   fallbackOnBusy?: boolean,
 *   open?: boolean,
 *   portFile?: boolean,
 *   idleExitMs?: number | null,
 *   onIdle?: () => void,
 * }} [opts]
 */
export async function listenDashboard(opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const env = opts.env ?? process.env;
  const dir = opts.dir ?? null;
  const explicit = opts.port != null;
  const target = explicit ? Number(opts.port) : DASHBOARD_PORT;
  const fallbackOnBusy = opts.fallbackOnBusy !== false && !explicit;
  const wantOpen = opts.open !== false;

  if (!Number.isInteger(target) || target < 0 || target > 65535) {
    const err = new Error(`Invalid port: ${opts.port}`);
    err.code = "usage";
    throw err;
  }

  const ctx = { cwd, home, env, dir, port: target, memo: new Map(), lastSeen: Date.now() };
  const handler = (req, res) => handleDashboardRequest(req, res, ctx);

  let bound;
  let fallback = false;
  try {
    bound = await listenOnce(handler, target);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code === "EADDRINUSE" && fallbackOnBusy) {
      bound = await listenOnce(handler, 0);
      fallback = true;
    } else {
      throw err;
    }
  }
  ctx.port = bound.port;
  const url = `http://${DASHBOARD_HOST}:${bound.port}/`;
  let opened = false;
  if (wantOpen) opened = openBrowser(url);

  const closeOne = (server) =>
    new Promise((resolve, reject) => {
      if (!server) {
        resolve();
        return;
      }
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      server.close((err) => (err ? reject(err) : resolve()));
    });
  const portFile = opts.portFile === false ? null : writePortFile(home, { port: bound.port, url });

  // Optional: a detached server (launched by an editor panel) exits once nobody has asked it anything.
  let idleTimer = null;
  const idleMs = Number(opts.idleExitMs) || 0;
  if (idleMs > 0) {
    idleTimer = setInterval(() => {
      if (Date.now() - ctx.lastSeen >= idleMs) {
        clearInterval(idleTimer);
        (opts.onIdle ?? (() => close().finally(() => process.exit(0))))();
      }
    }, Math.min(idleMs, 30_000));
    idleTimer.unref();
  }

  const close = () => {
    if (idleTimer) clearInterval(idleTimer);
    removePortFile(portFile);
    return Promise.all([closeOne(bound.server), closeOne(bound.v6)]).then(() => undefined);
  };

  return {
    server: bound.server,
    host: DASHBOARD_HOST,
    port: bound.port,
    url,
    opened,
    fallback,
    portFile,
    close,
  };
}
