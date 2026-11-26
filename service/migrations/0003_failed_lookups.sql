-- Failed device user-code lookups, one row per scope per failure, so D1 can
-- enforce a strict per-network and a global guessing limit. Rows older than
-- the window are purged by the scheduled handler.
CREATE TABLE failed_lookups (
  scope TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX failed_lookups_scope_at ON failed_lookups (scope, at);
