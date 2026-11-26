/**
 * Mental Pro HTTP client. The only module that talks to the Pro server.
 * Every request has a 5 s timeout and never throws anything but `ProError`.
 */
import { VERSION } from "./pkg.mjs";

/** Server used when neither `pro.json` nor `MENTAL_PRO_SERVER` names one. */
export const DEFAULT_PRO_SERVER = "https://app.getmental.dev";
/** Wire protocol version sent in `X-Mental-Protocol`. */
export const PRO_PROTOCOL = "1";
/** Per-request timeout. */
export const PRO_TIMEOUT_MS = 5000;

const HTTP_CODES = {
  426: "upgrade_required",
  401: "unauthorized",
  402: "pro_required",
  403: "forbidden",
  429: "rate_limited",
};

/** Hints shown next to each typed error. */
const HINTS = {
  upgrade_required: "Update the CLI: npm i -g @balacode/mental",
  unauthorized: "Run `mental login` again.",
  pro_required: "Mental Pro is not active for this project's owner.",
  forbidden: "This device has no access to that project.",
  rate_limited: "Too many requests. Try again in a minute.",
  network: "The Mental Pro server is unreachable. Local files are untouched; retry later.",
};

/**
 * Typed failure of a Pro request.
 * `code` is one of: upgrade_required, unauthorized, pro_required, forbidden, rate_limited,
 * network, or the server's own code (bad_request, not_found, conflict, device-flow codes).
 */
export class ProError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ status?: number }} [extra]
   */
  constructor(code, message, { status } = {}) {
    super(message);
    this.name = "ProError";
    this.code = code;
    this.status = status ?? null;
    this.hint = HINTS[code] ?? null;
  }
}

/**
 * Resolves the server base URL: `MENTAL_PRO_SERVER`, then the credentials, then the default.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ server?: string } | null} [creds]
 */
export function resolveProServer(env, creds = null) {
  const raw = (env.MENTAL_PRO_SERVER || creds?.server || DEFAULT_PRO_SERVER).trim();
  return raw.replace(/\/+$/, "");
}

/**
 * Scaled sleep. `MENTAL_PRO_POLL_SCALE` shrinks login waits in tests; it is 1 in production.
 * @param {number} ms
 * @param {NodeJS.ProcessEnv} env
 */
export function scaledSleep(ms, env) {
  const scale = Number.parseFloat(env.MENTAL_PRO_POLL_SCALE ?? "1");
  const wait = Math.max(0, ms * (Number.isFinite(scale) && scale > 0 ? scale : 1));
  return new Promise((resolve) => setTimeout(resolve, wait));
}

/**
 * @param {{ server: string, token?: string | null }} opts
 */
export function createProClient({ server, token = null }) {
  /**
   * @param {string} method
   * @param {string} path
   * @param {{ body?: unknown, auth?: boolean }} [opts]
   * @returns {Promise<any>} The success envelope's fields.
   * @throws {ProError}
   */
  async function request(method, path, { body, auth = true } = {}) {
    /** @type {Record<string, string>} */
    const headers = {
      "X-Mental-Protocol": PRO_PROTOCOL,
      "User-Agent": `mental-cli/${VERSION}`,
      Accept: "application/json",
    };
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    let text;
    try {
      res = await fetch(`${server}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(PRO_TIMEOUT_MS),
        redirect: "error",
      });
      text = await res.text();
    } catch (err) {
      const why = err?.name === "TimeoutError" ? "timed out" : (err?.cause?.code ?? err?.message ?? "failed");
      throw new ProError("network", `Could not reach ${server} (${why}).`);
    }
    /** @type {any} */
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.ok && json && json.ok === true) return json;
    const serverCode = json?.error?.code;
    const serverMessage = json?.error?.message;
    const code = HTTP_CODES[res.status] ?? (typeof serverCode === "string" ? serverCode : res.ok ? "bad_response" : "server_error");
    const message = typeof serverMessage === "string" && serverMessage ? serverMessage : `Mental Pro server answered ${res.status}.`;
    throw new ProError(code, message, { status: res.status });
  }

  return {
    server,
    request,
    /** @param {string} name @param {string} platform */
    deviceCode: (name, platform) => request("POST", "/v1/device/code", { body: { name, platform }, auth: false }),
    /** @param {string} deviceCode */
    deviceToken: (deviceCode) => request("POST", "/v1/device/token", { body: { device_code: deviceCode }, auth: false }),
    /** @param {string} userCode */
    approve: (userCode) => request("POST", "/v1/device/approve", { body: { user_code: userCode } }),
    me: () => request("GET", "/v1/me"),
    revokeSelf: () => request("DELETE", "/v1/device"),
    /** @param {string | null} origin */
    listProjects: (origin) => request("GET", `/v1/projects${origin ? `?origin=${encodeURIComponent(origin)}` : ""}`),
    /** @param {{ name: string, kind: string, origin?: string }} project */
    createProject: (project) => request("POST", "/v1/projects", { body: project }),
    /** @param {string} projectId @param {object[]} changes */
    push: (projectId, changes) => request("POST", `/v1/spaces/${encodeURIComponent(projectId)}/push`, { body: { changes } }),
    /** @param {string} projectId @param {number} since */
    changes: (projectId, since) =>
      request("GET", `/v1/spaces/${encodeURIComponent(projectId)}/changes?since=${since}&limit=500`),
  };
}
