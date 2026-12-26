import { ApiError } from "./http";

/** Days after an entitlement's `ends_at` during which a space can still be read but not written. */
export const GRACE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Days after the grace period during which the team notes of a repository can still be exported. */
export const EXPORT_DAYS = 30;

/** Whose row an active Pro comes from. */
export type ProSource = "account" | "repository";

/**
 * Pro state as the API shows it.
 *
 * - `active`: Pro holds now.
 * - `ends_at`: when the best entitlement ends (null: open-ended, or none at all).
 * - `grace_until`: set only while the best entitlement has ended and the grace
 *   period still runs. Not active, `ends_at` set and `grace_until` null means
 *   the grace period is over.
 */
export interface ProState {
  active: boolean;
  source: ProSource | null;
  ends_at: number | null;
  grace_until: number | null;
}

interface Row {
  owner_type: ProSource;
  ends_at: number | null;
}

const NONE: ProState = { active: false, source: null, ends_at: null, grace_until: null };

/** Picks the state from candidate rows: an active row wins; otherwise the latest-ended row decides grace. */
function resolve(rows: Row[], now: number): ProState {
  const endOf = (r: Row) => r.ends_at ?? Infinity;
  const active = rows.filter((r) => endOf(r) > now);
  if (active.length > 0) {
    const best = active.reduce((a, b) => (endOf(b) > endOf(a) ? b : a));
    return { active: true, source: best.owner_type, ends_at: best.ends_at, grace_until: null };
  }
  if (rows.length === 0) return NONE;
  const best = rows.reduce((a, b) => ((b.ends_at as number) > (a.ends_at as number) ? b : a));
  const graceUntil = (best.ends_at as number) + GRACE_DAYS * DAY_MS;
  return {
    active: false,
    source: best.owner_type,
    ends_at: best.ends_at,
    grace_until: now < graceUntil ? graceUntil : null,
  };
}

/** Pro state of one account: only its own `pro` entitlement rows count. */
export async function accountPro(env: Env, accountId: string, now = Date.now()): Promise<ProState> {
  const { results } = await env.DB.prepare(
    "SELECT owner_type, ends_at FROM entitlements WHERE owner_type = 'account' AND owner_id = ?1 AND feature = 'pro' AND starts_at <= ?2",
  )
    .bind(accountId, now)
    .all<Row>();
  return resolve(results, now);
}

/**
 * Pro state for the owner of a project, by the rules of {@link accountPro}, as a statement that a
 * caller can put in a batch with its own. `CROSS JOIN` keeps SQLite's join order as written; without
 * statistics it would read the entitlements of every account first.
 */
export function projectPro(env: Env, projectId: string, now = Date.now()): { statement: D1PreparedStatement; state: (rows: unknown[]) => ProState } {
  return {
    statement: env.DB.prepare(
      `SELECT e.owner_type, e.ends_at FROM projects p
         CROSS JOIN entitlements e ON e.owner_type = p.owner_type AND e.owner_id = p.owner_id AND e.feature = 'pro' AND e.starts_at <= ?2
       WHERE p.id = ?1`,
    ).bind(projectId, now),
    state: (rows) => resolve(rows as Row[], now),
  };
}

/** Pro state of a repository, by its own rows, as a statement for a batch like {@link projectPro}. */
export function repositoryPro(env: Env, repositoryId: string, now = Date.now()): { statement: D1PreparedStatement; state: (rows: unknown[]) => ProState } {
  return {
    statement: env.DB.prepare(
      "SELECT owner_type, ends_at FROM entitlements WHERE owner_type = 'repository' AND owner_id = ?1 AND feature = 'pro' AND starts_at <= ?2",
    ).bind(repositoryId, now),
    state: (rows) => resolve(rows as Row[], now),
  };
}

/** Whether the team notes of a repository can be exported: from the start of its plan until {@link EXPORT_DAYS} after the grace period. */
export function canExport(state: ProState, now = Date.now()): boolean {
  return state.active || (state.ends_at !== null && now < state.ends_at + (GRACE_DAYS + EXPORT_DAYS) * DAY_MS);
}

/**
 * Applies the space rules to a Pro state.
 *
 * @throws 402 `pro_required` when Pro is not active and grace is over (or never
 * existed); 402 `pro_lapsed` with `error.grace_until` when only a write is
 * attempted during grace.
 */
export function requireSpacePro(state: ProState, write: boolean): void {
  if (state.active) return;
  if (state.grace_until !== null) {
    if (!write) return;
    throw new ApiError(402, "pro_lapsed", "Pro has ended. This space is read-only until the grace period is over.", {
      grace_until: state.grace_until,
    });
  }
  throw new ApiError(402, "pro_required", "Pro is not active for this project");
}
