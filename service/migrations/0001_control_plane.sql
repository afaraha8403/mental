-- Control plane for Mental Pro. Ids are opaque TEXT; timestamps are INTEGER
-- milliseconds since the epoch. *_hash columns hold hashes only: raw tokens
-- and codes are never stored. D1 enforces foreign keys by default.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  display_name TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE account_emails (
  email_norm TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  verified_at INTEGER,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1))
);
CREATE INDEX account_emails_account ON account_emails (account_id);

CREATE TABLE login_links (
  token_hash TEXT PRIMARY KEY,
  email_norm TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'invite')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX login_links_email ON login_links (email_norm);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ua TEXT,
  ip_prefix TEXT
);
CREATE INDEX sessions_account ON sessions (account_id);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX devices_account ON devices (account_id);

CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES accounts (id),
  created_at INTEGER NOT NULL
);

CREATE TABLE team_members (
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  status TEXT NOT NULL CHECK (status IN ('active', 'removed')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, account_id)
);
CREATE INDEX team_members_account ON team_members (account_id);

-- owner_id points at accounts.id or teams.id depending on owner_type, so it
-- cannot carry a foreign key.
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('account', 'team')),
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('repo', 'personal')),
  join_policy TEXT NOT NULL DEFAULT 'admin' CHECK (join_policy IN ('admin', 'request')),
  created_at INTEGER NOT NULL
);
CREATE INDEX projects_owner ON projects (owner_type, owner_id);

CREATE TABLE project_origins (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  origin_norm TEXT NOT NULL,
  PRIMARY KEY (project_id, origin_norm)
);
CREATE INDEX project_origins_origin ON project_origins (origin_norm);

CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('maintainer', 'member')),
  status TEXT NOT NULL CHECK (status IN ('active', 'requested', 'removed')),
  added_by TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  PRIMARY KEY (project_id, account_id)
);
CREATE INDEX project_members_account ON project_members (account_id);

-- project_ids is a JSON array of projects.id values.
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  email_norm TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  project_ids TEXT NOT NULL DEFAULT '[]',
  code_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX invites_team ON invites (team_id);

CREATE TABLE join_tickets (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE device_codes (
  device_code_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  account_id TEXT REFERENCES accounts (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'used')),
  requested_name TEXT,
  ip_prefix TEXT,
  join_ticket_id TEXT REFERENCES join_tickets (id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL
);

-- owner_id points at accounts.id or teams.id depending on owner_type.
CREATE TABLE entitlements (
  owner_type TEXT NOT NULL CHECK (owner_type IN ('account', 'team')),
  owner_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('grant', 'invite', 'stripe')),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER
);
CREATE INDEX entitlements_owner ON entitlements (owner_type, owner_id, feature);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_account_id TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX audit_log_at ON audit_log (at);
