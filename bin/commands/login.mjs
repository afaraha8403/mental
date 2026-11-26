/**
 * `mental login`, `mental logout` — pair this machine with Mental Pro.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { createProClient, ProError, resolveProServer, resolveStoredServer, scaledSleep } from "../lib/pro-client.mjs";
import { clearProCredentials, loadProCredentials, saveProCredentials } from "../lib/pro.mjs";

const TOKEN_RE = /^mtl_dev_[A-Za-z0-9]{32}$/;
const SLOW_DOWN_STEP_MS = 5000;
const TOKEN_ARGV_WARNING = "A token passed as an argument is visible in the process list and shell history. Prefer `mental login --token -` and pipe the token in.";
const TOKEN_HINT = "Pipe the token instead of passing it as an argument: `printf %s \"$TOKEN\" | mental login --token -`. Or use `mental login` without --token to pair in the browser.";

/** Reads all of stdin, or "" when there is none. */
function readStdinToken() {
  try {
    return readFileSync(0, "utf8").trim();
  } catch {
    return "";
  }
}

/** Opens the verification page. Only `https` (or loopback `http`) URLs with plain path characters. */
export function openVerification(url) {
  if (!/^(https:\/\/[\w.-]+|http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5})(\/[\w\-./]*)?$/.test(url)) return;
  try {
    const [cmd, argv] =
      process.platform === "darwin" ? ["open", [url]]
      : process.platform === "win32" ? ["cmd.exe", ["/d", "/s", "/c", "start", "", url]]
      : ["xdg-open", [url]];
    const child = spawn(cmd, argv, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // the code is printed too; opening the browser is a convenience
  }
}

/**
 * Runs the RFC 8628 device grant.
 * @param {ReturnType<typeof createProClient>} client
 * @param {{ name: string, env: NodeJS.ProcessEnv, stderr: NodeJS.WritableStream, open: boolean, start?: () => Promise<any> }} opts
 * `start` replaces the request that asks for a code (`mental join` sends its ticket there).
 * @returns {Promise<{ token: string, device_id: string, userCode: string, verificationUri: string }>}
 * @throws {ProError} `access_denied`, `expired_token`, `network`, or a server code.
 */
export async function deviceGrant(client, { name, env, stderr, open, start }) {
  const code = await (start ? start() : client.deviceCode(name, process.platform));
  const userCode = String(code.user_code);
  const verificationUri = String(code.verification_uri);
  stderr.write(`Open ${verificationUri} and enter the code ${userCode}\n`);
  if (open) openVerification(verificationUri);
  let intervalMs = Math.max(1, Number(code.interval) || 5) * 1000;
  const scale = Number.parseFloat(env.MENTAL_PRO_POLL_SCALE ?? "1") || 1;
  const deadline = Date.now() + (Number(code.expires_in) || 600) * 1000 * scale;
  let netFails = 0;
  while (Date.now() < deadline) {
    await scaledSleep(intervalMs, env);
    try {
      const t = await client.deviceToken(String(code.device_code));
      return { token: t.token, device_id: t.device_id, userCode, verificationUri };
    } catch (err) {
      if (!(err instanceof ProError)) throw err;
      if (err.code === "authorization_pending") netFails = 0;
      else if (err.code === "slow_down") intervalMs += SLOW_DOWN_STEP_MS;
      else if (err.code === "network" && (netFails += 1) < 3) continue;
      else if (err.code === "access_denied") throw new ProError("access_denied", "Login was denied in the browser.");
      else if (err.code === "expired_token") break;
      else throw err;
    }
  }
  throw new ProError("expired_token", "The login code expired before it was approved.");
}

/** @param {{ account?: { id: string }, device?: { id: string, name: string }, pro?: boolean, server: string }} d */
const formatLogin = (d) => `logged in to ${d.server} (device ${d.device?.name ?? d.device?.id ?? "?"}, Pro ${d.pro ? "active" : "not active"})`;

/**
 * @param {object} args
 * @param {{ stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, isTTY?: boolean, saveCredentials?: typeof saveProCredentials }} [io]
 * `saveCredentials` replaces the credential writer; tests use it to simulate a failed ACL.
 * @returns {Promise<number>}
 */
export async function cmdLogin(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = args.env ?? process.env;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const flags = args.flags ?? {};
  /** @type {string[]} */
  const warnings = [];
  const fail = (error, code = 1) => {
    printResult(stdout, { ...args, warnings, stderr }, false, undefined, error);
    return code;
  };
  if (!home) return fail({ code: "no-home", message: "HOME is unset; Mental Pro login needs a home directory." });
  const existing = loadProCredentials(home);

  try {
    if (flags.approve !== undefined) {
      if (typeof flags.approve !== "string" || !/^[A-Za-z]{4}-?[A-Za-z]{4}$/.test(flags.approve)) {
        return fail({ code: "usage", message: "--approve needs the code shown on the other device, like BCDF-GHJK.", hint: "mental login --approve BCDF-GHJK" }, EXIT_USAGE);
      }
      if (!existing) return fail({ code: "not-logged-in", message: "Log in on this machine first.", hint: "Run `mental login`." });
      const stored = resolveStoredServer(env, existing);
      if (stored.warning) warnings.push(stored.warning);
      await createProClient({ server: stored.server, token: existing.token }).approve(flags.approve);
      printResult(stdout, { ...args, warnings, stderr }, true, { approved: true }, undefined, () => "approved the other device");
      return 0;
    }

    const server = resolveProServer(env, existing);

    let token;
    let deviceId = null;
    let grant = null;
    if (flags.token !== undefined) {
      token = flags.token === "-" ? readStdinToken() : flags.token;
      if (typeof token !== "string" || !TOKEN_RE.test(token)) {
        return fail({ code: "usage", message: "--token must look like mtl_dev_ plus 32 letters or digits.", hint: TOKEN_HINT }, EXIT_USAGE);
      }
      if (flags.token !== "-") warnings.push(TOKEN_ARGV_WARNING);
    } else {
      const name = typeof flags.name === "string" && flags.name.trim() ? flags.name.trim().slice(0, 64) : hostname().slice(0, 64) || "device";
      const open = Boolean(io.isTTY ?? process.stdout.isTTY) && flags["no-open"] !== true;
      grant = await deviceGrant(createProClient({ server }), { name, env, stderr, open });
      token = grant.token;
      deviceId = grant.device_id;
    }

    const me = await createProClient({ server, token }).me();
    deviceId = me.device?.id ?? deviceId;
    try {
      const saved = (io.saveCredentials ?? saveProCredentials)(home, { server, deviceId, token });
      if (saved.aclApplied === false) {
        warnings.push(`Could not restrict ${saved.path} to your account; other local users may be able to read the token. Fix its permissions or run \`mental logout\`.`);
      }
    } catch (err) {
      return fail({ code: "bad-credentials", message: err instanceof Error ? err.message : String(err) });
    }
    const data = { server, account: me.account, device: me.device, pro: Boolean(me.pro), ...(grant ? { userCode: grant.userCode, verificationUri: grant.verificationUri } : {}) };
    printResult(stdout, { ...args, warnings, stderr }, true, data, undefined, formatLogin);
    return 0;
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    const hint = err.code === "unauthorized" ? "That token was not accepted. Use `mental login` to pair again." : err.hint;
    return fail({ code: err.code, message: err.message, ...(hint ? { hint } : {}) }, err.code === "usage" ? EXIT_USAGE : 1);
  }
}

/**
 * @param {object} args
 * @param {{ stdout?: NodeJS.WritableStream }} [io]
 * @returns {Promise<number>}
 */
export async function cmdLogout(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const env = args.env ?? process.env;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const creds = home ? loadProCredentials(home) : null;
  let revoked = false;
  /** @type {string[]} */
  const warnings = [];
  if (creds) {
    try {
      const stored = resolveStoredServer(env, creds);
      if (stored.warning) warnings.push(stored.warning);
      await createProClient({ server: stored.server, token: creds.token }).revokeSelf();
      revoked = true;
    } catch {
      // best effort: the local credentials are removed either way
    }
  }
  const cleared = home ? clearProCredentials(home) : false;
  printResult(stdout, { ...args, warnings }, true, { loggedOut: cleared, revoked }, undefined, (d) =>
    d.loggedOut ? `logged out${d.revoked ? "" : " (the server could not be told; revoke the device on the dashboard)"}` : "not logged in",
  );
  return 0;
}
