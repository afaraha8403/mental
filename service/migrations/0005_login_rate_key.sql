-- Rate-limit key for sign-in mail: the address with any `+tag` removed from the
-- local part, so `a+1@x` and `a+2@x` share one budget. Rows from before this
-- migration keep NULL; they expire within 15 minutes.
ALTER TABLE login_links ADD COLUMN rate_key TEXT;
CREATE INDEX login_links_rate_key ON login_links (rate_key, purpose, expires_at);
