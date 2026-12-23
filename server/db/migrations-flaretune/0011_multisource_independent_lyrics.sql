-- Remove the legacy 0009 admission triggers: track admission is explicit in
-- application code now, so no SQLite trigger may create artists, contributors
-- or album links as a side effect of a track write.
DROP TRIGGER IF EXISTS trg_admit_known_album_insert;
DROP TRIGGER IF EXISTS trg_admit_known_album_update;
DROP TRIGGER IF EXISTS trg_admit_artists_insert;
DROP TRIGGER IF EXISTS trg_admit_artists_update;

-- Rebuild lyric_records without the tracks(id) foreign key. Lyrics are keyed
-- only by their globally unique track_id and every existing lyric row is kept.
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

-- Clean up legacy lyrics-only snapshot rows (cataloged_at IS NULL). Unreferenced
-- ghosts are deleted while their independent lyric rows remain. Any ghost that
-- is still referenced by member data is promoted to an admitted catalog row.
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
