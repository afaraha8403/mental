/**
 * Doctor probes for host plugin caches and copied skills.
 * Never writes those directories. Fail open if the host CLI is missing.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSyncShim } from "./install-recipe.mjs";
import { skillMetadataVersion } from "./lockstep.mjs";
import { claudeConfigDirs, userInstallTargets } from "./install-skills.mjs";
import { cmpSemver } from "./update.mjs";
import { CMD } from "./pkg.mjs";

export const HOST_PLUGIN_TIMEOUT_MS = 2000;

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function skipHostPluginCheck(env = process.env) {
  const v = env.MENTAL_SKIP_HOST_PLUGIN_CHECK;
  return v === "1" || v === "true" || v === "yes";
}

/**
 * @param {{ id: string, ok: boolean, message: string, level?: string }} row
 */
function row(id, ok, message, level = "error") {
  return { id, ok, level, message };
}

/**
 * Every enabled Mental entry in a host's plugin list. One host can hold several, because each
 * scope (user, project, local) keeps its own version.
 * @param {unknown} parsed
 * @returns {Array<{ id: string, version: string, scope?: string, projectPath?: string }>}
 */
export function findMentalPlugins(parsed) {
  const o = /** @type {any} */ (parsed);
  const list = [o, o?.installed, o?.plugins].find(Array.isArray) ?? [];
  /** @type {ReturnType<typeof findMentalPlugins>} */
  const found = [];
  for (const item of list) {
    const id = String(item?.id ?? item?.name ?? item?.pluginId ?? "");
    const needle = id.toLowerCase();
    if (needle !== "mental" && !needle.startsWith("mental@") && !needle.includes("mental@mental")) continue;
    if (typeof item.version !== "string" || !item.version || item.enabled === false) continue;
    found.push({
      id,
      version: item.version,
      ...(typeof item.scope === "string" ? { scope: item.scope } : {}),
      ...(typeof item.projectPath === "string" ? { projectPath: item.projectPath } : {}),
    });
  }
  return found;
}

/**
 * Claude Code keeps plugins per config folder, so each profile is asked on its own.
 * @param {{ home: string, env: NodeJS.ProcessEnv, extraDirs?: string[], spawn: typeof import("node:child_process").spawnSync }} opts
 * @returns {Array<ReturnType<typeof findMentalPlugins>[number] & { profile: string | null }>} `profile` is null for `~/.claude`.
 */
function claudePlugins({ home, env, extraDirs, spawn }) {
  const [base, ...profiles] = claudeConfigDirs(home, env, { extraDirs, persist: false });
  const { CLAUDE_CONFIG_DIR: current, ...baseEnv } = env;
  // The host CLI can create files in a config folder, so only folders that hold plugins are asked.
  const asked = [
    ...(!current || existsSync(join(base, "plugins")) ? [{ profile: null, env: baseEnv }] : []),
    ...profiles.filter((dir) => existsSync(join(dir, "plugins"))).map((dir) => ({ profile: dir, env: { ...baseEnv, CLAUDE_CONFIG_DIR: dir } })),
  ];
  return asked.flatMap(({ profile, env: profileEnv }) => {
    const listed = spawnJson({ command: "claude", args: ["plugin", "list", "--json"], env: profileEnv, spawn });
    return listed.ok ? findMentalPlugins(listed.parsed).map((p) => ({ ...p, profile })) : [];
  });
}

/**
 * @param {ReturnType<typeof claudePlugins>} plugins
 * @param {string} version
 * @param {string} [platform]
 */
function claudePluginRow(plugins, version, platform = process.platform) {
  const label = (p) => {
    const where = [p.scope && plugins.length > 1 ? `${p.scope} scope` : "", p.projectPath ?? "", p.profile ? `profile ${p.profile}` : ""].filter(Boolean);
    return where.length ? `${p.version} (${where.join(", ")})` : p.version;
  };
  const listed = [...new Set(plugins.map(label))].join("; ");
  const old = plugins.filter((p) => cmpSemver(p.version, version) < 0);
  if (old.length === 0) return row("claude-plugin", true, `Claude plugin ${listed} (CLI ${version})`, "info");
  const inProfile = (p, command) => {
    if (!p.profile) return `\`${command}\``;
    return platform === "win32" ? `\`$env:CLAUDE_CONFIG_DIR="${p.profile}"; ${command}\`` : `\`CLAUDE_CONFIG_DIR="${p.profile}" ${command}\``;
  };
  const steps = new Set();
  for (const p of old) {
    const scope = p.scope && p.scope !== "user" ? ` --scope ${p.scope}` : "";
    steps.add(inProfile(p, "claude plugin marketplace update mental"));
    steps.add(inProfile(p, `claude plugin update mental@mental${scope}`) + (scope && p.projectPath ? ` in ${p.projectPath}` : ""));
  }
  const extra = old.some((p) => p.scope && p.scope !== "user")
    ? " Or remove a copy you do not need with `claude plugin uninstall mental@mental --scope <scope>`."
    : "";
  return row(
    "claude-plugin",
    false,
    `Claude plugin ${listed}; CLI ${version}. An old plugin runs its own old CLI. Run ${[...steps].join(" then ")} (restart Claude Code).${extra} \`mental install\` does not refresh that cache.`,
    "warn",
  );
}

/**
 * @param {{
 *   command: string,
 *   args: string[],
 *   env: NodeJS.ProcessEnv,
 *   timeoutMs?: number,
 *   spawn?: typeof import("node:child_process").spawnSync,
 * }} opts
 * @returns {{ ok: boolean, parsed: unknown | null }}
 */
function spawnJson(opts) {
  const spawn = opts.spawn ?? spawnSyncShim;
  try {
    const r = spawn(opts.command, opts.args, {
      encoding: "utf8",
      env: opts.env,
      timeout: opts.timeoutMs ?? HOST_PLUGIN_TIMEOUT_MS,
      windowsHide: process.platform === "win32",
    });
    if (r.status !== 0 || r.error) return { ok: false, parsed: null };
    const text = (r.stdout || "").trim();
    if (!text) return { ok: false, parsed: null };
    return { ok: true, parsed: JSON.parse(text) };
  } catch {
    return { ok: false, parsed: null };
  }
}

/** Claude Code release that ships the Mods API the in-session panel needs. */
export const CLAUDE_PANEL_MIN_VERSION = "2.1.287";

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {typeof import("node:child_process").spawnSync} spawn
 */
function claudePanelRow(env, spawn) {
  let found = "";
  try {
    const r = spawn("claude", ["--version"], {
      encoding: "utf8",
      env,
      timeout: HOST_PLUGIN_TIMEOUT_MS,
      windowsHide: process.platform === "win32",
    });
    if (r.status === 0 && !r.error) found = /(\d+\.\d+\.\d+)/.exec(String(r.stdout || ""))?.[1] ?? "";
  } catch {
    found = "";
  }
  if (!found) {
    return row("claude-panel", true, "Claude Code version unknown; the /mental panel needs Claude Code " + CLAUDE_PANEL_MIN_VERSION + "+", "info");
  }
  const behind = cmpSemver(found, CLAUDE_PANEL_MIN_VERSION) < 0;
  return row(
    "claude-panel",
    !behind,
    behind
      ? `Claude Code ${found}; the /mental panel needs ${CLAUDE_PANEL_MIN_VERSION}+. Run \`claude update\` (the plugin still works without it).`
      : `Claude Code ${found}; /mental panel available`,
    behind ? "warn" : "info",
  );
}

/**
 * @param {{
 *   home: string,
 *   env?: NodeJS.ProcessEnv,
 *   version: string,
 *   extraDirs?: string[],
 *   spawn?: typeof import("node:child_process").spawnSync,
 * }} opts
 * @returns {Array<{ id: string, ok: boolean, message: string, level: string }>}
 */
export function hostPluginChecks(opts) {
  const env = opts.env ?? process.env;
  const version = opts.version;
  /** @type {Array<{ id: string, ok: boolean, message: string, level: string }>} */
  const checks = [];
  if (skipHostPluginCheck(env)) return checks;

  const spawn = opts.spawn ?? spawnSyncShim;

  const claude = claudePlugins({ home: opts.home, env, extraDirs: opts.extraDirs, spawn });
  if (claude.length > 0) checks.push(claudePluginRow(claude, version), claudePanelRow(env, spawn));

  const copilot = spawnJson({
    command: "copilot",
    args: ["plugin", "list", "--json"],
    env,
    spawn,
  });
  if (copilot.ok) {
    const [hit] = findMentalPlugins(copilot.parsed);
    if (hit) {
      const behind = cmpSemver(hit.version, version) < 0;
      checks.push(
        row(
          "copilot-plugin",
          !behind,
          behind
            ? `Copilot plugin ${hit.version}; CLI ${version}. Run \`copilot plugin marketplace update\` then \`copilot plugin update mental\`. \`mental install\` does not refresh that cache.`
            : `Copilot plugin ${hit.version} (CLI ${version})`,
          behind ? "warn" : "info",
        ),
      );
    }
  }

  const targets = userInstallTargets(opts.home, opts.env, { extraDirs: opts.extraDirs }).skills;
  /** @type {string | null} */
  let worst = null;
  let seen = false;
  for (const dest of targets) {
    const file = join(dest, "SKILL.md");
    if (!existsSync(file)) continue;
    seen = true;
    try {
      const v = skillMetadataVersion(readFileSync(file, "utf8"));
      if (!v) continue;
      if (worst === null || cmpSemver(v, worst) < 0) worst = v;
    } catch {
      // fail open per copy
    }
  }
  if (seen && worst) {
    const behind = cmpSemver(worst, version) < 0;
    checks.push(
      row(
        "skills-version",
        !behind,
        behind
          ? `skill ${worst}; CLI ${version}. Run \`${CMD} install\`.`
          : `skill ${worst} (CLI ${version})`,
        behind ? "warn" : "info",
      ),
    );
  }

  return checks;
}
