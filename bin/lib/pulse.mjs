/**
 * Cross-project compact summaries from bindings.json.
 * No journal bodies. Exclusive search stays exclusive — this is counts only.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadBindings, projectSliceDir } from "./bindings.mjs";
import { isOptedInLocal } from "./import-legacy.mjs";
import { primeGlance, withBundleMeta } from "./meta-cache.mjs";
import { ownsStore } from "./stores.mjs";
import { latestJournalHandoff, listOpenAttention, listOpenDecisions, splitAttention } from "./okf.mjs";
import { collectDelta, PULSE_TITLE_CAP } from "./delta.mjs";
import { readWatermark } from "./watermark.mjs";

/**
 * Live OKF root for a binding. `store=local` → opted-in `./.mental` on a bound
 * path that still holds this project. Otherwise the home UUID slice. Missing → null (empty counts).
 * @param {string} home
 * @param {{ id?: string, store?: string, origins?: string[], paths?: string[] }} binding
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function pulseRootForBinding(home, binding, env = process.env) {
  if (!home || !binding?.id) return null;
  if (binding.store === "local") {
    for (const p of binding.paths || []) {
      if (!p) continue;
      const local = join(p, ".mental");
      if (existsSync(local) && isOptedInLocal(local) && ownsStore(/** @type {any} */ (binding), p, { home, env }) !== "no") return local;
    }
  }
  const slice = projectSliceDir(home, binding.id);
  return existsSync(slice) ? slice : null;
}

/**
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Array<{ id: string, name: string, resume: string, attentionCount: number, needYouCount: number, openDecisionCount: number }>}
 */
export function collectPulseProjects(home, env = process.env) {
  if (!home) return [];
  let data;
  try {
    data = loadBindings(home);
  } catch {
    return [];
  }
  return withBundleMeta({ home, env }, () => data.bindings.map((b) => {
    const root = pulseRootForBinding(home, b, env);
    const has = Boolean(root);
    if (root) primeGlance(root);
    const handoff = has
      ? latestJournalHandoff(root)
      : { resume: null, outcome: null, file: null, when: null, against: null };
    const attention = has ? listOpenAttention(root) : [];
    const decisions = has ? listOpenDecisions(root) : [];
    return {
      id: b.id,
      name: String(b.name || b.id),
      resume: handoff.resume || "",
      attentionCount: attention.length,
      needYouCount: splitAttention(attention).needYou,
      openDecisionCount: decisions.length,
    };
  }));
}

/**
 * Delta for the active bundle. Titles only here (capped), never on heartbeat.
 * @param {string | null} root
 * @param {string | null | undefined} home
 * @param {string | null | undefined} id
 * @param {NodeJS.ProcessEnv} [env]
 */
export function pulseDeltaFor(root, home, id, env = process.env) {
  const now = new Date().toISOString();
  const wm = home && id ? readWatermark(home, id, env) : null;
  const since = wm?.at ?? now;
  if (!root || !wm) {
    return { since, writes: 0, attention: 0, decisions: 0, parks: 0, titles: [] };
  }
  return withBundleMeta({ home, env }, () => {
    primeGlance(root);
    return collectDelta(root, wm.at, { titleLimit: PULSE_TITLE_CAP });
  });
}

/**
 * @param {Array<{ name: string, resume: string, attentionCount: number, openDecisionCount: number }>} projects
 */
export function formatPulse(projects) {
  if (projects.length === 0) return "No project bindings yet — write a journal or park first.";
  return projects
    .map((p) => {
      const resume = p.resume || "(no resume)";
      return `${p.name}  ${resume}  air:${p.attentionCount}  open:${p.openDecisionCount}`;
    })
    .join("\n");
}
