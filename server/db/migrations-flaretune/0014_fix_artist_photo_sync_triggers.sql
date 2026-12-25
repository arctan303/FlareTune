-- Fix artist and artist_group catalog_sync triggers:
-- 1. Include COALESCE($.artistPhotos.revision, 0) so same-dimension photo overwrites bump catalog_sync
--    while first-time visit leases (missing revision -> 0) do not trigger false updates.
-- 2. Exclude $.artistPhotos.retryAfter and autoMatchVersion on artist_groups so
--    no-match visit leases do not invalidate the whole site catalog cache.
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
