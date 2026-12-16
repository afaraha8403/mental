-- Pro access requests from the dashboard, and the browser session behind a notice.
-- Never edit 0001-0013: they have already been applied to live D1.
--
-- pro_access_requests: one open row per account (closed_at IS NULL). A repeat request reuses it.
-- `pro.mjs grant` closes the row. The message is optional free text, at most 500 characters.
CREATE TABLE pro_access_requests (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  message TEXT,
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE UNIQUE INDEX pro_access_requests_open ON pro_access_requests (account_id) WHERE closed_at IS NULL;

-- account_notices.session_hash: the SHA-256 of the dashboard session that caused the notice, when a
-- browser did. GET /v1/dash/me compares it with the caller's own session and reports only a boolean;
-- the hash itself never leaves the server. Null for notices written by a device or by the service.
ALTER TABLE account_notices ADD COLUMN session_hash TEXT;
