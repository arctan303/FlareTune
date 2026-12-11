CREATE TABLE IF NOT EXISTS member_playback_checkpoint (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  position_sec REAL NOT NULL DEFAULT 0 CHECK (position_sec >= 0),
  queue_track_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(queue_track_ids_json)),
  queue_index INTEGER NOT NULL DEFAULT 0 CHECK (queue_index >= 0),
  device_id TEXT NOT NULL DEFAULT '',
  device_label TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) WITHOUT ROWID;
