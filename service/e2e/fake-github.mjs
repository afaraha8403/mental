/**
 * Serves the in-memory fake GitHub (fake-github-core.mjs) over HTTP on 127.0.0.1 for the end-to-end suite.
 * The dashboard runs on `localhost`, so the GitHub pages are a different site, as on production.
 * One server holds both bases: the web flow at `/` and the REST API under `/api`.
 */
import { createServer } from "node:http";
import { createFakeGitHub } from "./fake-github-core.mjs";

/** Client credentials of the fake GitHub App. They are test values, not secrets. */
export const FAKE_APP = { clientId: "Iv1.e2e", clientSecret: "e2e-client-secret" };

/**
 * Starts the fake GitHub on a free port of 127.0.0.1.
 *
 * @param {string} callbackUrl - The Worker's `/auth/github/callback` address.
 * @returns {Promise<{ webBase: string, apiBase: string, fake: import("./fake-github-core.mjs").FakeGitHub, stop: () => Promise<void> }>}
 */
export async function startFakeGitHub(callbackUrl) {
  /** @type {import("./fake-github-core.mjs").FakeGitHub | undefined} */
  let fake;
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const request = new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
      });
      const response = await /** @type {NonNullable<typeof fake>} */ (fake).handle(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(err));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const webBase = `http://127.0.0.1:${port}`;
  const apiBase = `${webBase}/api`;
  fake = createFakeGitHub({ webBase, apiBase, ...FAKE_APP, callbackUrl });
  return {
    webBase,
    apiBase,
    fake,
    stop: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}
