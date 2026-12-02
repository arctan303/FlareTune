-- FlareTune 1.0.0 empty-instance baseline schema.
-- Single authoritative DDL for fresh D1/SQLite initialization.

-- ============================================================================
-- 2.1 Instance, Settings, Extensions & Audit
-- ============================================================================

CREATE TABLE ft_instance (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  initialized_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);

INSERT INTO ft_instance (id, schema_version, initialized_at, revision)
VALUES (1, 1, NULL, 1);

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

CREATE INDEX idx_extensions_kind_enabled ON extensions(kind, enabled);

INSERT INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by) VALUES
  ('local',            'source',   1, '1', 'ready',    '{}', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system'),
  ('youtube',          'source',   0, '0', 'disabled', '{}', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system'),
  ('xiaomi',           'output',   0, '0', 'disabled', '{}', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system'),
  ('subsonic',         'protocol', 0, '0', 'disabled', '{}', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system'),
  ('ai-gateway',       'ai',       0, '0', 'disabled', '{}', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system'),
  ('lyrics-workbench', 'feature',  1, '1', 'ready',    '{}', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system');

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_account_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_audit_events_created ON audit_events(created_at DESC, id DESC);
CREATE INDEX idx_audit_events_actor ON audit_events(actor_account_id, created_at DESC);
CREATE INDEX idx_audit_events_action_target ON audit_events(action, target_id, created_at);
CREATE INDEX idx_audit_events_action_username ON audit_events(action, json_extract(detail_json, '$.usernameBucket'), created_at);

-- ============================================================================
-- 2.2 Accounts, Sessions, Google OAuth, Protocols, Output & AI
-- ============================================================================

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

CREATE INDEX idx_accounts_role_status ON accounts(role, status);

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

CREATE INDEX idx_account_sessions_account ON account_sessions(account_id, expires_at);
CREATE INDEX idx_account_sessions_expires ON account_sessions(expires_at);

CREATE TABLE offline_device_proofs (
  proof_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
);
CREATE INDEX idx_offline_device_proofs_account ON offline_device_proofs(account_id);

CREATE TABLE account_google_links (
  google_sub TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(account_id) ON DELETE CASCADE,
  email TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE google_oauth_states (
  state_hash TEXT PRIMARY KEY,
  code_verifier TEXT,
  redirect_uri TEXT,
  mode TEXT NOT NULL DEFAULT 'web',
  account_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX idx_google_oauth_states_expires ON google_oauth_states(expires_at);

CREATE TABLE subsonic_credentials (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  password_enc TEXT NOT NULL,
  password_iv TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE xiaomi_connections (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  credentials_enc TEXT NOT NULL,
  credentials_iv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',
  updated_at TEXT NOT NULL
);

CREATE TABLE ai_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_url TEXT,
  api_key_enc TEXT,
  api_key_iv TEXT,
  config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE ai_model_profiles (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  purpose TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json)),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_ai_model_profiles_purpose ON ai_model_profiles(purpose, is_default);

-- ============================================================================
-- 2.3 Unified Multi-Source Catalog & FTS5 Search
-- ============================================================================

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

CREATE INDEX idx_artists_source_name_norm ON artists(source, name_norm, id);
CREATE INDEX idx_artists_name_norm ON artists(name_norm, id);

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

CREATE INDEX idx_albums_source_title_norm ON albums(source, title_norm, id);
CREATE INDEX idx_albums_artist_id ON albums(artist_id, year DESC, id);
CREATE INDEX idx_albums_title_norm ON albums(title_norm, id);

CREATE VIRTUAL TABLE artists_fts USING fts5(
  name_norm, romanized_norm, search_grams, content='artists', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER trg_artists_fts_insert AFTER INSERT ON artists BEGIN
  INSERT INTO artists_fts(rowid, name_norm, romanized_norm, search_grams) VALUES (new.rowid, new.name_norm, new.romanized_norm, new.search_grams);
END;

CREATE TRIGGER trg_artists_fts_delete AFTER DELETE ON artists BEGIN
  INSERT INTO artists_fts(artists_fts, rowid, name_norm, romanized_norm, search_grams) VALUES ('delete', old.rowid, old.name_norm, old.romanized_norm, old.search_grams);
END;

CREATE TRIGGER trg_artists_fts_update AFTER UPDATE OF name_norm, romanized_norm, search_grams ON artists BEGIN
  INSERT INTO artists_fts(artists_fts, rowid, name_norm, romanized_norm, search_grams) VALUES ('delete', old.rowid, old.name_norm, old.romanized_norm, old.search_grams);
  INSERT INTO artists_fts(rowid, name_norm, romanized_norm, search_grams) VALUES (new.rowid, new.name_norm, new.romanized_norm, new.search_grams);
END;

CREATE VIRTUAL TABLE albums_fts USING fts5(
  title_norm, romanized_norm, search_grams, content='albums', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER trg_albums_fts_insert AFTER INSERT ON albums BEGIN
  INSERT INTO albums_fts(rowid, title_norm, romanized_norm, search_grams) VALUES (new.rowid, new.title_norm, new.romanized_norm, new.search_grams);
END;

CREATE TRIGGER trg_albums_fts_delete AFTER DELETE ON albums BEGIN
  INSERT INTO albums_fts(albums_fts, rowid, title_norm, romanized_norm, search_grams) VALUES ('delete', old.rowid, old.title_norm, old.romanized_norm, old.search_grams);
END;

CREATE TRIGGER trg_albums_fts_update AFTER UPDATE OF title_norm, romanized_norm, search_grams ON albums BEGIN
  INSERT INTO albums_fts(albums_fts, rowid, title_norm, romanized_norm, search_grams) VALUES ('delete', old.rowid, old.title_norm, old.romanized_norm, old.search_grams);
  INSERT INTO albums_fts(rowid, title_norm, romanized_norm, search_grams) VALUES (new.rowid, new.title_norm, new.romanized_norm, new.search_grams);
END;

CREATE TABLE tracks (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL DEFAULT 'audio' CHECK (media_type IN ('audio','video')),
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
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
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source, source_id)
);

CREATE INDEX idx_tracks_source_avail_created ON tracks(source, availability, created_at DESC, id);
CREATE INDEX idx_tracks_source_avail_id ON tracks(source, availability, id);
CREATE INDEX idx_tracks_source_title ON tracks(source, title_norm, id);
CREATE INDEX idx_tracks_artist_id ON tracks(artist_id, album_id, disc_number, track_number, id);
CREATE INDEX idx_tracks_album_id ON tracks(album_id, disc_number, track_number, id);
CREATE INDEX idx_tracks_avail_source ON tracks(availability, source, id);

CREATE TABLE track_audio_properties (
  track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  replaygain_track_db REAL,
  replaygain_track_peak REAL,
  object_generation TEXT,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE tracks_fts USING fts5(
  title_norm,
  artist_norm,
  album_norm,
  romanized_norm,
  search_grams,
  content='tracks',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER trg_tracks_fts_insert AFTER INSERT ON tracks BEGIN
  INSERT INTO tracks_fts(rowid, title_norm, artist_norm, album_norm, romanized_norm, search_grams)
  VALUES (new.rowid, new.title_norm, new.artist_norm, new.album_norm, new.romanized_norm, new.search_grams);
END;

CREATE TRIGGER trg_tracks_fts_delete AFTER DELETE ON tracks BEGIN
  INSERT INTO tracks_fts(tracks_fts, rowid, title_norm, artist_norm, album_norm, romanized_norm, search_grams)
  VALUES ('delete', old.rowid, old.title_norm, old.artist_norm, old.album_norm, old.romanized_norm, old.search_grams);
END;

CREATE TRIGGER trg_tracks_fts_update AFTER UPDATE OF title_norm, artist_norm, album_norm, romanized_norm, search_grams ON tracks BEGIN
  INSERT INTO tracks_fts(tracks_fts, rowid, title_norm, artist_norm, album_norm, romanized_norm, search_grams)
  VALUES ('delete', old.rowid, old.title_norm, old.artist_norm, old.album_norm, old.romanized_norm, old.search_grams);
  INSERT INTO tracks_fts(rowid, title_norm, artist_norm, album_norm, romanized_norm, search_grams)
  VALUES (new.rowid, new.title_norm, new.artist_norm, new.album_norm, new.romanized_norm, new.search_grams);
END;

CREATE TABLE catalog_upload_receipts (
  client_request_id TEXT NOT NULL,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, client_request_id)
);

CREATE INDEX idx_catalog_upload_receipts_track ON catalog_upload_receipts(track_id);

-- ============================================================================
-- 2.4 Personal Library, Playlists, Play Events & Structured R2 Lyrics
-- ============================================================================

CREATE TABLE account_track_registrations (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  registered_via TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, track_id)
);

CREATE INDEX idx_account_track_registrations_track ON account_track_registrations(track_id, account_id);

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

CREATE UNIQUE INDEX idx_member_playlists_favorite ON member_playlists(account_id) WHERE kind = 'favorite';
CREATE INDEX idx_member_playlists_owner_created ON member_playlists(account_id, created_at, id);

CREATE TABLE member_playlist_create_receipts (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  playlist_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY (account_id, request_id)
);

CREATE TABLE member_playlist_items (
  playlist_id TEXT NOT NULL REFERENCES member_playlists(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE RESTRICT,
  sort_order INTEGER NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);

CREATE INDEX idx_member_playlist_items_order ON member_playlist_items(playlist_id, sort_order, track_id);
CREATE INDEX idx_member_playlist_items_track ON member_playlist_items(track_id, playlist_id);

CREATE TRIGGER trg_member_playlist_items_insert AFTER INSERT ON member_playlist_items BEGIN
  UPDATE member_playlists
  SET cached_item_count = cached_item_count + 1
  WHERE id = new.playlist_id;
END;

CREATE TRIGGER trg_member_playlist_items_delete AFTER DELETE ON member_playlist_items BEGIN
  UPDATE member_playlists
  SET cached_item_count = MAX(0, cached_item_count - 1)
  WHERE id = old.playlist_id;
END;

CREATE TRIGGER trg_member_playlist_items_move AFTER UPDATE OF playlist_id ON member_playlist_items
WHEN old.playlist_id <> new.playlist_id BEGIN
  UPDATE member_playlists
  SET cached_item_count = MAX(0, cached_item_count - 1)
  WHERE id = old.playlist_id;
  UPDATE member_playlists
  SET cached_item_count = cached_item_count + 1
  WHERE id = new.playlist_id;
END;

CREATE TABLE member_library_refs (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, ref_type, ref_id)
);

CREATE INDEX idx_member_library_refs_order ON member_library_refs(account_id, ref_type, sort_order, ref_id);

CREATE TABLE member_play_events (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  track_id TEXT NOT NULL REFERENCES tracks(id),
  played_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (account_id, event_id)
);

CREATE INDEX idx_member_play_events_received ON member_play_events(account_id, received_at DESC);
CREATE INDEX idx_member_play_events_played ON member_play_events(account_id, played_at DESC, track_id);

CREATE TABLE member_track_plays (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id),
  play_count INTEGER NOT NULL DEFAULT 0 CHECK (play_count >= 0),
  last_played_at TEXT NOT NULL,
  PRIMARY KEY (account_id, track_id)
);

CREATE INDEX idx_member_track_plays_rank ON member_track_plays(account_id, play_count DESC, last_played_at DESC, track_id ASC);

CREATE TABLE member_play_receipt_counts (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  total_count INTEGER NOT NULL DEFAULT 0 CHECK (total_count >= 0),
  updated_at TEXT NOT NULL
);

CREATE TRIGGER trg_member_play_events_apply AFTER INSERT ON member_play_events BEGIN
  INSERT INTO member_track_plays (account_id, track_id, play_count, last_played_at)
  VALUES (new.account_id, new.track_id, 1, new.played_at)
  ON CONFLICT(account_id, track_id) DO UPDATE SET
    play_count = member_track_plays.play_count + 1,
    last_played_at = MAX(member_track_plays.last_played_at, excluded.last_played_at);
  INSERT INTO member_play_receipt_counts (account_id, total_count, updated_at)
  VALUES (new.account_id, 1, new.received_at)
  ON CONFLICT(account_id) DO UPDATE SET
    total_count = member_play_receipt_counts.total_count + 1,
    updated_at = MAX(member_play_receipt_counts.updated_at, excluded.updated_at);
END;

CREATE TRIGGER trg_member_play_events_delete AFTER DELETE ON member_play_events BEGIN
  UPDATE member_play_receipt_counts
  SET total_count = MAX(0, total_count - 1),
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE account_id = old.account_id;
END;

CREATE TABLE member_play_event_ranges (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  stream_key TEXT NOT NULL,
  range_start INTEGER NOT NULL,
  range_end INTEGER NOT NULL,
  PRIMARY KEY (account_id, stream_key, range_start)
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
