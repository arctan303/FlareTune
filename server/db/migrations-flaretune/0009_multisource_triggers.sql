-- Generalize external track admission triggers to any non-local source while
-- preserving full compatibility with legacy youtubeAlbumId / youtubeArtists
-- metadata fields. No table schema or existing rows are modified.

DROP TRIGGER IF EXISTS trg_admit_known_album_insert;
CREATE TRIGGER trg_admit_known_album_insert AFTER INSERT ON tracks
WHEN new.source <> 'local' AND new.cataloged_at IS NOT NULL AND new.source_verified_at IS NOT NULL
  AND new.album_id IS NULL
  AND COALESCE(json_extract(new.metadata_json, '$.providerAlbumId'), json_extract(new.metadata_json, '$.youtubeAlbumId')) IS NOT NULL
BEGIN
  UPDATE tracks
  SET album_id = COALESCE(json_extract(new.metadata_json, '$.providerAlbumId'), json_extract(new.metadata_json, '$.youtubeAlbumId'))
  WHERE id = new.id AND album_id IS NULL AND EXISTS (
    SELECT 1 FROM albums WHERE source = new.source AND id = 'alb_' || new.source || '_' || source_id
      AND id = COALESCE(json_extract(new.metadata_json, '$.providerAlbumId'), json_extract(new.metadata_json, '$.youtubeAlbumId')));
END;

DROP TRIGGER IF EXISTS trg_admit_known_album_update;
CREATE TRIGGER trg_admit_known_album_update AFTER UPDATE OF cataloged_at, metadata_json ON tracks
WHEN new.source <> 'local' AND new.cataloged_at IS NOT NULL AND new.source_verified_at IS NOT NULL
  AND new.album_id IS NULL
  AND COALESCE(json_extract(new.metadata_json, '$.providerAlbumId'), json_extract(new.metadata_json, '$.youtubeAlbumId')) IS NOT NULL
BEGIN
  UPDATE tracks
  SET album_id = COALESCE(json_extract(new.metadata_json, '$.providerAlbumId'), json_extract(new.metadata_json, '$.youtubeAlbumId'))
  WHERE id = new.id AND album_id IS NULL AND EXISTS (
    SELECT 1 FROM albums WHERE source = new.source AND id = 'alb_' || new.source || '_' || source_id
      AND id = COALESCE(json_extract(new.metadata_json, '$.providerAlbumId'), json_extract(new.metadata_json, '$.youtubeAlbumId')));
END;

DROP TRIGGER IF EXISTS trg_admit_artists_insert;
CREATE TRIGGER trg_admit_artists_insert AFTER INSERT ON tracks
WHEN new.source <> 'local' AND new.source_verified_at IS NOT NULL AND new.cataloged_at IS NOT NULL
  AND new.artist_id IS NULL
  AND json_valid(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')))
  AND json_array_length(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists'))) > 0
BEGIN
  INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, created_at, updated_at)
    SELECT json_extract(value, '$.id'), new.source, json_extract(value, '$.sourceId'), json_extract(value, '$.name'),
      json_extract(value, '$.normalized'), json_extract(value, '$.romanized'), json_extract(value, '$.grams'),
      new.cataloged_at, new.cataloged_at
    FROM json_each(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')))
    WHERE json_extract(value, '$.id') = 'art_' || new.source || '_' || json_extract(value, '$.sourceId')
    ON CONFLICT DO NOTHING;
  UPDATE tracks SET artist_id = (
    SELECT id FROM artists
    WHERE id = json_extract(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')), '$[0].id')
      AND source = new.source
      AND source_id = json_extract(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')), '$[0].sourceId')
  ) WHERE id = new.id AND artist_id IS NULL;
  INSERT INTO track_contributors (track_id, position, artist_id)
    SELECT new.id, j.key, a.id
    FROM json_each(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists'))) j
    JOIN artists a ON a.id = json_extract(j.value, '$.id') AND a.source = new.source
      AND a.source_id = json_extract(j.value, '$.sourceId')
    WHERE j.key BETWEEN 1 AND 31
    ON CONFLICT DO NOTHING;
END;

DROP TRIGGER IF EXISTS trg_admit_artists_update;
CREATE TRIGGER trg_admit_artists_update AFTER UPDATE OF cataloged_at, metadata_json ON tracks
WHEN (old.cataloged_at IS NULL OR COALESCE(json_extract(old.metadata_json, '$.providerArtists'), json_extract(old.metadata_json, '$.youtubeArtists')) IS NOT COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')))
  AND new.source <> 'local' AND new.source_verified_at IS NOT NULL AND new.cataloged_at IS NOT NULL
  AND new.artist_id IS NULL
  AND json_valid(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')))
  AND json_array_length(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists'))) > 0
BEGIN
  INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, created_at, updated_at)
    SELECT json_extract(value, '$.id'), new.source, json_extract(value, '$.sourceId'), json_extract(value, '$.name'),
      json_extract(value, '$.normalized'), json_extract(value, '$.romanized'), json_extract(value, '$.grams'),
      new.cataloged_at, new.cataloged_at
    FROM json_each(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')))
    WHERE json_extract(value, '$.id') = 'art_' || new.source || '_' || json_extract(value, '$.sourceId')
    ON CONFLICT DO NOTHING;
  UPDATE tracks SET artist_id = (
    SELECT id FROM artists
    WHERE id = json_extract(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')), '$[0].id')
      AND source = new.source
      AND source_id = json_extract(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists')), '$[0].sourceId')
  ) WHERE id = new.id AND artist_id IS NULL;
  INSERT INTO track_contributors (track_id, position, artist_id)
    SELECT new.id, j.key, a.id
    FROM json_each(COALESCE(json_extract(new.metadata_json, '$.providerArtists'), json_extract(new.metadata_json, '$.youtubeArtists'))) j
    JOIN artists a ON a.id = json_extract(j.value, '$.id') AND a.source = new.source
      AND a.source_id = json_extract(j.value, '$.sourceId')
    WHERE j.key BETWEEN 1 AND 31
    ON CONFLICT DO NOTHING;
END;
