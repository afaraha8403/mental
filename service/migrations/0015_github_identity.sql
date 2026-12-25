-- Sign in with GitHub (plan .balakit/plans/mental-pro-github-identity.md, unit U1).
-- Never edit 0001-0014: they have already been applied to live D1.

-- Part A: additive. Runs once.

-- The GitHub numeric user id is the account key for GitHub sign-in. The login is for display only.
ALTER TABLE accounts ADD COLUMN github_user_id INTEGER;
ALTER TABLE accounts ADD COLUMN github_login TEXT;
CREATE UNIQUE INDEX accounts_github_user ON accounts (github_user_id) WHERE github_user_id IS NOT NULL;

-- The GitHub user token pair, AES-GCM encrypted by src/github.ts. The expiry and refresh columns are null
-- when GitHub issued a token that does not expire.
CREATE TABLE github_tokens (
  account_id TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  access_enc TEXT NOT NULL,
  access_expires_at INTEGER,
  refresh_enc TEXT,
  refresh_expires_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- One browser sign-in attempt. The raw state lives only in the __Host-mtl_ghs cookie and the
-- GitHub redirect; the row is keyed by its SHA-256 and deleted when the callback spends it.
-- return_to is validated when the row is written.
CREATE TABLE github_auth_states (
  state_hash TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  return_to TEXT NOT NULL DEFAULT '/',
  expires_at INTEGER NOT NULL
);
CREATE INDEX github_auth_states_expires ON github_auth_states (expires_at);

-- GitHub replaces every older way to sign in: mailed links, recovery codes and passkeys. Account
-- merge went with them, because an account can no longer be opened twice by one person's addresses.
DROP TABLE login_links;
DROP TABLE webauthn_credentials;
DROP TABLE webauthn_challenges;
DROP TABLE account_merge_spaces;
DROP TABLE account_merges;
ALTER TABLE accounts DROP COLUMN recovery_hash;
ALTER TABLE accounts DROP COLUMN merging_at;

-- Installations of the Mental GitHub App, kept current by webhooks (Phase 2).
CREATE TABLE github_installations (
  installation_id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  owner_login TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('Organization', 'User')),
  suspended_at INTEGER,
  updated_at INTEGER NOT NULL
);

ALTER TABLE projects ADD COLUMN github_repo_id INTEGER;
ALTER TABLE projects ADD COLUMN github_owner_id INTEGER;
ALTER TABLE projects ADD COLUMN github_full_name TEXT;

-- @rebuild
-- Everything below can run more than once on the same data. test/migration-0015.test.ts reruns it.
-- projects.owner_type gains 'github' and entitlements.owner_type gains 'github_owner'. SQLite cannot
-- alter a CHECK, so both tables are rebuilt in place, as 0006 rebuilt teams. DROP TABLE projects
-- fires the ON DELETE CASCADE of project_origins, project_members and join_tickets, and the
-- ON DELETE SET NULL of device_codes.join_ticket_id, so all four are copied aside and restored.
-- Keep comments on their own lines and never put a semicolon inside one: the test splits on it.
PRAGMA defer_foreign_keys = on;

DROP TABLE IF EXISTS _projects_bak;
DROP TABLE IF EXISTS _project_origins_bak;
DROP TABLE IF EXISTS _project_members_bak;
DROP TABLE IF EXISTS _join_tickets_bak;
DROP TABLE IF EXISTS _device_codes_jt_bak;
DROP TABLE IF EXISTS _entitlements_bak;
CREATE TABLE _projects_bak AS SELECT * FROM projects;
CREATE TABLE _project_origins_bak AS SELECT * FROM project_origins;
CREATE TABLE _project_members_bak AS SELECT * FROM project_members;
CREATE TABLE _join_tickets_bak AS SELECT * FROM join_tickets;
CREATE TABLE _device_codes_jt_bak AS SELECT device_code_hash, join_ticket_id FROM device_codes WHERE join_ticket_id IS NOT NULL;
CREATE TABLE _entitlements_bak AS SELECT rowid AS old_rowid, * FROM entitlements;

DROP TABLE projects;
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('account', 'team', 'github')),
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('repo', 'personal')),
  join_policy TEXT NOT NULL DEFAULT 'admin' CHECK (join_policy IN ('admin', 'request')),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  github_repo_id INTEGER,
  github_owner_id INTEGER,
  github_full_name TEXT
);
INSERT INTO projects (id, owner_type, owner_id, name, kind, join_policy, created_at, deleted_at, github_repo_id, github_owner_id, github_full_name)
  SELECT id, owner_type, owner_id, name, kind, join_policy, created_at, deleted_at, github_repo_id, github_owner_id, github_full_name FROM _projects_bak;
CREATE INDEX projects_owner ON projects (owner_type, owner_id);
CREATE UNIQUE INDEX projects_one_personal ON projects (owner_id) WHERE owner_type = 'account' AND kind = 'personal';
CREATE UNIQUE INDEX projects_github_repo ON projects (github_repo_id) WHERE github_repo_id IS NOT NULL AND deleted_at IS NULL;

INSERT OR IGNORE INTO project_origins (project_id, origin_norm) SELECT project_id, origin_norm FROM _project_origins_bak;
INSERT OR IGNORE INTO project_members (project_id, account_id, role, status, added_by, had_access)
  SELECT project_id, account_id, role, status, added_by, had_access FROM _project_members_bak;
INSERT OR IGNORE INTO join_tickets (id, account_id, project_id, code_hash, expires_at, used_at)
  SELECT id, account_id, project_id, code_hash, expires_at, used_at FROM _join_tickets_bak;
UPDATE device_codes SET join_ticket_id = (SELECT b.join_ticket_id FROM _device_codes_jt_bak b WHERE b.device_code_hash = device_codes.device_code_hash)
  WHERE device_code_hash IN (SELECT device_code_hash FROM _device_codes_jt_bak);

DROP TABLE entitlements;
CREATE TABLE entitlements (
  owner_type TEXT NOT NULL CHECK (owner_type IN ('account', 'team', 'github_owner')),
  owner_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('grant', 'invite', 'stripe')),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  note TEXT
);
INSERT INTO entitlements (rowid, owner_type, owner_id, feature, source, starts_at, ends_at, note)
  SELECT old_rowid, owner_type, owner_id, feature, source, starts_at, ends_at, note FROM _entitlements_bak;
CREATE INDEX entitlements_owner ON entitlements (owner_type, owner_id, feature);

-- Phase 2 tables. Created after the rebuild so the DROP above never touches their rows.
CREATE TABLE IF NOT EXISTS repo_access (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN ('none', 'read', 'write', 'maintain', 'admin')),
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, account_id)
);
CREATE INDEX IF NOT EXISTS repo_access_account ON repo_access (account_id);
CREATE TABLE IF NOT EXISTS repo_exclusions (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  excluded_by TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, account_id)
);

DROP TABLE _projects_bak;
DROP TABLE _project_origins_bak;
DROP TABLE _project_members_bak;
DROP TABLE _join_tickets_bak;
DROP TABLE _device_codes_jt_bak;
DROP TABLE _entitlements_bak;
