-- Standalone aggregate artist groups replace the legacy catalog.artistLinks
-- JSON map. A single-source artist belongs to at most one group.
CREATE TABLE IF NOT EXISTS artist_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL DEFAULT '',
  romanized_norm TEXT NOT NULL DEFAULT '',
  search_grams TEXT NOT NULL DEFAULT '',
  cover_ref TEXT,
  cover_source_artist_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artist_groups_name_norm ON artist_groups(name_norm, id);
CREATE INDEX IF NOT EXISTS idx_artist_groups_cover_source ON artist_groups(cover_source_artist_id);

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

CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_update AFTER UPDATE ON artist_groups
WHEN (new.id, new.name, new.name_norm, new.romanized_norm, new.search_grams, new.cover_ref, new.cover_source_artist_id, new.metadata_json)
  IS NOT (old.id, old.name, old.name_norm, old.romanized_norm, old.search_grams, old.cover_ref, old.cover_source_artist_id, old.metadata_json) BEGIN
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

-- Keep the group revision monotonic with the legacy link revision so history
-- and opaque pagination cursors survive the upgrade.
INSERT INTO instance_settings (key, value_json, revision, updated_at)
SELECT 'catalog.artistGroups', '{}', MAX(1, revision), updated_at
FROM instance_settings WHERE key = 'catalog.artistLinks'
ON CONFLICT(key) DO NOTHING;

-- Migrate every legacy member->primary link into a standalone group. The
-- original instance_settings row is kept intact as a lossless snapshot.
WITH RECURSIVE pairs(k, v) AS (
  SELECT CAST(json_each.key AS TEXT), CAST(json_each.value AS TEXT)
  FROM instance_settings, json_each(instance_settings.value_json)
  WHERE instance_settings.key = 'catalog.artistLinks'
    AND json_valid(instance_settings.value_json)
    AND json_type(instance_settings.value_json) = 'object'
), resolved(k, root, depth) AS (
  SELECT k, v, 0 FROM pairs WHERE k <> v
  UNION ALL
  SELECT r.k, p.v, r.depth + 1 FROM resolved r JOIN pairs p ON p.k = r.root
  WHERE r.depth < 16 AND p.k <> p.v
), final(k, root) AS (
  SELECT r.k, r.root FROM resolved r
  WHERE r.depth = (SELECT MAX(r2.depth) FROM resolved r2 WHERE r2.k = r.k)
    AND NOT EXISTS (SELECT 1 FROM pairs p WHERE p.k = r.root)
), memberships(root, artist_id) AS (
  SELECT DISTINCT root, root FROM final
  UNION
  SELECT root, k FROM final
), legacy_roots AS MATERIALIZED (
  SELECT DISTINCT m.root FROM memberships m JOIN artists a ON a.id = m.root
  WHERE NOT EXISTS (SELECT 1 FROM artist_groups g
    WHERE json_extract(g.metadata_json, '$.migratedFrom') = 'catalog.artistLinks')
), legacy_groups AS MATERIALIZED (
  SELECT r.root,
    'art_grp_' || lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
      substr(lower(hex(randomblob(2))), 2) || '-' ||
      substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
      lower(hex(randomblob(6))) AS id
  FROM legacy_roots r
)
INSERT INTO artist_groups (id, name, name_norm, romanized_norm, search_grams, cover_ref,
  cover_source_artist_id, metadata_json, created_at, updated_at)
SELECT g.id,
  COALESCE(NULLIF(json_extract(a.metadata_json, '$.displayName'), ''), a.name),
  lower(trim(COALESCE(NULLIF(json_extract(a.metadata_json, '$.displayName'), ''), a.name))),
  a.romanized_norm,
  a.search_grams,
  NULL,
  a.id,
  json_object('migratedFrom', 'catalog.artistLinks', 'migratedRoot', m.root,
    'anchorArtistId', m.root, 'aliases', json('[]')),
  COALESCE(s.updated_at, a.created_at, '1970-01-01T00:00:00.000Z'),
  COALESCE(s.updated_at, a.updated_at, '1970-01-01T00:00:00.000Z')
FROM legacy_groups g
JOIN memberships m ON m.root = g.root AND m.artist_id = g.root
JOIN artists a ON a.id = g.root
LEFT JOIN instance_settings s ON s.key = 'catalog.artistLinks';

WITH RECURSIVE pairs(k, v) AS (
  SELECT CAST(json_each.key AS TEXT), CAST(json_each.value AS TEXT)
  FROM instance_settings, json_each(instance_settings.value_json)
  WHERE instance_settings.key = 'catalog.artistLinks'
    AND json_valid(instance_settings.value_json)
    AND json_type(instance_settings.value_json) = 'object'
), resolved(k, root, depth) AS (
  SELECT k, v, 0 FROM pairs WHERE k <> v
  UNION ALL
  SELECT r.k, p.v, r.depth + 1 FROM resolved r JOIN pairs p ON p.k = r.root
  WHERE r.depth < 16 AND p.k <> p.v
), final(k, root) AS (
  SELECT r.k, r.root FROM resolved r
  WHERE r.depth = (SELECT MAX(r2.depth) FROM resolved r2 WHERE r2.k = r.k)
    AND NOT EXISTS (SELECT 1 FROM pairs p WHERE p.k = r.root)
), memberships(root, artist_id) AS (
  SELECT DISTINCT root, root FROM final
  UNION
  SELECT root, k FROM final
)
INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
SELECT g.id, m.artist_id,
  ROW_NUMBER() OVER (PARTITION BY g.id ORDER BY CASE WHEN m.artist_id = m.root THEN 0 ELSE 1 END, m.artist_id) - 1,
  COALESCE(s.updated_at, g.created_at)
FROM memberships m
JOIN artists a ON a.id = m.artist_id
JOIN artist_groups g ON json_extract(g.metadata_json, '$.migratedRoot') = m.root
  AND json_extract(g.metadata_json, '$.migratedFrom') = 'catalog.artistLinks'
LEFT JOIN instance_settings s ON s.key = 'catalog.artistLinks'
WHERE NOT EXISTS (SELECT 1 FROM artist_group_members x WHERE x.artist_id = m.artist_id);
