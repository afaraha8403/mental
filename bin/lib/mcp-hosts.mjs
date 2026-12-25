/**
 * User-level MCP host config writers (`install --mcp` / `option mcp on`).
 * Split from the stdio server so option.mjs can import without a cycle.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CMD } from "./pkg.mjs";
import { t3UserData } from "./t3.mjs";
import { writeAtomic } from "./atomic.mjs";
import { claudeConfigDirs, effectiveClaudeEnv } from "./install-skills.mjs";

/**
 * Cursor user-level MCP config (`mcpServers` at top level).
 * @param {string} home
 */
export function cursorMcpPath(home) {
  return join(home, ".cursor", "mcp.json");
}

/**
 * Claude Code user-level MCP config (`mcpServers` at top level of ~/.claude.json).
 * @param {string} home
 */
export function claudeMcpPath(home) {
  return join(home, ".claude.json");
}

/**
 * Claude Code user-level MCP config files across every managed profile:
 * `~/.claude.json` for the default `~/.claude` profile, and `<profileDir>/.claude.json`
 * for every non-default profile returned by `claudeConfigDirs`.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function claudeMcpPaths(home, env, opts) {
  const platform = opts?.platform ?? process.platform;
  const [, ...profiles] = claudeConfigDirs(home, env, opts);
  const first = claudeMcpPath(home);
  const out = [first];
  const seen = new Set([platform === "win32" ? resolve(first).toLowerCase() : resolve(first)]);
  for (const dir of profiles) {
    const file = join(dir, ".claude.json");
    const key = platform === "win32" ? resolve(file).toLowerCase() : resolve(file);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(file);
  }
  return out;
}

/**
 * User-level MCP config files (Cursor and every Claude Code profile) missing Mental's entry.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function missingMcpPaths(home, env, opts) {
  /** @type {string[]} */
  const missing = [];
  for (const file of [cursorMcpPath(home), ...claudeMcpPaths(home, env, opts)]) {
    const cfg = readJson(file, null);
    if (!isOwnEntry(cfg?.mcpServers?.[CMD])) missing.push(file);
  }
  return missing;
}

/**
 * True when consented MCP is missing from Cursor or any managed Claude Code profile.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function mcpNeedsSync(home, env, opts) {
  return missingMcpPaths(home, env, opts).length > 0;
}

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

/**
 * The stdio launch entry hosts store for `mental serve`.
 * It resolves `mental` on PATH (never an absolute path, so npm upgrades keep
 * working). On Windows npm installs `mental.cmd`, which hosts that spawn without
 * a shell cannot start, so the entry goes through `cmd /c`.
 * @param {NodeJS.Platform} [platform]
 */
export function mcpEntry(platform = process.platform) {
  if (platform === "win32") return { command: "cmd", args: ["/c", CMD, "serve"] };
  return { command: CMD, args: ["serve"] };
}

function isOwnEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.command === CMD) return true;
  return entry.command === "cmd" && Array.isArray(entry.args) && entry.args.includes(CMD);
}

/**
 * Codex user-level MCP config (`[mcp_servers.<name>]` tables in TOML).
 * @param {string} home
 */
export function codexMcpPath(home) {
  return join(home, ".codex", "config.toml");
}

const CODEX_HEADER = new RegExp(`^\\[mcp_servers\\.(?:${CMD}|"${CMD}")(?:\\.[^\\]]*)?\\]\\s*$`);

/**
 * Split TOML text into Mental's own `[mcp_servers.mental*]` tables and everything else.
 * Line-based on purpose: Mental never parses the rest of the file, it only keeps it.
 * @param {string} text
 */
function splitCodexToml(text) {
  const keep = [];
  const own = [];
  let inOwn = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) inOwn = CODEX_HEADER.test(line.trim());
    (inOwn ? own : keep).push(line);
  }
  return { keep: keep.join("\n").replace(/\n+$/, ""), own: own.join("\n") };
}

function codexToml(entry) {
  return `[mcp_servers.${CMD}]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`;
}

/**
 * T3 Code environment settings (`mcpServers` at top level). T3 Code reads the file as soon as it
 * is saved and gives these servers to every agent it runs.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function t3SettingsPath(home, env = process.env) {
  const dir = t3UserData(env, home);
  return dir ? join(dir, "settings.json") : null;
}

/**
 * T3 Code falls back to default settings while its file is invalid, so a write must never be partial.
 * @param {string} file
 * @param {unknown} data
 */
function writeJsonAtomic(file, data) {
  writeAtomic(file, `${JSON.stringify(data, null, 2)}\n`);
}

/**
 * Add or remove Mental's entry in T3 Code's settings. Mental only writes there when T3 Code has
 * run on this machine. A file Mental cannot parse is left untouched and reported as skipped.
 * @param {string} home
 * @param {NodeJS.ProcessEnv} env
 * @param {"on" | "off"} action
 * @returns {{ written: string | null, skipped: { file: string, reason: string } | null }}
 */
function setT3Mcp(home, env, action) {
  const file = t3SettingsPath(home, env);
  if (!file || !existsSync(dirname(file))) return { written: null, skipped: null };
  const cfg = readJson(file, {});
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    return { written: null, skipped: { file, reason: "T3 Code settings.json is not a JSON object" } };
  }
  const servers = cfg.mcpServers && typeof cfg.mcpServers === "object" && !Array.isArray(cfg.mcpServers) ? cfg.mcpServers : null;
  if (action === "on") {
    cfg.mcpServers = { ...(servers || {}), [CMD]: mcpEntry() };
  } else {
    if (!servers || !isOwnEntry(servers[CMD])) return { written: null, skipped: null };
    delete servers[CMD];
    if (Object.keys(servers).length === 0) delete cfg.mcpServers;
  }
  writeJsonAtomic(file, cfg);
  return { written: file, skipped: null };
}

/**
 * Register `mental serve` in user-level MCP configs (Cursor, every Claude Code profile,
 * Codex when `~/.codex` exists, and T3 Code when it has run on this machine).
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], persist?: boolean, platform?: string }} [opts]
 */
export function enableMcp(home, env, opts) {
  /** @type {string[]} */
  const written = [];
  const entry = mcpEntry();
  const resolvedEnv = effectiveClaudeEnv(home, env, opts?.platform);
  for (const file of [cursorMcpPath(home), ...claudeMcpPaths(home, env, opts)]) {
    const cfg = readJson(file, {});
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
      return { ok: false, error: { code: "mcp-parse", message: `Could not parse ${file}` }, written };
    }
    cfg.mcpServers = cfg.mcpServers && typeof cfg.mcpServers === "object" && !Array.isArray(cfg.mcpServers) ? cfg.mcpServers : {};
    cfg.mcpServers[CMD] = entry;
    writeJson(file, cfg);
    written.push(file);
  }
  const codex = codexMcpPath(home);
  if (existsSync(dirname(codex))) {
    const { keep } = splitCodexToml(existsSync(codex) ? readFileSync(codex, "utf8") : "");
    writeFileSync(codex, `${keep ? `${keep}\n\n` : ""}${codexToml(entry)}`);
    written.push(codex);
  }
  const t3 = setT3Mcp(home, resolvedEnv, "on");
  if (t3.written) written.push(t3.written);
  return { ok: true, written, server: entry, ...(t3.skipped ? { skipped: [t3.skipped] } : {}) };
}

/**
 * Remove only Mental's own MCP entry (`command: "mental"`, or `cmd /c mental` on Windows).
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ extraDirs?: string[], platform?: string }} [opts]
 */
export function disableMcp(home, env, opts) {
  /** @type {string[]} */
  const written = [];
  const resolvedEnv = effectiveClaudeEnv(home, env, opts?.platform);
  for (const file of [cursorMcpPath(home), ...claudeMcpPaths(home, env, { ...opts, persist: false })]) {
    const cfg = readJson(file, null);
    if (!isOwnEntry(cfg?.mcpServers?.[CMD])) continue;
    delete cfg.mcpServers[CMD];
    writeJson(file, cfg);
    written.push(file);
  }
  const codex = codexMcpPath(home);
  if (existsSync(codex)) {
    const { keep, own } = splitCodexToml(readFileSync(codex, "utf8"));
    if (own && new RegExp(`"${CMD}"`).test(own)) {
      writeFileSync(codex, keep ? `${keep}\n` : "");
      written.push(codex);
    }
  }
  const t3 = setT3Mcp(home, resolvedEnv, "off");
  if (t3.written) written.push(t3.written);
  return { ok: true, written, ...(t3.skipped ? { skipped: [t3.skipped] } : {}) };
}
