-- Team sync for repositories (plan .balakit/plans/mental-pro-github-identity.md, unit B3).
-- Never edit 0001-0015: they have already been applied to live D1.

-- A deleted team space gets a new space_generation at once, and its storage is wiped after that.
-- wiped_generation is the newest one that is wiped, so the hourly job can finish a wipe that broke off.
ALTER TABLE team_syncs ADD COLUMN wiped_generation INTEGER NOT NULL DEFAULT 0;
