/** Bindings that `wrangler types` cannot see because they come from `.dev.vars` or tests. */
interface Env {
  /** "1" in local development only: mail goes to `dev_outbox` and `/v1/dev/*` exists. */
  DEV_MODE?: string;
  /** Where Pro access requests are mailed. Unset: requests are stored only. */
  OPERATOR_EMAIL?: string;
  /** Client id of the Mental GitHub App. Unset: Sign in with GitHub answers `github_unavailable`. */
  GITHUB_APP_CLIENT_ID?: string;
  /** Client secret of the Mental GitHub App (a Worker secret). */
  GITHUB_APP_CLIENT_SECRET?: string;
  /** Name of the Mental GitHub App in its URL, `github.com/apps/<slug>`. Used for the install link. */
  GITHUB_APP_SLUG?: string;
  /** Secret that signs GitHub webhook deliveries (a Worker secret). */
  GITHUB_WEBHOOK_SECRET?: string;
  /** Base64 of 32 random bytes: the AES-GCM key for stored platform tokens (a Worker secret). */
  GITHUB_TOKEN_KEY?: string;
  /** DEV_MODE only: base URL of a fake github.com, for tests. */
  GITHUB_WEB_BASE?: string;
  /** DEV_MODE only: base URL of a fake api.github.com, for tests. */
  GITHUB_API_BASE?: string;
}
