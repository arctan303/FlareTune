import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { splitSqlStatements } from '../../../../tooling/build/generate-migration-bundle.mjs';
import { hashPassword, tokenDigest } from '../../auth/local/crypto.js';
import {
  invalidateFreshInstanceCache,
  MIN_CLIENT_VERSION,
  readFreshInstance,
  REQUIRED_DB_VERSION,
  SERVER_VERSION,
  TARGET_SCHEMA_VERSION,
} from '../freshAuth.js';
import { routeFreshRequest } from '../freshRouter.js';
import { UPGRADE_STEPS } from './v110Upgrade.js';

const origin = 'https://upgrade-e2e.test';
const setupSecret = 'upgrade-e2e-synthetic-setup-secret-2026-abcdef';
const repoRoot = resolve(fileURLToPath(new URL('../../../../../', import.meta.url)));
const localBackupPath = resolve(repoRoot, 'local', 'backups', 'tune-dev-db_pre-ms2-20261223.sql');
const hasLocalBackup = existsSync(localBackupPath);

function createSqliteD1(sqlite) {
  const wrap = (sql, params = []) => ({
    bind: (...nextParams) => wrap(sql, nextParams),
    first: async (column) => {
      const row = sqlite.prepare(sql).get(...params) ?? null;
      if (!row) return null;
      return column ? row[column] : row;
    },
    all: async () => ({
      results: sqlite.prepare(sql).all(...params),
    }),
    run: async () => {
      const stmt = sqlite.prepare(sql);
      if (/^\s*(SELECT|WITH|PRAGMA)\b|\bRETURNING\b/iu.test(sql)) {
        return { results: stmt.all(...params) };
      }
      const info = stmt.run(...params);
      return { meta: { changes: Number(info.changes ?? 0) } };
    },
    execute() {
      const stmt = sqlite.prepare(sql);
      if (/^\s*(SELECT|WITH|PRAGMA)\b|\bRETURNING\b/iu.test(sql)) {
        return { results: stmt.all(...params) };
      }
      const info = stmt.run(...params);
      return { meta: { changes: Number(info.changes ?? 0) } };
    },
  });
  return {
    prepare: (sql) => wrap(sql),
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(stmt => stmt.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

const SYNTHETIC_V104_SCHEMA = `
CREATE TABLE ft_instance (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  initialized_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
CREATE TABLE instance_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE extensions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('source','output','protocol','ai','feature')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  epoch TEXT,
  status TEXT NOT NULL DEFAULT 'disabled' CHECK (status IN ('disabled','ready','auth_expired','error')),
  config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json)),
  secrets_enc TEXT,
  secrets_iv TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_account_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  created_at TEXT NOT NULL
);
CREATE TABLE accounts (
  account_id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  avatar_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE account_credentials (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  kdf TEXT NOT NULL,
  kdf_iterations INTEGER NOT NULL CHECK (kdf_iterations > 0),
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  updated_at TEXT NOT NULL
);
CREATE TABLE account_sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'browser',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE offline_device_proofs (
  proof_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
);
CREATE INDEX idx_offline_device_proofs_account ON offline_device_proofs(account_id);
CREATE TABLE xiaomi_connections (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  credentials_enc TEXT NOT NULL,
  credentials_iv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',
  updated_at TEXT NOT NULL
);
CREATE TABLE artists (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL DEFAULT '',
  romanized_norm TEXT NOT NULL DEFAULT '',
  search_grams TEXT NOT NULL DEFAULT '',
  cover_ref TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source, source_id)
);
CREATE TABLE albums (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  title_norm TEXT NOT NULL DEFAULT '',
  romanized_norm TEXT NOT NULL DEFAULT '',
  search_grams TEXT NOT NULL DEFAULT '',
  artist_display TEXT NOT NULL DEFAULT '',
  artist_id TEXT REFERENCES artists(id) ON DELETE SET NULL,
  year INTEGER,
  cover_ref TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source, source_id)
);
CREATE TABLE tracks (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL DEFAULT 'audio' CHECK (media_type IN ('audio','video')),
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_verified_at TEXT,
  cataloged_at TEXT,
  recording_version TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  artist_display TEXT NOT NULL DEFAULT '',
  album_display TEXT NOT NULL DEFAULT '',
  artist_id TEXT REFERENCES artists(id) ON DELETE SET NULL,
  album_id TEXT REFERENCES albums(id) ON DELETE SET NULL,
  track_number INTEGER,
  disc_number INTEGER,
  duration_sec REAL,
  language TEXT,
  mime_type TEXT,
  file_size INTEGER,
  media_ref TEXT,
  cover_ref TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(capabilities_json)),
  availability TEXT NOT NULL DEFAULT 'available' CHECK (availability IN ('available','source_disabled','auth_expired','temporarily_unavailable','deleted')),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  title_norm TEXT NOT NULL DEFAULT '',
  artist_norm TEXT NOT NULL DEFAULT '',
  album_norm TEXT NOT NULL DEFAULT '',
  romanized_norm TEXT NOT NULL DEFAULT '',
  search_grams TEXT NOT NULL DEFAULT '',
  replaygain_track_db REAL,
  replaygain_track_peak REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source, source_id)
);
CREATE TABLE track_contributors (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 31),
  artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  PRIMARY KEY (track_id, position),
  UNIQUE (track_id, artist_id)
);
CREATE TABLE catalog_aliases (
  kind TEXT NOT NULL CHECK(kind IN ('artist','album')),
  entity_id TEXT NOT NULL,
  name TEXT NOT NULL,
  normalized TEXT NOT NULL,
  PRIMARY KEY (kind, entity_id, name)
);
CREATE TABLE member_playlists (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'regular' CHECK (kind IN ('favorite','regular')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cover_ref TEXT,
  cached_item_count INTEGER NOT NULL DEFAULT 0 CHECK (cached_item_count >= 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE member_playlist_items (
  playlist_id TEXT NOT NULL REFERENCES member_playlists(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE RESTRICT,
  sort_order INTEGER NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);
CREATE TABLE member_library_refs (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, ref_type, ref_id)
);
CREATE TABLE member_playback_checkpoint (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  position_sec REAL NOT NULL DEFAULT 0 CHECK (position_sec >= 0),
  queue_track_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(queue_track_ids_json)),
  queue_index INTEGER NOT NULL DEFAULT 0 CHECK (queue_index >= 0),
  device_id TEXT NOT NULL DEFAULT '',
  device_label TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) WITHOUT ROWID;
CREATE TABLE member_play_events (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  track_id TEXT NOT NULL REFERENCES tracks(id),
  played_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (account_id, event_id)
);
CREATE TABLE member_track_plays (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id),
  play_count INTEGER NOT NULL DEFAULT 0 CHECK (play_count >= 0),
  last_played_at TEXT NOT NULL,
  PRIMARY KEY (account_id, track_id)
);
CREATE TABLE member_play_receipt_counts (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  total_count INTEGER NOT NULL DEFAULT 0 CHECK (total_count >= 0),
  updated_at TEXT NOT NULL
);
CREATE TABLE member_play_event_ranges (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  stream_key TEXT NOT NULL,
  range_start INTEGER NOT NULL,
  range_end INTEGER NOT NULL,
  PRIMARY KEY (account_id, stream_key, range_start)
);
CREATE TABLE member_play_context (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('manual','auto','repeat')),
  origin_kind TEXT CHECK(origin_kind IN ('artist','album','playlist')),
  origin_id TEXT,
  PRIMARY KEY (account_id,event_id),
  CHECK((origin_kind IS NULL) = (origin_id IS NULL))
);
CREATE TABLE member_history (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('track','artist','album','playlist')),
  item_id TEXT NOT NULL,
  played_at TEXT NOT NULL,
  event_id TEXT NOT NULL,
  play_count INTEGER NOT NULL,
  manual_count INTEGER NOT NULL,
  last_manual_at TEXT,
  PRIMARY KEY (account_id,kind,item_id)
);
CREATE TABLE member_history_state (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  clears INTEGER NOT NULL DEFAULT 0,
  operation_id TEXT NOT NULL
);
CREATE TABLE member_history_clears (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('track','artist','album','playlist')),
  item_id TEXT NOT NULL DEFAULT '',
  cleared_at TEXT NOT NULL,
  PRIMARY KEY (account_id,kind,item_id)
);
CREATE TABLE lyric_records (
  track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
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
CREATE TABLE catalog_sync (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (revision >= 1)
);
CREATE TABLE member_library_sync (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1)
) WITHOUT ROWID;
CREATE TRIGGER trg_admit_known_album_insert AFTER INSERT ON tracks BEGIN SELECT 1; END;
CREATE TRIGGER trg_admit_known_album_update AFTER UPDATE ON tracks BEGIN SELECT 1; END;
CREATE TRIGGER trg_admit_artists_insert AFTER INSERT ON tracks BEGIN SELECT 1; END;
CREATE TRIGGER trg_admit_artists_update AFTER UPDATE ON tracks BEGIN SELECT 1; END;
CREATE TRIGGER trg_catalog_sync_artist_links_insert AFTER INSERT ON instance_settings BEGIN SELECT 1; END;
CREATE TRIGGER trg_catalog_sync_artist_links_update AFTER UPDATE ON instance_settings BEGIN SELECT 1; END;
CREATE TRIGGER trg_catalog_sync_artist_links_delete AFTER DELETE ON instance_settings BEGIN SELECT 1; END;
CREATE TRIGGER trg_library_sync_cover_insert AFTER INSERT ON instance_settings BEGIN SELECT 1; END;
CREATE TRIGGER trg_library_sync_cover_update AFTER UPDATE ON instance_settings BEGIN SELECT 1; END;
CREATE TRIGGER trg_library_sync_cover_delete AFTER DELETE ON instance_settings BEGIN SELECT 1; END;
CREATE TRIGGER trg_catalog_sync_artist_update AFTER UPDATE ON artists
WHEN (new.id, new.name, json_extract(new.metadata_json, '$.artistPhotos.photo'))
  IS NOT (old.id, old.name, json_extract(old.metadata_json, '$.artistPhotos.photo'))
BEGIN
  UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1;
END;
`;

async function createSyntheticV104Fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const stmt of splitSqlStatements(SYNTHETIC_V104_SCHEMA)) {
    sqlite.exec(stmt);
  }
  const now = '2026-12-18T12:00:00.000Z';
  const adminId = '00000000-0000-4000-8000-000000000001';
  const avatarId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const playlistCoverId = '11111111-2222-4333-8444-555555555555';
  const playlistId = 'pl_synthetic_regular_1';
  const cred = await hashPassword('synthetic-admin-pass-2026');
  const existingSessionToken = 'b'.repeat(43);
  const existingSessionHash = await tokenDigest(existingSessionToken);

  sqlite.prepare('INSERT INTO ft_instance (id, schema_version, initialized_at, revision) VALUES (1, 1, ?, 2)').run(now);
  sqlite.prepare('INSERT INTO catalog_sync (id, revision) VALUES (1, 1)').run();
  sqlite.prepare(`INSERT INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by) VALUES
    ('local', 'source', 1, '1', 'ready', '{}', 1, ?, 'system'),
    ('youtube', 'source', 0, '0', 'disabled', '{}', 1, ?, 'system'),
    ('xiaomi', 'output', 0, '0', 'disabled', '{}', 1, ?, 'system'),
    ('subsonic', 'protocol', 0, '0', 'disabled', '{}', 1, ?, 'system'),
    ('ai-gateway', 'ai', 0, '0', 'disabled', '{}', 1, ?, 'system'),
    ('lyrics-workbench', 'feature', 1, '1', 'ready', '{}', 1, ?, 'system')`)
    .run(now, now, now, now, now, now);

  sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, status, avatar_ref, created_at, updated_at)
    VALUES (?, 'owner', 'Owner', 'admin', 'active', NULL, ?, ?)`).run(adminId, now, now);
  sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, must_change_password, updated_at)
    VALUES (?, ?, 100000, ?, ?, 0, ?)`).run(adminId, cred.kdf, cred.salt, cred.password_hash, now);
  sqlite.prepare(`INSERT INTO account_sessions (token_hash, account_id, csrf_token, mode, created_at, expires_at)
    VALUES (?, ?, 'legacy-csrf-value', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(existingSessionHash, adminId, now);
  sqlite.prepare("INSERT INTO offline_device_proofs (proof_hash, account_id, deleted) VALUES ('legacy_proof', ?, 0)").run(adminId);
  sqlite.prepare("INSERT INTO xiaomi_connections (account_id, credentials_enc, credentials_iv, status, updated_at) VALUES (?, 'enc', 'iv', 'ready', ?)").run(adminId, now);
  sqlite.prepare("INSERT INTO member_play_event_ranges (account_id, stream_key, range_start, range_end) VALUES (?, 'default', 0, 10)").run(adminId);

  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at) VALUES
    ('art_loc_migrated', 'local', 'Artist One', 'Artist One', 'artist one', '', 'artist one', ?, ?, ?),
    ('art_loc_legacy', 'local', 'Artist Two', 'Artist Two', 'artist two', '', 'artist two', ?, ?, ?),
    ('art_youtube_UC0001', 'youtube', 'UC0001', 'Artist One YT', 'artist one yt', '', 'artist one yt', '{}', ?, ?)`)
    .run(
      JSON.stringify({ artistPhotos: { revision: 3, mode: 'manual', photo: { ref: 'current', source: 'upload', mimeType: 'image/jpeg' } } }),
      now, now,
      JSON.stringify({ artistPhotos: { revision: 2, mode: 'automatic', retryAfter: 9999999999999, autoMatchVersion: 5, photo: { ref: 'legacy-uuid-photo.jpg', source: 'commons' } } }),
      now, now,
      now, now,
    );

  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, source_verified_at, cataloged_at, recording_version, title, artist_id, artist_display, created_at, updated_at) VALUES
    ('trk_loc_1', 'local', 'trk_loc_1', NULL, NULL, 'v1', 'Local Track', 'art_loc_migrated', 'Artist One', ?, ?),
    ('trk_youtube_cataloged', 'youtube', 'cataloged', ?, ?, 'v1', 'Cataloged YT', 'art_youtube_UC0001', 'Artist One YT', ?, ?),
    ('trk_youtube_ghost_unref', 'youtube', 'ghost_unref', ?, NULL, 'v1', 'Unref Ghost', NULL, '', ?, ?),
    ('trk_youtube_ghost_ref', 'youtube', 'ghost_ref', ?, NULL, 'v1', 'Ref Ghost', NULL, '', ?, ?)`)
    .run(now, now, now, now, now, now, now, now, now, now, now, now);

  sqlite.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, source, r2_key, r2_etag, revision, has_translation, updated_at) VALUES
    ('trk_loc_1', 'v1', 'ready', 'manual', 'media/lyrics/trk_loc_1.json', 'etag1', 1, 0, ?),
    ('trk_youtube_ghost_unref', 'v1', 'ready', 'manual', 'media/lyrics/ghost.json', 'etag2', 1, 0, ?)`)
    .run(now, now);

  sqlite.prepare(`INSERT INTO member_playlists (id, account_id, kind, name, cover_ref, cached_item_count, revision, created_at, updated_at) VALUES
    ('fav_owner', ?, 'favorite', 'Favorites', NULL, 0, 1, ?, ?),
    (?, ?, 'regular', 'Roadtrip', NULL, 1, 1, ?, ?)`).run(adminId, now, now, playlistId, adminId, now, now);
  sqlite.prepare('INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at) VALUES (?, ?, 0, ?)')
    .run(playlistId, 'trk_youtube_ghost_ref', now);

  sqlite.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by) VALUES
    ('instance.name', '"FlareTune"', 1, ?, ?),
    ('catalog.artistLinks', '{"art_youtube_UC0001":"art_loc_migrated"}', 2, ?, ?),
    (?, ?, 2, ?, ?),
    (?, '{"size":123}', 1, ?, ?),
    (?, ?, 1, ?, ?),
    (?, '{"draft":true}', 1, ?, ?)`)
    .run(
      now, adminId,
      now, adminId,
      `account.avatar.slot.${adminId}`, JSON.stringify(avatarId), now, adminId,
      `account.avatar.image.${adminId}.${avatarId}`, now, adminId,
      `account.playlist.slot.${playlistId}`, JSON.stringify(playlistCoverId), now, adminId,
      `account.playlist.draft.${playlistId}`, now, adminId,
    );

  return {
    sqlite,
    db: createSqliteD1(sqlite),
    adminId,
    avatarId,
    playlistId,
    playlistCoverId,
    existingSessionToken,
  };
}

function loadLocalBackupIntoMemory(t) {
  const sqlText = readFileSync(localBackupPath, 'utf8');
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const statements = splitSqlStatements(sqlText).filter((stmt) => {
    const trimmed = stmt.trim();
    return !/^(?:BEGIN\b|COMMIT\b|PRAGMA\s+defer_foreign_keys)/iu.test(trimmed);
  });
  sqlite.exec('PRAGMA foreign_keys = OFF');
  for (const stmt of statements) sqlite.exec(stmt);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return { sqlite, db: createSqliteD1(sqlite) };
}

async function callRoute(env, path, { method = 'GET', headers = {}, body } = {}) {
  const reqHeaders = new Headers({ 'CF-Connecting-IP': '198.51.100.10', ...headers });
  let payload;
  if (body !== undefined) {
    reqHeaders.set('Content-Type', 'application/json');
    payload = JSON.stringify(body);
  }
  const response = await routeFreshRequest(new Request(`${origin}${path}`, {
    method,
    headers: reqHeaders,
    body: payload,
  }), env);
  const json = await response.json();
  return { status: response.status, headers: response.headers, json };
}

test('synthetic v1.0.4 fixture upgrades cleanly to v1.1.0 with full idempotency and data preservation', { timeout: 30_000 }, async (t) => {
  const { sqlite, db, adminId, avatarId, playlistId, playlistCoverId, existingSessionToken } = await createSyntheticV104Fixture(t);
  const env = { DB: db, SETUP_SECRET: setupSecret };

  // 1. Version gating classifies v1.0.4 DB as upgrade_required and blocks business/login/setup traffic.
  assert.deepEqual(await readFreshInstance(db), { state: 'upgrade_required', schemaVersion: 1 });

  const statusRes = await callRoute(env, '/api/instance/status');
  assert.equal(statusRes.status, 200);
  assert.deepEqual(statusRes.json.data, {
    state: 'upgrade_required',
    schemaVersion: 1,
    targetVersion: TARGET_SCHEMA_VERSION,
    serverVersion: SERVER_VERSION,
    requiredDbVersion: REQUIRED_DB_VERSION,
    minClientVersion: MIN_CLIENT_VERSION,
  });

  const healthRes = await callRoute(env, '/api/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.json.data.state, 'upgrade_required');
  assert.equal(healthRes.json.data.serverVersion, SERVER_VERSION);

  for (const [path, method, body] of [
    ['/api/tracks', 'GET', undefined],
    ['/api/auth/login', 'POST', { username: 'owner', password: 'ignored-password' }],
    ['/api/auth/setup', 'POST', { setupSecret, username: 'owner', password: 'ignored-password' }],
  ]) {
    const blocked = await callRoute(env, path, {
      method,
      headers: method === 'POST' ? { Origin: origin, 'X-Requested-With': 'FlareTune' } : {},
      body,
    });
    assert.equal(blocked.status, 503, `${method} ${path}`);
    assert.equal(blocked.json.ok, false);
    assert.equal(blocked.json.error.code, 'UPGRADE_REQUIRED');
    assert.equal(blocked.json.error.serverVersion, SERVER_VERSION);
    assert.equal(blocked.json.error.requiredDbVersion, REQUIRED_DB_VERSION);
  }

  // 2. Upgrade endpoints require SETUP_SECRET and rate-limit repeated invalid attempts.
  for (let i = 0; i < 5; i += 1) {
    const fail = await callRoute(env, '/api/instance/upgrade/status', {
      headers: { 'CF-Connecting-IP': '198.51.100.99', 'X-FlareTune-Setup-Secret': 'wrong-secret' },
    });
    assert.equal(fail.status, 403);
  }
  const throttled = await callRoute(env, '/api/instance/upgrade/status', {
    headers: { 'CF-Connecting-IP': '198.51.100.99', 'X-FlareTune-Setup-Secret': setupSecret },
  });
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('Retry-After')) >= 1);

  const authHeaders = { 'X-FlareTune-Setup-Secret': setupSecret };
  const initialUpgradeStatus = await callRoute(env, '/api/instance/upgrade/status', { headers: authHeaders });
  assert.equal(initialUpgradeStatus.status, 200);
  assert.equal(initialUpgradeStatus.json.data.state, 'upgrade_required');
  assert.equal(initialUpgradeStatus.json.data.alreadyUpgraded, false);
  assert.equal(initialUpgradeStatus.json.data.completed, false);
  assert.equal(initialUpgradeStatus.json.data.nextStep, 'schema_and_groups');
  assert.deepEqual(initialUpgradeStatus.json.data.probes, {
    hasArtistGroupsTable: false,
    hasLegacyCsrfColumn: true,
    hasLyricForeignKey: true,
    legacyAvatarSlotCount: 1,
    legacyPlaylistCoverSlotCount: 1,
    unmigratedLegacyPhotoCount: 1,
    migratedCurrentPhotoCount: 1,
  });

  // Early finalize must fail cleanly with 409.
  const earlyFinalize = await callRoute(env, '/api/instance/upgrade/step', {
    method: 'POST',
    headers: authHeaders,
    body: { step: 'finalize_version' },
  });
  assert.equal(earlyFinalize.status, 409);
  assert.equal(earlyFinalize.json.error, 'UPGRADE_PREREQUISITE_INCOMPLETE');

  // 3. Execute steps 1-4 and verify every step is 100% idempotent on immediate replay.
  for (const stepId of UPGRADE_STEPS.slice(0, 4)) {
    const first = await callRoute(env, '/api/instance/upgrade/step', {
      method: 'POST',
      headers: authHeaders,
      body: { step: stepId },
    });
    assert.equal(first.status, 200, `${stepId} first run: ${JSON.stringify(first.json)}`);
    assert.equal(first.json.data.step, stepId);
    assert.equal(first.json.data.steps.find(s => s.id === stepId)?.status, 'done');

    const replay = await callRoute(env, '/api/instance/upgrade/step', {
      method: 'POST',
      headers: authHeaders,
      body: { step: stepId },
    });
    assert.equal(replay.status, 200, `${stepId} replay: ${JSON.stringify(replay.json)}`);
    assert.equal(replay.json.data.steps.find(s => s.id === stepId)?.status, 'done');
  }

  // Verify schema and data migrations.
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_list(lyric_records)').all(), []);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM lyric_records').get().n, 2);
  assert.equal(sqlite.prepare("SELECT id FROM tracks WHERE id = 'trk_youtube_ghost_unref'").get(), undefined);
  assert.ok(sqlite.prepare("SELECT cataloged_at FROM tracks WHERE id = 'trk_youtube_ghost_ref'").get().cataloged_at);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_groups').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_group_members').get().n, 2);
  assert.ok(sqlite.prepare("SELECT 1 FROM extensions WHERE id = 'kugou' AND kind = 'source' AND enabled = 0").get());
  assert.equal(sqlite.prepare("SELECT 1 FROM extensions WHERE id = 'xiaomi'").get(), undefined);
  assert.equal(sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'xiaomi_connections'").get(), undefined);
  assert.equal(sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'offline_device_proofs'").get(), undefined);
  assert.equal(sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'member_play_event_ranges'").get(), undefined);
  assert.ok(sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'idx_tracks_cataloged_external_browse'").get());
  assert.equal(sqlite.prepare('PRAGMA table_info(account_sessions)').all().some(col => col.name === 'csrf_token'), false);

  // Verify avatar_ref & cover_ref backfill and settings cleanup.
  assert.equal(sqlite.prepare('SELECT avatar_ref FROM accounts WHERE account_id = ?').get(adminId).avatar_ref, avatarId);
  assert.equal(sqlite.prepare('SELECT cover_ref FROM member_playlists WHERE id = ?').get(playlistId).cover_ref, playlistCoverId);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM instance_settings WHERE key GLOB 'account.avatar.*' OR key GLOB 'account.playlist.*'").get().n, 0);

  // Verify Manager-migrated 'current' photo preserved and unmigrated UUID photo cleared cleanly.
  const preservedMeta = JSON.parse(sqlite.prepare("SELECT metadata_json FROM artists WHERE id = 'art_loc_migrated'").get().metadata_json);
  assert.equal(preservedMeta.artistPhotos.photo.ref, 'current');
  const clearedMeta = JSON.parse(sqlite.prepare("SELECT metadata_json FROM artists WHERE id = 'art_loc_legacy'").get().metadata_json);
  assert.equal(clearedMeta.artistPhotos.photo, null);
  assert.equal(clearedMeta.artistPhotos.retryAfter, undefined);
  assert.equal(clearedMeta.artistPhotos.autoMatchVersion, undefined);

  // 4. Finalize version and verify transition to ready + idempotency.
  const finalized = await callRoute(env, '/api/instance/upgrade/step', {
    method: 'POST',
    headers: authHeaders,
    body: { step: 'finalize_version' },
  });
  assert.equal(finalized.status, 200, JSON.stringify(finalized.json));
  assert.equal(finalized.json.data.completed, true);
  assert.equal(finalized.json.data.state, 'ready');
  assert.equal(finalized.json.data.schemaVersion, TARGET_SCHEMA_VERSION);
  assert.equal(finalized.json.data.nextStep, null);
  assert.deepEqual(finalized.json.data.counts, {
    accounts: 1,
    tracks: 3,
    member_playlists: 2,
    lyric_records: 2,
    artist_groups: 1,
  });

  const replayAfterReady = await callRoute(env, '/api/instance/upgrade/step', {
    method: 'POST',
    headers: authHeaders,
    body: {},
  });
  assert.equal(replayAfterReady.status, 200);
  assert.equal(replayAfterReady.json.data.alreadyUpgraded, true);
  assert.equal(replayAfterReady.json.data.completed, true);

  // 5. Verify pre-existing session cookie survives csrf_token drop and normal routes work.
  const tracksRes = await callRoute(env, '/api/tracks?limit=10', {
    headers: { Cookie: `__Host-ft_session=${existingSessionToken}` },
  });
  assert.equal(tracksRes.status, 200, JSON.stringify(tracksRes.json));
  assert.ok(tracksRes.json.data.tracks.length >= 2);

  const groupsRes = await callRoute(env, '/api/artist-groups', {
    headers: { Cookie: `__Host-ft_session=${existingSessionToken}` },
  });
  assert.equal(groupsRes.status, 200, JSON.stringify(groupsRes.json));
  assert.equal(groupsRes.json.data.groups.length, 1);

  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('readFreshInstance catches schema_version = 2 if legacy csrf_token or missing artist_groups remain', async (t) => {
  const { sqlite, db } = await createSyntheticV104Fixture(t);
  sqlite.exec('UPDATE ft_instance SET schema_version = 2 WHERE id = 1');
  invalidateFreshInstanceCache(db);
  assert.deepEqual(await readFreshInstance(db), { state: 'upgrade_required', schemaVersion: 2 });
});

test('optional local backup replay upgrades cleanly when developer backup fixture is present', {
  skip: !hasLocalBackup,
  timeout: 30_000,
}, async (t) => {
  const { sqlite, db } = loadLocalBackupIntoMemory(t);
  const env = { DB: db, SETUP_SECRET: setupSecret };
  const authHeaders = { 'X-FlareTune-Setup-Secret': setupSecret };

  // Dynamically discover any legacy avatar slot and legacy artist photos without hardcoding IDs.
  const avatarSlot = sqlite.prepare(`SELECT key, json_extract(value_json, '$') AS image_id
    FROM instance_settings WHERE key GLOB 'account.avatar.slot.*' AND json_type(value_json) = 'text' LIMIT 1`).get();
  const legacyArtists = sqlite.prepare(`SELECT id FROM artists
    WHERE json_extract(metadata_json, '$.artistPhotos.photo') IS NOT NULL
      AND COALESCE(json_extract(metadata_json, '$.artistPhotos.photo.ref'), '') <> 'current'
    ORDER BY id LIMIT 2`).all();
  if (legacyArtists.length >= 1) {
    sqlite.prepare("UPDATE artists SET metadata_json = json_set(metadata_json, '$.artistPhotos.photo.ref', 'current') WHERE id = ?")
      .run(legacyArtists[0].id);
  }
  const lyricCountBefore = sqlite.prepare('SELECT COUNT(*) AS n FROM lyric_records').get().n;

  assert.deepEqual(await readFreshInstance(db), { state: 'upgrade_required', schemaVersion: 1 });
  for (const stepId of UPGRADE_STEPS) {
    const res = await callRoute(env, '/api/instance/upgrade/step', {
      method: 'POST',
      headers: authHeaders,
      body: { step: stepId },
    });
    assert.equal(res.status, 200, `${stepId}: ${JSON.stringify(res.json)}`);
  }

  assert.deepEqual(await readFreshInstance(db), { state: 'ready', schemaVersion: TARGET_SCHEMA_VERSION });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM lyric_records').get().n, lyricCountBefore);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_list(lyric_records)').all(), []);
  assert.equal(sqlite.prepare('PRAGMA table_info(account_sessions)').all().some(col => col.name === 'csrf_token'), false);
  if (avatarSlot) {
    const accountId = avatarSlot.key.slice('account.avatar.slot.'.length);
    assert.equal(sqlite.prepare('SELECT avatar_ref FROM accounts WHERE account_id = ?').get(accountId)?.avatar_ref, avatarSlot.image_id);
  }
  if (legacyArtists.length >= 1) {
    const preserved = JSON.parse(sqlite.prepare('SELECT metadata_json FROM artists WHERE id = ?').get(legacyArtists[0].id).metadata_json);
    assert.equal(preserved.artistPhotos.photo.ref, 'current');
  }
  if (legacyArtists.length >= 2) {
    const cleared = JSON.parse(sqlite.prepare('SELECT metadata_json FROM artists WHERE id = ?').get(legacyArtists[1].id).metadata_json);
    assert.equal(cleared.artistPhotos.photo, null);
  }
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
