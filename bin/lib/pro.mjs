/**
 * Mental Pro device credentials (`~/.mental/pro.json`). Local only: no network
 * code lives here, and the file is never packed by backup or share.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./atomic.mjs";
import { userMentalDir } from "./bindings.mjs";

const TOKEN_RE = /^mtl_dev_[A-Za-z0-9]{32}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * @typedef {{ server: string, deviceId: string, token: string }} ProCredentials
 */

/**
 * Path of the Pro credentials file inside the Mental home.
 * @param {string} home
 */
export function proCredentialsPath(home) {
  return join(userMentalDir(home), "pro.json");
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

/**
 * Reads the Pro credentials. A missing, unreadable, or invalid file gives null.
 * @param {string} home
 * @returns {ProCredentials | null}
 */
export function loadProCredentials(home) {
  try {
    const parsed = JSON.parse(readFileSync(proCredentialsPath(home), "utf8"));
    if (invalidReason(parsed)) return null;
    return { server: parsed.server, deviceId: parsed.deviceId, token: parsed.token };
  } catch {
    return null;
  }
}

/**
 * Writes the credentials atomically with owner-only access.
 * @param {string} home
 * @param {ProCredentials} creds
 * @returns {{ path: string, aclApplied: boolean | null }} `aclApplied` is null off Windows.
 * @throws {Error} When the credentials are invalid.
 */
export function saveProCredentials(home, creds) {
  const reason = invalidReason(creds);
  if (reason) throw new Error(`Invalid Mental Pro credentials: ${reason}`);
  const path = proCredentialsPath(home);
  const { server, deviceId, token } = creds;
  writeAtomic(path, `${JSON.stringify({ server, deviceId, token }, null, 2)}\n`, { mode: 0o600 });
  return { path, aclApplied: process.platform === "win32" ? restrictToOwner(path) : null };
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
 * Deletes the credentials file.
 * @param {string} home
 * @returns {boolean} Whether a file existed.
 */
export function clearProCredentials(home) {
  const path = proCredentialsPath(home);
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}

/**
 * Reports whether this machine holds valid Pro credentials.
 * @param {string} home
 */
export function proEnabled(home) {
  return loadProCredentials(home) !== null;
}
