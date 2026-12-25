import { isDevMode } from "./mail";
import { type CodePlatform, PlatformError, type PlatformUser, type Tokens } from "./platform";

const GITHUB_WEB = "https://github.com";
const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 10_000;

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
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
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

async function apiGet(env: Env, op: PlatformError["op"], path: string, token: string): Promise<unknown> {
  const res = await githubFetch(op, new URL(path, githubBases(env).api.replace(/\/?$/, "/")).toString(), {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "mental-pro",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!res.ok) throw new PlatformError(op, res.status);
  return res.json().catch(() => {
    throw new PlatformError(op, 502);
  });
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

/** github.com, through the Mental GitHub App's user-to-server web flow. */
export function github(env: Env): CodePlatform {
  // The redirect URI must be the one registered on the app, never a preview host.
  const redirectUri = `${env.APP_ORIGIN}/auth/github/callback`;
  return {
    provider: "github",
    host: "github.com",
    configured: Boolean(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET && env.GITHUB_TOKEN_KEY),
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
  };
}
