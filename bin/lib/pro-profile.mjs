/**
 * Picks the Pro identity profile a command acts as (Appendix F5). A binding is pinned to one
 * profile; a command never falls back to another profile, and a profile's token is only ever
 * built into a client for that profile's own server by the caller.
 */
import { getBindingProProfile, setBindingProProfile } from "./bindings.mjs";
import { defaultProfileName, listProProfiles, loadProCredentials, validProfileName } from "./pro.mjs";

/**
 * @typedef {{ ok: true, name: string, creds: import("./pro.mjs").ProCredentials, pinned: string | null }
 *   | { ok: false, error: { code: string, message: string, hint?: string } }} ProfileChoice
 */

/**
 * Chooses the profile: `flag`, else the profile the target is pinned to, else the default.
 * @param {string} home
 * @param {{ pinned?: string | null, flag?: string | null }} [want]
 * @returns {ProfileChoice} `profile_missing` when a named or pinned profile is not on this machine,
 * `not-logged-in` when no profile exists at all.
 */
export function chooseProfile(home, { pinned = null, flag = null } = {}) {
  if (flag !== null && !validProfileName(flag)) {
    return { ok: false, error: { code: "usage", message: `--profile must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter or digit: ${String(flag).slice(0, 40)}` } };
  }
  const known = listProProfiles(home).map((p) => p.name);
  if (known.length === 0) return { ok: false, error: { code: "not-logged-in", message: "Not logged in to Mental Pro.", hint: "Run `mental login`." } };
  const name = flag ?? pinned ?? defaultProfileName(home);
  const creds = name ? loadProCredentials(home, name) : null;
  if (!name || !creds) {
    return {
      ok: false,
      error: {
        code: "profile_missing",
        message: `The Mental Pro profile "${name}" is not on this machine${pinned && !flag ? " (this project is pinned to it)" : ""}.`,
        hint: `Profiles here: ${known.join(", ")}. Run \`mental login --profile ${name}\` to sign in again, or \`mental project link --profile <name>\` to pin this project to another profile.`,
      },
    };
  }
  return { ok: true, name, creds, pinned };
}

/**
 * Pins a sync target (a binding or the personal bundle) to a profile.
 * @param {string} home
 * @param {{ localId: string, personal: boolean }} target
 * @param {string} profile
 * @returns {boolean} Whether the pin changed.
 */
export function pinTarget(home, target, profile) {
  return setBindingProProfile(home, target.personal ? null : target.localId, profile);
}

/**
 * The profile a binding is pinned to, or null.
 * @param {string} home @param {{ localId: string, personal: boolean }} target
 */
export const pinnedProfile = (home, target) => getBindingProProfile(home, target.personal ? null : target.localId);
