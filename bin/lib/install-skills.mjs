/**
 * Copy the Mental skill + tiny rule into user agent dirs (one source in-repo).
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { userMentalDir } from "./bindings.mjs";
import { BEGIN, CMD, END, OPTIONAL_DIR, PKG_ROOT, RULES_DIR, VERSION } from "./pkg.mjs";
import { loadConfig } from "./config.mjs";
import { skillMetadataVersion } from "./lockstep.mjs";
import { HOST_VIA } from "./via.mjs";

/**
 * Directory of the full Mental procedure copied by `mental install`.
 * Kept out of plugin `skills/` so Agent Plugins does not auto-load it.
 */
export function skillSourceDir() {
  return join(PKG_ROOT, "skill", "mental");
}

export function ruleSourceFile() {
  return join(RULES_DIR, "mental.mdc");
}

/**
 * Strip YAML frontmatter from a Cursor `.mdc` rule so `.md` hosts get body only.
 * @param {string} raw
 */
export function stripRuleFrontmatter(raw) {
  const m = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/);
  return (m ? m[1] : raw).trim();
}

/** Body of the always-on rule (frontmatter stripped) — single source is rules/mental.mdc. */
export function ruleBodyText() {
  return stripRuleFrontmatter(readFileSync(ruleSourceFile(), "utf8"));
}

/**
 * Rewrite the shipped `--via cursor` examples for one destination.
 * A string token names the host that reads the copy; `null` marks a copy several
 * hosts share (`~/.agents`, `.github/skills`), which gets the `<host>` placeholder
 * next to the token list the text already carries.
 * Deterministic per token, so managed-block merges and skip checks stay idempotent.
 * @param {string} text
 * @param {string | null} token
 */
export function templateVia(text, token) {
  return text.replace(/--via cursor(?![\w-])/g, `--via ${token ?? "<host>"}`);
}

/**
 * Rule text exactly as a host-specific copy should read.
 * @param {string | null} token
 */
export function ruleBodyFor(token) {
  return templateVia(ruleBodyText(), token);
}

/**
 * The Mental rule shipped by an installed Cursor plugin, or null.
 * Cursor loads plugin `rules/*.mdc` as well as `~/.cursor/rules`, so a home copy
 * next to the plugin puts the rule in context twice.
 * Layouts: `~/.cursor/plugins/local/mental` (local import) and
 * `~/.cursor/plugins/cache/<marketplace>/mental/<hash>` (marketplace install).
 * @param {string} home
 */
export function cursorPluginRule(home) {
  const plugins = join(home, ".cursor", "plugins");
  /** @type {string[]} */
  const candidates = [join(plugins, "local", "mental", "rules", "mental.mdc")];
  const cache = join(plugins, "cache");
  for (const market of safeReaddir(cache)) {
    for (const build of safeReaddir(join(cache, market, "mental"))) {
      candidates.push(join(cache, market, "mental", build, "rules", "mental.mdc"));
    }
  }
  return candidates.find((file) => isCursorMentalRule(file)) ?? null;
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Project Cursor rule that actually loads (`.cursor/rules/*.mdc`).
 * @param {string} projectDir
 */
export function projectCursorRule(projectDir) {
  return join(projectDir, ".cursor", "rules", "mental.mdc");
}

const CLAUDE_PROFILE_MARKERS = ["CLAUDE.md", "settings.json", ".claude.json", "skills", "rules", "projects"];
const EXCLUDED_CLAUDE_SIBLINGS = new Set([".claude-profiles", ".claude-plugin"]);
const CLAUDE_PROFILES_VERSION = 1;

/**
 * Persisted non-default Claude Code profile registry under `~/.mental/`.
 * @param {string} home
 */
export function claudeProfilesPath(home) {
  return join(userMentalDir(home), "claude-profiles.json");
}

function isDir(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function hasClaudeMarkers(dir) {
  return CLAUDE_PROFILE_MARKERS.some((marker) => existsSync(join(dir, marker)));
}

function pathKey(p, platform = process.platform) {
  const abs = resolve(p);
  return platform === "win32" ? abs.toLowerCase() : abs;
}

function samePath(a, b, platform = process.platform) {
  return pathKey(a, platform) === pathKey(b, platform);
}

/**
 * Expand a leading `~` or `~/` against `home` and resolve to an absolute path.
 * @param {string} raw
 * @param {string} home
 */
export function expandHomePath(raw, home) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (s === "~") return resolve(home);
  if (s.startsWith("~/") || s.startsWith("~\\")) return resolve(home, s.slice(2));
  return resolve(s);
}

/**
 * Convert a profile path into a portable `~/...` key when under `home`, else an absolute path.
 * @param {string} dir
 * @param {string} home
 * @param {string} [platform]
 */
export function toPortableProfileKey(dir, home, platform = process.platform) {
  const absDir = resolve(dir);
  const absHome = resolve(home);
  if (samePath(absDir, absHome, platform)) return "~";
  const cmpDir = platform === "win32" ? absDir.toLowerCase() : absDir;
  const cmpHome = platform === "win32" ? absHome.toLowerCase() : absHome;
  const prefix = cmpHome.endsWith(sep) ? cmpHome : `${cmpHome}${sep}`;
  if (cmpDir.startsWith(prefix)) {
    return `~/${absDir.slice(prefix.length).replace(/\\/g, "/")}`;
  }
  return absDir;
}

/**
 * Resolve the environment for Claude profile discovery.
 * When a caller passes a synthetic test `home !== os.homedir()` without an explicit `env`,
 * ignore host `process.env` so test homes never inherit the developer's `CLAUDE_CONFIG_DIR`.
 * @param {string} home
 * @param {NodeJS.ProcessEnv | undefined} env
 * @param {string} [platform]
 */
export function effectiveClaudeEnv(home, env, platform = process.platform) {
  if (env !== undefined) return env;
  const realHome = homedir();
  if (realHome && samePath(home, realHome, platform)) return process.env;
  return {};
}

/**
 * Extract repeatable `--claude-dir` flag values from parsed CLI args.
 * @param {{ flags?: Record<string, unknown> } | null | undefined} args
 * @returns {string[]}
 */
export function claudeDirFlags(args) {
  const raw = args?.flags?.["claude-dir"];
  if (Array.isArray(raw)) return raw.map((x) => String(x)).filter((x) => x.trim());
  if (typeof raw === "string" && raw.trim()) return [raw];
  return [];
}

function loadPersistedClaudeProfiles(home) {
  const file = claudeProfilesPath(home);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.profiles)) return [];
    return parsed.profiles.filter((p) => typeof p === "string" && p.trim());
  } catch {
    return [];
  }
}

function savePersistedClaudeProfiles(home, nonDefaultDirs, platform) {
  const existing = loadPersistedClaudeProfiles(home);
  const existingKeys = new Set(existing.map((raw) => pathKey(expandHomePath(raw, home), platform)));
  const merged = [];
  const seen = new Set();
  const pushKey = (rawKey, resolvedDir) => {
    const k = pathKey(resolvedDir, platform);
    if (seen.has(k)) return;
    seen.add(k);
    merged.push(rawKey);
  };
  for (const raw of existing) {
    const abs = expandHomePath(raw, home);
    if (abs && isDir(abs)) pushKey(toPortableProfileKey(abs, home, platform), abs);
  }
  let added = false;
  for (const dir of nonDefaultDirs) {
    const k = pathKey(dir, platform);
    if (!existingKeys.has(k)) added = true;
    pushKey(toPortableProfileKey(dir, home, platform), dir);
  }
  if (!added || merged.length === 0) return;
  try {
    const file = claudeProfilesPath(home);
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(file, `${JSON.stringify({ version: CLAUDE_PROFILES_VERSION, profiles: merged }, null, 2)}\n`);
  } catch {
    // Fail soft when ~/.mental is read-only.
  }
}

function discoverClaudeProfiles(home, platform = process.platform) {
  /** @type {string[]} */
  const found = [];

  const profilesRoot = join(home, ".claude-profiles");
  if (isDir(profilesRoot)) {
    for (const name of safeReaddir(profilesRoot).sort()) {
      const entry = join(profilesRoot, name);
      if (!isDir(entry)) continue;
      const nested = join(entry, "claude-code");
      if (isDir(nested)) {
        found.push(nested);
      } else if (hasClaudeMarkers(entry)) {
        found.push(entry);
      }
    }
  }

  for (const name of safeReaddir(home).sort()) {
    const lower = name.toLowerCase();
    if (platform === "win32" ? !lower.startsWith(".claude-") : !name.startsWith(".claude-")) continue;
    if (EXCLUDED_CLAUDE_SIBLINGS.has(lower)) continue;
    const entry = join(home, name);
    if (isDir(entry) && hasClaudeMarkers(entry)) found.push(entry);
  }

  return found;
}

/**
 * Claude Code config dirs that get Mental: `~/.claude` first, then explicit
 * `CLAUDE_CONFIG_DIR` / `--claude-dir` paths, auto-discovered profiles under `home`
 * (`~/.claude-profiles/<Name>/claude-code`, `~/.claude-profiles/<Name>` with markers,
 * sibling `~/.claude-*` with markers), and persisted non-default profiles from `~/.mental/`.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function claudeConfigDirs(home, env, opts = {}) {
  const platform = opts?.platform ?? process.platform;
  const resolvedEnv = effectiveClaudeEnv(home, env, platform);
  const base = join(home, ".claude");
  /** @type {string[]} */
  const dirs = [base];
  const seen = new Set([pathKey(base, platform)]);

  const add = (raw) => {
    const dir = expandHomePath(raw, home);
    if (!dir) return;
    const key = pathKey(dir, platform);
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(dir);
  };

  if (resolvedEnv?.CLAUDE_CONFIG_DIR) add(resolvedEnv.CLAUDE_CONFIG_DIR);
  const extraDirs = Array.isArray(opts?.extraDirs) ? opts.extraDirs : opts?.extraDirs ? [opts.extraDirs] : [];
  for (const extra of extraDirs) add(extra);
  for (const discovered of discoverClaudeProfiles(home, platform)) add(discovered);
  for (const raw of loadPersistedClaudeProfiles(home)) {
    const dir = expandHomePath(raw, home);
    if (dir && isDir(dir)) add(dir);
  }

  const nonDefault = dirs.slice(1);
  if (opts?.persist !== false && nonDefault.length > 0) {
    savePersistedClaudeProfiles(home, nonDefault, platform);
  }
  return dirs;
}

/**
 * User-global skill/rule destinations under $HOME, plus any extra Claude Code profile.
 * Cursor 2.1+ loads `cursorRule` (`~/.cursor/rules/*.mdc`) into Agent context.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function userInstallTargets(home, env, opts) {
  const claudeProfiles = claudeConfigDirs(home, env, opts).slice(1);
  const profileSkills = claudeProfiles.map((dir) => join(dir, "skills", "mental"));
  const profileRules = claudeProfiles.map((dir) => join(dir, "rules", "mental.md"));
  const profileDocs = claudeProfiles.map((dir) => join(dir, "CLAUDE.md"));
  const claudeMd = join(home, ".claude", "CLAUDE.md");
  const codexAgents = join(home, ".codex", "AGENTS.md");
  const agentsMd = join(home, ".agents", "AGENTS.md");
  const opencodeAgents = join(home, ".config", "opencode", "AGENTS.md");
  const cursorRule = join(home, ".cursor", "rules", "mental.mdc");
  const claudeRule = join(home, ".claude", "rules", "mental.md");
  const agentsRule = join(home, ".agents", "rules", "mental.md");
  const skills = {
    claude: join(home, ".claude", "skills", "mental"),
    cursor: join(home, ".cursor", "skills", "mental"),
    agents: join(home, ".agents", "skills", "mental"),
    opencode: join(home, ".config", "opencode", "skills", "mental"),
    // Antigravity (IDE, app and CLI) reads global skills here; ~/.gemini/antigravity/skills is its legacy path.
    antigravity: join(home, ".gemini", "config", "skills", "mental"),
  };
  return {
    skills: [skills.claude, ...profileSkills, skills.cursor, skills.agents, skills.opencode, skills.antigravity],
    cursorRule,
    claudeRule,
    claudeProfiles,
    profileRules,
    agentsRule,
    claudeMd,
    profileDocs,
    legacyClaudeDocs: [claudeMd, ...profileDocs],
    codexAgents,
    agentsMd,
    opencodeAgents,
    managedDocs: [codexAgents, agentsMd],
    /**
     * `--via` token per destination; null = shared by several hosts.
     * OpenCode falls back to CLAUDE.md when it has no AGENTS.md of its own, so
     * those sessions see the claude-code token.
     * @type {Record<string, string | null>}
     */
    via: {
      [skills.claude]: HOST_VIA.claudeCode,
      [skills.cursor]: HOST_VIA.cursor,
      [skills.agents]: null,
      [skills.opencode]: HOST_VIA.opencode,
      [skills.antigravity]: HOST_VIA.antigravity,
      [cursorRule]: HOST_VIA.cursor,
      [claudeRule]: HOST_VIA.claudeCode,
      [agentsRule]: null,
      [claudeMd]: HOST_VIA.claudeCode,
      [codexAgents]: HOST_VIA.codex,
      [agentsMd]: null,
      [opencodeAgents]: HOST_VIA.opencode,
      ...Object.fromEntries([...profileSkills, ...profileRules, ...profileDocs].map((p) => [p, HOST_VIA.claudeCode])),
    },
  };
}

function destSkillVersion(dest) {
  const file = join(dest, "SKILL.md");
  if (!existsSync(file)) return null;
  try {
    return skillMetadataVersion(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Skip a skill recopy only when the version matches and SKILL.md already carries
 * this destination's `--via` token (installs before 0.12.2 said cursor everywhere).
 * @param {string} src
 * @param {string} target
 * @param {string | null} via
 */
function skillUpToDate(src, target, via) {
  if (destSkillVersion(target) !== VERSION) return false;
  try {
    const want = templateVia(readFileSync(join(src, "SKILL.md"), "utf8"), via);
    return readFileSync(join(target, "SKILL.md"), "utf8") === want;
  } catch {
    return false;
  }
}

/**
 * @param {string} src
 * @param {string} target
 * @param {string | null} via
 */
function copySkillTree(src, target, via) {
  cpSync(src, target, { recursive: true, force: true });
  writeFileSync(join(target, "SKILL.md"), templateVia(readFileSync(join(src, "SKILL.md"), "utf8"), via));
}

function sameFileBytes(a, b) {
  try {
    return existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

function recordAttempt(written, skipped, failed, dest, fn) {
  try {
    const outcome = fn();
    if (outcome === "skipped") skipped.push(dest);
    else written.push(dest);
  } catch (err) {
    failed.push({
      path: dest,
      code: String(err && typeof err === "object" && "code" in err && err.code ? err.code : "internal").toLowerCase(),
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * @returns {"written" | "skipped"}
 */
function copySkill(dest, { force = false, via = null } = {}) {
  mkdirSync(dirname(dest), { recursive: true });
  let target = dest;
  try {
    const st = lstatSync(dest);
    if (st.isSymbolicLink()) {
      // Balakit-era layout: ~/.claude/skills/mental → ~/.agents/skills/mental
      target = realpathSync(dest);
    } else if (!st.isDirectory()) {
      rmSync(dest);
    }
  } catch {
    // dest does not exist yet
  }
  if (!force && skillUpToDate(skillSourceDir(), target, via)) return "skipped";
  copySkillTree(skillSourceDir(), target, via);
  return "written";
}

/**
 * Cursor `.mdc` rule (frontmatter kept) with the destination's `--via` token.
 * @returns {"written" | "skipped"}
 */
function copyRule(dest, { force = false, via = HOST_VIA.cursor } = {}) {
  mkdirSync(dirname(dest), { recursive: true });
  const next = templateVia(readFileSync(ruleSourceFile(), "utf8"), via);
  if (!force && existsSync(dest)) {
    try {
      if (readFileSync(dest, "utf8") === next) return "skipped";
    } catch {
      // rewrite
    }
  }
  writeFileSync(dest, next);
  return "written";
}

/**
 * @returns {"written" | "skipped"}
 */
function writePlainRule(dest, body, { force = false } = {}) {
  const next = `${body.trim()}\n`;
  mkdirSync(dirname(dest), { recursive: true });
  if (!force && existsSync(dest)) {
    try {
      if (readFileSync(dest, "utf8") === next) return "skipped";
    } catch {
      // rewrite
    }
  }
  writeFileSync(dest, next);
  return "written";
}

export function trackSkillSourceDir() {
  return join(OPTIONAL_DIR, "mental-track");
}

export function trackRuleSourceFile() {
  return join(trackSkillSourceDir(), "rules", "mental-track.mdc");
}

function trackRuleBodyText() {
  if (!existsSync(trackRuleSourceFile())) return "";
  return stripRuleFrontmatter(readFileSync(trackRuleSourceFile(), "utf8"));
}

/**
 * Track skill dests. Copied only when track is on (or dest already exists).
 * Not under plugin `skills/` — Agent Plugins would auto-load it.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function userTrackTargets(home, env, opts) {
  const claudeProfiles = claudeConfigDirs(home, env, opts).slice(1);
  return {
    skills: [
      join(home, ".claude", "skills", "mental-track"),
      ...claudeProfiles.map((dir) => join(dir, "skills", "mental-track")),
      join(home, ".cursor", "skills", "mental-track"),
      join(home, ".agents", "skills", "mental-track"),
      join(home, ".config", "opencode", "skills", "mental-track"),
      join(home, ".gemini", "config", "skills", "mental-track"),
    ],
    cursorRule: join(home, ".cursor", "rules", "mental-track.mdc"),
    claudeRule: join(home, ".claude", "rules", "mental-track.md"),
    agentsRule: join(home, ".agents", "rules", "mental-track.md"),
    profileRules: claudeProfiles.map((dir) => join(dir, "rules", "mental-track.md")),
  };
}

/**
 * @returns {"written" | "skipped"}
 */
function copyDirFollowLink(src, dest, { force = false, via = null } = {}) {
  mkdirSync(dirname(dest), { recursive: true });
  let target = dest;
  try {
    const st = lstatSync(dest);
    if (st.isSymbolicLink()) target = realpathSync(dest);
    else if (!st.isDirectory()) rmSync(dest);
  } catch {
    // dest does not exist yet
  }
  if (!force && skillUpToDate(src, target, via)) return "skipped";
  copySkillTree(src, target, via);
  return "written";
}

/**
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function trackSkillPresent(home, env, opts) {
  return userTrackTargets(home, env, opts).skills.some((d) => existsSync(join(d, "SKILL.md")));
}

/**
 * Recopy when dest exists or track is on for any UUID / default.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function shouldCopyTrackSkills(home, env, opts) {
  const t = userTrackTargets(home, env, opts);
  if (
    trackSkillPresent(home, env, opts) ||
    existsSync(t.cursorRule) ||
    existsSync(t.claudeRule) ||
    existsSync(t.agentsRule) ||
    t.profileRules.some((r) => existsSync(r))
  ) {
    return true;
  }
  const cfg = loadConfig(home);
  const feat = cfg.features.track;
  if (!feat) return false;
  return feat.default === "on" || feat.on.length > 0;
}

/**
 * @param {string} home
 * @param {{ force?: boolean, env?: NodeJS.ProcessEnv, extraDirs?: string[], persist?: boolean }} [opts]
 * @returns {{ written: string[], skipped: string[], failed: Array<{ path: string, code: string, message: string }> }}
 */
export function copyTrackSkills(home, { force = false, env, extraDirs, persist } = {}) {
  /** @type {string[]} */
  const written = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {Array<{ path: string, code: string, message: string }>} */
  const failed = [];
  if (!existsSync(join(trackSkillSourceDir(), "SKILL.md"))) return { written, skipped, failed };
  const profileOpts = { extraDirs, persist };
  const targets = userTrackTargets(home, env, profileOpts);
  const via = userInstallTargets(home, env, profileOpts).via;
  targets.skills.forEach((dest) => {
    // Track skills sit next to the main skill in each host's skills dir.
    const token = via[join(dirname(dest), "mental")] ?? null;
    recordAttempt(written, skipped, failed, dest, () =>
      copyDirFollowLink(trackSkillSourceDir(), dest, { force, via: token }),
    );
  });
  if (existsSync(trackRuleSourceFile())) {
    recordAttempt(written, skipped, failed, targets.cursorRule, () => {
      mkdirSync(dirname(targets.cursorRule), { recursive: true });
      if (!force && sameFileBytes(targets.cursorRule, trackRuleSourceFile())) return "skipped";
      cpSync(trackRuleSourceFile(), targets.cursorRule);
      return "written";
    });
    const body = trackRuleBodyText();
    recordAttempt(written, skipped, failed, targets.claudeRule, () => writePlainRule(targets.claudeRule, body, { force }));
    for (const dest of [targets.agentsRule, ...targets.profileRules]) {
      recordAttempt(written, skipped, failed, dest, () => writePlainRule(dest, body, { force }));
    }
  }
  return { written, skipped, failed };
}

/**
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[] }} [opts]
 */
export function removeTrackSkills(home, env, opts) {
  const targets = userTrackTargets(home, env, { ...opts, persist: false });
  /** @type {string[]} */
  const removed = [];
  for (const dest of targets.skills) {
    if (existsSync(dest)) {
      rmSync(dest, { recursive: true, force: true });
      removed.push(dest);
    }
  }
  for (const file of [targets.cursorRule, targets.claudeRule, targets.agentsRule, ...targets.profileRules]) {
    if (existsSync(file)) {
      rmSync(file, { force: true });
      removed.push(file);
    }
  }
  return removed;
}

/**
 * Insert or replace a managed HTML-comment block.
 * @param {string} file
 * @param {string} content
 * @param {{ force?: boolean }} [opts]
 * @returns {{ file: string, created: boolean, updated: boolean, skipped?: boolean }}
 */
export function mergeManaged(file, content, { force = false } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const existed = existsSync(file);
  const block = `${BEGIN}\n${content.trim()}\n${END}`;
  let cur = "";
  try {
    cur = readFileSync(file, "utf8");
  } catch {
    cur = "";
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (cur.includes(BEGIN) && cur.includes(END)) {
    const re = new RegExp(`${esc(BEGIN)}[\\s\\S]*?${esc(END)}`);
    const next = cur.replace(re, block);
    if (!force && next === cur) return { file, created: false, updated: false, skipped: true };
    writeFileSync(file, next);
    return { file, created: false, updated: true };
  }
  const gap = cur && !cur.endsWith("\n") ? "\n" : "";
  const prefix = cur ? `${cur}${gap}\n` : "";
  writeFileSync(file, `${prefix}${block}\n`);
  return { file, created: !existed && !cur, updated: true };
}

/**
 * Strip managed BEGIN/END block(s) from AGENTS.md / CLAUDE.md, leaving all user text and
 * line endings untouched. Unlinks the file when the remainder is empty.
 * @param {string} file
 */
export function removeManaged(file) {
  if (!existsSync(file)) return false;
  let cur = readFileSync(file, "utf8");
  let changed = false;
  while (true) {
    const start = cur.indexOf(BEGIN);
    if (start < 0) break;
    const end = cur.indexOf(END, start + BEGIN.length);
    if (end < 0) break;
    changed = true;
    const before = cur.slice(0, start);
    let after = cur.slice(end + END.length);
    if (after.startsWith("\r\n")) after = after.slice(2);
    else if (after.startsWith("\n")) after = after.slice(1);

    if (!before) {
      if (after.startsWith("\r\n")) after = after.slice(2);
      else if (after.startsWith("\n")) after = after.slice(1);
      cur = after;
    } else if (!after) {
      cur = before.replace(/(?:\r?\n){2}$/, (m) => (m.includes("\r\n") ? "\r\n" : "\n"));
    } else {
      if (after.startsWith("\r\n")) after = after.slice(2);
      else if (after.startsWith("\n")) after = after.slice(1);
      cur = before + after;
    }
  }
  if (!changed) return false;
  if (!cur.trim()) {
    rmSync(file, { force: true });
    return true;
  }
  writeFileSync(file, cur);
  return true;
}

/**
 * @param {string} file
 */
export function hasManagedBlock(file) {
  if (!existsSync(file)) return false;
  try {
    const cur = readFileSync(file, "utf8");
    const start = cur.indexOf(BEGIN);
    if (start < 0) return false;
    return cur.indexOf(END, start + BEGIN.length) > start;
  } catch {
    return false;
  }
}

/**
 * True when dest is a frontmatter-free Mental rule body (Claude/agents `.md`).
 * @param {string} file
 */
export function isPlainMentalRule(file) {
  if (!existsSync(file)) return false;
  try {
    const text = readFileSync(file, "utf8");
    return text.includes("Continuity is Mental CLI") && !text.trimStart().startsWith("---");
  } catch {
    return false;
  }
}

/**
 * True when dest is a Cursor `.mdc` Mental rule (frontmatter + alwaysApply).
 * @param {string} file
 */
export function isCursorMentalRule(file) {
  if (!existsSync(file)) return false;
  try {
    const text = readFileSync(file, "utf8");
    return (
      text.trimStart().startsWith("---") &&
      /alwaysApply:\s*true/.test(text) &&
      text.includes("Continuity is Mental CLI")
    );
  } catch {
    return false;
  }
}

function truthyEnv(v) {
  return v != null && v !== "" && v !== "0" && v.toLowerCase() !== "false";
}

/**
 * Doctor checks for host-documented rule delivery.
 * Cursor home `~/.cursor/rules/mental.mdc` is coverage. Project `.cursor/rules` is warn-only.
 * @param {{ home: string, gitRoot?: string | null, env?: NodeJS.ProcessEnv, extraDirs?: string[] }} opts
 */
export function hostRuleChecks({ home, gitRoot = null, env, extraDirs }) {
  const resolvedEnv = effectiveClaudeEnv(home, env);
  const t = userInstallTargets(home, env, { extraDirs });
  const installHint = `run \`${CMD} install\``;
  /** @type {{ id: string, ok: boolean, message: string, level: string }[]} */
  const checks = [];

  checks.push({
    id: "rule-claude-rules",
    ok: isPlainMentalRule(t.claudeRule),
    level: "error",
    message: isPlainMentalRule(t.claudeRule)
      ? "Claude Code ~/.claude/rules/mental.md present"
      : `missing ~/.claude/rules/mental.md — ${installHint}`,
  });
  if (hasManagedBlock(t.claudeMd)) {
    checks.push({
      id: "rule-claude-dup",
      ok: false,
      level: "warn",
      message: `Claude Code loads Mental twice (~/.claude/CLAUDE.md and ~/.claude/rules/mental.md) — ${installHint} to remove the duplicate block from CLAUDE.md`,
    });
  }
  for (const dir of t.claudeProfiles) {
    const ok =
      existsSync(join(dir, "skills", "mental", "SKILL.md")) &&
      isPlainMentalRule(join(dir, "rules", "mental.md"));
    checks.push({
      id: "rule-claude-profile",
      ok,
      level: "error",
      message: ok
        ? `Claude Code profile ${dir} has the Mental skill and rule`
        : `Claude Code profile ${dir} is missing the Mental skill or rule — ${installHint}`,
    });
    if (hasManagedBlock(join(dir, "CLAUDE.md"))) {
      checks.push({
        id: "rule-claude-dup",
        ok: false,
        level: "warn",
        message: `Claude Code profile ${dir} loads Mental twice (CLAUDE.md and rules/mental.md) — ${installHint} to remove the duplicate block`,
      });
    }
  }
  checks.push({
    id: "rule-codex",
    ok: hasManagedBlock(t.codexAgents),
    level: "error",
    message: hasManagedBlock(t.codexAgents)
      ? "Codex ~/.codex/AGENTS.md has managed Mental block"
      : `missing managed Mental block in ~/.codex/AGENTS.md — ${installHint}`,
  });

  const override = join(home, ".codex", "AGENTS.override.md");
  if (existsSync(override)) {
    checks.push({
      id: "rule-codex-override",
      ok: false,
      level: "warn",
      message: "Codex loads ~/.codex/AGENTS.override.md instead of AGENTS.md; Mental's block may not apply",
    });
  }

  if (existsSync(t.opencodeAgents)) {
    const ok = hasManagedBlock(t.opencodeAgents);
    checks.push({
      id: "rule-opencode",
      ok,
      level: "error",
      message: ok
        ? "OpenCode ~/.config/opencode/AGENTS.md has managed Mental block"
        : `~/.config/opencode/AGENTS.md exists without a Mental block — ${installHint}`,
    });
  } else {
    const fallbackOff =
      truthyEnv(resolvedEnv.OPENCODE_DISABLE_CLAUDE_CODE) || truthyEnv(resolvedEnv.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT);
    const sharedAgents = hasManagedBlock(t.agentsMd);
    const claudeRule = isPlainMentalRule(t.claudeRule);
    const createHint =
      "create ~/.config/opencode/AGENTS.md, then run `" +
      `${CMD} install\``;
    checks.push({
      // A separate id when only the user can fix it, so doctor does not offer --fix.
      id: fallbackOff ? "rule-opencode-fallback" : "rule-opencode",
      ok: (sharedAgents || claudeRule) && !fallbackOff,
      level: "warn",
      message: fallbackOff
        ? `OpenCode's Claude fallback is disabled (OPENCODE_DISABLE_CLAUDE_CODE*) and it has no AGENTS.md — ${createHint}`
        : sharedAgents || claudeRule
          ? "OpenCode has no ~/.config/opencode/AGENTS.md; create one to pin --via opencode (or it reads ~/.agents/AGENTS.md / ~/.claude/rules/mental.md)"
          : `OpenCode has no AGENTS.md and shared rules are missing — ${installHint}`,
    });
  }

  const cursorHome = isCursorMentalRule(t.cursorRule);
  if (cursorPluginRule(home)) {
    checks.push({
      id: "rule-cursor-global",
      ok: !cursorHome,
      level: "warn",
      message: cursorHome
        ? `Cursor loads the Mental rule twice (plugin and ~/.cursor/rules/mental.mdc) — ${installHint} to drop the home copy`
        : "Cursor plugin ships the Mental rule",
    });
  } else {
    checks.push({
      id: "rule-cursor-global",
      ok: cursorHome,
      level: "error",
      message: cursorHome
        ? "Cursor ~/.cursor/rules/mental.mdc present"
        : `missing ~/.cursor/rules/mental.mdc — ${installHint}`,
    });
  }

  if (gitRoot) {
    const projectRule = projectCursorRule(gitRoot);
    const present = existsSync(projectRule);
    checks.push({
      id: "rule-cursor-project",
      ok: present,
      level: "warn",
      message: present
        ? "project .cursor/rules/mental.mdc present"
        : "no project .cursor/rules/mental.mdc — optional for Cloud/CLI; run `mental install --project`",
    });
  }

  return checks;
}

/**
 * @param {{ home: string, env?: NodeJS.ProcessEnv, projectDir?: string | null, dryRun?: boolean, force?: boolean, homeInstall?: boolean, extraDirs?: string[] }} opts
 */
export function installSkills({
  home,
  env,
  projectDir = null,
  dryRun = false,
  force = false,
  homeInstall = true,
  extraDirs,
}) {
  const profileOpts = { extraDirs, persist: !dryRun && homeInstall };
  const targets = userInstallTargets(home, env, profileOpts);
  /** @type {string[]} */
  const written = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {Array<{ path: string, code: string, message: string }>} */
  const failed = [];
  /** @type {string[]} */
  const removed = [];
  const cursorPlugin = cursorPluginRule(home);
  if (!dryRun) {
    const via = targets.via;
    if (homeInstall) {
      for (const dest of targets.skills) {
        recordAttempt(written, skipped, failed, dest, () => copySkill(dest, { force, via: via[dest] }));
      }
      if (cursorPlugin) {
        // The Cursor plugin already ships this rule; a home copy would load it twice.
        if (isCursorMentalRule(targets.cursorRule)) {
          recordAttempt(removed, skipped, failed, targets.cursorRule, () => {
            rmSync(targets.cursorRule, { force: true });
            return "written";
          });
        }
      } else {
        recordAttempt(written, skipped, failed, targets.cursorRule, () =>
          copyRule(targets.cursorRule, { force, via: via[targets.cursorRule] }),
        );
      }
      for (const dest of [targets.claudeRule, ...targets.profileRules, targets.agentsRule]) {
        recordAttempt(written, skipped, failed, dest, () => writePlainRule(dest, ruleBodyFor(via[dest]), { force }));
      }
      // Migrate existing installs so Claude Code loads Mental once (from rules/mental.md) instead of
      // twice (CLAUDE.md + rules/mental.md). Only Mental's managed block is removed; user text stays.
      for (const doc of targets.legacyClaudeDocs) {
        if (hasManagedBlock(doc)) {
          recordAttempt(removed, skipped, failed, doc, () => (removeManaged(doc) ? "written" : "skipped"));
        }
      }
      // OpenCode's AGENTS.md is only merged when it exists: creating it would stop
      // OpenCode from reading ~/.claude/CLAUDE.md, which may carry the user's own rules.
      const docs = existsSync(targets.opencodeAgents)
        ? [...targets.managedDocs, targets.opencodeAgents]
        : targets.managedDocs;
      for (const doc of docs) {
        recordAttempt(written, skipped, failed, doc, () => {
          const r = mergeManaged(doc, ruleBodyFor(via[doc]), { force });
          return r.skipped ? "skipped" : "written";
        });
      }
    }
    if (projectDir) {
      const vendored = join(projectDir, ".github", "skills", "mental");
      recordAttempt(written, skipped, failed, vendored, () => copySkill(vendored, { force, via: null }));
      const projectRule = projectCursorRule(projectDir);
      recordAttempt(written, skipped, failed, projectRule, () => copyRule(projectRule, { force }));
    }
    if (homeInstall && shouldCopyTrackSkills(home, env, profileOpts)) {
      const track = copyTrackSkills(home, { force, env, extraDirs });
      written.push(...track.written);
      skipped.push(...track.skipped);
      failed.push(...track.failed);
    }
  }
  return { ok: failed.length === 0, written, skipped, failed, removed, cursorPlugin, targets };
}

/**
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean }} [opts]
 */
export function skillsPresent(home, env, opts) {
  return userInstallTargets(home, env, opts).skills.some((d) => existsSync(join(d, "SKILL.md")));
}
