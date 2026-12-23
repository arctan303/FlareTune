-- Seed the native KuGou Music external source extension row idempotently.
-- Note: extensions.status is constrained to ('disabled','ready','auth_expired','error');
-- unconfigured state is derived by the KuGou admin/status layer when no credentials are stored.
INSERT OR IGNORE INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by)
VALUES (
  'kugou',
  'source',
  0,
  '0',
  'disabled',
  '{"preferredQuality":"flac"}',
  1,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  'system'
);
