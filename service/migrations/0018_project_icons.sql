-- The icon of a repository, as the CLI found it in the working copy. Mental never reads it from the platform.
CREATE TABLE project_icons (
  project_id TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  type TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);
