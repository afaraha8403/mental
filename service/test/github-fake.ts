import { env as cfEnv } from "cloudflare:workers";
import { createFakeGitHub, type FakeGitHub } from "../e2e/fake-github-core.mjs";
import { ORIGIN } from "./helpers";

const env = cfEnv as Env;
let active: FakeGitHub | undefined;

/**
 * The fake GitHub that answers the Worker's requests to the GitHub test hosts. A fetch to any other
 * host passes through. A test that needs an empty request log calls {@link useFakeGitHub} first.
 */
export function fakeGitHub(): FakeGitHub {
  return active ?? useFakeGitHub();
}

/** Replaces the fake GitHub with a new, empty one. */
export function useFakeGitHub(): FakeGitHub {
  active = createFakeGitHub({
    webBase: env.GITHUB_WEB_BASE!,
    apiBase: env.GITHUB_API_BASE!,
    clientId: env.GITHUB_APP_CLIENT_ID!,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET!,
    callbackUrl: `${ORIGIN}/auth/github/callback`,
  });
  return active;
}

// Set once per test file, not as a vitest spy: `vi.restoreAllMocks()` in one test must not cut off the next sign-in.
const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  if (req.url.startsWith(env.GITHUB_WEB_BASE!) || req.url.startsWith(env.GITHUB_API_BASE!)) return fakeGitHub().handle(req);
  return real(req);
};
