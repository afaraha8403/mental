import { ApiError } from "./http";
import { isDevMode } from "./mail";
import {
  type CodePlatform,
  type Permission,
  type PlatformInstallation,
  type PlatformList,
  PlatformError,
  type PlatformRepo,
  type PlatformUser,
  type RepositoryAnswer,
  type Tokens,
} from "./platform";

const GITHUB_WEB = "https://github.com";
const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 10_000;
const PAGE = 100;
/** Repositories kept in one list. With the 100 installations read at most, a list takes at most 131 requests. */
const MAX_REPOSITORIES = 3000;
/** Pages of installations read to find the one of a repository. */
const MAX_INSTALLATION_PAGES = 10;
/** Requests on their way at one time. A Worker holds back more than 6, and their timeout would already run. */
const PARALLEL = 5;

/**
 * The GitHub web and API base URLs. `GITHUB_WEB_BASE` and `GITHUB_API_BASE` apply only in DEV_MODE,
 * so a wrong production variable can never send codes, secrets or tokens to another host.
 */
export function githubBases(env: Env): { web: string; api: string } {
  if (isDevMode(env)) return { web: env.GITHUB_WEB_BASE ?? GITHUB_WEB, api: env.GITHUB_API_BASE ?? GITHUB_API };
  return { web: GITHUB_WEB, api: GITHUB_API };
}

async function githubFetch(op: PlatformError["op"], url: string, init: RequestInit): Promise<Response> {
  try {
    // The global fetch is read at call time so tests can intercept it.
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new PlatformError(op, 0);
  }
}

async function tokenRequest(env: Env, op: "exchange" | "refresh", fields: Record<string, string>): Promise<Tokens> {
  const res = await githubFetch(op, new URL("/login/oauth/access_token", githubBases(env).web).toString(), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "mental-pro" },
    body: new URLSearchParams({
      client_id: env.GITHUB_APP_CLIENT_ID ?? "",
      client_secret: env.GITHUB_APP_CLIENT_SECRET ?? "",
      ...fields,
    }).toString(),
  });
  if (!res.ok) throw new PlatformError(op, res.status);
  // GitHub answers a bad code, verifier or refresh token with HTTP 200 and an `error` field.
  // Anything that is not its JSON says nothing about the token: a cut-off answer or an outage page.
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (body === null) throw new PlatformError(op, 502);
  if (typeof body.access_token !== "string" || !body.access_token) throw new PlatformError(op, 400, body.error === "bad_refresh_token");
  const now = Date.now();
  const seconds = (v: unknown) => (typeof v === "number" && v > 0 ? now + v * 1000 : null);
  return {
    access: body.access_token,
    accessExpiresAt: seconds(body.expires_in),
    refresh: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : null,
    refreshExpiresAt: seconds(body.refresh_token_expires_in),
  };
}

function apiFetch(env: Env, op: PlatformError["op"], path: string, token: string): Promise<Response> {
  return githubFetch(op, new URL(path, githubBases(env).api.replace(/\/?$/, "/")).toString(), {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "mental-pro",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
}

/** GitHub answers 403 both for "no" and for "too many requests". */
const requestsUsedUp = (res: Response) => res.status === 429 || (res.status === 403 && (res.headers.has("Retry-After") || res.headers.get("X-RateLimit-Remaining") === "0"));

async function readBody(op: PlatformError["op"], res: Response): Promise<unknown> {
  if (requestsUsedUp(res)) throw new PlatformError(op, 429);
  if (!res.ok) throw new PlatformError(op, res.status);
  return res.json().catch(() => {
    throw new PlatformError(op, 502);
  });
}

async function apiGet(env: Env, op: PlatformError["op"], path: string, token: string): Promise<unknown> {
  return readBody(op, await apiFetch(env, op, path, token));
}

/** The person's primary address when GitHub marks it verified and it can receive mail, else null. */
async function primaryEmail(env: Env, token: string): Promise<string | null | undefined> {
  try {
    const body = await apiGet(env, "emails", "user/emails", token);
    if (!Array.isArray(body)) return undefined;
    const primary = body.find((e) => e && e.primary === true && e.verified === true && typeof e.email === "string");
    // A noreply address cannot receive notices.
    return !primary || /@users\.noreply\.github\.com$/i.test(primary.email) ? null : (primary.email as string);
  } catch (error) {
    // The address is for notices only, so a sign-in does not fail because of it.
    if (error instanceof PlatformError) return undefined;
    throw error;
  }
}

async function readUser(env: Env, token: string): Promise<PlatformUser> {
  const body = (await apiGet(env, "user", "user", token)) as { id?: unknown; login?: unknown } | null;
  if (!Number.isSafeInteger(body?.id) || typeof body?.login !== "string") throw new PlatformError("user", 502);
  return { id: String(body.id), login: body.login, email: await primaryEmail(env, token) };
}

/** One page of a GitHub list that comes as `{ total_count, <key>: [...] }`. */
function listPage(op: PlatformError["op"], key: string, body: unknown): { total: number; items: any[] } {
  const { total_count: total, [key]: items } = (body ?? {}) as Record<string, unknown>;
  if (typeof total !== "number" || !Array.isArray(items)) throw new PlatformError(op, 502);
  return { total, items };
}

function permissionOf(p: Record<string, unknown> | undefined): Permission {
  if (p?.admin === true) return "admin";
  if (p?.maintain === true || p?.push === true) return "push";
  return p?.triage === true || p?.pull === true ? "read" : "none";
}

/** The single sign-on page of an organization from a refused answer, when GitHub names one on its own site. */
function signInUrl(env: Env, res: Response): string | null {
  const url = /^required; url=(\S+)$/.exec(res.headers.get("X-GitHub-SSO") ?? "")?.[1];
  return url?.startsWith(`${githubBases(env).web}/orgs/`) ? url : null;
}

/** Runs `work` on every item, a few at a time, and returns the results in the order of the items. */
async function pooled<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out;
}

/** One page of an installation's repositories. `signInUrl` is set when the organization wants a new single sign-on first. */
type RepoPage = { total: number; items: any[]; gone: boolean; signInUrl: string | null };

async function repoPage(env: Env, token: string, installationId: string, page: number): Promise<RepoPage> {
  const res = await apiFetch(env, "repositories", `user/installations/${installationId}/repositories?per_page=${PAGE}&page=${page}`, token);
  const sso = res.status === 403 ? signInUrl(env, res) : null;
  // 404: the app was removed after GitHub listed the installation.
  if (sso || res.status === 404) return { total: 0, items: [], gone: !sso, signInUrl: sso };
  return { ...listPage("repositories", "repositories", await readBody("repositories", res)), gone: false, signInUrl: null };
}

function repoOf(installationId: string, r: any): PlatformRepo {
  if (!Number.isSafeInteger(r?.id) || typeof r.full_name !== "string" || !Number.isSafeInteger(r.owner?.id)) throw new PlatformError("repositories", 502);
  return {
    id: String(r.id),
    fullName: r.full_name,
    ownerId: String(r.owner.id),
    installationId,
    archived: r.archived === true,
    permission: permissionOf(r.permissions),
  };
}

/** `everyRepository` is false when the owner picked single repositories. */
type Installation = PlatformInstallation & { everyRepository: boolean };
type InstallationPage = { total: number; installations: Installation[] };

/** One page of the installations a person can see. */
async function readInstallations(env: Env, token: string, page = 1): Promise<InstallationPage> {
  const { total, items } = listPage("installations", "installations", await apiGet(env, "installations", `user/installations?per_page=${PAGE}&page=${page}`, token));
  const installations = items.map((i) => {
    if (!Number.isSafeInteger(i?.id) || !Number.isSafeInteger(i.account?.id)) throw new PlatformError("installations", 502);
    const suspendedAt = i.suspended_at ? Date.parse(i.suspended_at) || Date.now() : null;
    return { id: String(i.id), ownerId: String(i.account.id), ownerLogin: String(i.account.login ?? ""), suspendedAt, signInUrl: null, everyRepository: i.repository_selection === "all" };
  });
  return { total, installations };
}

async function readRepository(env: Env, token: string, id: string, installationId: string | null): Promise<RepositoryAnswer> {
  const [res, first] = await Promise.all([apiFetch(env, "repository", `repositories/${encodeURIComponent(id)}`, token), readInstallations(env, token)]);
  if (requestsUsedUp(res)) throw new PlatformError("repository", 429);
  const url = res.status === 403 ? signInUrl(env, res) : null;
  if (url) return { state: "sign_in", url };
  if (res.status === 403 || res.status === 404) {
    // A private repository of a suspended installation answers 404.
    const known = installationId === null ? null : await findInstallation(env, token, first, (i) => i.id === installationId);
    return known && known.suspendedAt !== null ? { state: "suspended", installation: known } : { state: "none" };
  }
  const body = (await readBody("repository", res)) as any;
  const repository = repoOf("", body);
  if (repository.id !== id) throw new PlatformError("repository", 502);
  const installation = await findInstallation(env, token, first, (i) => i.ownerId === repository.ownerId);
  if (!installation) return { state: "none" };
  if (installation.suspendedAt !== null) {
    // Without the push right there is nothing that the end of the pause could bring back.
    const pushes = repository.permission === "push" || repository.permission === "admin";
    return pushes ? { state: "suspended", installation } : { state: "none" };
  }
  // Everyone can open a public repository, so the answer above does not show that the app is on it.
  if (body.private !== true && !installation.everyRepository) {
    const selected = await findSelected(env, token, installation.id, id);
    if (selected !== "yes") return selected === "no" ? { state: "none" } : { state: "sign_in", url: selected.signInUrl };
  }
  return { state: "seen", repository: { ...repository, installationId: installation.id }, installation };
}

/**
 * More pages than Mental reads: nobody can say yes or no. It pauses at once like used-up requests, because
 * a person can bring it about.
 */
const tooManyPages = (op: PlatformError["op"]) => new PlatformError(op, 429);

/** Looks through the pages of installations, from `first`. Null when none fits. */
async function findInstallation(env: Env, token: string, first: InstallationPage, wanted: (i: Installation) => boolean): Promise<Installation | null> {
  for (let page = 1, now = first; ; now = await readInstallations(env, token, ++page)) {
    const found = now.installations.find(wanted);
    if (found) return found;
    if (page * PAGE >= now.total) return null;
    if (page === MAX_INSTALLATION_PAGES) throw tooManyPages("installations");
  }
}

/** Whether the owner picked the repository for this installation. */
async function findSelected(env: Env, token: string, installationId: string, id: string): Promise<"yes" | "no" | { signInUrl: string }> {
  for (let page = 1; page <= MAX_REPOSITORIES / PAGE; page++) {
    const { total, items, signInUrl } = await repoPage(env, token, installationId, page);
    if (signInUrl) return { signInUrl };
    if (items.some((r) => String(r?.id) === id)) return "yes";
    if (page * PAGE >= total) return "no";
  }
  throw tooManyPages("repositories");
}

async function readList(env: Env, token: string): Promise<PlatformList> {
  const { total, installations } = await readInstallations(env, token);
  // GitHub still lists the repositories of a suspended installation with the person's rights.
  const readable = installations.filter((i) => i.suspendedAt === null);
  const firsts = await pooled(readable, (i) => repoPage(env, token, i.id, 1));

  // The room is shared out before the other pages are read, so the same person always gets the same list.
  let room = MAX_REPOSITORIES;
  let truncated = total > PAGE;
  const taken = firsts.map(({ total: all }) => {
    const take = Math.min(all, room);
    room -= take;
    truncated ||= take < all;
    return take;
  });
  const wanted = readable.flatMap((i, at) => Array.from({ length: Math.max(Math.ceil(taken[at] / PAGE) - 1, 0) }, (_, n) => ({ at, id: i.id, page: n + 2 })));
  const others = await pooled(wanted, (w) => repoPage(env, token, w.id, w.page));

  // By id: a repository can show up on two pages when the list changes between the requests.
  const repositories = new Map<string, PlatformRepo>();
  readable.forEach((installation, at) => {
    const left = MAX_REPOSITORIES - repositories.size;
    const pages = [firsts[at], ...others.filter((_, n) => wanted[n].at === at)];
    installation.signInUrl = pages.find((p) => p.signInUrl)?.signInUrl ?? null;
    if (installation.signInUrl || pages.some((p) => p.gone)) return;
    for (const r of pages.flatMap((p) => p.items).slice(0, left)) repositories.set(String(r?.id), repoOf(installation.id, r));
  });
  return { installations, repositories: [...repositories.values()], truncated };
}

/** The install page of the app, with one repository selected when the token can see it. */
async function installPage(env: Env, token: string | null, fullName: string | null): Promise<string> {
  if (!env.GITHUB_APP_SLUG) throw new ApiError(503, "platform_not_configured", "The install link is not configured");
  const page = `${githubBases(env).web}/apps/${encodeURIComponent(env.GITHUB_APP_SLUG)}/installations/new`;
  const [owner, name, more] = (fullName ?? "").split("/");
  const dots = [owner, name].some((part) => part === "." || part === "..");
  if (!token || !owner || !name || more !== undefined || dots) return page;
  try {
    const repo = (await apiGet(env, "repository", `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, token)) as any;
    if (!Number.isSafeInteger(repo?.id) || !Number.isSafeInteger(repo.owner?.id)) return page;
    // Without this, GitHub selects "All repositories".
    const url = new URL(`${page}/permissions`);
    url.searchParams.set("suggested_target_id", String(repo.owner.id));
    url.searchParams.set("target_id", String(repo.owner.id));
    url.searchParams.set("target_type", repo.owner.type === "Organization" ? "Organization" : "User");
    url.searchParams.append("repository_ids[]", String(repo.id));
    return url.toString();
  } catch (error) {
    // A private repository without the app answers 404, also to its owner. A refused token is the caller's to renew.
    if (error instanceof PlatformError && error.status !== 401) return page;
    throw error;
  }
}

/** github.com, through the Mental GitHub App's user-to-server web flow. */
export function github(env: Env): CodePlatform {
  // The redirect URI must be the one registered on the app, never a preview host.
  const redirectUri = `${env.APP_ORIGIN}/auth/github/callback`;
  return {
    provider: "github",
    host: "github.com",
    configured: Boolean(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET && env.GITHUB_TOKEN_KEY),
    avatarUrl: (id) => `https://avatars.githubusercontent.com/u/${encodeURIComponent(id)}?s=96&v=4`,
    startSignIn(state, challenge) {
      const url = new URL("/login/oauth/authorize", githubBases(env).web);
      url.searchParams.set("client_id", env.GITHUB_APP_CLIENT_ID ?? "");
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", challenge);
      url.searchParams.set("code_challenge_method", "S256");
      return url;
    },
    async finishSignIn(code, verifier) {
      const tokens = await tokenRequest(env, "exchange", { code, code_verifier: verifier, redirect_uri: redirectUri });
      return { user: await readUser(env, tokens.access), tokens };
    },
    refresh: (refreshToken) => tokenRequest(env, "refresh", { grant_type: "refresh_token", refresh_token: refreshToken }),
    repositories: (token) => readList(env, token),
    repository: (token, id, installationId) => readRepository(env, token, id, installationId),
    installUrl: (token, fullName) => installPage(env, token, fullName),
  };
}
