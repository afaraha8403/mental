import { env, exports } from "cloudflare:workers";
import worker from "../src/index";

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
  const request = new Request(`${ORIGIN}${path}`, { method, headers, body });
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

/** Pulls the sign-in token out of a mail body. */
export function tokenFromMail(text: string): string {
  const m = /token=(mtl_lnk_[A-Za-z0-9]{32})/.exec(text);
  if (!m) throw new Error(`no token in mail: ${text}`);
  return m[1];
}

export interface Session {
  email: string;
  accountId: string;
  /** Value for the Cookie header. */
  cookie: string;
  created: boolean;
}

/** Signs in through the real flow: login, read the mail, POST verify. */
export async function signIn(email = `user-${unique()}@example.com`, cookie?: string): Promise<Session> {
  const login = await call("/auth/login", { json: { email } });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  const token = tokenFromMail((await lastMail(email)).text);
  const verify = await call("/auth/verify", { json: { token }, cookie });
  if (verify.status !== 200) throw new Error(`verify failed: ${verify.status}`);
  const setCookie = verify.headers.get("Set-Cookie") ?? "";
  const value = /^(__Host-mtl_ses=[^;]+)/.exec(setCookie)?.[1];
  if (!value) throw new Error("no session cookie");
  return { email, accountId: verify.body.account.id, cookie: value, created: verify.body.account.created };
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

/** A signed-in account with one paired device. */
export async function account(name = "laptop") {
  const session = await signIn();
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
