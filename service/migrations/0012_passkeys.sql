-- Appendix F8 (passkeys). Never edit 0001-0011: they have already been applied to live D1.
--
-- One row per registered passkey. id is the base64url credential id; public_key is
-- the base64url COSE public key (never returned by any route). sign_count is the
-- last counter the authenticator reported; a non-zero counter must only grow.
-- transports is a JSON array of strings, or null.
CREATE TABLE webauthn_credentials (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX webauthn_credentials_account ON webauthn_credentials (account_id, created_at);

-- Single-use challenges that live 5 minutes and are purged by the hourly cleanup.
-- account_id is set for 'register' (the signed-in account) and null for 'login'
-- (usernameless: the account is found from the credential the authenticator picks).
CREATE TABLE webauthn_challenges (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts (id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'login')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX webauthn_challenges_expires ON webauthn_challenges (expires_at);
CREATE INDEX webauthn_challenges_account ON webauthn_challenges (account_id, purpose);
