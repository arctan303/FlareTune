-- Drop retired catalog.artistLinks sync triggers (superseded by artist_groups
-- in 0012_artist_groups.sql) and the unused member_play_event_ranges table.
DROP TRIGGER IF EXISTS trg_catalog_sync_artist_links_insert;
DROP TRIGGER IF EXISTS trg_catalog_sync_artist_links_update;
DROP TRIGGER IF EXISTS trg_catalog_sync_artist_links_delete;
DROP TABLE IF EXISTS member_play_event_ranges;
