import { env, exports } from "cloudflare:workers";
import worker from "../src/index";
import { fakeGitHub } from "./github-fake";

export const ORIGIN = "https://app.getmental.dev";

let counter = 0;
/** Returns a value unique within the test run, for emails and IPs. */
export const unique = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

/** A distinct documentation-range IPv4 per call, so the per-IP shield never trips between tests. */
export function freshIp(): string {
  counter++;
  return `10.${(counter >> 16) & 255}.${(counter >> 8) & 255}.${counter & 255}`;
}

export interface Opts {
  method?: string;
  json?: unknown;
  rawBody?: string;
  cookie?: string;
  bearer?: string;
  /** `false` omits Origin; a string overrides it. Defaults to the service origin for non-GET. */
  origin?: string | false;
  ip?: string;
  headers?: Record<string, string>;
  /** Defaults to "1", as the CLI always sends it; `null` omits the header. */
  protocol?: string | null;
  /** Run the Worker with this env instead of the test env. */
  env?: Env;
}

export interface Res<T = Record<string, any>> {
  status: number;
  headers: Headers;
  body: T;
}

/** Sends one request through the Worker, with browser-like defaults. */
export async function call<T = Record<string, any>>(path: string, o: Opts = {}): Promise<Res<T>> {
  const method = o.method ?? (o.json !== undefined || o.rawBody !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = { "CF-Connecting-IP": o.ip ?? freshIp(), ...o.headers };
  if (o.cookie) headers.Cookie = o.cookie;
  if (o.bearer) headers.Authorization = `Bearer ${o.bearer}`;
  if (o.protocol !== null) headers["X-Mental-Protocol"] = o.protocol ?? "1";
  if (method !== "GET" && o.origin !== false) headers.Origin = o.origin ?? ORIGIN;
  const body = o.rawBody ?? (o.json !== undefined ? JSON.stringify(o.json) : undefined);
  const request = new Request(`${ORIGIN}${path}`, { method, headers, body, redirect: "manual" });
  const res = o.env ? await worker.fetch(request, o.env) : await exports.default.fetch(request);
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* HTML or empty body */
  }
  return { status: res.status, headers: res.headers, body: parsed as T };
}

/** Returns the env with some bindings overridden, for the cases a binding must be absent. */
export function envWith(overrides: Partial<Record<keyof Env | "DEV_MODE", unknown>>): Env {
  return new Proxy(env as Env, {
    get(target, prop, receiver) {
      return prop in overrides
        ? overrides[prop as keyof typeof overrides]
        : Reflect.get(target, prop, receiver);
    },
  });
}

export async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Reads the newest dev-outbox message for an address. */
export async function lastMail(to: string) {
  const res = await call<{ messages: { subject: string; text: string; html: string }[] }>(
    `/v1/dev/outbox?to=${encodeURIComponent(to)}`,
  );
  return res.body.messages[0];
}

export interface Session {
  email: string;
  accountId: string;
  /** Value for the Cookie header. */
  cookie: string;
  created: boolean;
}

/** Reads one cookie's `name=value` pair from a response's Set-Cookie headers. */
export function setCookie(headers: Headers, name: string): string | undefined {
  return headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith(`${name}=`));
}

/** The GitHub login the fake GitHub gives the holder of an address. */
const loginOf = (email: string) => email.replace(/[^a-z0-9]+/gi, "-");

/** Signs in through the real GitHub flow, as the GitHub user whose primary address is `email`. */
export async function signIn(email = `user-${unique()}@example.com`, cookie?: string): Promise<Session> {
  const login = loginOf(email);
  const gh = fakeGitHub();
  const user = gh.user(login) ?? gh.addUser({ login, emails: [{ email, primary: true, verified: true }] });
  const start = await call("/auth/github/start");
  if (start.status !== 302) throw new Error(`start failed: ${start.status}`);
  const back = new URL(gh.approve(start.headers.get("Location")!, login));
  const known = await env.DB.prepare("SELECT 1 AS yes FROM connections WHERE provider = 'github' AND provider_user_id = ?").bind(String(user.id)).first();
  const done = await call(back.pathname + back.search, { cookie: [setCookie(start.headers, "__Host-mtl_ghs"), cookie].filter(Boolean).join("; ") });
  const session = setCookie(done.headers, "__Host-mtl_ses");
  if (!session) throw new Error(`sign-in failed: ${done.status} ${done.headers.get("Location")}`);
  const me = await call("/v1/dash/me", { cookie: session });
  return { email, accountId: me.body.account.id, cookie: session, created: !known };
}

export interface Paired {
  token: string;
  deviceId: string;
}

/** Pairs a device through the real grant, approved from the dashboard session. */
export async function pairDevice(session: Session, name = "laptop"): Promise<Paired> {
  const code = await call("/v1/device/code", { json: { name, platform: "linux" } });
  const approve = await call("/v1/dash/device/approve", {
    json: { user_code: code.body.user_code },
    cookie: session.cookie,
  });
  if (approve.status !== 200) throw new Error(`approve failed: ${approve.status}`);
  const token = await call("/v1/device/token", { json: { device_code: code.body.device_code } });
  if (token.status !== 200) throw new Error(`token failed: ${token.status}`);
  return { token: token.body.token, deviceId: token.body.device_id };
}

/** Grants a `pro` entitlement directly in D1, as the operator script does. `endsAt` null is open-ended. */
export async function grantPro(
  ownerType: "account" | "team" | "repository",
  ownerId: string,
  o: { startsAt?: number; endsAt?: number | null } = {},
) {
  await env.DB.prepare(
    "INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at, ends_at) VALUES (?, ?, 'pro', 'grant', ?, ?)",
  )
    .bind(ownerType, ownerId, o.startsAt ?? 1, o.endsAt ?? null)
    .run();
}

/** A signed-in account with one paired device. It holds Pro (granted explicitly) unless `pro: false`. */
export async function account(name = "laptop", o: { pro?: boolean } = {}) {
  const session = await signIn();
  if (o.pro !== false) await grantPro("account", session.accountId);
  const device = await pairDevice(session, name);
  return { session, device };
}

/** Creates a project through the API and returns its id. */
export async function newProject(token: string, kind: "repo" | "personal" = "repo", origin?: string) {
  const res = await call("/v1/projects", {
    json: { name: `p-${unique()}`, kind, origin },
    bearer: token,
  });
  if (res.status !== 200) throw new Error(`project failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.project.id as string;
}

export interface ChangeInput {
  key: string;
  kind?: string;
  visibility?: string;
  base?: string | null;
  body?: string;
  deleted?: boolean;
  [extra: string]: unknown;
}

/** Builds a valid wire change: hashes the body unless the change is a delete. */
export async function change(c: ChangeInput) {
  const { body, deleted, base = null, ...rest } = c;
  if (deleted) {
    return { kind: "hop", visibility: "team", ...rest, base, hash: "-", deleted: true };
  }
  return { kind: "hop", visibility: "team", ...rest, base, hash: await sha256(body ?? ""), body: body ?? "" };
}

/** Pushes changes to a space as a device. */
export async function push(token: string, projectId: string, changes: unknown[]) {
  return call(`/v1/spaces/${projectId}/push`, { json: { changes }, bearer: token });
}

/** Pulls changes from a space as a device. */
export async function pull(token: string, projectId: string, query = "") {
  return call(`/v1/spaces/${projectId}/changes${query}`, { bearer: token });
}

export const db = () => env.DB;

/**
 * Creates a team through the API; the session's account becomes owner. Creating
 * a team needs Pro, so the account is granted account Pro first (explicitly)
 * unless it already has a row or `pro` is false (then the call fails with 402).
 */
export async function createTeam(session: Session, name = `team-${unique()}`, o: { pro?: boolean } = {}): Promise<string> {
  if (o.pro !== false) {
    const has = await env.DB.prepare("SELECT 1 AS y FROM entitlements WHERE owner_type = 'account' AND owner_id = ?")
      .bind(session.accountId)
      .first();
    if (!has) await grantPro("account", session.accountId);
  }
  const res = await call("/v1/dash/teams", { json: { name }, cookie: session.cookie });
  if (res.status !== 200) throw new Error(`team failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.team.id as string;
}

/** Puts an account in a team without an invite (direct row), as an active member. */
export async function addToTeam(teamId: string, accountId: string, role: "owner" | "admin" | "member" = "member") {
  await env.DB.prepare(
    "INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES (?, ?, ?, 'active', ?) ON CONFLICT (team_id, account_id) DO UPDATE SET role = excluded.role, status = 'active'",
  )
    .bind(teamId, accountId, role, Date.now())
    .run();
}

/** Creates a team project through the API; the session's account becomes its maintainer. */
export async function createTeamProject(session: Session, teamId: string, name = `proj-${unique()}`, origin?: string): Promise<string> {
  const res = await call(`/v1/dash/teams/${teamId}/projects`, { json: { name, origin }, cookie: session.cookie });
  if (res.status !== 200) throw new Error(`team project failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.project.id as string;
}

/** Admits an account to a team project (and to its team first when needed) with direct rows. */
export async function admit(teamId: string, projectId: string, accountId: string, role: "maintainer" | "member" = "member") {
  await env.DB.prepare("INSERT OR IGNORE INTO team_members (team_id, account_id, role, status, joined_at) VALUES (?, ?, 'member', 'active', ?)")
    .bind(teamId, accountId, Date.now())
    .run();
  await env.DB.prepare(
    "INSERT INTO project_members (project_id, account_id, role, status) VALUES (?, ?, ?, 'active') ON CONFLICT (project_id, account_id) DO UPDATE SET role = excluded.role, status = 'active'",
  )
    .bind(projectId, accountId, role)
    .run();
}
