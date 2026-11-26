-- M3 additions. Never edit 0001-0006: they have already been applied to live D1.
--
-- invites: when it was created and last mailed (mail abuse limits), and who
-- accepted it (a re-accept is idempotent only for that account).
ALTER TABLE invites ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invites ADD COLUMN last_sent_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invites ADD COLUMN accepted_by TEXT REFERENCES accounts (id) ON DELETE SET NULL;
CREATE INDEX invites_email_created ON invites (email_norm, created_at);

-- audit_log: which team an entry belongs to, plus free detail. The team page
-- reads the newest 200 entries of one team.
ALTER TABLE audit_log ADD COLUMN team_id TEXT;
ALTER TABLE audit_log ADD COLUMN detail TEXT;
CREATE INDEX audit_log_team_at ON audit_log (team_id, at);
