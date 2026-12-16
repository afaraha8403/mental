import { env as cfEnv } from "cloudflare:workers";
import { vi } from "vitest";
import { createFakeGitHub, type FakeGitHub } from "../e2e/fake-github-core.mjs";
import { ORIGIN } from "./helpers";

const env = cfEnv as Env;

/**
 * Creates a fake GitHub and routes the Worker's fetches to the GitHub test hosts into it. Other
 * fetches pass through. Call `vi.restoreAllMocks()` after each test.
 */
export function useFakeGitHub(): FakeGitHub {
  const gh = createFakeGitHub({
    webBase: env.GITHUB_WEB_BASE!,
    apiBase: env.GITHUB_API_BASE!,
    clientId: env.GITHUB_APP_CLIENT_ID!,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET!,
    callbackUrl: `${ORIGIN}/auth/github/callback`,
  });
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    if (req.url.startsWith(env.GITHUB_WEB_BASE!) || req.url.startsWith(env.GITHUB_API_BASE!)) return gh.handle(req);
    return real(req);
  });
  return gh;
}

/** Reads one cookie's `name=value` pair from a response's Set-Cookie headers. */
export function setCookie(headers: Headers, name: string): string | undefined {
  return headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith(`${name}=`));
}
