import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';

const directory = new URL('../../db/migrations-flaretune/', import.meta.url);

test('flattened v1.1.0 baseline creates clean multi-source schema, independent lyrics, artist groups and browse indexes', t => {
  const files = readdirSync(directory).filter(file => /^\d{4}_.*\.sql$/.test(file)).sort();
  assert.deepEqual(files, ['0001_baseline.sql']);

  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  for (const stmt of BASELINE_STATEMENTS) db.exec(stmt);

  assert.equal(db.prepare('SELECT schema_version FROM ft_instance WHERE id = 1').get().schema_version, 2);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_list(lyric_records)').all(), []);
  assert.deepEqual(db.prepare(`SELECT name FROM sqlite_schema WHERE name IN (
    'member_source_connections', 'member_source_authorizations', 'member_playlist_bindings',
    'member_playlist_jobs', 'xiaomi_connections', 'offline_device_proofs', 'member_play_event_ranges',
    'trg_admit_known_album_insert', 'trg_admit_known_album_update', 'trg_admit_artists_insert',
    'trg_admit_artists_update', 'trg_catalog_sync_artist_links_insert', 'trg_library_sync_cover_insert'
  )`).all(), []);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'artist_groups'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'artist_group_members'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'artist_groups_fts'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'idx_tracks_cataloged_external_browse'").get());
  assert.ok(db.prepare("SELECT 1 FROM extensions WHERE id = 'kugou' AND kind = 'source' AND enabled = 0").get());
  assert.equal(db.prepare("SELECT 1 FROM extensions WHERE id = 'xiaomi'").get(), undefined);

  // Independent lyric row can exist without a corresponding tracks row.
  db.exec("INSERT INTO lyric_records(track_id, recording_version, r2_key, updated_at) VALUES ('trk_youtube_independent', 'v1', 'lyrics/independent', '2026-12-26T00:00:00.000Z')");
  assert.equal(db.prepare("SELECT track_id FROM lyric_records WHERE track_id = 'trk_youtube_independent'").get().track_id, 'trk_youtube_independent');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
