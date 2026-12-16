-- A track keeps its existing first artist and optional release. Additional
-- performers are ordered independently of the album artist. No ID rewrite.
CREATE TABLE IF NOT EXISTS track_contributors (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 31),
  artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  PRIMARY KEY (track_id, position),
  UNIQUE (track_id, artist_id)
);
CREATE INDEX IF NOT EXISTS idx_contributors_artist ON track_contributors(artist_id, track_id);

-- Original source names remain in artists/albums. Aliases provide an indexed
-- lookup even after a display-name change and while an upstream is offline.
CREATE TABLE IF NOT EXISTS catalog_aliases (
  kind TEXT NOT NULL CHECK(kind IN ('artist','album')),
  entity_id TEXT NOT NULL,
  name TEXT NOT NULL,
  normalized TEXT NOT NULL,
  PRIMARY KEY (kind, entity_id, name)
);
CREATE INDEX IF NOT EXISTS idx_catalog_alias_lookup ON catalog_aliases(kind, normalized, entity_id);
CREATE INDEX IF NOT EXISTS idx_artists_identity_name ON artists(name_norm, source, id);
CREATE INDEX IF NOT EXISTS idx_albums_identity_name ON albums(title_norm, source, artist_id, year);
CREATE TABLE IF NOT EXISTS local_artist_defaults (
  name_norm TEXT PRIMARY KEY,
  artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS trg_artist_alias_delete AFTER DELETE ON artists BEGIN
  DELETE FROM catalog_aliases WHERE kind = 'artist' AND entity_id = old.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_album_alias_delete AFTER DELETE ON albums BEGIN
  DELETE FROM catalog_aliases WHERE kind = 'album' AND entity_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_admit_known_album_insert AFTER INSERT ON tracks
WHEN new.source = 'youtube' AND new.cataloged_at IS NOT NULL AND new.source_verified_at IS NOT NULL
  AND new.album_id IS NULL AND json_extract(new.metadata_json, '$.youtubeAlbumId') IS NOT NULL
BEGIN
  UPDATE tracks SET album_id = json_extract(new.metadata_json, '$.youtubeAlbumId')
  WHERE id = new.id AND album_id IS NULL AND EXISTS (
    SELECT 1 FROM albums WHERE source = 'youtube' AND id = 'alb_youtube_' || source_id
      AND id = json_extract(new.metadata_json, '$.youtubeAlbumId'));
END;
CREATE TRIGGER IF NOT EXISTS trg_admit_known_album_update AFTER UPDATE OF cataloged_at, metadata_json ON tracks
WHEN new.source = 'youtube' AND new.cataloged_at IS NOT NULL AND new.source_verified_at IS NOT NULL
  AND new.album_id IS NULL AND json_extract(new.metadata_json, '$.youtubeAlbumId') IS NOT NULL
BEGIN
  UPDATE tracks SET album_id = json_extract(new.metadata_json, '$.youtubeAlbumId')
  WHERE id = new.id AND album_id IS NULL AND EXISTS (
    SELECT 1 FROM albums WHERE source = 'youtube' AND id = 'alb_youtube_' || source_id
      AND id = json_extract(new.metadata_json, '$.youtubeAlbumId'));
END;

-- A lyrics snapshot may be verified before it enters the catalog. Register
-- provider identities only on admission, within the original write transaction.
CREATE TRIGGER IF NOT EXISTS trg_admit_artists_insert AFTER INSERT ON tracks
WHEN new.source = 'youtube' AND new.source_verified_at IS NOT NULL AND new.cataloged_at IS NOT NULL
  AND new.artist_id IS NULL AND json_array_length(new.metadata_json, '$.youtubeArtists') > 0
BEGIN
  INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, created_at, updated_at)
    SELECT json_extract(value, '$.id'), 'youtube', json_extract(value, '$.sourceId'), json_extract(value, '$.name'),
      json_extract(value, '$.normalized'), json_extract(value, '$.romanized'), json_extract(value, '$.grams'),
      new.cataloged_at, new.cataloged_at
    FROM json_each(new.metadata_json, '$.youtubeArtists')
    WHERE json_extract(value, '$.id') = 'art_youtube_' || json_extract(value, '$.sourceId')
    ON CONFLICT DO NOTHING;
  UPDATE tracks SET artist_id = (
    SELECT id FROM artists WHERE id = json_extract(new.metadata_json, '$.youtubeArtists[0].id')
      AND source = 'youtube' AND source_id = json_extract(new.metadata_json, '$.youtubeArtists[0].sourceId')
  ) WHERE id = new.id AND artist_id IS NULL;
  INSERT INTO track_contributors (track_id, position, artist_id)
    SELECT new.id, j.key, a.id FROM json_each(new.metadata_json, '$.youtubeArtists') j
    JOIN artists a ON a.id = json_extract(j.value, '$.id') AND a.source = 'youtube'
      AND a.source_id = json_extract(j.value, '$.sourceId')
    WHERE j.key BETWEEN 1 AND 31
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS trg_contributor_sync_insert AFTER INSERT ON track_contributors BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_contributor_sync_delete AFTER DELETE ON track_contributors BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_admit_artists_update AFTER UPDATE OF cataloged_at, metadata_json ON tracks
WHEN (old.cataloged_at IS NULL OR json_extract(old.metadata_json, '$.youtubeArtists') IS NOT json_extract(new.metadata_json, '$.youtubeArtists'))
  AND new.source = 'youtube' AND new.source_verified_at IS NOT NULL AND new.cataloged_at IS NOT NULL
  AND new.artist_id IS NULL AND json_array_length(new.metadata_json, '$.youtubeArtists') > 0
BEGIN
  INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, created_at, updated_at)
    SELECT json_extract(value, '$.id'), 'youtube', json_extract(value, '$.sourceId'), json_extract(value, '$.name'),
      json_extract(value, '$.normalized'), json_extract(value, '$.romanized'), json_extract(value, '$.grams'),
      new.cataloged_at, new.cataloged_at
    FROM json_each(new.metadata_json, '$.youtubeArtists')
    WHERE json_extract(value, '$.id') = 'art_youtube_' || json_extract(value, '$.sourceId')
    ON CONFLICT DO NOTHING;
  UPDATE tracks SET artist_id = (
    SELECT id FROM artists WHERE id = json_extract(new.metadata_json, '$.youtubeArtists[0].id')
      AND source = 'youtube' AND source_id = json_extract(new.metadata_json, '$.youtubeArtists[0].sourceId')
  ) WHERE id = new.id AND artist_id IS NULL;
  INSERT INTO track_contributors (track_id, position, artist_id)
    SELECT new.id, j.key, a.id FROM json_each(new.metadata_json, '$.youtubeArtists') j
    JOIN artists a ON a.id = json_extract(j.value, '$.id') AND a.source = 'youtube'
      AND a.source_id = json_extract(j.value, '$.sourceId')
    WHERE j.key BETWEEN 1 AND 31
    ON CONFLICT DO NOTHING;
END;
