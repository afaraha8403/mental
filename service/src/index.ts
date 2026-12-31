import { requestAccess } from "./access";
import { type Ctx, checkOrigin, logout } from "./auth";
import { runCleanup } from "./cleanup";
import * as dash from "./dash";
import { dashExport } from "./export";
import * as device from "./device";
import { githubWebhook } from "./github-webhook";
import * as teamSync from "./team-sync";
import { ApiError, failure, ok } from "./http";
import { dashRevokeAllDevices, deviceRevokeAll, markNoticeRead } from "./identity";
import { logged, note } from "./log";
import { isDevMode, readOutbox } from "./mail";
import { github } from "./platform-github";
import { dashFeed, dashHome } from "./home";
import { dashIcon, putIcon } from "./icons";
import { dashNote, dashNotes, dashShare, dashSharedNote, teamNote } from "./notes";
import * as projects from "./projects";
import { dashRepositories, dashRepository, installApp, refreshRepositories } from "./repositories";
import { rotate } from "./rotation";
import { finishSignIn, startSignIn } from "./sign-in";
import * as spaces from "./spaces";
import { SyncSpace } from "./sync-space";

export { SyncSpace };

/** Sync protocol versions this deployment accepts. */
const SUPPORTED_PROTOCOLS: readonly number[] = [1];

type Handler = (ctx: Ctx) => Promise<Response>;
interface Route {
  method: string;
  pattern: string;
  handler: Handler;
}

const ROUTES: Route[] = [
  { method: "POST", pattern: "/auth/logout", handler: logout },
  { method: "GET", pattern: "/auth/github/start", handler: (ctx) => startSignIn(ctx, github(ctx.env)) },
  { method: "GET", pattern: "/auth/github/callback", handler: (ctx) => finishSignIn(ctx, github(ctx.env)) },

  { method: "GET", pattern: "/v1/dash/me", handler: (ctx) => dash.dashMe(ctx, github(ctx.env)) },
  { method: "GET", pattern: "/v1/dash/home", handler: (ctx) => dashHome(ctx, github(ctx.env)) },
  { method: "GET", pattern: "/v1/dash/notes", handler: (ctx) => dashFeed(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/pro/access-request", handler: requestAccess },
  { method: "GET", pattern: "/v1/dash/device", handler: device.dashDevice },
  { method: "POST", pattern: "/v1/dash/device/approve", handler: device.dashApprove },
  { method: "POST", pattern: "/v1/dash/device/deny", handler: device.dashDeny },
  { method: "GET", pattern: "/v1/dash/devices", handler: dash.dashDevices },
  { method: "POST", pattern: "/v1/dash/devices/revoke-all", handler: dashRevokeAllDevices },
  { method: "POST", pattern: "/v1/dash/devices/:id/revoke", handler: dash.dashRevoke },
  { method: "POST", pattern: "/v1/dash/devices/:id/rename", handler: dash.dashRename },
  { method: "GET", pattern: "/v1/dash/repositories", handler: (ctx) => dashRepositories(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/refresh", handler: (ctx) => refreshRepositories(ctx, github(ctx.env)) },
  { method: "GET", pattern: "/v1/dash/repositories/install", handler: (ctx) => installApp(ctx, github(ctx.env)) },
  { method: "GET", pattern: "/v1/dash/repositories/:id", handler: dashRepository },
  { method: "GET", pattern: "/v1/dash/repositories/:id/team", handler: (ctx) => teamSync.teamState(ctx, github(ctx.env)) },
  { method: "GET", pattern: "/v1/dash/repositories/:id/team/note", handler: (ctx) => teamNote(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/:id/team/share", handler: (ctx) => dashShare(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/:id/team/on", handler: (ctx) => teamSync.turnOn(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/:id/team/off", handler: (ctx) => teamSync.turnOff(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/:id/team/join", handler: (ctx) => teamSync.join(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/:id/team/leave", handler: (ctx) => teamSync.leave(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/:id/team/confirm", handler: (ctx) => teamSync.confirmOwner(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/:id/team/people/:acc/remove", handler: (ctx) => teamSync.removePerson(ctx, github(ctx.env)) },
  { method: "POST", pattern: "/v1/dash/repositories/:id/team/people/:acc/let-back", handler: (ctx) => teamSync.letBack(ctx, github(ctx.env)) },
  { method: "GET", pattern: "/v1/dash/projects/:id/notes", handler: dashNotes },
  { method: "GET", pattern: "/v1/dash/projects/:id/note", handler: dashNote },
  { method: "GET", pattern: "/v1/dash/projects/:id/note/team", handler: (ctx) => dashSharedNote(ctx, github(ctx.env)) },
  { method: "GET", pattern: "/v1/dash/projects/:id/icon", handler: dashIcon },
  { method: "POST", pattern: "/v1/dash/projects/:id/delete", handler: projects.dashDeleteProject },
  { method: "GET", pattern: "/v1/dash/export", handler: dashExport },
  { method: "POST", pattern: "/v1/dash/account/delete", handler: dash.dashDeleteAccount },
  { method: "POST", pattern: "/v1/dash/sessions/revoke-all", handler: dash.dashRevokeAllSessions },
  { method: "POST", pattern: "/v1/dash/account/name", handler: dash.dashSetName },
  { method: "POST", pattern: "/v1/dash/notices/:id/read", handler: markNoticeRead },

  { method: "POST", pattern: "/v1/device/code", handler: device.issueCode },
  { method: "POST", pattern: "/v1/device/token", handler: device.pollToken },
  { method: "POST", pattern: "/v1/device/approve", handler: device.deviceApprove },
  { method: "POST", pattern: "/v1/device/rotate", handler: rotate },
  { method: "DELETE", pattern: "/v1/device", handler: device.deleteSelf },
  { method: "POST", pattern: "/v1/devices/revoke-all", handler: deviceRevokeAll },
  { method: "GET", pattern: "/v1/me", handler: device.me },
  { method: "GET", pattern: "/v1/projects", handler: projects.listProjects },
  { method: "POST", pattern: "/v1/projects", handler: projects.createProject },
  { method: "GET", pattern: "/v1/projects/:id", handler: projects.getProject },
  { method: "PUT", pattern: "/v1/projects/:id/icon", handler: putIcon },
  { method: "POST", pattern: "/v1/projects/:id/origins", handler: projects.addOrigin },
  { method: "DELETE", pattern: "/v1/projects/:id/origins", handler: projects.removeOrigin },
  { method: "POST", pattern: "/v1/spaces/:projectId/push", handler: spaces.push },
  { method: "GET", pattern: "/v1/spaces/:projectId/changes", handler: spaces.changes },
  { method: "POST", pattern: "/v1/spaces/:projectId/share", handler: spaces.share },
  { method: "POST", pattern: "/v1/spaces/:projectId/presence", handler: spaces.presence },

  { method: "POST", pattern: "/v1/webhooks/github", handler: githubWebhook },

  { method: "GET", pattern: "/v1/health", handler: async () => ok({ service: "mental-pro", protocol: 1 }) },
  { method: "GET", pattern: "/v1/dev/outbox", handler: devOutbox },
];

/** Matches `/a/:name/b` style patterns. Returns the params, or null on no match. */
function match(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split("/");
  const got = path.split("/");
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    if (want[i].startsWith(":")) {
      if (!got[i]) return null;
      try {
        params[want[i].slice(1)] = decodeURIComponent(got[i]);
      } catch {
        return null; // malformed percent escape: no route can match
      }
    } else if (want[i] !== got[i]) return null;
  }
  return params;
}

async function devOutbox(ctx: Ctx): Promise<Response> {
  if (!isDevMode(ctx.env)) throw new ApiError(404, "not_found");
  const to = ctx.url.searchParams.get("to");
  if (!to) throw new ApiError(400, "bad_request", "to is required");
  return ok({ messages: await readOutbox(ctx.env, to.trim().toLowerCase()) });
}

/** True for the routes the CLI calls, which must announce their protocol version. */
function isDeviceApi(path: string): boolean {
  return (
    path === "/v1/device" ||
    path.startsWith("/v1/device/") ||
    path.startsWith("/v1/devices/") ||
    path === "/v1/me" ||
    path === "/v1/projects" ||
    path.startsWith("/v1/projects/") ||
    path.startsWith("/v1/spaces/")
  );
}

/**
 * Returns true when the header names an unsupported version, or is missing on
 * a device API route (an old client that predates the header).
 */
function isUnsupportedProtocol(header: string | null, required: boolean): boolean {
  if (header === null) return required;
  const version = Number(header);
  return !Number.isInteger(version) || !SUPPORTED_PROTOCOLS.includes(version);
}

/** Serves the dashboard SPA entry for browser pages. The token in the URL must not leak via Referer. */
async function spa(request: Request, env: Env): Promise<Response> {
  const res = await env.ASSETS.fetch(new Request(new URL("/", request.url), request));
  const headers = new Headers(res.headers);
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cache-Control", "no-store");
  return new Response(res.body, { status: res.status, headers });
}

function isBrowserPage(path: string): boolean {
  return path === "/device" || path.startsWith("/auth/");
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const safe = request.method === "GET" || request.method === "HEAD";
  const isApi = path === "/v1" || path.startsWith("/v1/");
  if (isApi) note({ route: "unknown", path: path.slice(0, 100) });

  if (!isApi) {
    const matched = ROUTES.find((r) => r.method === request.method && match(r.pattern, path));
    if (!matched) {
      if (safe && isBrowserPage(path)) return spa(request, env);
      if (safe) return env.ASSETS.fetch(request);
      throw new ApiError(404, "not_found");
    }
  }
  if (isApi && isUnsupportedProtocol(request.headers.get("X-Mental-Protocol"), isDeviceApi(path))) {
    throw new ApiError(
      426,
      "upgrade_required",
      `Supported protocol versions: ${SUPPORTED_PROTOCOLS.join(", ")}. Update Mental.`,
    );
  }
  if (path.startsWith("/auth/") || path.startsWith("/v1/dash/") || path.startsWith("/v1/pro/")) checkOrigin(request, url);

  const method = request.method === "HEAD" ? "GET" : request.method;
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    const params = match(route.pattern, path);
    if (!params) continue;
    note({ route: route.pattern, path: undefined, ...Object.fromEntries(Object.entries(params).map(([name, value]) => [name, value.slice(0, 40)])) });
    return route.handler({ request, env, url, params });
  }
  throw new ApiError(404, "not_found");
}

// Keep in sync with dashboard/public/_headers, which applies the same headers to
// static assets that never reach this Worker (a test compares the two).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://avatars.githubusercontent.com",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Adds the security headers every response carries, whatever produced it. */
function withSecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  if (!out.headers.has("Content-Security-Policy")) out.headers.set("Content-Security-Policy", CSP);
  out.headers.set("X-Content-Type-Options", "nosniff");
  out.headers.set("X-Frame-Options", "DENY");
  out.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  out.headers.set("Referrer-Policy", "no-referrer");
  return out;
}

export default {
  /** Routes `/auth/*` and `/v1/*` API calls; everything else is static assets or the SPA. */
  async fetch(request: Request, env: Env): Promise<Response> {
    return logged(request, async () => {
      try {
        return withSecurityHeaders(await handle(request, env));
      } catch (error) {
        const known = error instanceof ApiError ? error : new ApiError(500, "internal_error", "Internal error");
        note({ code: known.code, ...(known.message === known.code ? {} : { message: known.message }) });
        if (known !== error) note({ error: String(error instanceof Error ? error.stack : error).slice(0, 4000) });
        return withSecurityHeaders(failure(known));
      }
    });
  },

  /** Hourly cron: purges expired rows and finishes stuck deletions, each step isolated. */
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await runCleanup(env);
  },
} satisfies ExportedHandler<Env>;
