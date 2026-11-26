/**
 * Starts a real `wrangler dev` (local D1 and Durable Objects) for the end-to-end suite.
 * Everything is isolated: a temp state dir, a throwaway `.dev.vars`, a free port.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
 * @returns {Promise<{ base: string, port: number, outbox: (email: string) => Promise<any[]>, stop: () => void, log: () => string }>}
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

    const devVars = join(SERVICE, ".dev.vars");
    const backup = `${devVars}.e2e-backup`;
    if (existsSync(devVars)) renameSync(devVars, backup);
    writeFileSync(devVars, "DEV_MODE=1\n");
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

    const port = await freePort();
    const inspector = await freePort();
    const base = `http://localhost:${port}`;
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
    return { base, port, outbox, stop, log: () => out };
  } catch (err) {
    stop();
    throw err;
  }
}
