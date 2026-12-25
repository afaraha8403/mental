/**
 * Account merge on the CLI side (Appendix F9). When two Mental Pro accounts are merged on the
 * server, a device of the merged-away account keeps its token and now acts as the surviving
 * account. `GET /v1/me` then names a different account than the profile remembers. This module
 * turns that into: update the profile, and tell the person in one line.
 *
 * The sync engine notices the change itself, per project: each ledger remembers the account it was
 * written for and starts over when the server names another one. That is safe because a pull is
 * idempotent: every record is read again under the new author, a local file that already matches is
 * left alone, and one that differs is kept (as a conflict copy) instead of being overwritten. The server holds the union of both
 * accounts' records, so nothing is lost and nothing is created twice.
 */
import { loadBindings } from "./bindings.mjs";
import { defaultProfileName, updateProfileAccount } from "./pro.mjs";

/**
 * Compares the account `GET /v1/me` reports with the profile's remembered account.
 * @param {{ home: string, profile: string, creds: { accountId?: string }, me: any }} opts
 * @returns {{ from: string, to: string, projects: number } | null} Set only when the account changed
 * (a profile with no remembered account just learns it, silently).
 */
export function adoptAccountChange({ home, profile, creds, me }) {
  const seen = me?.account?.id;
  if (typeof seen !== "string" || seen.length === 0 || seen === creds.accountId) return null;
  const email = typeof me.account.email === "string" ? me.account.email : null;
  if (!creds.accountId) {
    updateProfileAccount(home, profile, { accountId: seen, email });
    return null;
  }
  const data = loadBindings(home);
  const isDefault = defaultProfileName(home) === profile;
  const mine = (holder) => (holder.proProfile ? holder.proProfile === profile : isDefault);
  const linked = [...data.bindings, ...(data.personal ? [data.personal] : [])].filter((h) => h.serverProjectId && mine(h));
  updateProfileAccount(home, profile, { accountId: seen, email });
  return { from: creds.accountId, to: seen, projects: linked.length };
}

/**
 * The one-line notice for a merged account.
 * @param {{ from: string, to: string, projects: number }} change
 */
export const mergeNotice = (change) =>
  `Your Mental Pro account was merged into ${change.to} (this device now acts as it). Re-reading ${change.projects} linked project(s) from the server once; nothing is lost.`;
