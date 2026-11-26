-- M2: project deletion locks the project before it wipes the Durable Object.
-- A project with deleted_at set is invisible and unusable (every project query
-- filters on it) while its space is wiped and its rows are removed. Never edit
-- 0001-0003: they have already been applied to live D1.
ALTER TABLE projects ADD COLUMN deleted_at INTEGER;
