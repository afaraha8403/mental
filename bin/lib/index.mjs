/**
 * Derived SQLite index for an OKF bundle.
 * Markdown remains SoT. Deleting the db must not lose knowledge.
 *
 * Path: ${XDG_CACHE_HOME:-~/.cache}/mental/<uuid>.index-v<INDEX_VERSION>.sqlite
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, relative } from "node:path";
import { retryTransient } from "./atomic.mjs";
import { fileStamp, isSettled } from "./file-stamp.mjs";
import { cacheMentalDir } from "./watermark.mjs";
import { primeBundleMeta, tryReadConcept } from "./meta-cache.mjs";
import { journalHops, parseFrontmatter } from "./okf.mjs";
import { filterByWindow, timeFields } from "./paging.mjs";

const require = createRequire(import.meta.url);
/**
 * Bump when a table shape changes. It is part of the file name: a host plugin can run an older CLI
 * next to a newer global one, and each must keep its own tables.
 */
export const INDEX_VERSION = "8";

/** How long a connection waits for another process before it reports a locked database. */
const BUSY_MS = 5000;
/** An index of another version that nobody wrote for this long belongs to a CLI that is gone. */
const OLD_INDEX_MS = 30 * 86_400_000;

const SNIPPET_CHARS = 160;
const ISO_DATE_RE = /\d{4}-\d{2}-\d{2}/g;

/**
 * Split a search needle into AND tokens. Punctuation is dropped; words are
 * prefix-matched. Quotes are not a phrase operator. A standalone ISO date
 * (2026-09-24) stays one token so it matches that date, not 2026 AND 09 AND 24.
 * @param {string} needle
 * @returns {string[]}
 */
export function tokenizeQuery(needle) {
  const text = String(needle || "");
  /** @type {string[]} */
  const dates = [];
  const rest = text.replace(ISO_DATE_RE, (m, offset, whole) => {
    const before = whole[offset - 1];
    const after = whole[offset + m.length];
    if ((before && /[\p{L}\p{N}-]/u.test(before)) || (after && /[\p{L}\p{N}-]/u.test(after))) return m;
    dates.push(m);
    return " ";
  });
  const words = rest
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return [...dates, ...words];
}

/** Scripts that put no spaces between words, so a word can start anywhere in a run of letters. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Lower case without accents, as the full-text index compares. @param {string} s */
const fold = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");

const QUESTION_WORDS = new Set(
  "a about actually after again against all also always am an and another any anyone are around as at away be because been before being between both but by can could currently did do does doing done during each either even ever every explain few for from get gets getting go goes going got had happen happening happens has have having here how i if in instead into is it its just know long make makes made many may me might more most much must my need needs never no not now of off often on only or other our out over own please really right same should since so some still such supposed tell than that the their them then there these they thing things this those through to too under until up use used using very want was way we went were what when where whether which while who whose why will with within without work works working would you your".split(
    " ",
  ),
);

/**
 * Lightweight zero-dependency English prefix stemmer (single pass). Maps common inflections and
 * derivations (`verify`/`verifying`/`verification`, `delete`/`deleting`/`deletion`,
 * `process`/`processing`/`processes`, `restore`/`restoring`, `archive`/`archiving`,
 * `migrate`/`migrating`/`migration`) onto a shared prefix that works with SQLite FTS5 `tok*`
 * and JS `startsWith`, without over-stemming technical terms (`redis`, `replay`, `restore`, `archive`).
 * @param {string} raw
 * @returns {string}
 */
export function stemWord(raw) {
  const w = fold(String(raw || "").trim());
  if (w.length < 4 || NO_SPACES.test(w) || /^\d{4}-\d{2}-\d{2}$/.test(w)) return w;
  let m = w.match(/^(\p{L}{3,}?)(?:ifications?|ifying|ified|ifies|ify)$/u);
  if (m) return `${m[1]}if`;
  m = w.match(/^(\p{L}{4,}?)(?:ations|ation|ions|ion|ments|ment|ities|ity|ness)$/u);
  if (m) return m[1];
  m = w.match(/^(\p{L}{4,}?)(?:ings|ing|ied|ies|able|ible|ed|ly)$/u);
  if (m) return m[1];
  m = w.match(/^(\p{L}{4,}?)es$/u);
  if (m && !w.endsWith("gres")) return m[1];
  if (w.length >= 5 && /[^siu]s$/u.test(w)) return w.slice(0, -1);
  if (w.length >= 5 && /[^aeioy]e$/u.test(w)) return w.slice(0, -1);
  return w;
}

/**
 * Domain-agnostic software engineering synonym groups (no runtime deps).
 * Weighted below primary query terms so synonyms aid recall without causing false positives.
 */
const SYNONYM_GROUPS = [
  ["auth", "authenticate", "authentication", "login", "signin", "oauth", "sso"],
  ["jwt", "bearer", "session", "cookie"],
  ["db", "database", "postgres", "postgresql", "mysql", "sqlite"],
  ["retry", "retries", "backoff", "dlq", "deadletter"],
  ["ratelimit", "throttle", "quota", "bucket", "429"],
  ["cap", "ceiling", "limit", "maximum", "max"],
  ["cache", "ttl", "redis", "memcached", "evict"],
  ["delete", "purge", "erase", "remove", "archive", "retention"],
  ["deploy", "release", "rollout", "downtime"],
  ["config", "setting", "env", "flag", "option"],
  ["webhook", "callback", "hmac", "signature"],
  ["duplicate", "double", "idempotent", "idempotency", "dedupe"],
  ["down", "outage", "timeout", "breaker", "fallback", "failover", "unavailable"],
  ["emulator", "simulator", "mock", "sandbox", "stub"],
  ["deadline", "cutoff", "schedule", "cron"],
  ["tolerance", "skew", "window", "replay"],
  ["sanitize", "escape", "inject", "injection", "xss"],
  ["queue", "worker", "background", "async", "job"],
  ["replica", "analytics", "reporting", "rollup"],
  ["email", "mail", "mailer", "smtp"],
  ["provider", "vendor", "saas", "external", "upstream", "sdk"],
  ["pagination", "cursor", "offset", "scroll"],
  ["backup", "dump", "snapshot", "restore", "wal"],
  ["credential", "password", "secret", "ssh", "sftp", "key"],
  ["rotate", "rotation", "renew", "renewal", "expire", "expiry"],
  ["polling", "poll", "push", "stream", "subscribe", "websocket"],
  ["lock", "advisory", "mutex", "serialize", "concurrent"],
  ["compress", "compression", "gzip", "size"],
];

/** @type {Map<string, string[]>} */
const SYNONYM_MAP = (() => {
  const m = new Map();
  for (const group of SYNONYM_GROUPS) {
    const stems = [...new Set(group.map((w) => stemWord(w)).filter((w) => w.length >= 2))];
    for (const s of stems) {
      const prev = m.get(s) ?? [];
      for (const peer of stems) {
        if (peer !== s && !prev.includes(peer)) prev.push(peer);
      }
      m.set(s, prev);
    }
  }
  return m;
})();

/**
 * Synonyms for one already-stemmed token (empty when none apply).
 * @param {string} stem
 * @returns {string[]}
 */
export function synonymsFor(stem) {
  return SYNONYM_MAP.get(stem) ?? [];
}

/**
 * The words of a query worth matching one by one: no question/filler words, and stemmed
 * so inflections (`payments`/`payment`, `retries`/`retry`, `verifying`/`verification`) match.
 * @param {string} q
 * @returns {string[]}
 */
export function looseTokens(q) {
  const out = tokenizeQuery(q.trim().toLowerCase())
    .filter((t) => !QUESTION_WORDS.has(t))
    .map(stemWord)
    .filter(Boolean);
  return [...new Set(out)];
}

/** @param {string} token */
function ftsToken(token) {
  return /^[\p{L}\p{N}]+$/u.test(token) ? `${token}*` : `"${token.replace(/"/g, "")}"*`;
}

/**
 * Whether a word of a text is the searched one.
 * @param {string} word folded
 * @param {string} token folded
 */
const isWord = (word, token) => (NO_SPACES.test(token) ? word.includes(token) : word.startsWith(token));

/**
 * Prefix match on words. The same rule for FTS (`tok*`), LIKE and the file scan,
 * so a substring in the middle of a word is not a hit on any backend.
 * @param {string} text
 * @param {string[]} tokens
 * @param {boolean} any
 */
export function matchesTokens(text, tokens, any = false) {
  const words = fold(String(text || ""))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const hit = (t) => {
    const needle = fold(String(t || ""));
    if (!needle) return true;
    if (needle.includes("-")) return String(text || "").toLowerCase().includes(needle);
    return words.some((w) => isWord(w, needle));
  };
  if (!tokens.length) return true;
  return any ? tokens.some(hit) : tokens.every(hit);
}

/**
 * The search index of one bundle. Safe to delete at any time.
 * @param {string} home
 * @param {string} id
 * @param {NodeJS.ProcessEnv} [env]
 */
export function indexPath(home, id, env = process.env) {
  return join(cacheMentalDir(home, env), `${id}.index-v${INDEX_VERSION}.sqlite`);
}

/**
 * The database that holds the Mental Pro sync ledger and the teammate text index. It keeps the
 * name every earlier version used. A ledger that starts empty would report false conflicts, so
 * this name must not follow INDEX_VERSION.
 * @param {string} home
 * @param {string} id
 * @param {NodeJS.ProcessEnv} [env]
 */
export function syncDbPath(home, id, env = process.env) {
  return join(cacheMentalDir(home, env), `${id}.sqlite`);
}

/**
 * @param {typeof import("node:sqlite").DatabaseSync} DatabaseSync
 * @param {string} file
 */
function openDb(DatabaseSync, file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
  return db;
}

/** The `node:sqlite` constructor, or null on a Node build without it. */
export function loadDatabaseSync() {
  try {
    const mod = require("node:sqlite");
    return mod.DatabaseSync ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {Array<{ type: string, status: string, tags: string[], kind?: string }>} items
 * @param {{ type?: string, status?: string, tag?: string, kind?: string }} [filters]
 */
export function filterConcepts(items, { type, status, tag, kind } = {}) {
  let out = items;
  if (type) out = out.filter((c) => c.type.toLowerCase() === String(type).toLowerCase());
  if (status) out = out.filter((c) => c.status === status);
  if (tag) out = out.filter((c) => c.tags.includes(String(tag)));
  if (kind) out = out.filter((c) => String(c.kind || "").toLowerCase() === String(kind).toLowerCase());
  return out;
}

/**
 * Bundle-relative dest for a markdown link. A leading `/` is the bundle root; `./`, `../` and a
 * plain file name resolve from the source file, as OKF and Markdown viewers do. A bare
 * `notes/x.md` is read as bundle-relative, because Mental 0.17 and older wrote links that way.
 * @param {string} src
 * @param {string} dest
 */
export function normalizeDest(src, dest) {
  let d = String(dest || "")
    .split("#")[0]
    .trim()
    .replace(/\\/g, "/");
  if (!d) return "";
  try {
    d = decodeURIComponent(d);
  } catch {
    // A plain `%` in a file name.
  }
  if (d.startsWith("/")) d = d.slice(1);
  else if (d.startsWith("./") || d.startsWith("../") || !d.includes("/")) {
    const srcDir = src.includes("/") ? src.slice(0, src.lastIndexOf("/")) : "";
    const segs = [...(srcDir ? srcDir.split("/") : []), ...d.split("/")];
    const parts = [];
    for (const s of segs) {
      if (s === "." || s === "") continue;
      if (s === "..") parts.pop();
      else parts.push(s);
    }
    d = parts.join("/");
  }
  if (d && !d.endsWith(".md")) d += ".md";
  return d;
}

/**
 * @param {string} root bundle directory
 * @returns {Array<{
 *   path: string,
 *   type: string,
 *   title: string,
 *   description: string,
 *   status: string,
 *   kind: string,
 *   from: string,
 *   against: string,
 *   tags: string[],
 *   mtime: number,
 *   timestamp: string,
 *   body: string,
 *   searchable: string,
 *   abs: string,
 * }>}
 */
export function listConcepts(root) {
  return conceptFiles(root).map(readConceptFile).filter((c) => c !== null);
}

/**
 * {@link listConcepts} without `body` and `searchable`, for callers that only show or filter
 * metadata. Inside `withBundleMeta` it reads only files that changed.
 * @param {string} root
 */
export function listConceptHeads(root) {
  const files = conceptFiles(root);
  primeBundleMeta(root, files.map((f) => f.rel));
  return files.flatMap((f) => {
    const record = tryReadConcept(root, f.rel);
    if (!record) return [];
    const { data, trust } = record;
    return [{ ...conceptHead(f, data), staleAfter: data.stale_after, verified: data.verified, trust }];
  });
}

/** @typedef {{ rel: string, abs: string, st: import("node:fs").Stats }} ConceptFile */

/**
 * Every OKF file of a bundle, in folder order.
 * @param {string} root
 * @returns {ConceptFile[]}
 */
function conceptFiles(root) {
  /** @type {ConceptFile[]} */
  const out = [];
  walk(root, root, out);
  return out;
}

/**
 * @param {string} base
 * @param {string} dir
 * @param {ConceptFile[]} out
 */
function walk(base, dir, out) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(".") || name === "status") continue;
    // Personal ~/.mental contains UUID slices here; never mix them into this catalog.
    if (dir === base && name === "projects") continue;
    // Sync conflict copies are kept for a person to compare; they must never look like records.
    if (dir === base && name === "conflicts") continue;
    const abs = join(dir, name);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walk(base, abs, out);
      continue;
    }
    if (!name.endsWith(".md")) continue;
    const rel = relative(base, abs).split("\\").join("/");
    if (rel === "index.md" || rel === "log.md") continue;
    out.push({ rel, abs, st });
  }
}

/** @param {ConceptFile} f @param {Record<string, string | string[]>} data */
function conceptHead({ rel, abs, st }, data) {
  const type = String(data.type || inferType(rel));
  return {
    path: rel,
    type,
    title: String(data.title || rel.replace(/\.md$/, "")),
    description: data.description ? String(data.description) : "",
    status: String(data.status || (type.toLowerCase() === "attention" || type.toLowerCase() === "decision" ? "open" : "")),
    kind: data.kind ? String(data.kind) : "",
    from: data.from ? String(data.from) : "",
    against: data.against ? String(data.against) : "",
    tags: Array.isArray(data.tags) ? data.tags.map(String) : data.tags ? [String(data.tags)] : [],
    mtime: Math.floor(st.mtimeMs),
    timestamp: data.timestamp ? String(data.timestamp) : "",
    abs,
  };
}

/** @param {ConceptFile} f */
function readConceptFile(f) {
  let text;
  try {
    text = retryTransient(() => readFileSync(f.abs, "utf8"));
  } catch {
    return null;
  }
  const { data, body } = parseFrontmatter(text);
  const head = conceptHead(f, data);
  return {
    ...head,
    head: data.head ? String(data.head) : "",
    paths: Array.isArray(data.paths) ? data.paths.map(String) : [],
    body,
    searchable: [head.title, head.description, head.tags.join(" "), body].filter(Boolean).join("\n"),
  };
}

/**
 * Journal hops (`## HH:MM — title`) as their own search rows. `list` stays file-level.
 * @param {ReturnType<typeof listConcepts>} concepts
 */
export function expandJournalSections(concepts) {
  /** @type {ReturnType<typeof listConcepts>} */
  const out = [];
  for (const c of concepts) {
    if (c.type !== "Journal") {
      out.push(c);
      continue;
    }
    const hops = journalHops(c.body);
    if (hops.length === 0) {
      out.push(c);
      continue;
    }
    for (const hop of hops) {
      const searchable = [hop.title, hop.body].filter(Boolean).join("\n");
      const head = hop.body.match(/^Head:\s*([0-9a-f]{7,40})\s*$/im)?.[1] || "";
      const paths = (hop.body.match(/^Paths:\s*(.+)$/im)?.[1] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      out.push({
        ...c,
        path: `${c.path}#${hop.fragment}`,
        title: hop.title,
        description: "",
        body: hop.body,
        searchable,
        head,
        paths,
      });
    }
  }
  return out;
}

function typeRank(type) {
  const t = String(type || "").toLowerCase();
  if (t === "decision") return 0;
  if (t === "note") return 1;
  if (t === "attention") return 2;
  if (t === "journal") return 3;
  return 4;
}

const TYPE_ORDER_SQL = `CASE lower(c.type)
  WHEN 'decision' THEN 0
  WHEN 'note' THEN 1
  WHEN 'attention' THEN 2
  WHEN 'journal' THEN 3
  ELSE 4 END`;

function inferType(rel) {
  if (rel.startsWith("journal/")) return "Journal";
  if (rel.startsWith("decisions/")) return "Decision";
  if (rel.startsWith("notes/")) return "Note";
  if (rel.startsWith("attention/")) return "Attention";
  return "Note";
}

/**
 * How a record links to another one: relative to its own file, so the link opens in any viewer.
 * @param {string} src Bundle-relative path of the file that holds the link.
 * @param {string} dest Bundle-relative path it points to.
 * @returns {string}
 * @example linkTo("decisions/a.md", "notes/b.md") // "../notes/b.md"
 */
export function linkTo(src, dest) {
  // A space or a parenthesis would end the link in Markdown.
  const rel = posix.relative(posix.dirname(src), dest).replace(/[%\s()]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
  return rel.startsWith("../") ? rel : `./${rel}`;
}

const LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;
/** A link inside code only shows how a link looks. */
const CODE_OR_LINK_RE = new RegExp(`\`\`\`[\\s\\S]*?(?:\`\`\`|$)|\`[^\`\\n]+\`|${LINK_RE.source}`, "g");

/**
 * The text with every link in the old bundle-relative spelling (`notes/x.md`) changed to one that
 * opens from the file itself. Links to records that do not exist stay as they are.
 * @param {string} src Bundle-relative path of the file.
 * @param {string} text
 * @param {(path: string) => boolean} exists
 * @returns {{ text: string, count: number }}
 */
export function repairLinks(src, text, exists) {
  let count = 0;
  const next = text.replace(CODE_OR_LINK_RE, (whole, raw) => {
    if (raw === undefined) return whole;
    const dest = raw.trim();
    const [path, ...hash] = dest.split("#");
    if (!/^(attention|decisions|journal|notes)\/[^\s]+\.md$/.test(path)) return whole;
    if (!exists(path) || exists(posix.join(posix.dirname(src), path))) return whole;
    count++;
    return whole.replace(`(${raw})`, `(${[linkTo(src, path), ...hash].join("#")})`);
  });
  return { text: next, count };
}

/**
 * @param {string} src
 * @param {string} body
 * @returns {Array<{ src: string, dest: string, raw: string }>}
 */
export function extractLinks(src, body) {
  /** @type {Array<{ src: string, dest: string, raw: string }>} */
  const out = [];
  let m;
  const re = new RegExp(LINK_RE.source, "g");
  while ((m = re.exec(body))) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith("http:") || raw.startsWith("https:") || raw.startsWith("mailto:")) continue;
    const dest = normalizeDest(src, raw);
    if (!dest) continue;
    out.push({ src, dest, raw });
  }
  return out;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    stamp TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS concepts (
    path TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT,
    description TEXT,
    status TEXT,
    kind TEXT,
    from_val TEXT,
    against TEXT,
    tags_json TEXT,
    mtime INTEGER,
    timestamp TEXT,
    body_text TEXT
  );
  CREATE TABLE IF NOT EXISTS links (
    src TEXT NOT NULL,
    dest TEXT NOT NULL,
    raw TEXT
  );
  CREATE TABLE IF NOT EXISTS concept_paths (
    concept TEXT NOT NULL,
    path TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS concept_head (
    concept TEXT NOT NULL,
    sha TEXT NOT NULL
  );
`;

const FTS_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS concepts_fts USING fts5(path, title, body_text);`;

/**
 * FTS5 is optional. Some Node `node:sqlite` builds ship without the module.
 * Concepts + links still index; search falls back to LIKE / file scan.
 * @param {import("node:sqlite").DatabaseSync} db
 */
function enableFts5(db) {
  try {
    db.exec(FTS_SQL);
    return true;
  } catch {
    return false;
  }
}

/** Removing a file's rows scans the tables, so past this many files a rebuild is faster. */
const REBUILD_AT = 100;
/** Stamp stored for a file that was still changing when it was indexed. It never matches, so the next pass reads the file again. */
const UNSETTLED = "";

/**
 * True when an error indicates a corrupt or non-database SQLite cache file.
 * @param {unknown} err
 */
export function isCorruptSqliteError(err) {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const code = /** @type {{ code?: string, errstr?: string }} */ (err)?.code ?? "";
  const errstr = /** @type {{ errstr?: string }} */ (err)?.errstr ?? "";
  return /not a database|malformed|corrupt|SQLITE_NOTADB|SQLITE_CORRUPT|disk image/i.test(`${msg} ${code} ${errstr}`);
}

/** Delete a disposable SQLite index file and its WAL/SHM/journal sidecars, retrying transient locks. @param {string} file */
function removeIndexFiles(file) {
  for (const p of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) {
    try {
      retryTransient(() => {
        try {
          unlinkSync(p);
        } catch (err) {
          if (/** @type {{ code?: string }} */ (err)?.code !== "ENOENT") throw err;
        }
      });
    } catch {
      // still locked or inaccessible; caller will surface any remaining failure on retry
    }
  }
}

/**
 * Check whether an existing SQLite index file is readable and structurally valid.
 * Opens read-only so locks or permission errors are never misclassified as corruption.
 * @param {string} file
 * @returns {{ exists: boolean, ok: boolean, corrupt?: boolean, error?: string }}
 */
export function checkIndexHealth(file) {
  if (!existsSync(file)) return { exists: false, ok: true };
  const DatabaseSync = loadDatabaseSync();
  if (!DatabaseSync) return { exists: true, ok: true };
  /** @type {import("node:sqlite").DatabaseSync | null} */
  let db = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    const qc = db.prepare("PRAGMA quick_check").get();
    const verdict = qc ? String(Object.values(qc)[0] ?? "") : "";
    if (verdict.toLowerCase() !== "ok") {
      return { exists: true, ok: false, corrupt: true, error: verdict || "sqlite quick_check failed" };
    }
    db.prepare("SELECT count(*) AS n FROM concepts").get();
    return { exists: true, ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const missingSchema = /no such table/i.test(error);
    if (isCorruptSqliteError(err) || missingSchema) {
      return { exists: true, ok: false, corrupt: true, error };
    }
    // Busy or read-only/permission errors are not corruption.
    return { exists: true, ok: true, error };
  } finally {
    try {
      db?.close();
    } catch {
      // already closed
    }
  }
}

/**
 * Brings the index in line with the files on disk. It reads only files that are new or changed
 * since the last pass, and does not write when there are none. If the derived cache file is corrupt,
 * deletes it and rebuilds from Markdown automatically.
 * @param {{ root: string, id: string, home: string, env?: NodeJS.ProcessEnv, full?: boolean }} opts full: read every file again
 * @returns {{ ok: boolean, path: string | null, concepts: number, backend: "sqlite" | "none", fts5?: boolean, rebuilt?: boolean, error?: string }}
 */
export function reindexBundle({ root, id, home, env = process.env, full = false }) {
  const file = indexPath(home, id, env);
  const DatabaseSync = loadDatabaseSync();
  if (!DatabaseSync) {
    return { ok: false, path: file, concepts: 0, backend: "none", error: "node:sqlite unavailable" };
  }
  const attempt = (forceFull, rebuilt) => {
    /** @type {import("node:sqlite").DatabaseSync | null} */
    let db = null;
    try {
      const isNew = !existsSync(file);
      mkdirSync(dirname(file), { recursive: true });
      db = openDb(DatabaseSync, file);
      if (forceFull || !isCurrent(db, conceptFiles(root))) {
        db.exec("PRAGMA journal_mode = WAL");
        db.exec("BEGIN IMMEDIATE");
        try {
          db.exec(SCHEMA_SQL);
          const fts5 = enableFts5(db);
          // List the files again under the write lock: another process may have just indexed them.
          applyChanges(db, conceptFiles(root), { root, fts5, full: forceFull });
          db.exec("COMMIT");
        } catch (err) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // the connection is already closing
          }
          throw err;
        }
        if (isNew) removeOldIndexes(home, id, env);
      }
      const concepts = Number(db.prepare("SELECT count(*) AS n FROM concepts").get()?.n ?? 0);
      const fts5 = db.prepare("SELECT value FROM meta WHERE key = 'fts5'").get()?.value === "1";
      return { ok: true, path: file, concepts, backend: "sqlite", fts5, ...(rebuilt ? { rebuilt: true } : {}) };
    } finally {
      try {
        db?.close();
      } catch {
        // already closed
      }
    }
  };
  try {
    return attempt(full, false);
  } catch (err) {
    if (isCorruptSqliteError(err)) {
      removeIndexFiles(file);
      try {
        return attempt(true, true);
      } catch (retryErr) {
        return { ok: false, path: file, concepts: 0, backend: "none", error: retryErr instanceof Error ? retryErr.message : String(retryErr) };
      }
    }
    return { ok: false, path: file, concepts: 0, backend: "none", error: err instanceof Error ? err.message : String(err) };
  }
}

/** @param {import("node:sqlite").DatabaseSync} db @returns {Map<string, string>} */
function storedStamps(db) {
  return new Map(db.prepare("SELECT path, stamp FROM files").all().map((r) => [String(r.path), String(r.stamp)]));
}

/** @param {import("node:sqlite").DatabaseSync} db @param {ConceptFile[]} files */
function isCurrent(db, files) {
  try {
    const stored = storedStamps(db);
    return stored.size === files.length && files.every((f) => stored.get(f.rel) === JSON.stringify(fileStamp(f.st)));
  } catch {
    return false; // no tables yet
  }
}

/**
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {ConceptFile[]} files
 * @param {{ root: string, fts5: boolean, full: boolean }} opts
 */
function applyChanges(db, files, { root, fts5, full }) {
  if (full || countOutdated(db, files) > REBUILD_AT) {
    db.exec("DELETE FROM files; DELETE FROM concepts; DELETE FROM links; DELETE FROM concept_paths; DELETE FROM concept_head;");
    if (fts5) db.exec("DELETE FROM concepts_fts;");
  }
  const stored = storedStamps(db);
  const onDisk = new Set(files.map((f) => f.rel));
  const changed = files.filter((f) => stored.get(f.rel) !== JSON.stringify(fileStamp(f.st)));
  const outdated = [...changed.map((f) => f.rel).filter((rel) => stored.has(rel)), ...[...stored.keys()].filter((rel) => !onDisk.has(rel))];

  // A journal file owns one row per hop, named `<file>#<hop>`.
  const owned = (column) => `(${column} = ? OR substr(${column}, 1, length(?) + 1) = ? || '#')`;
  const removals = [
    `DELETE FROM concepts WHERE ${owned("path")}`,
    `DELETE FROM concept_paths WHERE ${owned("concept")}`,
    `DELETE FROM concept_head WHERE ${owned("concept")}`,
    ...(fts5 ? [`DELETE FROM concepts_fts WHERE ${owned("path")}`] : []),
  ].map((sql) => db.prepare(sql));
  const dropLinks = db.prepare("DELETE FROM links WHERE src = ?");
  const dropFile = db.prepare("DELETE FROM files WHERE path = ?");
  for (const rel of outdated) {
    for (const r of removals) r.run(rel, rel, rel);
    dropLinks.run(rel);
    dropFile.run(rel);
  }

  const insC = db.prepare(
    "INSERT INTO concepts (path, type, title, description, status, kind, from_val, against, tags_json, mtime, timestamp, body_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const insL = db.prepare("INSERT INTO links (src, dest, raw) VALUES (?, ?, ?)");
  const insP = db.prepare("INSERT INTO concept_paths (concept, path) VALUES (?, ?)");
  const insH = db.prepare("INSERT INTO concept_head (concept, sha) VALUES (?, ?)");
  const insF = fts5 ? db.prepare("INSERT INTO concepts_fts (path, title, body_text) VALUES (?, ?, ?)") : null;
  const insS = db.prepare("INSERT INTO files (path, stamp) VALUES (?, ?)");
  for (const f of changed) {
    const concept = readConceptFile(f);
    if (!concept) continue;
    for (const c of expandJournalSections([concept])) {
      insC.run(c.path, c.type, c.title, c.description, c.status, c.kind, c.from, c.against, JSON.stringify(c.tags), c.mtime, c.timestamp, c.searchable);
      insF?.run(c.path, c.title, c.searchable);
      if (c.head) insH.run(c.path, c.head);
      for (const p of c.paths || []) insP.run(c.path, p);
    }
    for (const l of extractLinks(concept.path, concept.body)) insL.run(l.src, l.dest, l.raw);
    // The stamp was taken before the read, so a change during the read shows on the next pass.
    const stamp = fileStamp(f.st);
    insS.run(f.rel, isSettled(stamp) ? JSON.stringify(stamp) : UNSETTLED);
  }
  const meta = db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
  meta.run("root", root);
  meta.run("builtAt", new Date().toISOString());
  meta.run("fts5", fts5 ? "1" : "0");
}

/** @param {import("node:sqlite").DatabaseSync} db @param {ConceptFile[]} files */
function countOutdated(db, files) {
  const now = new Map(files.map((f) => [f.rel, JSON.stringify(fileStamp(f.st))]));
  return [...storedStamps(db)].filter(([rel, stamp]) => now.get(rel) !== stamp).length;
}

/** Removes this bundle's index files of other versions once no CLI has written them for a month. */
function removeOldIndexes(home, id, env) {
  const dir = cacheMentalDir(home, env);
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(`${id}.index-v`) || name.startsWith(`${id}.index-v${INDEX_VERSION}.`)) continue;
      const abs = join(dir, name);
      if (Date.now() - statSync(abs).mtimeMs > OLD_INDEX_MS) unlinkSync(abs);
    }
  } catch {
    // only disk space
  }
}

/**
 * @param {{
 *   type?: string,
 *   status?: string,
 *   tag?: string,
 *   kind?: string,
 * }} filters
 * @returns {{ sql: string, params: string[] }}
 */
function filterSql(filters) {
  /** @type {string[]} */
  const clauses = [];
  /** @type {string[]} */
  const params = [];
  if (filters.type) {
    clauses.push("lower(c.type) = lower(?)");
    params.push(filters.type);
  }
  if (filters.status) {
    clauses.push("c.status = ?");
    params.push(filters.status);
  }
  if (filters.kind) {
    clauses.push("lower(c.kind) = lower(?)");
    params.push(filters.kind);
  }
  if (filters.tag) {
    clauses.push("EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value = ?)");
    params.push(filters.tag);
  }
  return { sql: clauses.length ? ` AND ${clauses.join(" AND ")}` : "", params };
}

/**
 * @param {{
 *   root: string,
 *   id?: string | null,
 *   home?: string | null,
 *   env?: NodeJS.ProcessEnv,
 *   q: string,
 *   type?: string,
 *   status?: string,
 *   tag?: string,
 *   kind?: string,
 *   limit?: number,
 *   offset?: number,
 *   sinceMs?: number,
 *   untilMs?: number,
 *   any?: boolean,
 *   keepRank?: boolean,
 *   keepText?: boolean,
 * }} opts `keepRank` and `keepText` add the text rank and the full text to each hit.
 */
export function searchBundle({
  root,
  id = null,
  home = null,
  env = process.env,
  q,
  type,
  status,
  tag,
  kind,
  limit = 50,
  offset = 0,
  sinceMs,
  untilMs,
  any = false,
  keepRank = false,
  keepText = false,
}) {
  const needle = q.trim().toLowerCase();
  const tokens = tokenizeQuery(needle);
  const op = any ? "or" : "and";
  const parsed = { tokens, op };
  const filters = { type, status, tag, kind };
  const finish = (backend, all) => {
    const kept = filterByWindow(
      all.filter((h) => !h.path.startsWith("projects/")),
      { sinceMs, untilMs },
    );
    const hits = kept.slice(offset, offset + limit).map(({ mtime, rank, text, ...h }) => ({
      ...h,
      ...(keepRank ? { rank } : {}),
      ...(keepText ? { text } : {}),
    }));
    return { backend, hits, total: kept.length, offset, ...parsed };
  };
  if (id && home) {
    const file = indexPath(home, id, env);
    const DatabaseSync = loadDatabaseSync();
    if (DatabaseSync) {
      const fresh = reindexBundle({ root, id, home, env }).ok;
      try {
        if (fresh) return finish("sqlite", searchSqlite(DatabaseSync, file, needle, { ...filters, any, tokens }));
      } catch (err) {
        if (isCorruptSqliteError(err)) {
          removeIndexFiles(file);
          if (reindexBundle({ root, id, home, env, full: true }).ok) {
            try {
              return finish("sqlite", searchSqlite(DatabaseSync, file, needle, { ...filters, any, tokens }));
            } catch {
              // fall through to scan
            }
          }
        }
      }
    }
  }
  return finish("scan", searchScan(expandJournalSections(listConcepts(root)), needle, { ...filters, any, tokens }));
}

/** Field weights and BM25 parameters for blended search ranking. */
const TITLE_WEIGHT = 5.0;
const TAG_WEIGHT = 3.5;
const SYNONYM_WEIGHT = 0.35;
const BM25_K = 1.2;
const BM25_B = 0.75;

/** Soft record-type prior: durable records (Decisions, Notes) slightly outrank transient logs when relevance ties. */
function typePrior(type) {
  const t = String(type || "").toLowerCase();
  if (t === "decision") return 1.2;
  if (t === "note") return 1.15;
  if (t === "attention") return 0.95;
  if (t === "journal") return 0.85;
  return 1.0;
}

/**
 * Split folded text into searchable words while keeping standalone ISO dates (`YYYY-MM-DD`) intact
 * so date tokens score identically to regular words.
 * @param {string} s
 * @returns {{ words: string[], length: number }}
 */
function tokenizeField(s) {
  const folded = fold(String(s || ""));
  /** @type {string[]} */
  const dates = [];
  const rest = folded.replace(ISO_DATE_RE, (m, offset, whole) => {
    const before = whole[offset - 1];
    const after = whole[offset + m.length];
    if ((before && /[\p{L}\p{N}-]/u.test(before)) || (after && /[\p{L}\p{N}-]/u.test(after))) return m;
    dates.push(m);
    return " ";
  });
  const parts = rest.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const words = dates.length ? [...dates, ...parts] : parts;
  let length = dates.length;
  for (const w of parts) {
    // Count unspaced CJK/Thai runs by character length so BM25 length normalization stays fair.
    length += NO_SPACES.test(w) ? Math.max(1, Math.ceil(w.length / 2)) : 1;
  }
  return { words, length: Math.max(1, length) };
}

/**
 * Count occurrences of every unique query needle across a word list in one linear pass using
 * a 2-character prefix bucket map (plus substring scan only for unspaced-script needles).
 * @param {string[]} words
 * @param {Map<string, Array<{ needle: string, idx: number }>>} prefixBuckets
 * @param {Array<{ needle: string, idx: number }>} shortOrCjk
 * @param {number} needleCount
 * @returns {Int32Array}
 */
function countNeedlesInField(words, prefixBuckets, shortOrCjk, needleCount) {
  const counts = new Int32Array(needleCount);
  for (let wi = 0; wi < words.length; wi++) {
    const w = words[wi];
    if (w.length >= 2) {
      const bucket = prefixBuckets.get(w.slice(0, 2));
      if (bucket) {
        for (let bi = 0; bi < bucket.length; bi++) {
          const entry = bucket[bi];
          if (w.startsWith(entry.needle)) counts[entry.idx] += 1;
        }
      }
    }
    if (shortOrCjk.length) {
      for (let si = 0; si < shortOrCjk.length; si++) {
        const entry = shortOrCjk[si];
        if (NO_SPACES.test(entry.needle)) {
          let at = w.indexOf(entry.needle);
          while (at >= 0) {
            counts[entry.idx] += 1;
            at = w.indexOf(entry.needle, at + entry.needle.length);
          }
        } else if (w.startsWith(entry.needle)) {
          counts[entry.idx] += 1;
        }
      }
    }
  }
  return counts;
}

/**
 * Unified BM25 + concept coverage + header-alignment scorer for blended strict+partial search.
 * Handles morphological stems, ISO dates, weighted synonyms, distractor body-only mentions,
 * and unanswerable gating in a single pass per document.
 * @param {string[]} tokens primary stemmed content tokens
 * @param {Array<{ key?: string, path: string, type: string, title: string, tags?: string[], text: string }>} docs
 * @param {Set<string>} strictKeys document keys (`project:path` or `path`) that satisfied strict AND
 * @returns {Array<{ score: number, primaryHits: number, distinctConcepts: number, headerHits: number }>}
 */
export function scoreBlendedDocs(tokens, docs, strictKeys) {
  /** @type {Map<string, number>} */
  const needleIndex = new Map();
  const registerNeedle = (n) => {
    const f = fold(n);
    if (!needleIndex.has(f)) needleIndex.set(f, needleIndex.size);
    return /** @type {number} */ (needleIndex.get(f));
  };

  const concepts = tokens.map((t) => {
    const p = fold(t);
    return {
      primaryIdx: registerNeedle(p),
      synIdxs: synonymsFor(p).map(registerNeedle),
    };
  });

  /** @type {Map<string, Array<{ needle: string, idx: number }>>} */
  const prefixBuckets = new Map();
  /** @type {Array<{ needle: string, idx: number }>} */
  const shortOrCjk = [];
  for (const [needle, idx] of needleIndex) {
    if (needle.length < 2 || NO_SPACES.test(needle)) {
      shortOrCjk.push({ needle, idx });
    } else {
      const k = needle.slice(0, 2);
      const list = prefixBuckets.get(k);
      if (list) list.push({ needle, idx });
      else prefixBuckets.set(k, [{ needle, idx }]);
    }
  }
  const needleCount = needleIndex.size;

  const rows = docs.map((d) => {
    const titleTok = tokenizeField(`${d.title} ${d.path}`);
    const tagTok = tokenizeField((d.tags || []).join(" "));
    const bodyTok = tokenizeField(d.text);

    const cTitle = countNeedlesInField(titleTok.words, prefixBuckets, shortOrCjk, needleCount);
    const cTag = countNeedlesInField(tagTok.words, prefixBuckets, shortOrCjk, needleCount);
    const cBody = countNeedlesInField(bodyTok.words, prefixBuckets, shortOrCjk, needleCount);

    let primaryHits = 0;
    let distinctConcepts = 0;
    let headerHits = 0;
    let coverageSum = 0;

    const tf = concepts.map((c) => {
      const pTitle = cTitle[c.primaryIdx];
      const pTag = cTag[c.primaryIdx];
      const pBody = cBody[c.primaryIdx];
      const hasPrimary = pTitle + pTag + pBody > 0;

      let sTitle = 0;
      let sTag = 0;
      let sBody = 0;
      for (let i = 0; i < c.synIdxs.length; i++) {
        const si = c.synIdxs[i];
        sTitle += cTitle[si];
        sTag += cTag[si];
        sBody += cBody[si];
      }
      const hasSyn = sTitle + sTag + sBody > 0;

      if (hasPrimary) {
        primaryHits += 1;
        distinctConcepts += 1;
        coverageSum += 1.0;
        if (pTitle + pTag > 0) headerHits += 1;
      } else if (hasSyn) {
        distinctConcepts += 1;
        coverageSum += 0.65;
        if (sTitle + sTag > 0) headerHits += 1;
      }

      const primaryTf = TITLE_WEIGHT * pTitle + TAG_WEIGHT * pTag + pBody;
      const synTf = SYNONYM_WEIGHT * (TITLE_WEIGHT * sTitle + TAG_WEIGHT * sTag + sBody);
      return primaryTf + (hasPrimary ? synTf * 0.25 : synTf);
    });

    return {
      key: d.key ?? d.path,
      type: d.type,
      length: bodyTok.length,
      tf,
      primaryHits,
      distinctConcepts,
      headerHits,
      coverage: concepts.length ? coverageSum / concepts.length : 0,
    };
  });

  const nDocs = rows.length || 1;
  const average = rows.reduce((n, r) => n + r.length, 0) / nDocs || 1;
  const df = concepts.map((_, i) => rows.filter((r) => r.tf[i] > 0).length);
  const idf = df.map((d) => Math.log(1 + (nDocs + 1) / (d + 0.5)));

  return rows.map((r) => {
    let bm25 = 0;
    for (let i = 0; i < r.tf.length; i++) {
      const f = r.tf[i];
      if (f <= 0) continue;
      bm25 += (idf[i] * f * (BM25_K + 1)) / (f + BM25_K * (1 - BM25_B + (BM25_B * r.length) / average));
    }
    let score = bm25 * (0.25 + 0.75 * Math.pow(r.coverage, 1.5));
    if (r.headerHits > 0) {
      score *= 1 + 0.35 * Math.min(r.headerHits, 3);
    }
    if (strictKeys.has(r.key)) {
      // Exact AND hits that align with title/tags get a strong boost; body-only passing mentions
      // (distractors quoting a question) do not bury real answering records.
      score *= r.headerHits > 0 ? 1.35 : 0.85;
    }
    score *= typePrior(r.type);
    return { score, primaryHits: r.primaryHits, distinctConcepts: r.distinctConcepts, headerHits: r.headerHits };
  });
}

/**
 * Collect candidate pool for blended search from one bundle without scoring yet, so multi-project
 * searches can score the combined pool with one comparable global BM25 IDF distribution.
 * @param {Omit<Parameters<typeof searchBundle>[0], "q" | "any" | "keepRank"> & {
 *   queries: string[],
 *   strictHits?: Array<Record<string, unknown>>,
 * }} opts
 */
export function collectBlendedCandidates({ queries, strictHits = [], ...base }) {
  const tokens = [...new Set(queries.flatMap(looseTokens))];
  if (tokens.length === 0) return { backend: "scan", pool: [], tokens };
  const expanded = [...new Set([...tokens, ...tokens.flatMap(synonymsFor)])];
  const found = searchBundle({ ...base, q: expanded.join(" "), any: true, limit: Infinity, offset: 0, keepRank: true, keepText: true });
  /** @type {Map<string, any>} */
  const byPath = new Map();
  for (const h of found.hits) byPath.set(h.path, h);
  for (const h of strictHits) {
    if (!byPath.has(String(h.path))) byPath.set(String(h.path), h);
  }
  return { backend: found.backend, pool: [...byPath.values()], tokens };
}

/**
 * Rank and gate a collected candidate pool (single-project or multi-project) using global BM25.
 * @param {{ tokens: string[], pool: Array<Record<string, any>>, strictKeys: Set<string>, limit?: number, offset?: number }} opts
 */
export function rankBlendedPool({ tokens, pool, strictKeys, limit = 50, offset = 0 }) {
  if (tokens.length === 0 || pool.length === 0) return { hits: [], total: 0 };
  const keyOf = (h) => (h.project != null ? `${h.project}:${h.path}` : String(h.path));
  const scored = scoreBlendedDocs(
    tokens,
    pool.map((h) => ({
      key: keyOf(h),
      path: String(h.path),
      type: String(h.type || ""),
      title: String(h.title || ""),
      tags: Array.isArray(h.tags) ? h.tags : [],
      text: String(h.text ?? h.snippet ?? ""),
    })),
    strictKeys,
  );
  const requirePrimary = strictKeys.size === 0;
  const ranked = pool
    .map((h, i) => {
      const { text, rank, ...clean } = h;
      return { ...clean, ...scored[i] };
    })
    .filter((h) => {
      if (h.score <= 0) return false;
      if (!requirePrimary) return h.primaryHits > 0 || h.distinctConcepts >= 2 || strictKeys.has(keyOf(h));
      // Unanswerable gating: never return a spurious hit from a single synonym alone.
      if (h.primaryHits === 0 && h.distinctConcepts < 2) return false;
      if (tokens.length >= 3 && h.primaryHits === 0 && h.headerHits === 0) return false;
      return true;
    })
    .sort((a, b) => b.score - a.score || typeRank(a.type) - typeRank(b.type) || String(a.path).localeCompare(String(b.path)));

  const hits = ranked.slice(offset, offset + limit).map(({ primaryHits, distinctConcepts, headerHits, ...h }) => h);
  return { hits, total: ranked.length };
}

/**
 * Blended strict + partial search over stemmed content tokens and weighted generic software
 * synonyms. Used both for loose fallback (when strict AND found 0 hits) and for blending
 * multi-word plain-language queries where 1–5 body-only distractors would otherwise hide answers.
 * @param {Omit<Parameters<typeof searchBundle>[0], "q" | "any" | "keepRank"> & {
 *   queries: string[],
 *   strictHits?: Array<Record<string, unknown>>,
 * }} opts
 */
export function searchBlended({ queries, strictHits = [], limit = 50, offset = 0, ...base }) {
  const { backend, pool, tokens } = collectBlendedCandidates({ queries, strictHits, ...base });
  if (tokens.length === 0 || pool.length === 0) {
    return { backend, hits: [], total: 0, offset, tokens, op: "or" };
  }
  const strictKeys = new Set(strictHits.map((h) => (h.project != null ? `${h.project}:${h.path}` : String(h.path))));
  const { hits, total } = rankBlendedPool({ tokens, pool, strictKeys, limit, offset });
  return { backend, hits, total, offset, tokens, op: "or" };
}

/**
 * Records that hold at least one of the words, best first. Each hit carries its `score`.
 * @param {Omit<Parameters<typeof searchBundle>[0], "q" | "any" | "keepRank"> & { queries: string[] }} opts
 */
export function searchLoose({ queries, limit = 50, offset = 0, ...base }) {
  return searchBlended({ queries, strictHits: [], limit, offset, ...base });
}

/**
 * Union of several searches (MCP `q` as string[]). Each query keeps its own AND tokens.
 * Pass batches built with an unbounded limit and offset 0; paging applies here.
 * @param {Array<ReturnType<typeof searchBundle>>} batches
 * @param {number} [limit]
 * @param {number} [offset]
 */
export function mergeSearchResults(batches, limit = 50, offset = 0) {
  const seen = new Set();
  /** @type {Array<ReturnType<typeof searchBundle>["hits"][number]>} */
  const hits = [];
  /** @type {string[]} */
  const tokens = [];
  const tokenSeen = new Set();
  let backend = batches[0]?.backend ?? "scan";
  for (const b of batches) {
    if (b.backend === "scan") backend = "scan";
    for (const t of b.tokens || []) {
      if (tokenSeen.has(t)) continue;
      tokenSeen.add(t);
      tokens.push(t);
    }
    for (const h of b.hits) {
      if (seen.has(h.path)) continue;
      seen.add(h.path);
      hits.push(h);
    }
  }
  hits.sort((a, b) => {
    const tr = typeRank(a.type) - typeRank(b.type);
    if (tr) return tr;
    const ar = Number(a.rank ?? 0);
    const br = Number(b.rank ?? 0);
    if (ar !== br) return ar - br;
    return a.path.localeCompare(b.path);
  });
  const page = hits.slice(offset, offset + limit).map(({ rank, ...h }) => h);
  return { backend, hits: page, total: hits.length, offset, tokens, op: "or" };
}

/**
 * @param {typeof import("node:sqlite").DatabaseSync} DatabaseSync
 */
function searchSqlite(DatabaseSync, file, needle, { type, status, tag, kind, any = false, tokens = [] }) {
  const db = openDb(DatabaseSync, file);
  try {
    const { sql: extra, params: filterParams } = filterSql({ type, status, tag, kind });
    const likeBits = tokenLikeClause(tokens.length ? tokens : [needle], any);
    const like = db.prepare(
      `SELECT c.path AS path, c.type AS type, c.title AS title, c.description AS description,
              c.status AS status, c.kind AS kind, c.tags_json AS tags_json, c.body_text AS body_text,
              c.mtime AS mtime, c.timestamp AS timestamp
       FROM concepts c
       WHERE ${likeBits.sql}${extra}
       ORDER BY ${TYPE_ORDER_SQL}, CASE WHEN lower(c.title) LIKE ? THEN 0 ELSE 1 END, c.path`,
    );
    let rows = [];
    try {
      const fts = db.prepare(
        `SELECT c.path AS path, c.type AS type, c.title AS title, c.description AS description,
                c.status AS status, c.kind AS kind, c.tags_json AS tags_json, c.body_text AS body_text,
                c.mtime AS mtime, c.timestamp AS timestamp,
                snippet(concepts_fts, 2, '', '', '…', 32) AS snippet,
                bm25(concepts_fts, 0.0, 10.0, 1.0) AS rank
         FROM concepts_fts
         JOIN concepts c ON c.path = concepts_fts.path
         WHERE concepts_fts MATCH ?${extra}
         ORDER BY ${TYPE_ORDER_SQL}, rank`,
      );
      const joinOp = any ? " OR " : " AND ";
      const q = tokens.length ? tokens.map(ftsToken).join(joinOp) : needle;
      // The full-text index knows only the start of such a run, so the texts themselves are read.
      rows = tokens.some((t) => NO_SPACES.test(t)) ? [] : fts.all(q, ...filterParams);
    } catch {
      rows = [];
    }
    const terms = tokens.length ? tokens : needle ? [needle] : [];
    rows = (rows || []).filter((r) => matchesTokens(`${r.title}\n${r.body_text || ""}\n${r.path}`, terms, any));
    if (rows.length === 0) {
      try {
        const titlePat = `%${(tokens[0] || needle).replace(/%/g, "")}%`;
        rows = like.all(...likeBits.params, ...filterParams, titlePat);
      } catch {
        rows = [];
      }
      rows = (rows || []).filter((r) => matchesTokens(`${r.title}\n${r.body_text || ""}\n${r.path}`, terms, any));
      // SQLite lower()/LIKE is ASCII-only; when FTS was bypassed (e.g. mixed CJK + accented query)
      // and LIKE missed accented docs, scan the filtered concept rows in JS for exact fold parity.
      if (rows.length === 0 && terms.some((t) => NO_SPACES.test(t) || /[^\x00-\x7F]/.test(t))) {
        try {
          const allFiltered = db
            .prepare(
              `SELECT c.path AS path, c.type AS type, c.title AS title, c.description AS description,
                      c.status AS status, c.kind AS kind, c.tags_json AS tags_json, c.body_text AS body_text,
                      c.mtime AS mtime, c.timestamp AS timestamp
               FROM concepts c
               WHERE 1=1${extra}
               ORDER BY ${TYPE_ORDER_SQL}, c.path`,
            )
            .all(...filterParams);
          rows = (allFiltered || []).filter((r) => matchesTokens(`${r.title}\n${r.body_text || ""}\n${r.path}`, terms, any));
        } catch {
          rows = [];
        }
      }
      for (const r of rows) r.rank = matchesTokens(String(r.title || ""), terms, true) ? 0 : 1;
    }
    return (rows || []).map((r) => rowToHit(r, needle));
  } finally {
    db.close();
  }
}

/**
 * @param {string[]} tokens
 * @param {boolean} any
 */
function tokenLikeClause(tokens, any) {
  const per = tokens.map(() => `(lower(c.title) LIKE ? OR lower(c.body_text) LIKE ? OR lower(c.path) LIKE ?)`);
  const sql = `(${per.join(any ? " OR " : " AND ")})`;
  const params = tokens.flatMap((t) => {
    const p = `%${String(t).replace(/%/g, "")}%`;
    return [p, p, p];
  });
  return { sql, params };
}

/**
 * @param {Record<string, unknown>} r
 * @param {string} needle
 */
function rowToHit(r, needle) {
  const body = String(r.body_text ?? r.snippet ?? "");
  const snippet = r.snippet != null && String(r.snippet).trim() ? String(r.snippet).trim() : scanSnippet(body, needle);
  const mtime = Number(r.mtime) || 0;
  const timestamp = r.timestamp ? String(r.timestamp) : "";
  return {
    path: String(r.path ?? ""),
    type: String(r.type ?? ""),
    title: String(r.title || ""),
    description: String(r.description || ""),
    status: String(r.status || ""),
    kind: String(r.kind || ""),
    tags: parseTagsJson(r.tags_json),
    snippet,
    text: body,
    rank: Number.isFinite(Number(r.rank)) ? Number(r.rank) : 0,
    mtime,
    ...timeFields({ timestamp, mtime }),
  };
}

function parseTagsJson(raw) {
  try {
    const v = JSON.parse(String(raw || "[]"));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * @param {string} text
 * @param {string} needle
 */
/**
 * The part of a text around the first place where `needle` is.
 * @param {string} text
 * @param {string} needle in lower case
 * @param {number} [max]
 */
export function scanSnippet(text, needle, max = SNIPPET_CHARS) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (!compact) return "";
  const lower = compact.toLowerCase();
  const i = needle ? lower.indexOf(needle) : 0;
  if (i < 0) return compact.slice(0, max);
  const start = Math.max(0, i - 40);
  let s = compact.slice(start, start + max);
  if (start > 0) s = `…${s}`;
  if (start + max < compact.length) s = `${s}…`;
  return s;
}

function searchScan(concepts, needle, { type, status, tag, kind, any = false, tokens = [] }) {
  const terms = tokens.length ? tokens : needle ? [needle] : [];
  const hits = filterConcepts(concepts, { type, status, tag, kind })
    .filter((c) => matchesTokens(`${c.title}\n${c.searchable}\n${c.path}`, terms, any))
    .map((c) => ({
      path: c.path,
      type: c.type,
      title: c.title,
      description: c.description,
      status: c.status,
      kind: c.kind,
      tags: c.tags,
      snippet: scanSnippet(c.searchable, terms[0] || needle),
      text: c.searchable,
      mtime: c.mtime,
      rank: matchesTokens(c.title, terms, true) ? 0 : 1,
      ...timeFields(c),
    }))
    .sort((a, b) => {
      const tr = typeRank(a.type) - typeRank(b.type);
      if (tr) return tr;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.path.localeCompare(b.path);
    });
  return hits;
}

/**
 * Concepts that link to `path` (bundle-relative). SQLite first, file-scan fallback.
 * @param {{
 *   root: string,
 *   path: string,
 *   id?: string | null,
 *   home?: string | null,
 *   env?: NodeJS.ProcessEnv,
 * }} opts
 * @returns {Array<{ path: string, type: string, title: string }>}
 */
export function listBacklinks({ root, path: rel, id = null, home = null, env = process.env }) {
  const target = normalizeDest("", rel) || rel;
  if (id && home) {
    const file = indexPath(home, id, env);
    const DatabaseSync = loadDatabaseSync();
    if (DatabaseSync && reindexBundle({ root, id, home, env }).ok) {
      try {
        return backlinksSqlite(DatabaseSync, file, target, root);
      } catch (err) {
        if (isCorruptSqliteError(err)) {
          removeIndexFiles(file);
          if (reindexBundle({ root, id, home, env, full: true }).ok) {
            try {
              return backlinksSqlite(DatabaseSync, file, target, root);
            } catch {
              // fall through to scan
            }
          }
        }
      }
    }
  }
  return backlinksScan(listConcepts(root), target);
}

/**
 * @param {typeof import("node:sqlite").DatabaseSync} DatabaseSync
 * @param {string} file
 * @param {string} target
 * @param {string} root
 */
function backlinksSqlite(DatabaseSync, file, target, root) {
  const db = openDb(DatabaseSync, file);
  try {
    const rows = db
      .prepare(
        `SELECT DISTINCT l.src AS path, c.type AS type, c.title AS title
         FROM links l
         LEFT JOIN concepts c ON c.path = l.src
         WHERE l.dest = ? AND l.src != ?
         ORDER BY l.src`,
      )
      .all(target, target);
    return (rows || []).map((r) => {
      // The index holds the entries of a journal day, not the day itself, so the day's title is in the file.
      const title = r.type ? r.title : parseFrontmatter(readFileSync(join(root, String(r.path)), "utf8")).data.title;
      return { path: String(r.path), type: String(r.type ?? "Journal"), title: String(title || "") };
    });
  } finally {
    db.close();
  }
}

/**
 * @param {ReturnType<typeof listConcepts>} concepts
 * @param {string} target
 */
function backlinksScan(concepts, target) {
  /** @type {Array<{ path: string, type: string, title: string }>} */
  const out = [];
  for (const c of concepts) {
    if (c.path === target) continue;
    if (extractLinks(c.path, c.body).some((l) => l.dest === target)) {
      out.push({ path: c.path, type: c.type, title: c.title });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Index what an OKF write changed, so the next search sees it.
 * @param {{ root: string, id: string | null, indexed?: object }} where
 * @param {string | null} home
 * @param {NodeJS.ProcessEnv} [env]
 */
export function refreshIndex(where, home, env = process.env) {
  if (!where?.id || !home) {
    return where?.indexed ?? { ok: false, path: null, concepts: 0, backend: "none" };
  }
  return reindexBundle({ root: where.root, id: where.id, home, env });
}
