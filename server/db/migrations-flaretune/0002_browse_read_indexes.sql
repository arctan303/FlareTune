CREATE INDEX IF NOT EXISTS idx_tracks_browse_language_created ON tracks(
  availability,
  (CASE WHEN language IN ('zh', 'en', 'ja', 'ko', 'instrumental') THEN language ELSE 'other' END),
  created_at DESC,
  id ASC
) WHERE source = 'local' OR (cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_tracks_browse_language_oldest ON tracks(
  availability,
  (CASE WHEN language IN ('zh', 'en', 'ja', 'ko', 'instrumental') THEN language ELSE 'other' END),
  created_at ASC,
  id ASC
) WHERE source = 'local' OR (cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_tracks_browse_avail_oldest ON tracks(availability, created_at ASC, id ASC)
  WHERE source = 'local' OR (cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_tracks_browse_recently_added ON tracks(
  availability,
  (CASE WHEN source = 'local' THEN created_at ELSE cataloged_at END) DESC,
  id ASC
) WHERE source = 'local' OR (cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL);
