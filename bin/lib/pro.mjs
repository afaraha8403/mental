/**
 * Mental Pro device credentials (`~/.mental/pro.json`). Local only: no network
 * code lives here, and the file is never packed by backup or share.
 *
 * The file holds one or more identity profiles (Appendix F5):
 * `{ version: 2, default, profiles: { <name>: { server, accountId?, email?, deviceId, token, rotatedAt?, pro? } } }`.
 * `rotatedAt` (epoch ms) is when the profile's token was issued; the CLI renews a token after 7 days (Appendix F7).
 * A version 1 file (one bare credential set) is migrated to the profile `default` on first read.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { withFileLock, writeAtomic } from "./atomic.mjs";
import { userMentalDir } from "./bindings.mjs";

const TOKEN_RE = /^mtl_dev_[A-Za-z0-9]{32}$/;
const PROFILE_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Name of the profile a version 1 file migrates to, and of the first login. */
export const DEFAULT_PROFILE = "default";

/**
 * @typedef {{ server: string, deviceId: string, token: string, accountId?: string, email?: string, rotatedAt?: number }} ProCredentials
 * @typedef {{ active: boolean, source: string | null, endsAt: number | null, graceUntil: number | null, at: string }} ProSnapshot
 */

/**
 * Path of the Pro credentials file inside the Mental home.
 * @param {string} home
 */
export function proCredentialsPath(home) {
  return join(userMentalDir(home), "pro.json");
}

const lockPath = (home) => join(userMentalDir(home), "pro.lock");

/**
 * Path of `pro.lock`, which serializes every `pro.json` change and the whole token rotation.
 * @param {string} home
 */
export const proLockPath = lockPath;

/**
 * Whether `name` is a legal profile name: `[a-z0-9][a-z0-9-]{0,31}`.
 * @param {unknown} name
 * @returns {name is string}
 */
export function validProfileName(name) {
  return typeof name === "string" && PROFILE_RE.test(name);
}

/** Returns a reason the credentials are invalid, or null when they are valid. */
function invalidReason(creds) {
  if (!creds || typeof creds !== "object") return "credentials must be an object";
  const { server, deviceId, token } = creds;
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return "token must look like mtl_dev_ plus 32 letters or digits";
  if (typeof deviceId !== "string" || deviceId.length === 0 || deviceId.length > 64) {
    return "deviceId must be a non-empty string of at most 64 characters";
  }
  let url;
  try {
    url = new URL(String(server));
  } catch {
    return "server must be a URL";
  }
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) return null;
  return "server must use https (http is allowed only for localhost)";
}

/** Keeps only the stored fields of one profile. */
function cleanProfile(raw) {
  const out = { server: raw.server, deviceId: raw.deviceId, token: raw.token };
  if (typeof raw.accountId === "string" && raw.accountId) out.accountId = raw.accountId.slice(0, 64);
  if (typeof raw.email === "string" && raw.email) out.email = raw.email.slice(0, 254);
  if (Number.isSafeInteger(raw.rotatedAt) && raw.rotatedAt > 0) out.rotatedAt = raw.rotatedAt;
  if (raw.pro && typeof raw.pro === "object" && typeof raw.pro.active === "boolean") out.pro = raw.pro;
  return out;
}

/**
 * Reads `pro.json` as `{ default, profiles }`, dropping invalid profiles. A version 1 file becomes
 * the profile `default`; the migrated file is written back atomically (owner-only) when possible.
 * @param {string} home
 * @returns {{ default: string | null, profiles: Record<string, any> }}
 */
function readStore(home) {
  const path = proCredentialsPath(home);
  /** @type {any} */
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { default: null, profiles: {} };
  }
  if (!parsed || typeof parsed !== "object") return { default: null, profiles: {} };
  if (parsed.profiles === undefined && parsed.version !== 2) {
    if (invalidReason(parsed)) return { default: null, profiles: {} };
    const store = { default: DEFAULT_PROFILE, profiles: { [DEFAULT_PROFILE]: cleanProfile(parsed) } };
    try {
      writeStore(home, store);
    } catch {
      // read-only home: the in-memory migration still works
    }
    return store;
  }
  /** @type {Record<string, any>} */
  const profiles = {};
  for (const [name, raw] of Object.entries(parsed.profiles && typeof parsed.profiles === "object" ? parsed.profiles : {})) {
    if (validProfileName(name) && !invalidReason(raw)) profiles[name] = cleanProfile(raw);
  }
  const names = Object.keys(profiles).sort();
  const def = typeof parsed.default === "string" && profiles[parsed.default] ? parsed.default : (names[0] ?? null);
  return { default: def, profiles };
}

/** Writes the store atomically, owner-only. Removes the file when no profile is left. */
function writeStore(home, store) {
  const path = proCredentialsPath(home);
  if (Object.keys(store.profiles).length === 0) {
    if (existsSync(path)) unlinkSync(path);
    return { path, aclApplied: null };
  }
  const text = `${JSON.stringify({ version: 2, default: store.default, profiles: store.profiles }, null, 2)}\n`;
  writeAtomic(path, text, { mode: 0o600 });
  return { path, aclApplied: process.platform === "win32" ? restrictToOwner(path) : null };
}

/** Read-modify-write under the pro.json lock. */
function mutate(home, fn) {
  return withFileLock(lockPath(home), () => {
    const store = readStore(home);
    const result = fn(store);
    return { result, ...writeStore(home, store) };
  });
}

/**
 * Name of the default profile, or null when there is none.
 * @param {string} home
 */
export function defaultProfileName(home) {
  return readStore(home).default;
}

/**
 * Reads one profile's credentials. A missing, unreadable, or invalid profile gives null.
 * @param {string} home
 * @param {string | null} [profile] Defaults to the default profile.
 * @returns {ProCredentials | null}
 */
export function loadProCredentials(home, profile = null) {
  const store = readStore(home);
  const name = profile ?? store.default;
  const p = name ? store.profiles[name] : null;
  if (!p) return null;
  const { pro: _pro, ...creds } = p;
  return creds;
}

/**
 * Lists every profile, default first. Never includes tokens.
 * @param {string} home
 * @returns {Array<{ name: string, default: boolean, server: string, deviceId: string, accountId: string | null, email: string | null }>}
 */
export function listProProfiles(home) {
  const store = readStore(home);
  return Object.keys(store.profiles)
    .sort((a, b) => (a === store.default ? -1 : b === store.default ? 1 : a.localeCompare(b)))
    .map((name) => {
      const p = store.profiles[name];
      return { name, default: name === store.default, server: p.server, deviceId: p.deviceId, accountId: p.accountId ?? null, email: p.email ?? null };
    });
}

/**
 * Writes one profile atomically with owner-only access. The first profile becomes the default.
 * @param {string} home
 * @param {ProCredentials} creds
 * @param {{ profile?: string | null }} [opts] Defaults to the default profile, or `default` when none exists.
 * @returns {{ path: string, aclApplied: boolean | null, profile: string }} `aclApplied` is null off Windows.
 * @throws {Error} When the credentials or the profile name are invalid.
 */
export function saveProCredentials(home, creds, { profile = null } = {}) {
  const reason = invalidReason(creds);
  if (reason) throw new Error(`Invalid Mental Pro credentials: ${reason}`);
  if (profile !== null && !validProfileName(profile)) throw new Error(`Invalid profile name: use 1 to 32 characters of a-z, 0-9 and -, starting with a letter or digit.`);
  const written = mutate(home, (store) => {
    const name = profile ?? store.default ?? DEFAULT_PROFILE;
    const prior = store.profiles[name];
    const same = prior && prior.token === creds.token;
    // A new token starts its 7-day rotation clock now; re-saving the same token keeps the old clock.
    store.profiles[name] = cleanProfile({ ...creds, rotatedAt: creds.rotatedAt ?? (same ? prior.rotatedAt : Date.now()), pro: same ? prior.pro : undefined });
    if (!store.default) store.default = name;
    return name;
  });
  return { path: written.path, aclApplied: written.aclApplied, profile: written.result };
}

/**
 * Stores the account's last-known Pro state (from `GET /v1/me`) next to the profile, for `mental pro status`.
 * @param {string} home @param {string} profile
 * @param {{ active?: boolean, source?: string | null, ends_at?: number | null, grace_until?: number | null } | boolean | null | undefined} pro
 * @returns {boolean} Whether a snapshot was stored.
 */
export function saveProSnapshot(home, profile, pro) {
  if (pro === null || pro === undefined) return false;
  const snap = typeof pro === "boolean"
    ? { active: pro, source: null, endsAt: null, graceUntil: null }
    : { active: pro.active === true, source: typeof pro.source === "string" ? pro.source.slice(0, 32) : null, endsAt: Number.isFinite(pro.ends_at) ? pro.ends_at : null, graceUntil: Number.isFinite(pro.grace_until) ? pro.grace_until : null };
  return mutate(home, (store) => {
    if (!store.profiles[profile]) return false;
    store.profiles[profile].pro = { ...snap, at: new Date().toISOString() };
    return true;
  }).result;
}

/**
 * The last stored Pro state of a profile, or null when none is known.
 * @param {string} home @param {string | null} [profile]
 * @returns {ProSnapshot | null}
 */
export function loadProSnapshot(home, profile = null) {
  const store = readStore(home);
  return store.profiles[profile ?? store.default ?? ""]?.pro ?? null;
}

/**
 * Points a profile at another account after the server reported that the account was merged
 * (Appendix F9). The token, device and rotation clock stay as they are: the device is the same, it
 * now belongs to the surviving account.
 * @param {string} home @param {string} profile
 * @param {{ accountId: string, email?: string | null }} account
 * @returns {boolean} False when the profile does not exist.
 */
export function updateProfileAccount(home, profile, { accountId, email = null }) {
  return mutate(home, (store) => {
    const p = store.profiles[profile];
    if (!p) return false;
    p.accountId = String(accountId).slice(0, 64);
    if (email) p.email = String(email).slice(0, 254);
    return true;
  }).result;
}

/**
 * Makes `name` the default profile.
 * @param {string} home @param {string} name
 * @returns {boolean} False when the profile does not exist.
 */
export function setDefaultProProfile(home, name) {
  return mutate(home, (store) => {
    if (!store.profiles[name]) return false;
    store.default = name;
    return true;
  }).result;
}

/**
 * Renames a profile (and the default pointer when it names it).
 * @param {string} home @param {string} from @param {string} to
 * @throws {Error} When `from` is missing, `to` exists, or `to` is not a legal name.
 */
export function renameProProfile(home, from, to) {
  if (!validProfileName(to)) throw new Error("Invalid profile name: use 1 to 32 characters of a-z, 0-9 and -, starting with a letter or digit.");
  mutate(home, (store) => {
    if (!store.profiles[from]) throw new Error(`No profile named ${from}.`);
    if (store.profiles[to]) throw new Error(`A profile named ${to} already exists.`);
    store.profiles[to] = store.profiles[from];
    delete store.profiles[from];
    if (store.default === from) store.default = to;
  });
}

/** Applies an owner-only ACL on Windows and reports whether icacls succeeded. */
function restrictToOwner(file) {
  const user = process.env.USERNAME || process.env.USER;
  if (!user) return false;
  try {
    const r = spawnSync("icacls", [file, "/inheritance:r", "/grant:r", `${user}:(R,W)`], { windowsHide: true });
    return r.status === 0;
  } catch {
    return false;
  }
}

/**
 * Removes one profile; the file goes when it was the last. The default moves to the first
 * remaining profile by name.
 * @param {string} home
 * @param {string | null} [profile] Defaults to the default profile.
 * @returns {boolean} Whether a profile existed.
 */
export function clearProCredentials(home, profile = null) {
  if (!existsSync(proCredentialsPath(home))) return false;
  return mutate(home, (store) => {
    const name = profile ?? store.default;
    if (!name || !store.profiles[name]) return false;
    delete store.profiles[name];
    if (store.default === name) store.default = Object.keys(store.profiles).sort()[0] ?? null;
    return true;
  }).result;
}

/**
 * Reports whether this machine holds any valid Pro profile.
 * @param {string} home
 */
export function proEnabled(home) {
  return Object.keys(readStore(home).profiles).length > 0;
}
