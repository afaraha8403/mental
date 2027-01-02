/**
 * Remove Mental skill+rule copies from user agent dirs. Never deletes OKF
 * unless the uninstall command also gets `--delete-data DELETE`.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { projectCursorRule, removeManaged, userInstallTargets, removeTrackSkills } from "./install-skills.mjs";

export { removeManaged };

/**
 * @param {{ home: string, env?: NodeJS.ProcessEnv, projectDir?: string | null, homeUninstall?: boolean, extraDirs?: string[] }} opts
 */
export function uninstallSkills({ home, env, projectDir = null, homeUninstall = true, extraDirs }) {
  const profileOpts = { extraDirs, persist: false };
  const targets = userInstallTargets(home, env, profileOpts);
  /** @type {string[]} */
  const removed = [];
  if (homeUninstall) {
    for (const dest of targets.skills) {
      if (existsSync(dest)) {
        rmSync(dest, { recursive: true, force: true });
        removed.push(dest);
      }
    }
    for (const file of [targets.cursorRule, targets.claudeRule, ...targets.profileRules, targets.agentsRule]) {
      if (existsSync(file)) {
        rmSync(file, { force: true });
        removed.push(file);
      }
    }
    for (const doc of [...targets.managedDocs, ...targets.legacyClaudeDocs, targets.opencodeAgents]) {
      if (removeManaged(doc)) removed.push(doc);
    }
    removed.push(...removeTrackSkills(home, env, profileOpts));
  }
  if (projectDir) {
    const vendored = join(projectDir, ".github", "skills", "mental");
    if (existsSync(vendored)) {
      rmSync(vendored, { recursive: true, force: true });
      removed.push(vendored);
    }
    const projectRule = projectCursorRule(projectDir);
    if (existsSync(projectRule)) {
      rmSync(projectRule, { force: true });
      removed.push(projectRule);
    }
  }
  return { ok: true, removed };
}
