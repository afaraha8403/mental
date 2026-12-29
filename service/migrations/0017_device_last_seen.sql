-- When a device last used its token, so a person can tell which old computer to revoke.
-- Never edit 0001-0016: they have already been applied to live D1.
ALTER TABLE devices ADD COLUMN last_seen_at INTEGER;
