/**
 * Starts a real `wrangler dev` (local D1 and Durable Objects) for the end-to-end suite.
 * Everything is isolated: a temp state dir, a throwaway `.dev.vars`, a free port.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FAKE_APP, startFakeGitHub } from "./fake-github.mjs";

const SERVICE = join(dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = join(SERVICE, "node_modules", ".bin", "wrangler");

/** Asks the OS for a free TCP port. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });
}

/**
 * Builds the dashboard, applies migrations to a fresh state dir and starts wrangler.
 * Also starts a fake GitHub on 127.0.0.1 and points the Worker's GitHub App settings at it.
 * @returns {Promise<{ base: string, port: number, github: Awaited<ReturnType<typeof startFakeGitHub>>, operatorEmail: string, outbox: (email: string) => Promise<any[]>, grantPro: (email: string) => void, grantRepo: (name: string) => void, revokePro: (email: string) => void, d1: (sql: string) => any[], stop: () => void, log: () => string }>}
 */
export async function startServer() {
  const cleanups = [];
  const stop = () => {
    while (cleanups.length) {
      try {
        cleanups.pop()();
      } catch {
        // best effort
      }
    }
  };
  try {
    execFileSync("npm", ["run", "build:dashboard"], { cwd: SERVICE, stdio: "pipe" });

    const port = await freePort();
    const inspector = await freePort();
    const base = `http://localhost:${port}`;

    const github = await startFakeGitHub(`${base}/auth/github/callback`);
    cleanups.push(() => void github.stop());

    const devVars = join(SERVICE, ".dev.vars");
    const backup = `${devVars}.e2e-backup`;
    if (existsSync(devVars)) renameSync(devVars, backup);
    // APP_ORIGIN overrides the production value in wrangler.jsonc: sign-in only works on the exact origin the browser uses.
    // The GitHub bases point at the fake; the Worker honours them only in DEV_MODE.
    writeFileSync(
      devVars,
      [
        "DEV_MODE=1",
        `APP_ORIGIN=${base}`,
        `GITHUB_APP_CLIENT_ID=${FAKE_APP.clientId}`,
        `GITHUB_APP_CLIENT_SECRET=${FAKE_APP.clientSecret}`,
        "GITHUB_APP_SLUG=mental-e2e",
        `GITHUB_TOKEN_KEY=${randomBytes(32).toString("base64")}`,
        `GITHUB_WEBHOOK_SECRET=${randomBytes(16).toString("hex")}`,
        `GITHUB_WEB_BASE=${github.webBase}`,
        `GITHUB_API_BASE=${github.apiBase}`,
        "OPERATOR_EMAIL=operator@e2e.test",
        "",
      ].join("\n"),
    );
    cleanups.push(() => {
      rmSync(devVars, { force: true });
      if (existsSync(backup)) renameSync(backup, devVars);
    });

    const state = mkdtempSync(join(tmpdir(), "mental-e2e-state-"));
    const wranglerHome = mkdtempSync(join(tmpdir(), "mental-e2e-wrangler-"));
    cleanups.push(() => rmSync(state, { recursive: true, force: true }));
    cleanups.push(() => rmSync(wranglerHome, { recursive: true, force: true }));
    const env = {
      ...process.env,
      CI: "1",
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_LOG: "warn",
      XDG_CONFIG_HOME: join(wranglerHome, "config"),
      XDG_CACHE_HOME: join(wranglerHome, "cache"),
      CLOUDFLARE_API_TOKEN: "",
      CLOUDFLARE_ACCOUNT_ID: "",
    };
    mkdirSync(env.XDG_CONFIG_HOME, { recursive: true });

    execFileSync(WRANGLER, ["d1", "migrations", "apply", "mental-pro", "--local", "--persist-to", state], { cwd: SERVICE, env, stdio: "pipe" });

    let out = "";
    const child = spawn(
      WRANGLER,
      ["dev", "--port", String(port), "--inspector-port", String(inspector), "--local-upstream", `localhost:${port}`, "--persist-to", state],
      { cwd: SERVICE, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    let exited = false;
    child.on("exit", () => (exited = true));
    cleanups.push(() => {
      if (exited) return;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // already gone
      }
    });

    const deadline = Date.now() + 90_000;
    for (;;) {
      if (exited) throw new Error(`wrangler dev exited early:\n${out}`);
      try {
        const r = await fetch(`${base}/v1/health`);
        if (r.ok) break;
      } catch {
        // not up yet
      }
      if (Date.now() > deadline) throw new Error(`wrangler dev did not become healthy:\n${out}`);
      await new Promise((r) => setTimeout(r, 300));
    }

    const outbox = async (email) => {
      const r = await fetch(`${base}/v1/dev/outbox?to=${encodeURIComponent(email)}`);
      const body = await r.json();
      return body.messages ?? body.outbox ?? [];
    };
    // No account has Pro by default, so a scenario that syncs grants it the way an
    // operator would: through scripts/pro.mjs against this run's local D1.
    const proScript = (args) =>
      execFileSync(process.execPath, [join(SERVICE, "scripts", "pro.mjs"), ...args, "--local", "--persist-to", state], { cwd: SERVICE, env, stdio: "pipe", encoding: "utf8" });
    const grantPro = (email) => proScript(["grant", "--email", email, "--note", "e2e"]);
    /** Gives a repository (`owner/name`) a plan. */
    const grantRepo = (name) => proScript(["grant", "--repo", name, "--note", "e2e"]);
    const revokePro = (email) => proScript(["revoke", "--email", email]);
    // Direct SQL on this run's local D1, for states the operator script cannot make (a grant that ended weeks ago).
    const d1 = (sql) => {
      // `--json` prints through wrangler's logger, so the suite's WRANGLER_LOG=warn would give empty output.
      const out = execFileSync(WRANGLER, ["d1", "execute", "mental-pro", "--local", "--persist-to", state, "--command", sql, "--json"], { cwd: SERVICE, env: { ...env, WRANGLER_LOG: "log" }, stdio: "pipe", encoding: "utf8" });
      return JSON.parse(out.slice(out.indexOf("[")))[0].results;
    };
    return { base, port, github, operatorEmail: "operator@e2e.test", outbox, grantPro, grantRepo, revokePro, d1, stop, log: () => out };
  } catch (err) {
    stop();
    throw err;
  }
}
