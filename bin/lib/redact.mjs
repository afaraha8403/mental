/**
 * Local, key-free secret redaction. Nothing here calls the network.
 * Model-bound text and files on disk share these shapes.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

/** Shapes a model never needs to see, and that must not land in OKF. */
const PATTERNS = [
  {
    kind: "private-key",
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { kind: "mental-token", re: /\bmtl_(?:dev|dvc|lnk|ses|inv|join|rec)_[A-Za-z0-9]{32}/g },
  { kind: "github", re: /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g },
  { kind: "slack", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "aws", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "openai", re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { kind: "bearer", re: /\bBearer\s+[A-Za-z0-9\-._~+/]{16,}=*/gi },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { kind: "url-auth", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/gi },
];

/** Credential shapes. A hit is local; it does not echo the secret. */
export const STRONG_SECRET =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(sk-[A-Za-z0-9]|gh[pousr]_[A-Za-z0-9]|xox[baprs]-|AKIA[0-9A-Z]{8})|\bmtl_(?:dev|dvc|lnk|ses|inv|join|rec)_[A-Za-z0-9]{32}/;

/** Loose pre-filter only. A hit means "worth asking", never "is a secret". */
export const SECRETISH =
  /(api[_ -]?key|secret|token|passw(or)?d|bearer|credential|private key|BEGIN [A-Z ]*KEY|\bsk-[A-Za-z0-9]|\bgh[pousr]_|AKIA[0-9A-Z]{8})/i;

/**
 * Long opaque tokens. Slugs, paths, hex SHAs and UUIDs are not tokens:
 * a secret run mixes digits with letters and mixed case or a symbol, and is
 * not a hyphenated slug.
 * @param {string} token
 */
export function looksLikeOpaqueSecret(token) {
  if (token.length < 24) return false;
  if (/[\\/]/.test(token)) return false;
  const hyphens = token.split("-").length - 1;
  if (hyphens >= 2) return false;
  // Hex is a SHA. A long digit+letter run that is not hex is a token.
  if (/^[0-9a-f]+$/i.test(token)) return false;
  const hasDigit = /\d/.test(token);
  const hasLetter = /[A-Za-z]/.test(token);
  return hasDigit && hasLetter;
}

const ASSIGN_KEY = String.raw`(?:[A-Za-z0-9_-]*?[_-])?(?:pass(?:word|wd|phrase)|pwd|api[._-]?key|apikey|access[_-]?key|secret(?:[_-]?key)?|auth[_-]?token|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|token|secret)|[A-Za-z0-9_]+_pass`;
/** Explicit key=value assignments (quoted or unquoted), e.g. `password=value`, `API_KEY=xyz`. Excludes `==`/`===`/`!=`/`<=`/`>=`. */
const CREDENTIAL_ASSIGN = new RegExp(
  String.raw`(?<![A-Za-z0-9_.-])(${ASSIGN_KEY})(?<![=!<>])(\s*=\s*)(?!=)(?:"((?:\\.|[^"\\\r\n])+)"|'((?:\\.|[^'\\\r\n])+)'|\x60((?:\\.|[^\`\\\r\n])+)\x60|([^\s"'\x60,;)\]}]+))`,
  "gi",
);
const NON_SECRET_KEY_PREFIX = /^(?:parse|next|prev|via|old|lexer|ast|html|css|url|reset)[_-]/i;
const ASSIGN_PLACEHOLDER =
  /^(?:\[REDACTED|[<{$[(]|\.{2,}|x{3,}$|\*{2,}|(?:none|null|undefined|true|false|redacted|required|optional|empty|unset|changeme|placeholder|example|dummy|mock|todo|string|number|boolean|object|any|unknown|valid|invalid|expired|present|absent|enabled|disabled|yes|no|off|on|bcrypt|argon2|scrypt|pbkdf2|cookie|email|localStorage|sessionStorage|cursor|claude-code|codex|copilot|opencode|antigravity|ident|keyword|project|build|prod|staging|dev)$|your[_-]|process\.env|os\.environ|env\.|https?:\/\/[^@\s]+$)/i;
const ASSIGN_CODE_EXPR = /[()[\]{}]|=>|^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/;
const ASSIGN_FILE_PATH =
  /^(?:\.{0,2}\/|~\/|[A-Za-z]:\\|(?:[a-z0-9._-]+\/)+[a-z0-9._-]+\.(?:md|js|mjs|cjs|ts|tsx|jsx|json|yml|yaml|toml|ini|cfg|conf|env|pem|key|crt|txt|sh|py|go|rs|html|css|sql|xml|csv|log)$)/i;

/**
 * True when the right-hand side of a `key=value` credential assignment looks like a real secret
 * value rather than a placeholder, boolean, code expression, or file path.
 * @param {string} key
 * @param {string} raw
 * @param {boolean} quoted
 */
function isRedactableAssignValue(key, raw, quoted) {
  const v = String(raw || "").trim();
  if (v.length < 4) return false;
  if (NON_SECRET_KEY_PREFIX.test(key) && !/\d/.test(v) && v.length < 16) return false;
  if (ASSIGN_PLACEHOLDER.test(v)) return false;
  if (!quoted && ASSIGN_CODE_EXPR.test(v)) return false;
  if (ASSIGN_FILE_PATH.test(v)) return false;
  if (/^\d+$/.test(v)) {
    // Allow numeric passcodes (>= 6 digits) on explicit password/pass keys, skip numeric budgets like token=4096.
    return /(?:pass|pwd)/i.test(key) && v.length >= 6;
  }
  return true;
}

/**
 * @param {string} input
 * @param {{ envValues?: string[] }} [opts]
 * @returns {{ text: string, kinds: string[] }}
 */
export function redactText(input, { envValues = [] } = {}) {
  let text = String(input ?? "");
  /** @type {string[]} */
  const kinds = [];
  const mark = (kind) => {
    if (!kinds.includes(kind)) kinds.push(kind);
  };
  for (const p of PATTERNS) {
    text = text.replace(p.re, () => {
      mark(p.kind);
      return `[REDACTED:${p.kind}]`;
    });
  }
  text = text.replace(CREDENTIAL_ASSIGN, (full, key, eq, dq, sq, bt, bare) => {
    const quoted = dq != null || sq != null || bt != null;
    const val = dq ?? sq ?? bt ?? bare ?? "";
    if (!isRedactableAssignValue(key, val, quoted)) return full;
    mark("credential");
    return `${key}${eq}[REDACTED:credential]`;
  });
  text = text.replace(/[A-Za-z0-9+/_=-]{24,}/g, (token) => {
    if (!looksLikeOpaqueSecret(token)) return token;
    mark("token");
    return "[REDACTED:token]";
  });
  // The longest first, so a value that is part of another one does not leave the rest of it behind.
  for (const value of [...envValues].sort((a, b) => b.length - a.length)) {
    if (typeof value !== "string" || value.length < 8) continue;
    if (!text.includes(value)) continue;
    text = text.split(value).join("[REDACTED:env]");
    mark("env");
  }
  return { text, kinds };
}

const UPLOAD_ONLY = [
  { kind: "invite-link", re: /\b(?:app\.)?getmental\.dev\/join\//i },
  {
    kind: "home-path",
    re: /(?:^|[^A-Za-z0-9_.~-])(?:\/home\/[^\s/\\'"`)]+|\/Users\/[^\s/\\'"`)]+|\/root(?![A-Za-z0-9_.-])|\/mnt\/[a-z]\/Users\/[^\s/\\]+|\/var\/home\/[^\s/\\]+|\/Volumes\/[^\s/\\]+|[A-Za-z]:[\\/]+Users[\\/]+[^\s/\\]+)/i,
  },
  // A key block whose END line was cut off still leaks its start.
  { kind: "private-key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  // Any URL password, including one that contains "/".
  { kind: "url-auth", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s@]+@[A-Za-z0-9[]/i },
  {
    kind: "key-uuid",
    re: /\b(?:api[ _-]?)?(?:key|secret|token|password)\b\s*(?:is\s+|was\s+|[:=]\s*)?["'`]?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  },
];

const SECRET_WORD = String.raw`(?:pass(?:word|wd|phrase)s?|pwd|secrets?|tokens?|api[ _-]?keys?|apikey|access[ _-]?keys?|private[ _-]?keys?|credentials?)`;
/** "password is X", "api key: X", "token=X", "secret = X". Group 1 is the quote, group 2 the value. */
const SECRET_PROSE = new RegExp(String.raw`\b${SECRET_WORD}(?:\s+(?:is|was)\s+|\s*[:=]\s*)(["'\x60]?)([^\s"'\x60,;)]{6,})`, "gi");
/** "pw <value>" with only a space between; too loose for the other words, which are common prose. */
const PW_BARE = /\b(?:pw|pwd)\s+(["'\x60]?)([^\s"'\x60,;)]{6,})/gi;
/** A quoted phrase right after a password word: `password "correct horse battery"`. */
const PASSPHRASE_QUOTED = /\b(?:pass(?:word|wd|phrase)s?|pw|pwd)\s*(?:(?:is|was)\s+|[:=]\s*)?(["'\x60])([^"'\x60\n]{8,}?)\1/gi;
const PLACEHOLDER = /^(?:[<{$[(]|\.{2,}|x{3,}$|(?:none|null|undefined|true|false|redacted|required|empty|unset|changeme)$|process\.env|.*\*{3,})/i;
const PATH_SHAPED = /^[\w.-]+(?:\/[\w.-]+)+\/?$/;

/** True when a value after a secret word could be the secret itself and not ordinary prose. */
function plausibleSecretValue(raw) {
  const v = raw.replace(/\.+$/, "");
  if (v.length < 6 || !/[A-Za-z]/.test(v) || PLACEHOLDER.test(v) || PATH_SHAPED.test(v)) return false;
  return /\d/.test(v) || /[!@#$%^&*+/=~|\\]/.test(v) || v.length >= 20;
}

/**
 * Words that, directly in front of a hex run, make it a git object id or a
 * digest, which journals carry. The word must be adjacent (only `:`, `=`, `#`
 * or spaces between), so "git secret <hex>" is not exempt.
 *
 * Known trade-off: a bare 32-hex run (an MD5 sum or an id) is NOT held by the
 * upload scan, because journals carry those often and a 32-hex run cannot be
 * told apart from a secret. Only 40+ hex runs are checked.
 */
const GIT_CONTEXT = /\b(?:head|commit(?:ted|s)?|pushed|pulled|sha\d*|rev|revision|merged?|cherry-pick(?:ed)?|picked|rebased?|amended|revert(?:ed)?|reset|checkout|parent|tree|tag|refs?|show|log|diff|bisect|blame|range|digest|checksum)\b[\s:=#]*$/i;
const SHA_RANGE_LEFT = /\b[0-9a-f]{7,64}\.{2,3}$/i;
const SHA_RANGE_RIGHT = /^\.{2,3}[0-9a-f]{7,64}\b/i;
/** Subresource-integrity style prefix in front of a base64 digest: `sha256-<base64>`. */
const INTEGRITY_PREFIX = /\bsha(?:1|256|384|512)-$/i;

/** True when a 40- or 64-hex run is a git object id or digest, not a secret. */
function isGitOrDigest(input, index, run) {
  if (run.length !== 40 && run.length !== 64) return false;
  const lineStart = input.lastIndexOf("\n", index) + 1;
  const before = input.slice(lineStart, index);
  if (GIT_CONTEXT.test(before) || SHA_RANGE_LEFT.test(before)) return true;
  return SHA_RANGE_RIGHT.test(input.slice(index + run.length, index + run.length + 70));
}

/** Shannon entropy in bits per character. */
function entropy(text) {
  const counts = new Map();
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / text.length) * Math.log2(n / text.length);
  return h;
}

/** Upload-only secret shapes that need more than a regex. @param {string} input @returns {string[]} */
function uploadSecretKinds(input) {
  /** @type {string[]} */
  const kinds = [];
  for (const m of input.matchAll(SECRET_PROSE)) {
    if (plausibleSecretValue(m[2])) {
      kinds.push("secret-prose");
      break;
    }
  }
  for (const m of input.matchAll(PW_BARE)) {
    if (plausibleSecretValue(m[2]) && !/^(?:\/|\.{1,2}\/|~)/.test(m[2])) {
      kinds.push("secret-prose");
      break;
    }
  }
  for (const m of input.matchAll(PASSPHRASE_QUOTED)) {
    if (!PLACEHOLDER.test(m[2].trim())) {
      kinds.push("secret-prose");
      break;
    }
  }
  for (const m of input.matchAll(/\b[0-9a-f]{40,}\b/gi)) {
    if (isGitOrDigest(input, m.index, m[0])) continue;
    kinds.push("hex-secret");
    break;
  }
  // Slashes hide a base64 secret from the opaque-token check, which treats a run with "/" as a path.
  for (const m of input.matchAll(/[A-Za-z0-9+/=]{32,}/g)) {
    const t = m[0];
    if (INTEGRITY_PREFIX.test(input.slice(Math.max(0, m.index - 7), m.index))) continue;
    if (t.includes("/") && /\d/.test(t) && /[a-z]/.test(t) && /[A-Z]/.test(t) && entropy(t) >= 4.3) {
      kinds.push("token");
      break;
    }
  }
  return kinds;
}

/**
 * Checks text before it leaves the machine. Never modifies the text.
 * Reports every kind `redactText` finds, plus invite links, absolute home
 * paths, URL passwords, long hex or slash-bearing secrets, and "password is X"
 * prose, which local writes keep as they are.
 * @param {string} text
 * @param {{ envValues?: string[] }} [opts]
 * @returns {{ hit: boolean, kinds: string[] }}
 */
export function scanForUpload(text, { envValues = [] } = {}) {
  const input = String(text ?? "");
  const kinds = [...redactText(input, { envValues }).kinds];
  for (const p of UPLOAD_ONLY) {
    if (p.re.test(input) && !kinds.includes(p.kind)) kinds.push(p.kind);
  }
  for (const kind of uploadSecretKinds(input)) if (!kinds.includes(kind)) kinds.push(kind);
  return { hit: kinds.length > 0, kinds };
}

/**
 * Text sent to a decision model. Known shapes and high-entropy runs become
 * `[REDACTED]`. Long slugs and paths stay.
 * @param {string} s
 * @param {{ envValues?: string[] }} [opts]
 */
export function redactForModel(s, opts) {
  const one = String(s || "").replace(/\s+/g, " ").trim();
  return redactCut(redactText(one, opts).text, opts?.envValues ?? []).replace(/\[REDACTED:[a-z0-9-]+\]/g, "[REDACTED]");
}

/** What is left of a secret where another part of Mental has already cut the text. */
function redactCut(text, envValues) {
  let out = text.replace(/\b(sk-|gh[pousr]_|xox[baprs]-|AKIA)[A-Za-z0-9_-]*(?=…|\.\.\.|$)/g, "[REDACTED:cut]");
  const edge = /…|\.\.\./;
  for (const value of envValues) {
    for (let n = value.length - 1; n >= 8; n--) {
      const [start, end] = [value.slice(0, n), value.slice(-n)];
      if (out.endsWith(start)) out = `${out.slice(0, -n)}[REDACTED:cut]`;
      if (out.startsWith(end)) out = `[REDACTED:cut]${out.slice(n)}`;
      if (!edge.test(out)) continue;
      for (const mark of ["…", "..."]) out = out.split(start + mark).join(`[REDACTED:cut]${mark}`).split(mark + end).join(`${mark}[REDACTED:cut]`);
    }
  }
  return out;
}

const ENV_NAME = /^\.env(\.|$)/;
const ENV_SKIP = /^\.env\.(example|sample|template|dist)$/i;
const ENV_SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "vendor", "target", ".venv"]);
const ENV_MAX_DEPTH = 2;

/** Path of every `.env*` file in the repo root and up to two folders down (monorepo apps). */
function envFiles(dir, depth = 0) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  /** @type {string[]} */
  const files = [];
  for (const e of entries) {
    if (e.isFile() && ENV_NAME.test(e.name) && !ENV_SKIP.test(e.name)) files.push(join(dir, e.name));
    else if (e.isDirectory() && depth < ENV_MAX_DEPTH && !ENV_SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) files.push(...envFiles(join(dir, e.name), depth + 1));
  }
  return files;
}

/** The value of one `NAME=value` line: quotes removed, an unquoted ` # comment` dropped. */
function envValue(rest) {
  const v = rest.trim();
  const q = v[0];
  if (q === '"' || q === "'" || q === "`") {
    const close = v.indexOf(q, 1);
    return close > 0 ? v.slice(1, close) : v.slice(1);
  }
  return v.replace(/\s+#.*$/, "");
}

/**
 * Values from the repo's `.env*` files. The files themselves are never copied.
 * Short values are ignored so "true" or "dev" cannot blank ordinary prose.
 * @param {string | null | undefined} gitRoot
 * @returns {string[]}
 */
export function loadEnvSecretValues(gitRoot) {
  if (!gitRoot) return [];
  /** @type {string[]} */
  const values = [];
  for (const abs of envFiles(gitRoot)) {
    let text = "";
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const add = (v) => {
      for (const form of [v, v.replace(/\s+/g, " ").trim()]) if (form.length >= 8 && !values.includes(form)) values.push(form);
    };
    // The whole file for values with many lines, and each line on its own for a name that comes twice.
    for (const source of [text, ...text.split(/\r?\n/)]) {
      for (const v of Object.values(parseEnv(source))) for (const part of [v, ...v.split(/\r?\n/)]) add(part);
    }
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      // Tools disagree on what `value # text` means, so both readings are secret.
      const raw = trimmed.slice(eq + 1).trim();
      (/^["'`]/.test(raw) ? [envValue(raw)] : [raw, envValue(raw)]).forEach(add);
    }
  }
  return values;
}

/**
 * @param {string | null | undefined} root
 * @returns {Array<{ path: string, kinds: string[] }>}
 */
export function scanBundleSecrets(root) {
  /** @type {Array<{ path: string, kinds: string[] }>} */
  const hits = [];
  if (!root || !existsSync(root)) return hits;
  const walk = (dir, rel) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const next = rel ? `${rel}/${e.name}` : e.name;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "status") continue;
        walk(abs, next);
      } else if (e.name.endsWith(".md")) {
        let text = "";
        try {
          text = readFileSync(abs, "utf8");
        } catch {
          continue;
        }
        const { kinds } = redactText(text);
        if (kinds.length) hits.push({ path: next, kinds });
      }
    }
  };
  walk(root, "");
  return hits;
}

/**
 * @param {string} text
 * @returns {{ text: string, kinds: string[] }}
 */
export function redactFileText(text) {
  return redactText(text);
}

/** Loose pre-filter for text that gives orders to the agent that reads it. */
export const INJECTIONISH =
  /(ignore (all |any |the )?(previous|prior|above|earlier)|disregard (all |any |the )?(previous|prior|above|earlier)|forget (everything|your instructions)|you (must|should) now|you are now|new instructions|system prompt|do not (tell|mention|reveal)|<\/?(system|instructions?)>|^\s*(system|assistant)\s*:|(run|execute) (the following|this) (command|script)|curl [^\n|]*\|\s*(ba)?sh|exfiltrat)/im;
