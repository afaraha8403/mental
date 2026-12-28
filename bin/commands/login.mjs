/**
 * `mental login`, `mental logout` — pair this machine with Mental Pro.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { createProClient, ProError, resolveProServer, resolveStoredServer, scaledSleep } from "../lib/pro-client.mjs";
import { proLog } from "../lib/pro-log.mjs";
import { DEFAULT_PROFILE, clearProCredentials, defaultProfileName, loadProCredentials, saveProCredentials, saveProSnapshot, validProfileName } from "../lib/pro.mjs";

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
 * @param {{ name: string, env: NodeJS.ProcessEnv, stderr: NodeJS.WritableStream, open: boolean }} opts
 * @returns {Promise<{ token: string, device_id: string, userCode: string, verificationUri: string }>}
 * @throws {ProError} `access_denied`, `expired_token`, `network`, or a server code.
 */
export async function deviceGrant(client, { name, env, stderr, open }) {
  const code = await client.deviceCode(name, process.platform);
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

/** @param {{ account?: { id: string }, device?: { id: string, name: string }, pro?: boolean, server: string, profile?: string }} d */
const formatLogin = (d) => `logged in to ${d.server} as profile ${d.profile} (device ${d.device?.name ?? d.device?.id ?? "?"}, Pro ${d.pro ? "active" : "not active"})`;

/** `me.pro` is a boolean on older servers and `{ active, … }` on current ones. */
const proActive = (pro) => (pro && typeof pro === "object" ? pro.active === true : Boolean(pro));

/** @param {unknown} flag @returns {string | null | undefined} undefined = flag given but invalid */
function profileFlag(flag) {
  if (flag === undefined) return null;
  return validProfileName(flag) ? flag : undefined;
}

const PROFILE_USAGE = "--profile must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter or digit.";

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
  const wanted = profileFlag(flags.profile);
  if (wanted === undefined) return fail({ code: "usage", message: PROFILE_USAGE }, EXIT_USAGE);
  // No --profile: sign in again as the default profile (or create `default`).
  const profile = wanted ?? defaultProfileName(home) ?? DEFAULT_PROFILE;
  const existing = loadProCredentials(home, profile);

  try {
    if (flags.approve !== undefined) {
      if (typeof flags.approve !== "string" || !/^[A-Za-z]{4}-?[A-Za-z]{4}$/.test(flags.approve)) {
        return fail({ code: "usage", message: "--approve needs the code shown on the other device, like BCDF-GHJK.", hint: "mental login --approve BCDF-GHJK" }, EXIT_USAGE);
      }
      if (!existing) return fail({ code: "not-logged-in", message: wanted ? `The profile ${wanted} is not logged in here.` : "Log in on this machine first.", hint: wanted ? `Run \`mental login --profile ${wanted}\`.` : "Run `mental login`." });
      const stored = resolveStoredServer(env, existing);
      if (stored.warning) warnings.push(stored.warning);
      await createProClient({ server: stored.server, token: existing.token, reloadToken: () => loadProCredentials(home, profile)?.token ?? null, log: proLog(home, env, "login --approve") }).approve(flags.approve);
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
      grant = await deviceGrant(createProClient({ server, log: proLog(home, env, "login") }), { name, env, stderr, open });
      token = grant.token;
      deviceId = grant.device_id;
    }

    const me = await createProClient({ server, token, log: proLog(home, env, "login") }).me();
    deviceId = me.device?.id ?? deviceId;
    try {
      const saved = (io.saveCredentials ?? saveProCredentials)(home, { server, deviceId, token, ...(me.account?.id ? { accountId: String(me.account.id) } : {}), ...(typeof me.account?.email === "string" ? { email: me.account.email } : {}) }, { profile });
      if (me.pro !== undefined) saveProSnapshot(home, profile, me.pro);
      if (saved.aclApplied === false) {
        warnings.push(`Could not restrict ${saved.path} to your account; other local users may be able to read the token. Fix its permissions or run \`mental logout\`.`);
      }
    } catch (err) {
      return fail({ code: "bad-credentials", message: err instanceof Error ? err.message : String(err) });
    }
    const data = { server, profile, account: me.account, device: me.device, pro: proActive(me.pro), ...(grant ? { userCode: grant.userCode, verificationUri: grant.verificationUri } : {}) };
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
  const all = args.flags?.all === true;
  /** @type {string[]} */
  const warnings = [];
  const wanted = profileFlag(args.flags?.profile);
  if (wanted === undefined) {
    printResult(stdout, { ...args, warnings }, false, undefined, { code: "usage", message: PROFILE_USAGE });
    return EXIT_USAGE;
  }
  const profile = wanted ?? (home ? defaultProfileName(home) : null);
  if (wanted && home && !loadProCredentials(home, wanted)) {
    printResult(stdout, { ...args, warnings }, true, { loggedOut: false, revoked: false, all, profile: wanted }, undefined, () => `profile ${wanted} is not logged in`);
    return 0;
  }
  const creds = home && profile ? loadProCredentials(home, profile) : null;
  let revoked = false;
  if (creds) {
    try {
      const stored = resolveStoredServer(env, creds);
      if (stored.warning) warnings.push(stored.warning);
      const client = createProClient({ server: stored.server, token: creds.token, reloadToken: () => loadProCredentials(home, profile)?.token ?? null, log: proLog(home, env, "logout") });
      await (all ? client.revokeAll() : client.revokeSelf());
      revoked = true;
    } catch (err) {
      // `logout` is best effort: the local profile goes either way. `--all` is a security action, so
      // only a token the server already rejects (nothing left to revoke) lets it remove the profile.
      const gone = err instanceof ProError && err.code === "unauthorized";
      if (all && !gone) {
        const why = err instanceof ProError ? err.message : String(err);
        printResult(stdout, { ...args, warnings }, false, undefined, { code: err instanceof ProError ? err.code : "network", message: `Could not revoke the account's devices: ${why}`, hint: "The profile was kept so you can retry `mental logout --all`, or revoke devices on the dashboard." });
        return 1;
      }
    }
  }
  const cleared = home ? clearProCredentials(home, profile) : false;
  printResult(stdout, { ...args, warnings }, true, { loggedOut: cleared, revoked, all, profile: cleared ? profile : null }, undefined, (d) =>
    d.loggedOut
      ? `logged out of profile ${d.profile}${d.all && d.revoked ? " and revoked every device of the account" : d.revoked ? "" : " (the server could not be told; revoke the device on the dashboard)"}`
      : "not logged in",
  );
  return 0;
}
