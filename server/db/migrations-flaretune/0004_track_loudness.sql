ALTER TABLE tracks ADD COLUMN replaygain_track_db REAL;
ALTER TABLE tracks ADD COLUMN replaygain_track_peak REAL;

UPDATE tracks
SET replaygain_track_db = COALESCE(
      replaygain_track_db,
      (SELECT p.replaygain_track_db FROM track_audio_properties p WHERE p.track_id = tracks.id)
    ),
    replaygain_track_peak = COALESCE(
      replaygain_track_peak,
      (SELECT p.replaygain_track_peak FROM track_audio_properties p WHERE p.track_id = tracks.id)
    )
WHERE EXISTS (
  SELECT 1 FROM track_audio_properties p
  WHERE p.track_id = tracks.id
    AND (p.replaygain_track_db IS NOT NULL OR p.replaygain_track_peak IS NOT NULL)
);

DROP TRIGGER IF EXISTS trg_catalog_sync_track_update;

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_track_update AFTER UPDATE ON tracks
WHEN ((new.availability <> 'deleted'
      AND (new.source = 'local' OR (new.cataloged_at IS NOT NULL AND new.source_verified_at IS NOT NULL)))
   OR (old.availability <> 'deleted'
      AND (old.source = 'local' OR (old.cataloged_at IS NOT NULL AND old.source_verified_at IS NOT NULL))))
  AND (new.id, new.source, new.source_id, new.media_type, new.recording_version, new.title,
    new.artist_display, new.album_display, new.artist_id, new.album_id, new.track_number, new.disc_number,
    new.duration_sec, new.language, new.mime_type, new.file_size, new.media_ref, new.cover_ref,
    new.capabilities_json, new.availability, new.created_at, new.cataloged_at, new.source_verified_at IS NOT NULL,
    new.title_norm, new.artist_norm, new.album_norm, new.romanized_norm, new.search_grams,
    new.replaygain_track_db, new.replaygain_track_peak)
  IS NOT (old.id, old.source, old.source_id, old.media_type, old.recording_version, old.title,
    old.artist_display, old.album_display, old.artist_id, old.album_id, old.track_number, old.disc_number,
    old.duration_sec, old.language, old.mime_type, old.file_size, old.media_ref, old.cover_ref,
    old.capabilities_json, old.availability, old.created_at, old.cataloged_at, old.source_verified_at IS NOT NULL,
    old.title_norm, old.artist_norm, old.album_norm, old.romanized_norm, old.search_grams,
    old.replaygain_track_db, old.replaygain_track_peak)
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;
