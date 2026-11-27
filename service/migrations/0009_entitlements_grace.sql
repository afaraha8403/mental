-- Operator note on a grant (who asked, why). Only scripts/pro.mjs writes it.
ALTER TABLE entitlements ADD COLUMN note TEXT;
