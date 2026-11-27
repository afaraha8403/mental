-- Appendix F9 (account merge). Never edit 0001-0012: they have already been applied to live D1.
--
-- accounts.merging_at: set on the account being merged away (B) the moment the merge starts.
-- Sessions and device requests refuse such an account, exactly as they refuse a deleted one, but
-- the hourly cleanup never treats it as a deletion: a stuck merge is finished or unwound, never
-- turned into a delete of B's data.
ALTER TABLE accounts ADD COLUMN merging_at INTEGER;

-- One row per merge in flight (B into A). from_account_id is unique, so B can be in one merge at a
-- time. state is 'locked' (B is locked, nothing moved yet) or 'moved' (the D1 batch ran: B's rows
-- are A's, the Durable Object spaces still hold records under B). link_hash is the merge link that
-- authorized the merge; it is spent only when the merge completes, so a failed merge can be retried
-- with the same link. summary_json is what the merge moved (counts and B's addresses), kept for the
-- notice and the mail so a merge finished by the hourly cleanup says the same as one finished in the
-- request. touched_at is the last progress, so a double click never runs two copies.
CREATE TABLE account_merges (
  id TEXT PRIMARY KEY,
  from_account_id TEXT NOT NULL UNIQUE,
  into_account_id TEXT NOT NULL,
  link_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('locked', 'moved')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  started_at INTEGER NOT NULL,
  touched_at INTEGER NOT NULL
);
CREATE INDEX account_merges_into ON account_merges (into_account_id);

-- The spaces that may hold records authored by B. The rows are written in the same D1 batch that
-- moves B's rows, from the same tables, so the list can neither miss a project nor race with a
-- project B created a moment ago. A row is deleted once its space was rewritten.
CREATE TABLE account_merge_spaces (
  merge_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  PRIMARY KEY (merge_id, project_id)
);

-- login_links.purpose gains 'merge', and a merge link names the account that asked for it
-- (account_id) and the account it would merge away (target_account_id), so the link can never
-- merge a different account that later came to hold the address. Both are null for every other
-- purpose. SQLite cannot alter a CHECK constraint, so the table
-- is rebuilt with its rows, as 0010 did. login_links has no foreign keys in either direction. The
-- script can run more than once on the same data.
DROP TABLE IF EXISTS login_links_new;
CREATE TABLE login_links_new (
  token_hash TEXT PRIMARY KEY,
  email_norm TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'invite', 'verify_email', 'merge')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  rate_key TEXT,
  account_id TEXT,
  target_account_id TEXT
);
INSERT INTO login_links_new (token_hash, email_norm, purpose, expires_at, used_at, rate_key)
  SELECT token_hash, email_norm, purpose, expires_at, used_at, rate_key FROM login_links;
DROP TABLE login_links;
ALTER TABLE login_links_new RENAME TO login_links;
CREATE INDEX login_links_email ON login_links (email_norm);
CREATE INDEX login_links_rate_key ON login_links (rate_key, purpose, expires_at);
