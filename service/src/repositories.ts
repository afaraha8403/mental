import { type Ctx, requireSession, shield } from "./auth";
import { withUserToken } from "./connections";
import { newId } from "./crypto";
import { ApiError, ok } from "./http";
import { type CodePlatform, type Permission, PlatformError, type PlatformList } from "./platform";

/** How long a repository list, and each right in it, may be used. */
const LIST_TTL_MS = 10 * 60 * 1000;
/** The refresh button does not ask the platform again within this time. */
const REFRESH_GAP_MS = 10_000;

/** `current`: read within the last 10 minutes. The other two return what Mental knew before. */
type ListStatus = "current" | "sign_in_again" | "unavailable";

/** An organization whose repositories cannot be read now. */
interface ListProblem {
  owner: string;
  reason: "suspended" | "sign_in";
  /** For `sign_in`: the organization's single sign-on page. */
  url: string | null;
}

/** What a list says besides the repositories. Stored as JSON in `connections.repositories_info`. */
interface ListInfo {
  problems: ListProblem[];
  truncated: boolean;
}

/** One line of the list: a repository with the app, or an own project without it. */
export interface RepositoryRow {
  /** Null for a project whose repository Mental has not seen on the platform. */
  id: string | null;
  name: string;
  /** Null when the project is not a repository on this platform, so the app cannot be installed there. */
  app: "installed" | "suspended" | "not_installed" | null;
  permission: Permission | null;
  archived: boolean;
  /** Set while team sync is stopped for this repository. */
  frozen: string | null;
  /** The person's own synced project for this repository. */
  project: { id: string; name: string } | null;
}

/**
 * Stores what the platform answered at `at`. Older facts never replace newer ones, and what a webhook
 * changed after `at` stays: the person's list is then not stored, and the next request reads it again.
 */
export async function saveList(env: Env, platform: CodePlatform, accountId: string, list: PlatformList, at: number): Promise<void> {
  const { provider, host } = platform;
  const unread = list.installations.filter((i) => i.suspendedAt !== null || i.signInUrl !== null);
  const info: ListInfo & { read: string } = {
    read: crypto.randomUUID(),
    truncated: list.truncated,
    problems: unread.map((i) => ({ owner: i.ownerLogin, reason: i.suspendedAt !== null ? "suspended" : "sign_in", url: i.signInUrl })),
  };
  const repositories = JSON.stringify(list.repositories.map((r) => ({ ...r, archived: Number(r.archived), newId: newId("repo_") })));
  // True for the statements after the first when this list is the one that was stored.
  const stored = "EXISTS (SELECT 1 FROM connections c WHERE c.account_id = ?1 AND c.provider = ?2 AND c.host = ?3 AND c.repositories_info = ?4)";
  const infoText = JSON.stringify(info);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE connections SET repositories_at = ?4, repositories_info = ?5 WHERE account_id = ?1 AND provider = ?2 AND host = ?3
         AND COALESCE(repositories_at, 0) < ?4 AND COALESCE(repositories_void_at, 0) < ?4
         AND NOT EXISTS (SELECT 1 FROM json_each(?6) j CROSS JOIN installations i ON i.provider = ?2 AND i.installation_id = j.value WHERE i.void_at >= ?4)`,
    ).bind(accountId, provider, host, at, infoText, JSON.stringify(list.installations.map((i) => i.id))),
    env.DB.prepare(
      `INSERT INTO installations (provider, installation_id, owner_id, owner_login, suspended_at, updated_at)
       SELECT ?2, value->>'id', value->>'ownerId', value->>'ownerLogin', value->>'suspendedAt', ?5 FROM json_each(?6) WHERE ${stored}
       ON CONFLICT (provider, installation_id) DO UPDATE SET owner_id = excluded.owner_id, owner_login = excluded.owner_login,
         suspended_at = excluded.suspended_at, updated_at = excluded.updated_at
       WHERE updated_at < excluded.updated_at`,
    ).bind(accountId, provider, host, infoText, at, JSON.stringify(list.installations)),
    // Team sync stays stopped after a change of owner until a person confirms it. The other reasons end when the app is back.
    env.DB.prepare(
      `INSERT INTO repositories (id, provider, host, provider_repo_id, full_name, owner_id, installation_id, archived, updated_at)
       SELECT value->>'newId', ?2, ?3, value->>'id', value->>'fullName', value->>'ownerId', value->>'installationId', value->>'archived', ?5 FROM json_each(?6) WHERE ${stored}
       ON CONFLICT (provider, host, provider_repo_id) DO UPDATE SET full_name = excluded.full_name, owner_id = excluded.owner_id,
         installation_id = excluded.installation_id, archived = excluded.archived, updated_at = excluded.updated_at,
         frozen_reason = CASE WHEN (frozen_reason = 'new_owner' OR owner_id != excluded.owner_id)
           AND EXISTS (SELECT 1 FROM team_syncs t WHERE t.repository_id = repositories.id) THEN 'new_owner' END
       WHERE updated_at < excluded.updated_at AND COALESCE(invalidated_at, 0) < excluded.updated_at`,
    ).bind(accountId, provider, host, infoText, at, repositories),
    // CROSS JOIN keeps the order of the tables: SQLite otherwise reads the whole list again for each stored repository.
    env.DB.prepare(
      `INSERT INTO repo_access (repository_id, account_id, permission, checked_at)
       SELECT r.id, ?1, j.value->>'permission', ?5 FROM json_each(?6) j
         CROSS JOIN repositories r ON r.provider = ?2 AND r.host = ?3 AND r.provider_repo_id = j.value->>'id' WHERE ${stored}
       ON CONFLICT (repository_id, account_id) DO UPDATE SET permission = excluded.permission, checked_at = excluded.checked_at
       WHERE checked_at < excluded.checked_at`,
    ).bind(accountId, provider, host, infoText, at, repositories),
    // What the platform no longer lists is out of reach. An installation that could not be read says nothing about its repositories.
    env.DB.prepare(
      `DELETE FROM repo_access WHERE account_id = ?1 AND checked_at < ?5 AND ${stored} AND EXISTS (
         SELECT 1 FROM repositories r WHERE r.id = repo_access.repository_id AND r.provider = ?2 AND r.host = ?3
           AND (r.installation_id IS NULL OR r.installation_id NOT IN (SELECT value FROM json_each(?6))))`,
    ).bind(accountId, provider, host, infoText, at, JSON.stringify(unread.map((i) => i.id))),
  ]);
}

/** Reads the list from the platform and stores it. */
async function reload(env: Env, platform: CodePlatform, accountId: string): Promise<ListStatus> {
  // Taken before the request: the answer can be older than the moment it arrives.
  const at = Date.now();
  try {
    await saveList(env, platform, accountId, await withUserToken(env, platform, accountId, (token) => platform.repositories(token)), at);
    return "current";
  } catch (error) {
    if (error instanceof PlatformError) {
      console.error("repository list failed", platform.provider, error.op, error.status);
      return "unavailable";
    }
    if (error instanceof ApiError && error.status === 403) return "sign_in_again";
    throw error;
  }
}

async function listAnswer(ctx: Ctx, platform: CodePlatform, maxAgeMs: number): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const { env } = ctx;
  const connection = () =>
    env.DB.prepare("SELECT repositories_at, repositories_info FROM connections WHERE account_id = ? AND provider = ? AND host = ?")
      .bind(accountId, platform.provider, platform.host)
      .first<{ repositories_at: number | null; repositories_info: string | null }>();
  let state = await connection();
  let status: ListStatus = "current";
  if ((state?.repositories_at ?? 0) < Date.now() - maxAgeMs) {
    await shield(env, `repos:${accountId}`);
    status = await reload(env, platform, accountId);
    state = await connection();
  }
  const { problems, truncated }: ListInfo = state?.repositories_info ? JSON.parse(state.repositories_info) : { problems: [], truncated: false };
  return ok({ status, checked_at: state?.repositories_at ?? null, problems, truncated, repositories: await rows(env, platform, accountId) });
}

/** The repositories the person can reach, and their own projects, by name. */
async function rows(env: Env, platform: CodePlatform, accountId: string): Promise<RepositoryRow[]> {
  const [, reachable, projects] = await env.DB.batch([
    // A project joins its repository by address once, and then follows the repository through a new name.
    env.DB.prepare(
      `UPDATE projects SET repository_id = found.id, repository_origin = found.origin FROM (
         SELECT p.id AS project_id, MIN(r.id) AS id, MIN(o.origin_norm) AS origin FROM projects p CROSS JOIN project_origins o ON o.project_id = p.id
           CROSS JOIN repositories r ON r.host || '/' || lower(r.full_name) = lower(o.origin_norm) AND r.provider = ?2 AND r.host = ?3
           CROSS JOIN repo_access a ON a.repository_id = r.id AND a.account_id = ?1 AND a.permission != 'none'
         WHERE p.owner_type = 'account' AND p.owner_id = ?1 AND p.repository_id IS NULL AND p.deleted_at IS NULL
         GROUP BY p.id HAVING COUNT(DISTINCT r.id) = 1) AS found
       WHERE projects.id = found.project_id`,
    ).bind(accountId, platform.provider, platform.host),
    env.DB.prepare(
      `SELECT r.id, r.full_name, r.archived, r.frozen_reason, a.permission,
         CASE WHEN i.installation_id IS NULL THEN 'not_installed' WHEN i.suspended_at IS NOT NULL THEN 'suspended' ELSE 'installed' END AS app
       FROM repo_access a CROSS JOIN repositories r ON r.id = a.repository_id
         LEFT JOIN installations i ON i.provider = r.provider AND i.installation_id = r.installation_id
       WHERE a.account_id = ? AND a.permission != 'none' AND a.checked_at > COALESCE(r.invalidated_at, 0) AND r.provider = ? AND r.host = ?`,
    ).bind(accountId, platform.provider, platform.host),
    env.DB.prepare(
      `SELECT p.id, p.name, p.repository_id, r.frozen_reason, (SELECT MIN(origin_norm) FROM project_origins o WHERE o.project_id = p.id) AS origin
       FROM projects p LEFT JOIN repositories r ON r.id = p.repository_id WHERE p.owner_type = 'account' AND p.owner_id = ? AND p.deleted_at IS NULL ORDER BY p.created_at, p.id`,
    ).bind(accountId),
  ]);
  const out = new Map<string, RepositoryRow>();
  for (const r of reachable.results as { id: string; full_name: string; archived: number; frozen_reason: string | null; permission: Permission; app: RepositoryRow["app"] }[]) {
    out.set(r.id, { id: r.id, name: r.full_name, app: r.app, permission: r.permission, archived: r.archived === 1, frozen: r.frozen_reason, project: null });
  }
  for (const p of projects.results as { id: string; name: string; repository_id: string | null; frozen_reason: string | null; origin: string | null }[]) {
    const project = { id: p.id, name: p.name };
    const row = p.repository_id === null ? undefined : out.get(p.repository_id);
    if (row && !row.project) {
      row.project = project;
      continue;
    }
    const here = p.origin?.startsWith(`${platform.host}/`) ? p.origin.slice(platform.host.length + 1) : null;
    out.set(p.id, { id: null, name: here ?? p.name, app: here ? "not_installed" : null, permission: null, archived: false, frozen: p.frozen_reason, project });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** GET /v1/dash/repositories: the signed-in person's repositories. The platform is asked when the list is older than 10 minutes. */
export function dashRepositories(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  return listAnswer(ctx, platform, LIST_TTL_MS);
}

/** POST /v1/dash/repositories/refresh: the same answer, read again from the platform now. */
export function refreshRepositories(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  return listAnswer(ctx, platform, REFRESH_GAP_MS);
}

/**
 * GET /v1/dash/repositories/install?project=: sends the browser to the platform's page that installs the
 * Mental app. With an own project, the page has only the repository of that project selected.
 */
export async function installApp(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shield(ctx.env, `repos:${accountId}`);
  const row = await ctx.env.DB.prepare(
    `SELECT o.origin_norm FROM project_origins o JOIN projects p ON p.id = o.project_id
     WHERE p.id = ? AND p.owner_type = 'account' AND p.owner_id = ? AND p.deleted_at IS NULL AND o.origin_norm LIKE ? ORDER BY o.origin_norm LIMIT 1`,
  )
    .bind(ctx.url.searchParams.get("project") ?? "", accountId, `${platform.host}/%`)
    .first<{ origin_norm: string }>();
  let url: string;
  try {
    const name = row?.origin_norm.slice(platform.host.length + 1) ?? null;
    url = name ? await withUserToken(ctx.env, platform, accountId, (token) => platform.installUrl(token, name)) : await platform.installUrl(null, null);
  } catch (error) {
    // The person can still pick the repository on the page.
    if (!(error instanceof PlatformError) && !(error instanceof ApiError && error.status === 403)) throw error;
    url = await platform.installUrl(null, null);
  }
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
}
