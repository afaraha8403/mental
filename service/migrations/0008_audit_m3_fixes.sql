-- M3 audit fixes. Never edit 0001-0007: they have already been applied to live D1.
--
-- invites.claim_nonce: a per-request value written by the accept claim, so that
-- only the request that really claimed the invite passes the guards of the
-- other statements in its batch (two parallel accepts in the same millisecond
-- used to both pass a guard on accepted_by + accepted_at).
ALTER TABLE invites ADD COLUMN claim_nonce TEXT;

-- project_members.had_access: set when an active member is removed. A removed
-- member who asks to join again has status 'requested'; this flag lets the
-- server still answer their device with the purge signal until they are re-admitted.
ALTER TABLE project_members ADD COLUMN had_access INTEGER NOT NULL DEFAULT 0;
UPDATE project_members SET had_access = 1 WHERE status = 'removed';
