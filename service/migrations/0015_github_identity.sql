-- Sign in with a code platform, and the tables for repositories, team sync and payment
-- (plan .balakit/plans/mental-pro-github-identity.md, section 7).
-- Never edit 0001-0014: they have already been applied to live D1.

-- Part A: additive. Runs once.

-- The platform user behind an account. The platform's own user id is the key, the login is for display
-- only. The token columns are AES-GCM ciphertext written by src/connections.ts. They are null when only a
-- new sign-in can give a token, and the row stays because it is how the person gets back in.
-- refresh_lease_until is set while one request refreshes the pair. token_version grows with every change
-- of the pair, so a slow request can never overwrite a newer one.
-- repositories_at is when the repository list of this person was read, and null makes the next request
-- read it again. repositories_info is what that list said besides the repositories, as JSON. A list that
-- was read before repositories_void_at is not stored, because a webhook has reported a change since.
-- signed_in_at is the last finished sign-in. Answers and refusals in repo_access from before it do not count.
CREATE TABLE connections (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'gitlab')),
  host TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  login TEXT NOT NULL,
  access_enc TEXT,
  access_expires_at INTEGER,
  refresh_enc TEXT,
  refresh_expires_at INTEGER,
  token_version INTEGER NOT NULL DEFAULT 0,
  refresh_lease_until INTEGER,
  repositories_at INTEGER,
  repositories_info TEXT,
  repositories_void_at INTEGER,
  signed_in_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, provider, host),
  UNIQUE (provider, host, provider_user_id)
);

-- One browser sign-in attempt. The raw state lives only in the __Host-mtl_ghs cookie and the
-- platform redirect. The row is keyed by its SHA-256 and deleted when the callback spends it.
-- return_to is validated when the row is written.
CREATE TABLE sign_in_states (
  state_hash TEXT NOT NULL PRIMARY KEY,
  provider TEXT NOT NULL,
  host TEXT NOT NULL,
  verifier TEXT NOT NULL,
  return_to TEXT NOT NULL DEFAULT '/',
  expires_at INTEGER NOT NULL
);
CREATE INDEX sign_in_states_expires ON sign_in_states (expires_at);

-- GitHub replaces every older way to sign in: mailed links, recovery codes and passkeys. Account
-- merge went with them, because an account can no longer be opened twice by one person's addresses.
DROP TABLE login_links;
DROP TABLE webauthn_credentials;
DROP TABLE webauthn_challenges;
DROP TABLE account_merge_spaces;
DROP TABLE account_merges;
ALTER TABLE accounts DROP COLUMN recovery_hash;
ALTER TABLE accounts DROP COLUMN merging_at;

-- Installations of the Mental app on a platform, kept current by webhooks. A list that was read before
-- void_at is not stored. The row stays after an uninstall, because a slow list can still name it.
CREATE TABLE installations (
  provider TEXT NOT NULL CHECK (provider IN ('github', 'gitlab')),
  installation_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  owner_login TEXT NOT NULL,
  suspended_at INTEGER,
  void_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider, installation_id)
);

-- A repository is keyed by the platform's own id. The name is for display only.
-- invalidated_at is set by webhooks. A repo_access row that was checked before it is void, so a slow
-- request that saves an older answer afterwards gives no right.
CREATE TABLE repositories (
  id TEXT NOT NULL PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'gitlab')),
  host TEXT NOT NULL,
  provider_repo_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  installation_id TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  frozen_reason TEXT CHECK (frozen_reason IN ('new_owner', 'app_removed', 'deleted')),
  invalidated_at INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE (provider, host, provider_repo_id)
);
CREATE INDEX repositories_installation ON repositories (provider, installation_id);
-- The form of lower(project_origins.origin_norm).
CREATE INDEX repositories_origin ON repositories (host || '/' || lower(full_name));

-- space_generation grows with every new team space, and everyone joins again. After admin_lock only an
-- admin of the repository turns team sync on again.
CREATE TABLE team_syncs (
  repository_id TEXT NOT NULL PRIMARY KEY REFERENCES repositories (id) ON DELETE CASCADE,
  space_generation INTEGER NOT NULL DEFAULT 1,
  enabled_by TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  enabled_at INTEGER NOT NULL,
  disabled_by TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  disabled_at INTEGER,
  admin_lock INTEGER NOT NULL DEFAULT 0 CHECK (admin_lock IN (0, 1))
);

-- generation grows with every join, leave and removal, so a late copy from before it can be refused.
CREATE TABLE memberships (
  repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('joined', 'left', 'removed')),
  joined_at INTEGER NOT NULL,
  changed_by TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  generation INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (repository_id, account_id)
);
CREATE INDEX memberships_account ON memberships (account_id);

-- Cache of the platform's answer. It is never the source of a right.
-- problem says why the last question, at tried_at, got no answer. The answer before it stays.
-- Until lease_until one request is asking, and the others wait for its answer.
CREATE TABLE repo_access (
  repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN ('none', 'read', 'push', 'admin')),
  checked_at INTEGER NOT NULL,
  tried_at INTEGER,
  problem TEXT,
  lease_until INTEGER,
  PRIMARY KEY (repository_id, account_id)
);
CREATE INDEX repo_access_account ON repo_access (account_id);

-- scope_id is an account id or a repository id. A subscription outlives its payer's account until the
-- payment provider confirms the end, so payer_account_id can become null.
CREATE TABLE subscriptions (
  stripe_subscription TEXT NOT NULL PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('account', 'repository')),
  scope_id TEXT NOT NULL,
  payer_account_id TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  stripe_customer TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX subscriptions_scope ON subscriptions (scope, scope_id);
CREATE INDEX subscriptions_payer ON subscriptions (payer_account_id);

-- Holds one open checkout for each scope, so two people do not pay for the same repository.
CREATE TABLE checkout_reservations (
  scope TEXT NOT NULL CHECK (scope IN ('account', 'repository')),
  scope_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id)
);

-- repository_origin is the address that joined the project to its repository. The repository can have a new name since.
ALTER TABLE projects ADD COLUMN repository_id TEXT REFERENCES repositories (id) ON DELETE SET NULL;
ALTER TABLE projects ADD COLUMN repository_origin TEXT;
CREATE INDEX projects_repository ON projects (repository_id);

-- @rebuild
-- Everything below can run more than once on the same data. test/migration-0015.test.ts reruns it.
-- entitlements.owner_type gains 'repository' and the table gains a note. SQLite cannot alter a CHECK, so
-- the table is rebuilt. No other table references it.
-- Keep comments on their own lines and never put a semicolon inside one: the test splits on it.
DROP TABLE IF EXISTS _entitlements_bak;
CREATE TABLE _entitlements_bak AS SELECT rowid AS old_rowid, * FROM entitlements;
DROP TABLE entitlements;
CREATE TABLE entitlements (
  owner_type TEXT NOT NULL CHECK (owner_type IN ('account', 'team', 'repository')),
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
DROP TABLE _entitlements_bak;
