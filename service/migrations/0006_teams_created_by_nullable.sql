-- M3: a team must outlive the account that created it, and an account must be
-- deletable while teams it created still exist. SQLite cannot alter a column
-- constraint, so teams is rebuilt with created_by nullable and
-- ON DELETE SET NULL. Never edit 0001-0005: they have already been applied to
-- live D1.
--
-- DROP TABLE performs an implicit DELETE that fires the ON DELETE CASCADE of
-- team_members and invites, so both are copied aside first and restored after
-- the rebuild. The script can run more than once on the same data.
PRAGMA defer_foreign_keys = on;

DROP TABLE IF EXISTS _teams_bak;
DROP TABLE IF EXISTS _team_members_bak;
DROP TABLE IF EXISTS _invites_bak;
CREATE TABLE _teams_bak AS SELECT * FROM teams;
CREATE TABLE _team_members_bak AS SELECT * FROM team_members;
CREATE TABLE _invites_bak AS SELECT * FROM invites;

DROP TABLE teams;
CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_by TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);

INSERT INTO teams (id, name, slug, created_by, created_at)
  SELECT id, name, slug, created_by, created_at FROM _teams_bak;
INSERT INTO team_members (team_id, account_id, role, status, joined_at)
  SELECT team_id, account_id, role, status, joined_at FROM _team_members_bak;
INSERT INTO invites (id, team_id, email_norm, role, project_ids, code_hash, invited_by, expires_at, accepted_at, revoked_at)
  SELECT id, team_id, email_norm, role, project_ids, code_hash, invited_by, expires_at, accepted_at, revoked_at FROM _invites_bak;

DROP TABLE _teams_bak;
DROP TABLE _team_members_bak;
DROP TABLE _invites_bak;
