CREATE TABLE IF NOT EXISTS catalog_sync (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (revision >= 1)
);

INSERT INTO catalog_sync (id, revision) VALUES (1, 1) ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS member_library_sync (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1)
) WITHOUT ROWID;

-- A verified external lyric snapshot stays outside the shared catalog until formally registered.
CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_track_insert AFTER INSERT ON tracks
WHEN new.availability <> 'deleted'
  AND (new.source = 'local' OR (new.cataloged_at IS NOT NULL AND new.source_verified_at IS NOT NULL))
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_track_update AFTER UPDATE ON tracks
WHEN ((new.availability <> 'deleted'
      AND (new.source = 'local' OR (new.cataloged_at IS NOT NULL AND new.source_verified_at IS NOT NULL)))
   OR (old.availability <> 'deleted'
      AND (old.source = 'local' OR (old.cataloged_at IS NOT NULL AND old.source_verified_at IS NOT NULL))))
  AND (new.id, new.source, new.source_id, new.media_type, new.recording_version, new.title,
    new.artist_display, new.album_display, new.artist_id, new.album_id, new.track_number, new.disc_number,
    new.duration_sec, new.language, new.mime_type, new.file_size, new.media_ref, new.cover_ref,
    new.capabilities_json, new.availability, new.created_at, new.cataloged_at, new.source_verified_at IS NOT NULL,
    new.title_norm, new.artist_norm, new.album_norm, new.romanized_norm, new.search_grams)
  IS NOT (old.id, old.source, old.source_id, old.media_type, old.recording_version, old.title,
    old.artist_display, old.album_display, old.artist_id, old.album_id, old.track_number, old.disc_number,
    old.duration_sec, old.language, old.mime_type, old.file_size, old.media_ref, old.cover_ref,
    old.capabilities_json, old.availability, old.created_at, old.cataloged_at, old.source_verified_at IS NOT NULL,
    old.title_norm, old.artist_norm, old.album_norm, old.romanized_norm, old.search_grams)
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_track_delete AFTER DELETE ON tracks
WHEN old.availability <> 'deleted'
  AND (old.source = 'local' OR (old.cataloged_at IS NOT NULL AND old.source_verified_at IS NOT NULL))
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_insert AFTER INSERT ON artists
WHEN new.source = 'local' OR new.cover_ref IS NOT NULL
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

-- Ignore artwork lookup leases and missed searches. Only a published photo changes the projection.
CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_update AFTER UPDATE ON artists
WHEN (new.id, new.source, new.source_id, new.name, new.name_norm, new.romanized_norm, new.search_grams, new.cover_ref,
    json_remove(new.metadata_json, '$.artistPhotos', '$.artworkRetryAfter'), json_extract(new.metadata_json, '$.artistPhotos.photo'))
  IS NOT (old.id, old.source, old.source_id, old.name, old.name_norm, old.romanized_norm, old.search_grams, old.cover_ref,
    json_remove(old.metadata_json, '$.artistPhotos', '$.artworkRetryAfter'), json_extract(old.metadata_json, '$.artistPhotos.photo'))
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_delete AFTER DELETE ON artists
WHEN old.source = 'local' OR old.cover_ref IS NOT NULL
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_album_insert AFTER INSERT ON albums
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_album_update AFTER UPDATE ON albums
WHEN (new.id, new.source, new.source_id, new.title, new.title_norm, new.romanized_norm, new.search_grams,
    new.artist_display, new.artist_id, new.year, new.cover_ref, new.metadata_json)
  IS NOT (old.id, old.source, old.source_id, old.title, old.title_norm, old.romanized_norm, old.search_grams,
    old.artist_display, old.artist_id, old.year, old.cover_ref, old.metadata_json)
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_album_delete AFTER DELETE ON albums
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_source_insert AFTER INSERT ON extensions
WHEN new.kind = 'source'
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_source_update AFTER UPDATE ON extensions
WHEN (old.kind = 'source' OR new.kind = 'source')
  AND (new.id, new.kind, new.enabled, new.epoch, new.status, new.config_json)
  IS NOT (old.id, old.kind, old.enabled, old.epoch, old.status, old.config_json)
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_source_delete AFTER DELETE ON extensions
WHEN old.kind = 'source'
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_links_insert AFTER INSERT ON instance_settings
WHEN new.key = 'catalog.artistLinks'
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_links_update AFTER UPDATE ON instance_settings
WHEN (old.key = 'catalog.artistLinks' OR new.key = 'catalog.artistLinks')
  AND (new.key, new.value_json) IS NOT (old.key, old.value_json)
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_links_delete AFTER DELETE ON instance_settings
WHEN old.key = 'catalog.artistLinks'
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;

-- Playlist item operations update the parent revision in the same transaction. Source writers
-- must keep that contract so whole-playlist edits do not write sync state per song.
CREATE TRIGGER IF NOT EXISTS trg_library_sync_playlist_insert AFTER INSERT ON member_playlists
BEGIN
  INSERT INTO member_library_sync (account_id, revision) VALUES (new.account_id, 1)
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_sync_playlist_update AFTER UPDATE ON member_playlists
WHEN (new.id, new.account_id, new.kind, new.name, new.description, new.cover_ref, new.revision, new.created_at)
  IS NOT (old.id, old.account_id, old.kind, old.name, old.description, old.cover_ref, old.revision, old.created_at)
BEGIN
  INSERT INTO member_library_sync (account_id, revision) VALUES (new.account_id, 1)
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
  INSERT INTO member_library_sync (account_id, revision) SELECT old.account_id, 1 WHERE old.account_id <> new.account_id
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_sync_playlist_delete AFTER DELETE ON member_playlists
BEGIN
  INSERT INTO member_library_sync (account_id, revision) SELECT account_id, 1 FROM accounts WHERE account_id = old.account_id
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_sync_layout_insert AFTER INSERT ON member_library_refs
BEGIN
  INSERT INTO member_library_sync (account_id, revision) VALUES (new.account_id, 1)
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_sync_layout_update AFTER UPDATE ON member_library_refs
WHEN (new.account_id, new.ref_type, new.ref_id, new.sort_order, new.metadata_json, new.created_at)
  IS NOT (old.account_id, old.ref_type, old.ref_id, old.sort_order, old.metadata_json, old.created_at)
BEGIN
  INSERT INTO member_library_sync (account_id, revision) VALUES (new.account_id, 1)
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
  INSERT INTO member_library_sync (account_id, revision) SELECT old.account_id, 1 WHERE old.account_id <> new.account_id
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_sync_layout_delete AFTER DELETE ON member_library_refs
BEGIN
  INSERT INTO member_library_sync (account_id, revision) SELECT account_id, 1 FROM accounts WHERE account_id = old.account_id
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;

-- Account images become visible only through the selected cover slot of an owned regular playlist.
CREATE TRIGGER IF NOT EXISTS trg_library_sync_cover_insert AFTER INSERT ON instance_settings
WHEN new.key GLOB 'account.playlist.slot.*'
BEGIN
  INSERT INTO member_library_sync (account_id, revision)
  SELECT account_id, 1 FROM member_playlists WHERE id = substr(new.key, length('account.playlist.slot.') + 1)
    AND account_id = new.updated_by AND kind = 'regular'
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_sync_cover_update AFTER UPDATE ON instance_settings
WHEN (old.key GLOB 'account.playlist.slot.*' OR new.key GLOB 'account.playlist.slot.*')
  AND (new.key, new.updated_by, new.value_json, new.revision) IS NOT (old.key, old.updated_by, old.value_json, old.revision)
BEGIN
  INSERT INTO member_library_sync (account_id, revision)
  SELECT account_id, 1 FROM member_playlists WHERE kind = 'regular' AND (
    (new.key GLOB 'account.playlist.slot.*' AND id = substr(new.key, length('account.playlist.slot.') + 1) AND account_id = new.updated_by)
    OR (old.key GLOB 'account.playlist.slot.*' AND id = substr(old.key, length('account.playlist.slot.') + 1) AND account_id = old.updated_by))
  GROUP BY account_id
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_library_sync_cover_delete AFTER DELETE ON instance_settings
WHEN old.key GLOB 'account.playlist.slot.*'
BEGIN
  INSERT INTO member_library_sync (account_id, revision)
  SELECT account_id, 1 FROM member_playlists WHERE id = substr(old.key, length('account.playlist.slot.') + 1)
    AND account_id = old.updated_by AND kind = 'regular'
  ON CONFLICT(account_id) DO UPDATE SET revision = revision + 1;
END;
