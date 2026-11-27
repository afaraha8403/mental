-- Appendix F2/F3 (identity build). Never edit 0001-0009: they have already been applied to live D1.
--
-- accounts.recovery_hash: lowercase hex SHA-256 of the account's recovery code
-- (`mtl_rec_` + 32 characters). Null for accounts created before this
-- migration, until the owner generates a code in the dashboard.
ALTER TABLE accounts ADD COLUMN recovery_hash TEXT;

-- Device lineage. approved_by_device_id is null when a browser session
-- approved the device. device_codes.approver_device_id carries the approving
-- device from the approval to the moment the token is issued.
ALTER TABLE devices ADD COLUMN approved_by_device_id TEXT REFERENCES devices (id) ON DELETE SET NULL;
ALTER TABLE device_codes ADD COLUMN approver_device_id TEXT REFERENCES devices (id) ON DELETE SET NULL;
CREATE INDEX devices_approved_by ON devices (approved_by_device_id);

-- Dashboard notices. kind is validated in code (a CHECK list would need a
-- table rebuild for every new kind); detail_json holds a small JSON object
-- and never a token.
CREATE TABLE account_notices (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX account_notices_account ON account_notices (account_id, created_at);

-- login_links.purpose gains 'verify_email' (a link that verifies an extra
-- address). SQLite cannot alter a CHECK constraint, so the table is rebuilt
-- with its rows. login_links has no foreign keys in either direction. The
-- script can run more than once on the same data.
DROP TABLE IF EXISTS login_links_new;
CREATE TABLE login_links_new (
  token_hash TEXT PRIMARY KEY,
  email_norm TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'invite', 'verify_email')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  rate_key TEXT
);
INSERT INTO login_links_new (token_hash, email_norm, purpose, expires_at, used_at, rate_key)
  SELECT token_hash, email_norm, purpose, expires_at, used_at, rate_key FROM login_links;
DROP TABLE login_links;
ALTER TABLE login_links_new RENAME TO login_links;
CREATE INDEX login_links_email ON login_links (email_norm);
CREATE INDEX login_links_rate_key ON login_links (rate_key, purpose, expires_at);
