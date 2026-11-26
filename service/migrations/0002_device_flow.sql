-- M1 additions. Never edit 0001: it has already been applied to live D1.
--
-- The dashboard approval page shows platform and country, and the token
-- endpoint must rate-limit polling per device code (RFC 8628 slow_down). D1 is
-- the only strict store, so all three live on the device_codes row.
ALTER TABLE device_codes ADD COLUMN requested_platform TEXT;
ALTER TABLE device_codes ADD COLUMN country TEXT;
ALTER TABLE device_codes ADD COLUMN last_polled_at INTEGER;

-- At most one personal project per account, enforced by the database so two
-- parallel creates cannot both succeed.
CREATE UNIQUE INDEX projects_one_personal
  ON projects (owner_id)
  WHERE owner_type = 'account' AND kind = 'personal';
