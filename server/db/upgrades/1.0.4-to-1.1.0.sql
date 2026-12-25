-- FlareTune 1.0.4 -> 1.1.0 cross-generation upgrade reference script.
--
-- IMPORTANT:
-- Do NOT blindly replay this file against a running instance without backing up D1 first.
-- The authoritative, idempotent, probe-guarded upgrade flow is built into the v1.1.0
-- Worker at:
--   GET  /api/instance/upgrade/status   (Header: X-FlareTune-Setup-Secret)
--   POST /api/instance/upgrade/step     (Header: X-FlareTune-Setup-Secret)
-- Recommended path: use FlareTune Manager's guided one-click upgrade wizard, which
-- backs up D1, migrates legacy R2 artist photos to fixed keys ('current'), deploys
-- the prebuilt v1.1.0 bundle, and runs all 5 idempotent steps automatically.
--
-- Note on SQLite/D1 idempotency:
-- - `ALTER TABLE account_sessions DROP COLUMN csrf_token` fails if re-executed after
--   the column is already dropped. The Worker upgrade step `drop_csrf_column` checks
--   `PRAGMA table_info(account_sessions)` before executing it.
-- - Rebuilding `lyric_records` is only executed by `schema_and_groups` when
--   `PRAGMA foreign_key_list(lyric_records)` still reports a foreign key.
-- - Legacy R2 artist photos (`$.artistPhotos.photo.ref <> 'current'`) should be copied
--   to `<prefix>/artist-photos/<artistId>` by FlareTune Manager BEFORE running
--   `clear_unmigrated_legacy_photos`, which resets any unmigrated legacy photo ref to
--   null so the v1.1.0 runtime can re-match automatically instead of returning 404.

-- ============================================================================
-- Step 1: schema_and_groups
-- ============================================================================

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

DELETE FROM extensions WHERE id = 'xiaomi' AND kind = 'output';
DROP TABLE IF EXISTS xiaomi_connections;

DROP TRIGGER IF EXISTS trg_admit_known_album_insert;
DROP TRIGGER IF EXISTS trg_admit_known_album_update;
DROP TRIGGER IF EXISTS trg_admit_artists_insert;
DROP TRIGGER IF EXISTS trg_admit_artists_update;
DROP TRIGGER IF EXISTS trg_catalog_sync_artist_links_insert;
DROP TRIGGER IF EXISTS trg_catalog_sync_artist_links_update;
DROP TRIGGER IF EXISTS trg_catalog_sync_artist_links_delete;
DROP TRIGGER IF EXISTS trg_library_sync_cover_insert;
DROP TRIGGER IF EXISTS trg_library_sync_cover_update;
DROP TRIGGER IF EXISTS trg_library_sync_cover_delete;

DROP TABLE IF EXISTS member_play_event_ranges;
DROP INDEX IF EXISTS idx_offline_device_proofs_account;
DROP TABLE IF EXISTS offline_device_proofs;

-- Rebuild lyric_records without tracks(id) FK (run only if FK still exists).
DROP TABLE IF EXISTS lyric_records_independent;
CREATE TABLE lyric_records_independent (
  track_id TEXT PRIMARY KEY,
  recording_version TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','not_found','instrumental')),
  source TEXT,
  r2_key TEXT,
  r2_etag TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  has_translation INTEGER NOT NULL DEFAULT 0 CHECK (has_translation IN (0, 1)),
  retry_after TEXT,
  updated_at TEXT NOT NULL
);
INSERT INTO lyric_records_independent (
  track_id, recording_version, status, source, r2_key, r2_etag, revision, has_translation, retry_after, updated_at
)
SELECT track_id, recording_version, status, source, r2_key, r2_etag, revision, has_translation, retry_after, updated_at
FROM lyric_records;
DROP TABLE lyric_records;
ALTER TABLE lyric_records_independent RENAME TO lyric_records;

DELETE FROM tracks
WHERE source <> 'local' AND cataloged_at IS NULL AND source_verified_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM member_playlist_items p WHERE p.track_id = tracks.id)
  AND NOT EXISTS (SELECT 1 FROM member_play_events e WHERE e.track_id = tracks.id)
  AND NOT EXISTS (SELECT 1 FROM member_track_plays p WHERE p.track_id = tracks.id)
  AND NOT EXISTS (SELECT 1 FROM member_history h WHERE h.kind = 'track' AND h.item_id = tracks.id)
  AND NOT EXISTS (SELECT 1 FROM member_playback_checkpoint c
    WHERE c.track_id = tracks.id OR EXISTS (SELECT 1 FROM json_each(c.queue_track_ids_json) WHERE value = tracks.id));

UPDATE tracks
SET cataloged_at = source_verified_at
WHERE source <> 'local' AND cataloged_at IS NULL AND source_verified_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS artist_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL DEFAULT '',
  romanized_norm TEXT NOT NULL DEFAULT '',
  search_grams TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artist_groups_name_norm ON artist_groups(name_norm, id);

CREATE TABLE IF NOT EXISTS artist_group_members (
  group_id TEXT NOT NULL REFERENCES artist_groups(id) ON DELETE CASCADE,
  artist_id TEXT NOT NULL UNIQUE REFERENCES artists(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  PRIMARY KEY (group_id, artist_id)
);
CREATE INDEX IF NOT EXISTS idx_artist_group_members_group ON artist_group_members(group_id, position);
CREATE INDEX IF NOT EXISTS idx_artist_group_members_artist ON artist_group_members(artist_id);

CREATE VIRTUAL TABLE IF NOT EXISTS artist_groups_fts USING fts5(
  name_norm, romanized_norm, search_grams, content='artist_groups', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_artist_groups_fts_insert AFTER INSERT ON artist_groups BEGIN
  INSERT INTO artist_groups_fts(rowid, name_norm, romanized_norm, search_grams)
  VALUES (new.rowid, new.name_norm, new.romanized_norm, new.search_grams);
END;

CREATE TRIGGER IF NOT EXISTS trg_artist_groups_fts_delete AFTER DELETE ON artist_groups BEGIN
  INSERT INTO artist_groups_fts(artist_groups_fts, rowid, name_norm, romanized_norm, search_grams)
  VALUES ('delete', old.rowid, old.name_norm, old.romanized_norm, old.search_grams);
END;

CREATE TRIGGER IF NOT EXISTS trg_artist_groups_fts_update AFTER UPDATE OF name_norm, romanized_norm, search_grams ON artist_groups BEGIN
  INSERT INTO artist_groups_fts(artist_groups_fts, rowid, name_norm, romanized_norm, search_grams)
  VALUES ('delete', old.rowid, old.name_norm, old.romanized_norm, old.search_grams);
  INSERT INTO artist_groups_fts(rowid, name_norm, romanized_norm, search_grams)
  VALUES (new.rowid, new.name_norm, new.romanized_norm, new.search_grams);
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_insert AFTER INSERT ON artist_groups BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

DROP TRIGGER IF EXISTS trg_catalog_sync_artist_update;
CREATE TRIGGER trg_catalog_sync_artist_update AFTER UPDATE ON artists
WHEN (new.id, new.source, new.source_id, new.name, new.name_norm, new.romanized_norm, new.search_grams, new.cover_ref,
    json_remove(new.metadata_json, '$.artistPhotos', '$.artworkRetryAfter'),
    COALESCE(json_extract(new.metadata_json, '$.artistPhotos.revision'), 0),
    json_extract(new.metadata_json, '$.artistPhotos.photo'))
  IS NOT (old.id, old.source, old.source_id, old.name, old.name_norm, old.romanized_norm, old.search_grams, old.cover_ref,
    json_remove(old.metadata_json, '$.artistPhotos', '$.artworkRetryAfter'),
    COALESCE(json_extract(old.metadata_json, '$.artistPhotos.revision'), 0),
    json_extract(old.metadata_json, '$.artistPhotos.photo'))
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

DROP TRIGGER IF EXISTS trg_catalog_sync_artist_group_update;
CREATE TRIGGER trg_catalog_sync_artist_group_update AFTER UPDATE ON artist_groups
WHEN (new.id, new.name, new.name_norm, new.romanized_norm, new.search_grams,
    json_remove(new.metadata_json, '$.artistPhotos', '$.artworkRetryAfter'),
    COALESCE(json_extract(new.metadata_json, '$.artistPhotos.revision'), 0),
    json_extract(new.metadata_json, '$.artistPhotos.photo'))
  IS NOT (old.id, old.name, old.name_norm, old.romanized_norm, old.search_grams,
    json_remove(old.metadata_json, '$.artistPhotos', '$.artworkRetryAfter'),
    COALESCE(json_extract(old.metadata_json, '$.artistPhotos.revision'), 0),
    json_extract(old.metadata_json, '$.artistPhotos.photo'))
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_delete AFTER DELETE ON artist_groups BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_member_insert AFTER INSERT ON artist_group_members BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_member_update AFTER UPDATE ON artist_group_members
WHEN (new.group_id, new.artist_id, new.position) IS NOT (old.group_id, old.artist_id, old.position) BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_member_delete AFTER DELETE ON artist_group_members BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE INDEX IF NOT EXISTS idx_tracks_cataloged_external_browse ON tracks(availability, cataloged_at DESC, id)
  WHERE source <> 'local' AND cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL;

INSERT INTO instance_settings (key, value_json, revision, updated_at)
SELECT 'catalog.artistGroups', '{}', MAX(1, revision), updated_at
FROM instance_settings WHERE key = 'catalog.artistLinks'
ON CONFLICT(key) DO NOTHING;

-- Migrate legacy catalog.artistLinks into artist_groups and artist_group_members
-- (The Worker step normalizes name_norm/romanized_norm/search_grams using groupSearchFields()).

-- ============================================================================
-- Step 2: backfill_media_refs
-- ============================================================================

UPDATE accounts
SET avatar_ref = (
  SELECT json_extract(s.value_json, '$')
  FROM instance_settings s
  WHERE s.key = 'account.avatar.slot.' || accounts.account_id
    AND json_type(s.value_json) = 'text'
)
WHERE (avatar_ref IS NULL OR TRIM(avatar_ref) = '')
  AND EXISTS (
    SELECT 1 FROM instance_settings s
    WHERE s.key = 'account.avatar.slot.' || accounts.account_id
      AND json_type(s.value_json) = 'text'
  );

UPDATE member_playlists
SET cover_ref = (
  SELECT json_extract(s.value_json, '$')
  FROM instance_settings s
  WHERE s.key = 'account.playlist.slot.' || member_playlists.id
    AND json_type(s.value_json) = 'text'
)
WHERE (cover_ref IS NULL OR TRIM(cover_ref) = '')
  AND EXISTS (
    SELECT 1 FROM instance_settings s
    WHERE s.key = 'account.playlist.slot.' || member_playlists.id
      AND json_type(s.value_json) = 'text'
  );

DELETE FROM instance_settings
WHERE key GLOB 'account.avatar.slot.*'
   OR key GLOB 'account.playlist.slot.*'
   OR key GLOB 'account.avatar.draft.*'
   OR key GLOB 'account.playlist.draft.*'
   OR key GLOB 'account.avatar.image.*'
   OR key GLOB 'account.playlist.image.*';

-- ============================================================================
-- Step 3: clear_unmigrated_legacy_photos
-- ============================================================================

UPDATE artists
SET metadata_json = json_remove(
  json_set(metadata_json, '$.artistPhotos.photo', json('null')),
  '$.artistPhotos.retryAfter',
  '$.artistPhotos.autoMatchVersion'
)
WHERE json_extract(metadata_json, '$.artistPhotos.photo') IS NOT NULL
  AND COALESCE(json_extract(metadata_json, '$.artistPhotos.photo.ref'), '') <> 'current';

-- ============================================================================
-- Step 4: drop_csrf_column (probe PRAGMA table_info(account_sessions) first!)
-- ============================================================================

ALTER TABLE account_sessions DROP COLUMN csrf_token;

-- ============================================================================
-- Step 5: finalize_version
-- ============================================================================

UPDATE ft_instance
SET schema_version = 2,
    revision = revision + 1
WHERE id = 1;
