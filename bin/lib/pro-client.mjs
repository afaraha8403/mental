/**
 * Mental Pro HTTP client. The only module that talks to the Pro server.
 * Every request ends in bounded time and never throws anything but `ProError`.
 */
import { PREVIEW, VERSION } from "./pkg.mjs";

/** Server used when neither `pro.json` nor `MENTAL_PRO_SERVER` names one. */
export const DEFAULT_PRO_SERVER = "https://app.getmental.dev";
/** Wire protocol version sent in `X-Mental-Protocol`. */
export const PRO_PROTOCOL = "1";
/** How long the server may take to start an answer, on top of the time the request takes to send. */
const ANSWER_MS = 10_000;
/** Longest silence in the middle of an answer. A slow line that keeps moving is not a failure. */
const STALL_MS = 10_000;
/** Slowest line that a request is still sized for, in bytes per second. */
const SLOW_UPLOAD_BPS = 24 * 1024;
/** No request runs longer than this, however slowly it moves. */
const REQUEST_MAX_MS = 5 * 60_000;
/** A response body larger than this is cut off. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

const REQUEST_ID = /^req_[a-z0-9]{1,40}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
// C0, DEL and C1: nothing a server says may reach the terminal as an escape sequence.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}\u{E0000}-\u{E007F}]/gu;

const HTTP_CODES = {
  426: "upgrade_required",
  401: "unauthorized",
  402: "pro_required",
  403: "forbidden",
  429: "rate_limited",
};

/** Hints shown next to each typed error. */
const HINTS = {
  upgrade_required: `Update the CLI: npm i -g ${PREVIEW}`,
  unauthorized: "Run `mental login` again.",
  device_cloned: "Run `mental login`.",
  token_rotated: "Run the command again.",
  pro_required: "Pro is not active for this project. Ask for it at https://app.getmental.dev. Local files are untouched.",
  pro_lapsed: "Pulls still work. Pushes resume when Pro is active again.",
  profile_missing: "Run `mental profile list`, then `mental login --profile <name>` or `mental project link --profile <name>`.",
  forbidden: "This device has no access to that project.",
  rate_limited: "Too many requests. Try again in a minute.",
  project_unknown: "Check the link with `mental project link --project <id>`, or update the CLI. It will not sync until the server knows the project.",
  network: "The Mental Pro server is unreachable. Local files are untouched; retry later.",
  sync_busy: "Run the command again in a moment.",
  cache_error: "Check free disk space and that no other program holds the files in the Mental cache folder.",
};

/** Formats a grace deadline (epoch ms) as `YYYY-MM-DD UTC`. @param {number} ms */
export function formatGraceDate(ms) {
  return `${new Date(ms).toISOString().slice(0, 10)} UTC`;
}

/**
 * Typed failure of a Pro request.
 * `code` is one of: upgrade_required, unauthorized, pro_required, forbidden, rate_limited,
 * network, or the server's own code (bad_request, not_found, conflict, device-flow codes).
 */
export class ProError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ status?: number, graceUntil?: number, timedOut?: boolean, requestId?: string | null }} [extra]
   * `requestId`: the id of the request in the server's log. The message names it when only that log can explain the failure.
   */
  constructor(code, message, { status, graceUntil, timedOut, requestId } = {}) {
    super(requestId && ((status ?? 0) >= 500 || code === "bad_response") ? `${message} Reference: ${requestId}` : message);
    this.name = "ProError";
    this.code = code;
    this.status = status ?? null;
    this.hint = HINTS[code] ?? null;
    /** True for a `network` error that was a timeout: the same request in smaller parts may work. */
    this.timedOut = timedOut === true;
    /** Epoch ms when the grace period ends (`pro_lapsed` only), else null. */
    this.graceUntil = Number.isFinite(graceUntil) ? graceUntil : null;
  }
}

/**
 * Removes control characters from text that came from the server.
 * @param {unknown} text
 * @param {number} [max]
 */
export function cleanServerText(text, max = 300) {
  return String(text ?? "").replace(CONTROL_CHARS, "").slice(0, max);
}

/**
 * The one check for any server URL: `https`, or `http` only for 127.0.0.1, localhost and [::1].
 * @param {unknown} raw
 * @returns {string} The URL without trailing slashes.
 * @throws {ProError} `usage` when the URL is not allowed.
 */
export function validateServerUrl(raw) {
  const text = String(raw ?? "").trim();
  let url = null;
  try {
    url = new URL(text);
  } catch {
    // reported below
  }
  const allowed = url && (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)));
  if (!allowed || url.username || url.password) {
    throw new ProError("usage", `Mental Pro server must be an https URL (http is allowed only for localhost): ${cleanServerText(text, 100)}`);
  }
  return text.replace(/\/+$/, "");
}

/**
 * Server for a fresh login, which sends no stored token: `MENTAL_PRO_SERVER`, then the
 * credentials, then the default. Always validated.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ server?: string } | null} [creds]
 * @throws {ProError} `usage` for a server URL that is not allowed.
 */
export function resolveProServer(env, creds = null) {
  return validateServerUrl(env.MENTAL_PRO_SERVER?.trim() || creds?.server || DEFAULT_PRO_SERVER);
}

/**
 * Server for any command that sends the stored token. The token only ever goes to the server
 * saved in `pro.json`; a different `MENTAL_PRO_SERVER` is ignored and reported as a warning.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ server: string }} creds
 * @returns {{ server: string, warning: string | null }}
 * @throws {ProError} `usage` when the override or the saved server is not allowed.
 */
export function resolveStoredServer(env, creds) {
  const server = validateServerUrl(creds.server);
  const override = env.MENTAL_PRO_SERVER?.trim();
  if (!override) return { server, warning: null };
  const wanted = validateServerUrl(override);
  if (wanted === server) return { server, warning: null };
  return {
    server,
    warning: `Ignoring MENTAL_PRO_SERVER (${wanted}): the stored login only works with ${server}. Run \`mental login\` with MENTAL_PRO_SERVER set to sign in to ${wanted}.`,
  };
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
 * Reads a response body, stopping as soon as it passes `MAX_RESPONSE_BYTES`.
 * @param {Response} res
 * @param {() => void} [moved] Called for every part that arrives.
 * @returns {Promise<string>}
 * @throws {ProError} `response_too_large`.
 */
async function readCapped(res, moved = () => {}) {
  const tooLarge = () => new ProError("response_too_large", "The Mental Pro server sent more data than the CLI accepts.", { status: res.status });
  if (Number(res.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!res.body) return "";
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    moved();
    total += chunk.length;
    if (total > MAX_RESPONSE_BYTES) {
      await res.body.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** After a pause this long between two requests, the stored token is read again. */
const TOKEN_RECHECK_MS = 5 * 60_000;

/** Socket errors that mean a reused connection was closed before the request was handled. */
const RESET_CODES = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "ECONNABORTED"]);

/**
 * @param {{ server: string, token?: string | null, reloadToken?: () => string | null, log?: (entry: Record<string, unknown>) => void }} opts
 * `reloadToken` re-reads the stored token. A 401 `token_rotated` means another process renewed it
 * while this one held the old one, so the request runs once more with the stored token when it differs.
 * `log` gets one entry for each request (see `pro-log.mjs`).
 */
export function createProClient({ server, token = null, reloadToken = undefined, log = () => {} }) {
  let usedAt = Date.now();
  const stored = () => {
    try {
      const fresh = reloadToken?.();
      return typeof fresh === "string" && fresh !== "" ? fresh : null;
    } catch {
      return null;
    }
  };

  /**
   * @param {string} method
   * @param {string} path
   * @param {{ body?: unknown, auth?: boolean }} [opts]
   * @returns {Promise<any>} The success envelope's fields.
   * @throws {ProError}
   */
  async function request(method, path, opts = {}) {
    // A laptop can sleep in the middle of a sync. By now another process may have renewed the token,
    // and a server that sees the retired one again much later takes the device for a clone.
    if (opts.auth !== false && Math.abs(Date.now() - usedAt) > TOKEN_RECHECK_MS) token = stored() ?? token;
    usedAt = Date.now();
    try {
      return await requestOnce(method, path, opts);
    } catch (err) {
      if (!(err instanceof ProError) || err.code !== "token_rotated" || opts.auth === false) throw err;
      const fresh = stored();
      if (fresh === null || fresh === token) throw err;
      token = fresh;
      return requestOnce(method, path, opts);
    }
  }

  /** One attempt, without the token_rotated retry. It leaves one log entry. */
  async function requestOnce(method, path, opts) {
    const started = Date.now();
    /** @type {Record<string, unknown>} */
    const entry = { event: "request", method, path: path.split("?")[0] };
    try {
      return await send(method, path, opts, entry);
    } catch (err) {
      entry.code = err?.code ?? "local_error";
      entry.message = String(err?.message ?? err);
      throw err;
    } finally {
      log({ ...entry, ms: Date.now() - started });
    }
  }

  /** `entry` collects what the log says about the request. */
  async function send(method, path, { body, auth = true } = {}, entry = {}) {
    /** @type {Record<string, string>} */
    const headers = {
      "X-Mental-Protocol": PRO_PROTOCOL,
      "User-Agent": `mental-cli/${VERSION}`,
      Accept: "application/json",
    };
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload) entry.sent_bytes = Buffer.byteLength(payload);
    let res;
    let text;
    for (let attempt = 1; ; attempt += 1) {
      const abort = new AbortController();
      const stop = () => abort.abort(new DOMException("timed out", "TimeoutError"));
      const total = setTimeout(stop, REQUEST_MAX_MS);
      let timer = setTimeout(stop, ANSWER_MS + (payload ? (Buffer.byteLength(payload) / SLOW_UPLOAD_BPS) * 1000 : 0));
      const moved = () => {
        clearTimeout(timer);
        timer = setTimeout(stop, STALL_MS);
      };
      try {
        res = await fetch(`${server}${path}`, {
          method,
          headers,
          body: payload,
          signal: abort.signal,
          redirect: "error",
        });
        moved();
        entry.status = res.status;
        entry.request_id = REQUEST_ID.exec(res.headers.get("x-request-id") ?? "")?.[0];
        text = await readCapped(res, moved);
        entry.received_chars = text.length;
        break;
      } catch (err) {
        if (err instanceof ProError) throw err;
        const timedOut = err?.name === "TimeoutError";
        const why = timedOut ? "timed out" : (err?.cause?.code ?? err?.message ?? "failed");
        // A server or proxy may close an idle keep-alive socket just as fetch reuses it. The
        // request then never reached a handler, so one retry on a fresh socket is safe. Every
        // write endpoint is idempotent or guarded by a base hash, so a rare double send is harmless.
        if (attempt === 1 && RESET_CODES.has(err?.cause?.code)) {
          entry.retried = err.cause.code;
          continue;
        }
        throw new ProError("network", `Could not reach ${server} (${why}).`, { timedOut });
      } finally {
        clearTimeout(timer);
        clearTimeout(total);
      }
    }
    /** @type {any} */
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.ok && json && json.ok === true) return json;
    const serverCode = typeof json?.error?.code === "string" ? cleanServerText(json.error.code, 64) : "";
    const serverMessage = typeof json?.error?.message === "string" ? cleanServerText(json.error.message) : "";
    if (res.status === 402) {
      // Both 402 variants get a CLI-owned message: the server's wording is for the dashboard.
      const graceUntil = serverCode === "pro_lapsed" ? Number(json?.error?.grace_until) : NaN;
      if (serverCode === "pro_lapsed" && Number.isFinite(graceUntil)) {
        throw new ProError("pro_lapsed", `Pro ended; syncing is read-only until ${formatGraceDate(graceUntil)}; pulls still work.`, { status: 402, graceUntil });
      }
      throw new ProError("pro_required", "Pro is not active for this project. Nothing was synced.", { status: 402 });
    }
    if (res.status === 401 && serverCode === "device_cloned") {
      throw new ProError("device_cloned", "This device's credentials were copied to another machine, so both were signed out. Run `mental login` to sign in again.", { status: 401 });
    }
    if (res.status === 401 && serverCode === "token_rotated") {
      throw new ProError("token_rotated", "Another Mental run just renewed this device's sign-in while this one was working. Nothing was lost; run the command again.", { status: 401 });
    }
    const code = HTTP_CODES[res.status] ?? (serverCode || (res.ok ? "bad_response" : "server_error"));
    const message = serverMessage || `Mental Pro server answered ${res.status}.`;
    throw new ProError(code, message, { status: res.status, requestId: entry.request_id });
  }

  return {
    server,
    request,
    log,
    /** @param {string} name @param {string} platform */
    deviceCode: (name, platform) => request("POST", "/v1/device/code", { body: { name, platform }, auth: false }),
    /** @param {string} deviceCode */
    deviceToken: (deviceCode) => request("POST", "/v1/device/token", { body: { device_code: deviceCode }, auth: false }),
    /** @param {string} userCode */
    approve: (userCode) => request("POST", "/v1/device/approve", { body: { user_code: userCode } }),
    me: () => request("GET", "/v1/me"),
    /** Issues a new device token (shown once). The old one stays valid until the new one is first used. */
    rotate: () => request("POST", "/v1/device/rotate", { body: {} }),
    revokeSelf: () => request("DELETE", "/v1/device"),
    /** Revokes every device of the account, including this one (`mental logout --all`). */
    revokeAll: () => request("POST", "/v1/devices/revoke-all", { body: {} }),
    /** @param {string | null} origin */
    listProjects: (origin) => request("GET", `/v1/projects${origin ? `?origin=${encodeURIComponent(origin)}` : ""}`),
    /** @param {{ name: string, kind: string, origin?: string, reuse?: boolean }} project `reuse`: answer the project that has the origin, when there is one. */
    createProject: (project) => request("POST", "/v1/projects", { body: project }),
    /** Stores the picture of a repository, in base64. Null removes it. @param {string} projectId @param {string | null} data */
    putIcon: (projectId, data) => request("PUT", `/v1/projects/${encodeURIComponent(projectId)}/icon`, { body: { data } }),
    /** @param {string} projectId @param {object[]} changes */
    push: (projectId, changes) => request("POST", `/v1/spaces/${encodeURIComponent(projectId)}/push`, { body: { changes } }),
    /**
     * @param {string} projectId @param {number} since
     * @param {{ limit?: number, teamSince?: string | null }} [opts] `teamSince`: the cursor of the teammates' notes,
     * empty for a first read. Without one the answer has no team part.
     */
    changes: (projectId, since, { limit = 500, teamSince = null } = {}) =>
      request("GET", `/v1/spaces/${encodeURIComponent(projectId)}/changes?since=${since}&limit=${limit}${teamSince === null ? "" : `&team_since=${encodeURIComponent(teamSince)}`}`),
    /** Shares notes with the team that were there before the person joined. @param {string} projectId @param {string[]} keys */
    share: (projectId, keys) => request("POST", `/v1/spaces/${encodeURIComponent(projectId)}/share`, { body: { keys } }),
    /** Says to the team what this person works on now. @param {string} projectId @param {{ hash: string, body: string }} now */
    presence: (projectId, now) => request("POST", `/v1/spaces/${encodeURIComponent(projectId)}/presence`, { body: now }),
  };
}
