/**
 * User-global Mental config (`~/.mental/config.json`).
 * Feature flags: track is per-UUID; hooks/mcp are user-global.
 * Corrupt file → that feature off (fail open for coding).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { userMentalDir } from "./bindings.mjs";

export const CONFIG_VERSION = 1;

export const FEATURES = ["hooks", "mcp", "track", "trailer", "track-billable", "failures"];

/** Per-project features: each project can turn them on or off on its own. */
export const PER_BUNDLE_FEATURES = ["track", "trailer", "track-billable"];

const EMPTY_FEATURE = () => ({ default: "off", on: [], off: [] });

/**
 * @param {string} home
 */
export function configPath(home) {
  return join(userMentalDir(home), "config.json");
}

function blankConfig() {
  return {
    version: CONFIG_VERSION,
    features: {
      hooks: EMPTY_FEATURE(),
      mcp: EMPTY_FEATURE(),
      track: EMPTY_FEATURE(),
      trailer: EMPTY_FEATURE(),
      "track-billable": EMPTY_FEATURE(),
      failures: EMPTY_FEATURE(),
    },
    seenOptionals: [],
    decide: blankDecide(),
    corrupt: false,
  };
}

/** Decision-model providers Mental can talk to. Order is display order. */
export const DECIDE_PROVIDERS = ["typesafe", "openai", "cloudflare", "custom"];
/** Per-provider settings the user may store. */
export const DECIDE_FIELDS = ["key", "url", "model", "accountId"];

function blankDecide() {
  return { provider: "typesafe", enabled: true, dailyTokens: null, personal: true, fallback: null, providers: {} };
}

const cleanStr = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Parse the `decide` block, migrating the legacy `jev` block (single TypeSafe key). */
function parseDecide(parsed) {
  const out = blankDecide();
  const src = parsed.decide && typeof parsed.decide === "object" ? parsed.decide : null;
  const legacy = parsed.jev && typeof parsed.jev === "object" ? parsed.jev : null;
  const base = src || legacy;
  if (!base) return out;
  const dt = Number(base.dailyTokens);
  out.enabled = base.enabled !== false;
  out.dailyTokens = Number.isFinite(dt) && dt > 0 ? Math.floor(dt) : null;
  if (src) {
    if (DECIDE_PROVIDERS.includes(src.provider)) out.provider = src.provider;
    out.personal = src.personal !== false;
    if (DECIDE_PROVIDERS.includes(src.fallback) && src.fallback !== out.provider) out.fallback = src.fallback;
    const provs = src.providers && typeof src.providers === "object" ? src.providers : {};
    for (const id of DECIDE_PROVIDERS) {
      const p = provs[id];
      if (!p || typeof p !== "object") continue;
      const entry = {};
      for (const f of DECIDE_FIELDS) {
        const v = cleanStr(p[f]);
        if (v) entry[f] = v;
      }
      if (Object.keys(entry).length) out.providers[id] = entry;
    }
  } else {
    const key = cleanStr(legacy.key);
    if (key) out.providers.typesafe = { key };
  }
  return out;
}

/**
 * @param {string} home
 */
export function loadConfig(home) {
  const file = configPath(home);
  if (!existsSync(file)) return blankConfig();
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    const blank = blankConfig();
    blank.corrupt = true;
    return blank;
  }
  if (!parsed || typeof parsed !== "object") {
    const blank = blankConfig();
    blank.corrupt = true;
    return blank;
  }
  const out = blankConfig();
  out.seenOptionals = Array.isArray(parsed.seenOptionals)
    ? parsed.seenOptionals.map(String)
    : [];
  out.decide = parseDecide(parsed);
  const feats = parsed.features && typeof parsed.features === "object" ? parsed.features : {};
  for (const id of FEATURES) {
    const raw = feats[id];
    if (!raw || typeof raw !== "object") continue;
    const def = raw.default === "on" ? "on" : "off";
    const on = Array.isArray(raw.on) ? raw.on.map(String) : [];
    const off = Array.isArray(raw.off) ? raw.off.map(String) : [];
    out.features[id] = { default: def, on, off };
  }
  return out;
}

/**
 * @param {string} home
 * @param {ReturnType<typeof blankConfig>} data
 */
export function saveConfig(home, data) {
  const file = configPath(home);
  mkdirSync(dirname(file), { recursive: true });
  const out = {
    version: CONFIG_VERSION,
    features: data.features,
    seenOptionals: data.seenOptionals || [],
    decide: data.decide || blankDecide(),
  };
  // The file may hold an API key. mode 0600 is owner-only on POSIX and a no-op on
  // Windows, so Windows also gets an owner-only ACL when icacls is available.
  writeAtomic(file, `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600 });
  restrictConfigFile(file);
}

/**
 * @param {string} file
 */
function restrictConfigFile(file) {
  if (process.platform !== "win32") return;
  const user = process.env.USERNAME || process.env.USER;
  if (!user) return;
  try {
    spawnSync("icacls", [file, "/inheritance:r", "/grant:r", `${user}:(R,W)`], { windowsHide: true });
  } catch {
    // Fail open: the key is still in the file, and doctor mentions the Windows limit.
  }
}

/**
 * The decision model is an optional accelerator, not a feature flag. Keys live in config only.
 * Never print a key.
 * @param {string} home
 * @param {{ provider?: string, enabled?: boolean, dailyTokens?: number | null, personal?: boolean,
 *   fallback?: string | null, set?: { provider: string, field: string, value: string | null } }} patch
 */
export function setDecideConfig(home, patch) {
  const cfg = loadConfig(home);
  if (cfg.corrupt) {
    return { ok: false, error: { code: "config", message: "config.json is corrupt; fix or remove it before changing decide settings." } };
  }
  const d = cfg.decide;
  if (patch.provider !== undefined) {
    if (!DECIDE_PROVIDERS.includes(patch.provider)) {
      return { ok: false, error: { code: "usage", message: `unknown provider "${patch.provider}"; use ${DECIDE_PROVIDERS.join(", ")}` } };
    }
    d.provider = patch.provider;
    if (d.fallback === d.provider) d.fallback = null;
  }
  if (patch.fallback !== undefined) {
    if (patch.fallback !== null && !DECIDE_PROVIDERS.includes(patch.fallback)) {
      return { ok: false, error: { code: "usage", message: `unknown provider "${patch.fallback}"; use ${DECIDE_PROVIDERS.join(", ")}` } };
    }
    d.fallback = patch.fallback === d.provider ? null : patch.fallback;
  }
  if (patch.enabled !== undefined) d.enabled = Boolean(patch.enabled);
  if (patch.personal !== undefined) d.personal = Boolean(patch.personal);
  if (patch.dailyTokens !== undefined) {
    const n = Number(patch.dailyTokens);
    d.dailyTokens = Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
  }
  if (patch.set) {
    const { provider, field, value } = patch.set;
    if (!DECIDE_PROVIDERS.includes(provider) || !DECIDE_FIELDS.includes(field)) {
      return { ok: false, error: { code: "usage", message: `cannot set ${provider}.${field}` } };
    }
    const entry = { ...(d.providers[provider] || {}) };
    const v = cleanStr(value);
    if (v) entry[field] = v;
    else delete entry[field];
    if (Object.keys(entry).length) d.providers[provider] = entry;
    else delete d.providers[provider];
    // First key stored becomes the active provider if the current one has none.
    if (field === "key" && v && !d.providers[d.provider]?.key) d.provider = provider;
  }
  if (!cfg.seenOptionals.includes("decide")) cfg.seenOptionals.push("decide");
  saveConfig(home, cfg);
  return { ok: true, decide: cfg.decide };
}

/** Back-compat: `setJevConfig(home, {key})` sets the TypeSafe key. */
export function setJevConfig(home, patch) {
  const next = {};
  if (patch.enabled !== undefined) next.enabled = patch.enabled;
  if (patch.dailyTokens !== undefined) next.dailyTokens = patch.dailyTokens;
  if (patch.key !== undefined) next.set = { provider: "typesafe", field: "key", value: patch.key };
  return setDecideConfig(home, next);
}

/**
 * Effective on/off. default → on[] → off[] (except wins).
 * @param {{ default: string, on: string[], off: string[] }} feat
 * @param {string | null} uuid
 */
export function featureOn(feat, uuid) {
  if (!feat) return false;
  let on = feat.default === "on";
  if (uuid && feat.on.includes(uuid)) on = true;
  if (uuid && feat.off.includes(uuid)) on = false;
  if (!uuid) on = feat.default === "on";
  return on;
}

/**
 * True when a feature is on by default or for at least one project. A cheap "could any project
 * have this on" check, so a hot path can stop before it works out which project it is in.
 * @param {string} home
 * @param {string} id
 */
export function isFeatureOnAnywhere(home, id) {
  const feat = loadConfig(home).features[id];
  return Boolean(feat) && (feat.default === "on" || feat.on.length > 0);
}

/**
 * @param {string} home
 * @param {string} id
 * @param {string | null} uuid
 */
export function isFeatureOn(home, id, uuid) {
  const cfg = loadConfig(home);
  return featureOn(cfg.features[id], uuid);
}

/**
 * @param {string} home
 * @param {string} id
 */
export function markOptionalSeen(home, id) {
  const cfg = loadConfig(home);
  if (cfg.corrupt) return;
  if (!cfg.seenOptionals.includes(id)) {
    cfg.seenOptionals.push(id);
    saveConfig(home, cfg);
  }
}

/**
 * @param {string} home
 * @param {string} id one of FEATURES
 * @param {"on" | "off"} action
 * @param {{ all?: boolean, uuid?: string | null }} opts
 */
export function setFeature(home, id, action, { all = false, uuid = null } = {}) {
  const cfg = loadConfig(home);
  if (cfg.corrupt) {
    return { ok: false, error: { code: "config", message: "config.json is corrupt; doctor will warn. Tracking stays off." } };
  }
  const feat = cfg.features[id] || EMPTY_FEATURE();
  if (PER_BUNDLE_FEATURES.includes(id)) {
    if (all) {
      feat.default = action;
      if (action === "on") feat.off = [];
      else feat.on = [];
    } else {
      if (!uuid) {
        return {
          ok: false,
          error: {
            code: "usage",
            message: `mental option ${id} on|off needs a project UUID (run from a git repo after a write). --this before identity exists is usage.`,
          },
        };
      }
      if (action === "on") {
        feat.on = [...new Set([...feat.on.filter((x) => x !== uuid), uuid])];
        feat.off = feat.off.filter((x) => x !== uuid);
      } else {
        feat.off = [...new Set([...feat.off.filter((x) => x !== uuid), uuid])];
        feat.on = feat.on.filter((x) => x !== uuid);
      }
    }
  } else {
    if (!all && uuid) {
      return {
        ok: false,
        error: {
          code: "usage",
          message: `mental option ${id} is user-global; --this is usage`,
        },
      };
    }
    feat.default = action;
    feat.on = [];
    feat.off = [];
  }
  cfg.features[id] = feat;
  if (!cfg.seenOptionals.includes(id)) cfg.seenOptionals.push(id);
  saveConfig(home, cfg);
  return { ok: true, feature: feat, enabled: featureOn(feat, uuid) };
}

/**
 * Resolve the active decision-model provider from config. Keys are read from
 * config only (never env). Disabled → no key.
 * @param {string | null} home
 * @param {string} [providerOverride] use this provider instead of the active one
 * @returns {{ provider: string, key: string | null, url: string | null, model: string | null, accountId: string | null,
 *   enabled: boolean, configured: boolean, personal: boolean, fallback: string | null, source: "config" | null,
 *   configuredProviders: string[] }}
 */
export function resolveDecide(home, providerOverride) {
  const cfg = home ? loadConfig(home) : blankConfig();
  const d = cfg.decide;
  const provider = providerOverride && DECIDE_PROVIDERS.includes(providerOverride) ? providerOverride : d.provider;
  const p = d.providers[provider] || {};
  const enabled = d.enabled !== false;
  const configured = Boolean(p.key);
  return {
    provider,
    key: enabled ? p.key || null : null,
    url: p.url || null,
    model: p.model || null,
    accountId: p.accountId || null,
    enabled,
    configured,
    personal: d.personal !== false,
    fallback: d.fallback,
    source: configured ? "config" : null,
    configuredProviders: DECIDE_PROVIDERS.filter((id) => d.providers[id]?.key),
  };
}

/** Back-compat alias for the pre-`decide` name. */
export const resolveJev = (home) => resolveDecide(home);

/** Last four characters only; never the whole key. */
export function maskKey(key) {
  if (!key) return null;
  return key.length <= 8 ? "****" : `****${key.slice(-4)}`;
}

/**
 * Catalog for install/doctor. needsConsent always true.
 * @param {string} home
 * @param {string | null} uuid
 */
export function listOptionals(home, uuid) {
  const cfg = loadConfig(home);
  const decide = resolveDecide(home);
  const rows = [
    {
      id: "hooks",
      enabled: featureOn(cfg.features.hooks, null),
      scope: "user",
      command: "mental option hooks on",
      summary: "session-start loads mental status --json; while Track is on, activity hooks add prompt/tool/stop events to a running clock; does not clock",
      isNew: !cfg.seenOptionals.includes("hooks"),
      needsConsent: true,
    },
    {
      id: "mcp",
      enabled: featureOn(cfg.features.mcp, null),
      scope: "user",
      command: "mental option mcp on",
      summary: "PATH mental serve for clients that cannot shell the CLI",
      isNew: !cfg.seenOptionals.includes("mcp"),
      needsConsent: true,
    },
    {
      id: "track",
      enabled: featureOn(cfg.features.track, uuid),
      scope: "bundle",
      command: "mental option track on",
      summary: "ledger accepts rows; recording starts with mental track start",
      isNew: !cfg.seenOptionals.includes("track"),
      needsConsent: true,
    },
    {
      id: "trailer",
      enabled: featureOn(cfg.features.trailer, uuid),
      scope: "bundle",
      command: "mental option trailer on",
      summary: "prepare-commit-msg adds a Mental-Decision trailer (id and path only)",
      isNew: !cfg.seenOptionals.includes("trailer"),
      needsConsent: true,
    },
    {
      id: "track-billable",
      enabled: featureOn(cfg.features["track-billable"], uuid),
      value: trackBillableBasis(home, uuid),
      scope: "bundle",
      command: "mental option track-billable active|wall",
      summary: "billable time at stop: wall (default) or your own active time when hooks measured it (never unattended agent runtime)",
      isNew: false,
      needsConsent: true,
    },
    {
      id: "failures",
      enabled: featureOn(cfg.features.failures, null),
      scope: "user",
      command: "mental option failures on",
      summary: "with hooks on, remembers which shell commands fail the same way in several Claude Code sessions, so they can become a note; one redacted error line each, on this computer only",
      isNew: !cfg.seenOptionals.includes("failures"),
      needsConsent: true,
    },
    {
      id: "decide",
      enabled: Boolean(decide.key),
      scope: "user",
      command: "mental option decide key <KEY>",
      summary: "decision model (TypeSafe Jev, OpenAI Decisions, Cloudflare Clef): fuzzy search, similar-to hints, retag, link suggestions, doctor checks",
      isNew: !cfg.seenOptionals.includes("decide") && !cfg.seenOptionals.includes("jev"),
      needsConsent: true,
    },
  ];
  return { optionals: rows, corrupt: cfg.corrupt };
}

/**
 * Billable basis for a project when a Track clock stops.
 * Wall time is the default. A project that turns on `track-billable` bills the person's active
 * time instead, not the agent's unattended runtime.
 * @param {string | null} home
 * @param {string | null} uuid
 * @returns {"wall" | "active"}
 */
export function trackBillableBasis(home, uuid) {
  if (!home) return "wall";
  return isFeatureOn(home, "track-billable", uuid) ? "active" : "wall";
}

export const TRACK_OFF_USAGE = "Time tracking is off for this project.";
