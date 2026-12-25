import { ARTIST_PHOTO_FIXED_REF } from '../../utils/artistPhotoPath.js';
import { GROUP_REVISION_KEY, groupSearchFields, newGroupId } from '../artistGroups.js';
import {
  InstanceRequestError,
  invalidateFreshInstanceCache,
  REQUIRED_DB_VERSION,
  SERVER_VERSION,
  TARGET_SCHEMA_VERSION,
} from '../freshAuth.js';

export const UPGRADE_STEPS = Object.freeze([
  'schema_and_groups',
  'backfill_media_refs',
  'clear_unmigrated_legacy_photos',
  'drop_csrf_column',
  'finalize_version',
]);

const ACCOUNT_IMAGE_ID_PATTERN = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;

const RETIRED_TRIGGERS = Object.freeze([
  'trg_admit_known_album_insert',
  'trg_admit_known_album_update',
  'trg_admit_artists_insert',
  'trg_admit_artists_update',
  'trg_catalog_sync_artist_links_insert',
  'trg_catalog_sync_artist_links_update',
  'trg_catalog_sync_artist_links_delete',
  'trg_library_sync_cover_insert',
  'trg_library_sync_cover_update',
  'trg_library_sync_cover_delete',
]);

const LEGACY_MEDIA_SETTINGS_WHERE = `key GLOB 'account.avatar.slot.*'
  OR key GLOB 'account.playlist.slot.*'
  OR key GLOB 'account.avatar.draft.*'
  OR key GLOB 'account.playlist.draft.*'
  OR key GLOB 'account.avatar.image.*'
  OR key GLOB 'account.playlist.image.*'`;

const ARTIST_GROUPS_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS artist_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL DEFAULT '',
    romanized_norm TEXT NOT NULL DEFAULT '',
    search_grams TEXT NOT NULL DEFAULT '',
    metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_artist_groups_name_norm ON artist_groups(name_norm, id)`,
  `CREATE TABLE IF NOT EXISTS artist_group_members (
    group_id TEXT NOT NULL REFERENCES artist_groups(id) ON DELETE CASCADE,
    artist_id TEXT NOT NULL UNIQUE REFERENCES artists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL,
    PRIMARY KEY (group_id, artist_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_artist_group_members_group ON artist_group_members(group_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_artist_group_members_artist ON artist_group_members(artist_id)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS artist_groups_fts USING fts5(
    name_norm, romanized_norm, search_grams, content='artist_groups', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
  )`,
  `CREATE TRIGGER IF NOT EXISTS trg_artist_groups_fts_insert AFTER INSERT ON artist_groups BEGIN
    INSERT INTO artist_groups_fts(rowid, name_norm, romanized_norm, search_grams)
    VALUES (new.rowid, new.name_norm, new.romanized_norm, new.search_grams);
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_artist_groups_fts_delete AFTER DELETE ON artist_groups BEGIN
    INSERT INTO artist_groups_fts(artist_groups_fts, rowid, name_norm, romanized_norm, search_grams)
    VALUES ('delete', old.rowid, old.name_norm, old.romanized_norm, old.search_grams);
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_artist_groups_fts_update AFTER UPDATE OF name_norm, romanized_norm, search_grams ON artist_groups BEGIN
    INSERT INTO artist_groups_fts(artist_groups_fts, rowid, name_norm, romanized_norm, search_grams)
    VALUES ('delete', old.rowid, old.name_norm, old.romanized_norm, old.search_grams);
    INSERT INTO artist_groups_fts(rowid, name_norm, romanized_norm, search_grams)
    VALUES (new.rowid, new.name_norm, new.romanized_norm, new.search_grams);
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_insert AFTER INSERT ON artist_groups BEGIN
    UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_delete AFTER DELETE ON artist_groups BEGIN
    UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_member_insert AFTER INSERT ON artist_group_members BEGIN
    UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_member_update AFTER UPDATE ON artist_group_members
  WHEN (new.group_id, new.artist_id, new.position) IS NOT (old.group_id, old.artist_id, old.position) BEGIN
    UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_catalog_sync_artist_group_member_delete AFTER DELETE ON artist_group_members BEGIN
    UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
  END`,
]);

const PHOTO_SYNC_TRIGGERS_0014 = Object.freeze([
  'DROP TRIGGER IF EXISTS trg_catalog_sync_artist_update',
  `CREATE TRIGGER trg_catalog_sync_artist_update AFTER UPDATE ON artists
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
  END`,
  'DROP TRIGGER IF EXISTS trg_catalog_sync_artist_group_update',
  `CREATE TRIGGER trg_catalog_sync_artist_group_update AFTER UPDATE ON artist_groups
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
  END`,
]);

const EXTERNAL_BROWSE_INDEX_DDL = `CREATE INDEX IF NOT EXISTS idx_tracks_cataloged_external_browse
  ON tracks(availability, cataloged_at DESC, id)
  WHERE source <> 'local' AND cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL`;

async function queryCount(db, sql, bindings = []) {
  const row = await db.prepare(sql).bind(...bindings).first();
  return Number(row?.n ?? 0);
}

async function tableExists(db, name) {
  const row = await db.prepare("SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .bind(name).first();
  return Boolean(row?.found);
}

async function indexExists(db, name) {
  const row = await db.prepare("SELECT 1 AS found FROM sqlite_schema WHERE type = 'index' AND name = ?")
    .bind(name).first();
  return Boolean(row?.found);
}

async function hasAccountSessionsCsrfColumn(db) {
  const { results = [] } = await db.prepare('PRAGMA table_info(account_sessions)').all();
  return results.some(column => column?.name === 'csrf_token');
}

async function hasLyricRecordsForeignKey(db) {
  const { results = [] } = await db.prepare('PRAGMA foreign_key_list(lyric_records)').all();
  return results.length > 0;
}

function parseLegacyArtistLinkGroups(valueJson) {
  let parsed;
  try {
    parsed = JSON.parse(valueJson);
  } catch {
    return new Map();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
  const pairs = new Map();
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof key === 'string' && typeof value === 'string' && key && value && key !== value) {
      pairs.set(key, value);
    }
  }
  const byRoot = new Map();
  for (const memberId of pairs.keys()) {
    let current = memberId;
    const seen = new Set([current]);
    let depth = 0;
    while (pairs.has(current) && depth < 16) {
      const next = pairs.get(current);
      if (seen.has(next)) {
        current = null;
        break;
      }
      seen.add(next);
      current = next;
      depth += 1;
    }
    if (!current || pairs.has(current)) continue;
    let members = byRoot.get(current);
    if (!members) {
      members = new Set([current]);
      byRoot.set(current, members);
    }
    members.add(memberId);
  }
  return byRoot;
}

async function pendingLegacyArtistLinkRoots(db, hasArtistGroupsTable) {
  const setting = await db.prepare("SELECT value_json, revision, updated_at FROM instance_settings WHERE key = 'catalog.artistLinks'")
    .first();
  if (!setting?.value_json) return { setting: null, pending: [] };
  const groupsByRoot = parseLegacyArtistLinkGroups(setting.value_json);
  if (!groupsByRoot.size) return { setting, pending: [] };

  const allArtistIds = new Set();
  for (const members of groupsByRoot.values()) {
    for (const id of members) allArtistIds.add(id);
  }
  const { results: artistRows = [] } = await db.prepare(
    'SELECT id, name, metadata_json, created_at, updated_at FROM artists WHERE id IN (SELECT value FROM json_each(?))',
  ).bind(JSON.stringify([...allArtistIds])).all();
  const artistsById = new Map(artistRows.map(row => [row.id, row]));

  let existingMemberships = new Set();
  let migratedRoots = new Map();
  if (hasArtistGroupsTable) {
    const { results: memberRows = [] } = await db.prepare('SELECT artist_id FROM artist_group_members').all();
    existingMemberships = new Set(memberRows.map(row => row.artist_id));
    const { results: groupRows = [] } = await db.prepare(`SELECT id, json_extract(metadata_json, '$.migratedRoot') AS migrated_root
      FROM artist_groups WHERE json_extract(metadata_json, '$.migratedFrom') = 'catalog.artistLinks'`).all();
    migratedRoots = new Map(groupRows.filter(r => r.migrated_root).map(r => [r.migrated_root, r.id]));
  }

  const pending = [];
  for (const [rootId, memberSet] of groupsByRoot.entries()) {
    const rootArtist = artistsById.get(rootId);
    if (!rootArtist) continue;
    const existingMembers = [...memberSet].filter(id => artistsById.has(id));
    if (existingMembers.length < 2) continue;
    const unlinkedMembers = existingMembers.filter(id => !existingMemberships.has(id));
    if (!unlinkedMembers.length) continue;
    const existingGroupId = migratedRoots.get(rootId) ?? null;
    // Skip if another group already absorbed all non-root members and no root group exists.
    if (!existingGroupId && existingMembers.some(id => existingMemberships.has(id))) {
      continue;
    }
    pending.push({
      rootId,
      rootArtist,
      existingGroupId,
      memberIds: [rootId, ...existingMembers.filter(id => id !== rootId).sort()],
      unlinkedMembers,
    });
  }
  return { setting, pending };
}

export async function readUpgradeCounts(db, hasArtistGroupsTable) {
  const [accounts, tracks, member_playlists, lyric_records, artist_groups] = await Promise.all([
    queryCount(db, 'SELECT COUNT(*) AS n FROM accounts'),
    queryCount(db, 'SELECT COUNT(*) AS n FROM tracks'),
    queryCount(db, 'SELECT COUNT(*) AS n FROM member_playlists'),
    queryCount(db, 'SELECT COUNT(*) AS n FROM lyric_records'),
    hasArtistGroupsTable ? queryCount(db, 'SELECT COUNT(*) AS n FROM artist_groups') : Promise.resolve(0),
  ]);
  return { accounts, tracks, member_playlists, lyric_records, artist_groups };
}

export async function probeUpgradeState(db) {
  const [
    instanceRow,
    hasArtistGroupsTable,
    hasArtistGroupMembersTable,
    hasArtistGroupsFtsTable,
    hasExternalBrowseIndex,
    kugouRow,
    xiaomiRow,
    hasXiaomiTable,
    hasOfflineProofsTable,
    hasPlayEventRangesTable,
    retiredTriggerRows,
    photoSyncTriggerRows,
    hasLyricForeignKey,
    legacyGhostTrackCount,
    hasLegacyCsrfColumn,
    legacyAvatarSlotCount,
    legacyPlaylistCoverSlotCount,
    legacyMediaKeyCount,
    unmigratedLegacyPhotoCount,
    migratedCurrentPhotoCount,
  ] = await Promise.all([
    db.prepare('SELECT schema_version FROM ft_instance WHERE id = 1').first(),
    tableExists(db, 'artist_groups'),
    tableExists(db, 'artist_group_members'),
    tableExists(db, 'artist_groups_fts'),
    indexExists(db, 'idx_tracks_cataloged_external_browse'),
    db.prepare("SELECT 1 AS found FROM extensions WHERE id = 'kugou' AND kind = 'source'").first(),
    db.prepare("SELECT 1 AS found FROM extensions WHERE id = 'xiaomi'").first(),
    tableExists(db, 'xiaomi_connections'),
    tableExists(db, 'offline_device_proofs'),
    tableExists(db, 'member_play_event_ranges'),
    db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(RETIRED_TRIGGERS)).all(),
    db.prepare(`SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'
      AND name IN ('trg_catalog_sync_artist_update', 'trg_catalog_sync_artist_group_update')`).all(),
    hasLyricRecordsForeignKey(db),
    queryCount(db, "SELECT COUNT(*) AS n FROM tracks WHERE source <> 'local' AND cataloged_at IS NULL AND source_verified_at IS NOT NULL"),
    hasAccountSessionsCsrfColumn(db),
    queryCount(db, "SELECT COUNT(*) AS n FROM instance_settings WHERE key GLOB 'account.avatar.slot.*'"),
    queryCount(db, "SELECT COUNT(*) AS n FROM instance_settings WHERE key GLOB 'account.playlist.slot.*'"),
    queryCount(db, `SELECT COUNT(*) AS n FROM instance_settings WHERE ${LEGACY_MEDIA_SETTINGS_WHERE}`),
    queryCount(db, `SELECT COUNT(*) AS n FROM artists
      WHERE json_extract(metadata_json, '$.artistPhotos.photo') IS NOT NULL
        AND COALESCE(json_extract(metadata_json, '$.artistPhotos.photo.ref'), '') <> ?`, [ARTIST_PHOTO_FIXED_REF]),
    queryCount(db, `SELECT COUNT(*) AS n FROM artists
      WHERE json_extract(metadata_json, '$.artistPhotos.photo.ref') = ?`, [ARTIST_PHOTO_FIXED_REF]),
  ]);

  const { pending: pendingArtistLinkGroups } = await pendingLegacyArtistLinkRoots(db, hasArtistGroupsTable);
  const triggerSqlByName = new Map((photoSyncTriggerRows?.results ?? []).map(r => [r.name, r.sql || '']));
  const hasArtistPhotoSyncTriggers0014 =
    triggerSqlByName.get('trg_catalog_sync_artist_update')?.includes('artistPhotos.revision') === true
    && triggerSqlByName.get('trg_catalog_sync_artist_group_update')?.includes('artistPhotos.revision') === true;

  const schemaVersion = Number.isSafeInteger(instanceRow?.schema_version) ? instanceRow.schema_version : null;
  const schemaAndGroupsDone = hasArtistGroupsTable
    && hasArtistGroupMembersTable
    && hasArtistGroupsFtsTable
    && hasExternalBrowseIndex
    && Boolean(kugouRow?.found)
    && !xiaomiRow?.found
    && !hasXiaomiTable
    && !hasOfflineProofsTable
    && !hasPlayEventRangesTable
    && (retiredTriggerRows?.results?.length ?? 0) === 0
    && hasArtistPhotoSyncTriggers0014
    && !hasLyricForeignKey
    && legacyGhostTrackCount === 0
    && pendingArtistLinkGroups.length === 0;

  const backfillMediaRefsDone = legacyMediaKeyCount === 0;
  const clearLegacyPhotosDone = unmigratedLegacyPhotoCount === 0;
  const dropCsrfDone = !hasLegacyCsrfColumn;
  const allPrereqsDone = schemaAndGroupsDone && backfillMediaRefsDone && clearLegacyPhotosDone && dropCsrfDone;
  const finalizeVersionDone = allPrereqsDone && schemaVersion === TARGET_SCHEMA_VERSION;

  const steps = [
    { id: 'schema_and_groups', status: schemaAndGroupsDone ? 'done' : 'pending' },
    { id: 'backfill_media_refs', status: backfillMediaRefsDone ? 'done' : 'pending' },
    { id: 'clear_unmigrated_legacy_photos', status: clearLegacyPhotosDone ? 'done' : 'pending' },
    { id: 'drop_csrf_column', status: dropCsrfDone ? 'done' : 'pending' },
    { id: 'finalize_version', status: finalizeVersionDone ? 'done' : 'pending' },
  ];
  const nextStep = steps.find(step => step.status === 'pending')?.id ?? null;
  const counts = await readUpgradeCounts(db, hasArtistGroupsTable);

  return {
    schemaVersion,
    steps,
    nextStep,
    allPrereqsDone,
    completed: finalizeVersionDone,
    probes: {
      hasArtistGroupsTable,
      hasLegacyCsrfColumn,
      hasLyricForeignKey,
      legacyAvatarSlotCount,
      legacyPlaylistCoverSlotCount,
      unmigratedLegacyPhotoCount,
      migratedCurrentPhotoCount,
    },
    counts,
  };
}

async function runSchemaAndGroups(db) {
  const details = {
    kugouSeeded: false,
    xiaomiRemoved: false,
    rebuiltLyricRecords: false,
    deletedGhostTracks: 0,
    promotedGhostTracks: 0,
    migratedArtistGroups: 0,
    migratedArtistGroupMembers: 0,
  };

  const kugouResult = await db.prepare(`INSERT OR IGNORE INTO extensions
    (id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by)
    VALUES ('kugou', 'source', 0, '0', 'disabled', '{"preferredQuality":"flac"}', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system')`).run();
  details.kugouSeeded = Number(kugouResult?.meta?.changes ?? 0) > 0;

  const xiaomiResult = await db.prepare("DELETE FROM extensions WHERE id = 'xiaomi' AND kind = 'output'").run();
  details.xiaomiRemoved = Number(xiaomiResult?.meta?.changes ?? 0) > 0;
  await db.prepare('DROP TABLE IF EXISTS xiaomi_connections').run();

  for (const trigger of RETIRED_TRIGGERS) {
    await db.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
  }
  await db.prepare('DROP TABLE IF EXISTS member_play_event_ranges').run();
  await db.prepare('DROP INDEX IF EXISTS idx_offline_device_proofs_account').run();
  await db.prepare('DROP TABLE IF EXISTS offline_device_proofs').run();

  if (await hasLyricRecordsForeignKey(db)) {
    await db.prepare('DROP TABLE IF EXISTS lyric_records_independent').run();
    await db.prepare(`CREATE TABLE lyric_records_independent (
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
    )`).run();
    await db.prepare(`INSERT INTO lyric_records_independent (
      track_id, recording_version, status, source, r2_key, r2_etag, revision, has_translation, retry_after, updated_at
    ) SELECT track_id, recording_version, status, source, r2_key, r2_etag, revision, has_translation, retry_after, updated_at
      FROM lyric_records`).run();
    await db.prepare('DROP TABLE lyric_records').run();
    await db.prepare('ALTER TABLE lyric_records_independent RENAME TO lyric_records').run();
    details.rebuiltLyricRecords = true;
  }

  const deletedGhosts = await db.prepare(`DELETE FROM tracks
    WHERE source <> 'local' AND cataloged_at IS NULL AND source_verified_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM member_playlist_items p WHERE p.track_id = tracks.id)
      AND NOT EXISTS (SELECT 1 FROM member_play_events e WHERE e.track_id = tracks.id)
      AND NOT EXISTS (SELECT 1 FROM member_track_plays p WHERE p.track_id = tracks.id)
      AND NOT EXISTS (SELECT 1 FROM member_history h WHERE h.kind = 'track' AND h.item_id = tracks.id)
      AND NOT EXISTS (SELECT 1 FROM member_playback_checkpoint c
        WHERE c.track_id = tracks.id OR EXISTS (SELECT 1 FROM json_each(c.queue_track_ids_json) WHERE value = tracks.id))`).run();
  details.deletedGhostTracks = Number(deletedGhosts?.meta?.changes ?? 0);

  const promotedGhosts = await db.prepare(`UPDATE tracks
    SET cataloged_at = source_verified_at
    WHERE source <> 'local' AND cataloged_at IS NULL AND source_verified_at IS NOT NULL`).run();
  details.promotedGhostTracks = Number(promotedGhosts?.meta?.changes ?? 0);

  for (const sql of ARTIST_GROUPS_DDL) {
    await db.prepare(sql).run();
  }
  for (const sql of PHOTO_SYNC_TRIGGERS_0014) {
    await db.prepare(sql).run();
  }
  await db.prepare(EXTERNAL_BROWSE_INDEX_DDL).run();

  const { setting, pending } = await pendingLegacyArtistLinkRoots(db, true);
  if (setting) {
    await db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at)
      VALUES (?, '{}', ?, ?) ON CONFLICT(key) DO NOTHING`)
      .bind(GROUP_REVISION_KEY, Math.max(1, Number(setting.revision) || 1), setting.updated_at || new Date().toISOString())
      .run();
  }
  for (const item of pending) {
    let groupId = item.existingGroupId;
    const timestamp = setting?.updated_at || item.rootArtist.updated_at || item.rootArtist.created_at || new Date().toISOString();
    if (!groupId) {
      let rootMeta = {};
      try {
        const parsed = JSON.parse(item.rootArtist.metadata_json || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) rootMeta = parsed;
      } catch { /* ignore malformed metadata */ }
      const rawName = (typeof rootMeta.displayName === 'string' && rootMeta.displayName.trim())
        ? rootMeta.displayName.trim() : item.rootArtist.name;
      const fields = groupSearchFields(rawName);
      groupId = newGroupId();
      const metadata = {
        migratedFrom: 'catalog.artistLinks',
        migratedRoot: item.rootId,
        anchorArtistId: item.rootId,
        aliases: [],
      };
      await db.prepare(`INSERT INTO artist_groups
        (id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(groupId, fields.name, fields.nameNorm, fields.romanizedNorm, fields.searchGrams,
          JSON.stringify(metadata), timestamp, timestamp)
        .run();
      details.migratedArtistGroups += 1;
    }
    for (let position = 0; position < item.memberIds.length; position += 1) {
      const artistId = item.memberIds[position];
      const inserted = await db.prepare(`INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
        VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`)
        .bind(groupId, artistId, position, timestamp)
        .run();
      details.migratedArtistGroupMembers += Number(inserted?.meta?.changes ?? 0);
    }
  }
  return details;
}

function parseAccountImageRef(valueJson) {
  let parsed;
  try {
    parsed = JSON.parse(valueJson);
  } catch {
    return null;
  }
  if (typeof parsed !== 'string') return null;
  const trimmed = parsed.trim();
  return ACCOUNT_IMAGE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

async function runBackfillMediaRefs(db) {
  let backfilledAvatars = 0;
  let backfilledPlaylistCovers = 0;

  const { results: avatarSlots = [] } = await db.prepare(
    "SELECT key, value_json FROM instance_settings WHERE key GLOB 'account.avatar.slot.*'",
  ).all();
  for (const row of avatarSlots) {
    const accountId = row.key.slice('account.avatar.slot.'.length);
    const ref = parseAccountImageRef(row.value_json);
    if (!accountId || !ref) continue;
    const res = await db.prepare(`UPDATE accounts SET avatar_ref = ?
      WHERE account_id = ? AND (avatar_ref IS NULL OR TRIM(avatar_ref) = '')`)
      .bind(ref, accountId).run();
    backfilledAvatars += Number(res?.meta?.changes ?? 0);
  }

  const { results: playlistSlots = [] } = await db.prepare(
    "SELECT key, value_json FROM instance_settings WHERE key GLOB 'account.playlist.slot.*'",
  ).all();
  for (const row of playlistSlots) {
    const playlistId = row.key.slice('account.playlist.slot.'.length);
    const ref = parseAccountImageRef(row.value_json);
    if (!playlistId || !ref) continue;
    const res = await db.prepare(`UPDATE member_playlists SET cover_ref = ?
      WHERE id = ? AND (cover_ref IS NULL OR TRIM(cover_ref) = '')`)
      .bind(ref, playlistId).run();
    backfilledPlaylistCovers += Number(res?.meta?.changes ?? 0);
  }

  const removed = await db.prepare(`DELETE FROM instance_settings WHERE ${LEGACY_MEDIA_SETTINGS_WHERE}`).run();
  return {
    backfilledAvatars,
    backfilledPlaylistCovers,
    removedSettingKeys: Number(removed?.meta?.changes ?? 0),
  };
}

async function runClearUnmigratedLegacyPhotos(db) {
  const preservedBefore = await queryCount(db, `SELECT COUNT(*) AS n FROM artists
    WHERE json_extract(metadata_json, '$.artistPhotos.photo.ref') = ?`, [ARTIST_PHOTO_FIXED_REF]);

  const result = await db.prepare(`UPDATE artists
    SET metadata_json = json_remove(
      json_set(metadata_json, '$.artistPhotos.photo', json('null')),
      '$.artistPhotos.retryAfter',
      '$.artistPhotos.autoMatchVersion'
    )
    WHERE json_extract(metadata_json, '$.artistPhotos.photo') IS NOT NULL
      AND COALESCE(json_extract(metadata_json, '$.artistPhotos.photo.ref'), '') <> ?`)
    .bind(ARTIST_PHOTO_FIXED_REF).run();

  return {
    clearedLegacyPhotos: Number(result?.meta?.changes ?? 0),
    preservedCurrentPhotos: preservedBefore,
  };
}

async function runDropCsrfColumn(db) {
  if (!await hasAccountSessionsCsrfColumn(db)) {
    return { droppedCsrfColumn: false };
  }
  await db.prepare('ALTER TABLE account_sessions DROP COLUMN csrf_token').run();
  return { droppedCsrfColumn: true };
}

async function runFinalizeVersion(db) {
  const probe = await probeUpgradeState(db);
  if (!probe.allPrereqsDone) {
    const pending = probe.steps.filter(step => step.id !== 'finalize_version' && step.status !== 'done').map(step => step.id);
    throw new InstanceRequestError(
      'UPGRADE_PREREQUISITE_INCOMPLETE',
      409,
      `Prerequisite upgrade steps are still pending: ${pending.join(', ')}`,
    );
  }
  const now = new Date().toISOString();
  const detailJson = JSON.stringify({
    fromSchemaVersion: probe.schemaVersion,
    toSchemaVersion: TARGET_SCHEMA_VERSION,
    serverVersion: SERVER_VERSION,
    counts: probe.counts,
  });
  await db.batch([
    db.prepare('UPDATE ft_instance SET schema_version = ?, revision = revision + 1 WHERE id = 1')
      .bind(TARGET_SCHEMA_VERSION),
    db.prepare(`INSERT INTO audit_events (action, target_type, target_id, detail_json, created_at)
      VALUES ('instance.upgrade', 'instance', '1', ?, ?)`)
      .bind(detailJson, now),
  ]);
  invalidateFreshInstanceCache(db);
  return {
    finalized: true,
    schemaVersion: TARGET_SCHEMA_VERSION,
    counts: probe.counts,
  };
}

export async function getUpgradeStatusPayload(db, instanceState) {
  const probe = await probeUpgradeState(db);
  const alreadyUpgraded = instanceState === 'ready' && probe.completed;
  return {
    state: alreadyUpgraded ? 'ready' : instanceState,
    alreadyUpgraded,
    completed: probe.completed,
    serverVersion: SERVER_VERSION,
    requiredDbVersion: REQUIRED_DB_VERSION,
    schemaVersion: probe.schemaVersion,
    targetVersion: TARGET_SCHEMA_VERSION,
    nextStep: alreadyUpgraded ? null : probe.nextStep,
    steps: probe.steps,
    probes: probe.probes,
    counts: probe.counts,
  };
}

export async function runUpgradeStep(db, instanceState, requestedStep) {
  if (instanceState === 'ready') {
    const status = await getUpgradeStatusPayload(db, 'ready');
    return {
      step: requestedStep && requestedStep !== 'next' ? requestedStep : null,
      ...status,
      details: { skipped: true, reason: 'already_upgraded' },
    };
  }
  const before = await probeUpgradeState(db);
  const stepId = !requestedStep || requestedStep === 'next' ? before.nextStep : requestedStep;
  if (!stepId || !UPGRADE_STEPS.includes(stepId)) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Unknown upgrade step');
  }
  let details;
  if (stepId === 'schema_and_groups') details = await runSchemaAndGroups(db);
  else if (stepId === 'backfill_media_refs') details = await runBackfillMediaRefs(db);
  else if (stepId === 'clear_unmigrated_legacy_photos') details = await runClearUnmigratedLegacyPhotos(db);
  else if (stepId === 'drop_csrf_column') details = await runDropCsrfColumn(db);
  else if (stepId === 'finalize_version') details = await runFinalizeVersion(db);

  const after = await probeUpgradeState(db);
  const nextState = after.completed ? 'ready' : 'upgrade_required';
  return {
    step: stepId,
    alreadyUpgraded: false,
    completed: after.completed,
    state: nextState,
    schemaVersion: after.schemaVersion,
    targetVersion: TARGET_SCHEMA_VERSION,
    serverVersion: SERVER_VERSION,
    requiredDbVersion: REQUIRED_DB_VERSION,
    nextStep: after.nextStep,
    details,
    steps: after.steps,
    counts: after.counts,
  };
}
