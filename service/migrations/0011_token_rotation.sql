-- Appendix F7 (token rotation and copy detection). Never edit 0001-0010: they have already been applied to live D1.
--
-- prev_token_hash: lowercase hex SHA-256 of the token that was current before the last
-- rotation. It stays valid until the new token is used once, then moves to
-- device_token_history. Null when no rotation is pending.
-- rotated_at: when the current token was issued by a rotation (null before the first one).
-- cloned_at: set, together with revoked_at, when a retired token was presented.
ALTER TABLE devices ADD COLUMN prev_token_hash TEXT;
ALTER TABLE devices ADD COLUMN rotated_at INTEGER;
ALTER TABLE devices ADD COLUMN cloned_at INTEGER;
CREATE INDEX devices_prev_token ON devices (prev_token_hash);

-- Hashes of tokens that can no longer authenticate but must stay recognizable, so a
-- copy that presents one is caught. Purged 30 days after retired_at by the hourly cleanup.
CREATE TABLE device_token_history (
  token_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  retired_at INTEGER NOT NULL
);
CREATE INDEX device_token_history_device ON device_token_history (device_id);
CREATE INDEX device_token_history_retired ON device_token_history (retired_at);
