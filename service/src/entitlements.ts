import { ApiError } from "./http";

/** Days after an entitlement's `ends_at` during which a space can still be read but not written. */
export const GRACE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Days after the grace period during which the team notes of a repository can still be exported. */
export const EXPORT_DAYS = 30;

/**
 * Where an active Pro comes from: the account's own row, the team's own row, the
 * row of an active owner of the team (`owner`, inherited), or the row of the repository.
 */
export type ProSource = "account" | "team" | "owner" | "repository";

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
  owner_type: "account" | "team" | "repository";
  ends_at: number | null;
  /** True for an account row that counts only because its account owns the team. */
  inherited?: boolean;
}

const NONE: ProState = { active: false, source: null, ends_at: null, grace_until: null };

/** Picks the state from candidate rows: an active row wins; otherwise the latest-ended row decides grace. */
function resolve(rows: Row[], now: number): ProState {
  const sourceOf = (r: Row, inherited: boolean | undefined): ProSource =>
    r.owner_type !== "account" ? r.owner_type : inherited ? "owner" : "account";
  const active = rows.filter((r) => r.ends_at === null || r.ends_at > now);
  if (active.length > 0) {
    // Prefer the open-ended row, then the one that lasts longest, then the team's own over an inherited one.
    active.sort((a, b) => (b.ends_at ?? Infinity) - (a.ends_at ?? Infinity) || (a.owner_type === b.owner_type ? 0 : a.owner_type === "team" ? -1 : 1));
    const best = active[0];
    return { active: true, source: sourceOf(best, best.inherited), ends_at: best.ends_at, grace_until: null };
  }
  if (rows.length === 0) return NONE;
  const best = rows.reduce((a, b) => ((b.ends_at as number) > (a.ends_at as number) ? b : a));
  const graceUntil = (best.ends_at as number) + GRACE_DAYS * DAY_MS;
  return {
    active: false,
    source: sourceOf(best, best.inherited),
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
 * Pro state of a team: its own `pro` rows, plus the account rows of every
 * active owner of the team (owner Pro is inherited). Admins and members never
 * lend their own Pro.
 */
export async function teamPro(env: Env, teamId: string, now = Date.now()): Promise<ProState> {
  const { results } = await env.DB.prepare(
    `SELECT e.owner_type, e.ends_at, (e.owner_type = 'account') AS inherited FROM entitlements e
     WHERE e.feature = 'pro' AND e.starts_at <= ?2
       AND ((e.owner_type = 'team' AND e.owner_id = ?1)
         OR (e.owner_type = 'account' AND e.owner_id IN
           (SELECT m.account_id FROM team_members m WHERE m.team_id = ?1 AND m.role = 'owner' AND m.status = 'active')))`,
  )
    .bind(teamId, now)
    .all<{ owner_type: "account" | "team"; ends_at: number | null; inherited: number }>();
  return resolve(
    results.map((r) => ({ owner_type: r.owner_type, ends_at: r.ends_at, inherited: r.inherited === 1 })),
    now,
  );
}

/**
 * Pro state for the owner of a project, by the rules of {@link accountPro} and {@link teamPro}, as
 * a statement that a caller can put in a batch with its own. `JOIN` keeps SQLite's join order as
 * written; without statistics it would read the entitlements of every account first.
 */
export function projectPro(env: Env, projectId: string, now = Date.now()): { statement: D1PreparedStatement; state: (rows: unknown[]) => ProState } {
  return {
    statement: env.DB.prepare(
      `SELECT e.owner_type, e.ends_at, 0 AS inherited FROM projects p
         CROSS JOIN entitlements e ON e.owner_type = p.owner_type AND e.owner_id = p.owner_id AND e.feature = 'pro' AND e.starts_at <= ?2
       WHERE p.id = ?1
       UNION ALL
       SELECT e.owner_type, e.ends_at, 1 AS inherited FROM projects p
         CROSS JOIN team_members m ON m.team_id = p.owner_id AND m.role = 'owner' AND m.status = 'active'
         CROSS JOIN entitlements e ON e.owner_type = 'account' AND e.owner_id = m.account_id AND e.feature = 'pro' AND e.starts_at <= ?2
       WHERE p.id = ?1 AND p.owner_type = 'team'`,
    ).bind(projectId, now),
    state: (rows) =>
      resolve(
        (rows as { owner_type: "account" | "team"; ends_at: number | null; inherited: number }[]).map((r) => ({ ...r, inherited: r.inherited === 1 })),
        now,
      ),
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

/** Returns true when the account holds Pro right now. */
export async function hasActivePro(env: Env, accountId: string): Promise<boolean> {
  return (await accountPro(env, accountId)).active;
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

/** Throws 402 `pro_required` unless the state is active. For creating teams and sending invites. */
export function requireActivePro(state: ProState, message = "Pro is required"): void {
  if (!state.active) throw new ApiError(402, "pro_required", message);
}

/**
 * A prepared statement that gives a team its grace period when `accountId` stops
 * being an active owner. Run it in the same batch as the change, before it.
 *
 * The team's Pro would otherwise vanish at once, because it was lent by that
 * owner's account Pro. The statement writes a team `grant` row (note `owner
 * lapse`) that started a millisecond ago and ends now, so the normal 14-day
 * grace applies. It writes nothing unless the account is an active owner whose
 * own Pro is active now, another active owner remains (the guard of every
 * owner change), and the team has no other Pro source: no open team row and no
 * other owner with active account Pro.
 */
export function ownerLapseStatement(env: Env, teamId: string, accountId: string, now = Date.now()): D1PreparedStatement {
  const active = (alias: string) => `(${alias}.ends_at IS NULL OR ${alias}.ends_at > ?3) AND ${alias}.starts_at <= ?3`;
  return env.DB.prepare(
    `INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at, ends_at, note)
     SELECT 'team', ?1, 'pro', 'grant', ?3 - 1, ?3, 'owner lapse'
     WHERE EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = ?1 AND m.account_id = ?2 AND m.role = 'owner' AND m.status = 'active')
       AND EXISTS (SELECT 1 FROM team_members o WHERE o.team_id = ?1 AND o.account_id != ?2 AND o.role = 'owner' AND o.status = 'active')
       AND EXISTS (SELECT 1 FROM entitlements a WHERE a.owner_type = 'account' AND a.owner_id = ?2 AND a.feature = 'pro' AND ${active("a")})
       AND NOT EXISTS (SELECT 1 FROM entitlements t WHERE t.owner_type = 'team' AND t.owner_id = ?1 AND t.feature = 'pro' AND ${active("t")})
       AND NOT EXISTS (
         SELECT 1 FROM team_members o JOIN entitlements e ON e.owner_type = 'account' AND e.owner_id = o.account_id AND e.feature = 'pro' AND ${active("e")}
         WHERE o.team_id = ?1 AND o.account_id != ?2 AND o.role = 'owner' AND o.status = 'active')`,
  ).bind(teamId, accountId, now);
}
