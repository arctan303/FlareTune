-- Wave 4 auth slimming:
-- 1. Drop offline_device_proofs table (global offline mode retired).
-- 2. Drop account_sessions.csrf_token column (SameSite + Origin + X-Requested-With suffices).
DROP INDEX IF EXISTS idx_offline_device_proofs_account;
DROP TABLE IF EXISTS offline_device_proofs;
ALTER TABLE account_sessions DROP COLUMN csrf_token;
