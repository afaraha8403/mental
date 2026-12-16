/** Bindings that `wrangler types` cannot see because they come from `.dev.vars` or tests. */
interface Env {
  /** "1" in local development only: mail goes to `dev_outbox` and `/v1/dev/*` exists. */
  DEV_MODE?: string;
  /** Where Pro access requests are mailed. Unset: requests are stored only. */
  OPERATOR_EMAIL?: string;
}
