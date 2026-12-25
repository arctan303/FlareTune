import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { splitSqlStatements } from '../../../tooling/build/generate-migration-bundle.mjs';
import { BASELINE_STATEMENTS } from './baseline.generated.js';

const stamp = '2026-01-01T00:00:00.000Z';
const migrations = new URL('../../db/migrations-flaretune/', import.meta.url);
const migrationSql = new Map(readdirSync(migrations)
  .filter(file => /^\d{4}_.*\.sql$/u.test(file))
  .map(file => [Number(file.slice(0, 4)), readFileSync(new URL(file, migrations), 'utf8')]));

function createDb(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  return sqlite;
}

function insertTrack(sqlite, { id, source, sourceId, metadata = {}, catalogedAt = stamp, sourceVerifiedAt = stamp }) {
  sqlite.prepare(`INSERT INTO tracks (
    id, source, source_id, title, metadata_json, created_at, updated_at, source_verified_at, cataloged_at
  ) VALUES (?, ?, ?, 'Track', ?, ?, ?, ?, ?)`).run(
    id, source, sourceId, JSON.stringify(metadata), stamp, stamp, sourceVerifiedAt, catalogedAt,
  );
}

test('retired 0009 admission triggers no longer create artists, contributors or album links on track writes', t => {
  const sqlite = createDb(t);
  assert.equal(sqlite.prepare(`SELECT COUNT(*) n FROM sqlite_schema
    WHERE type = 'trigger' AND name IN ('trg_admit_known_album_insert', 'trg_admit_known_album_update',
      'trg_admit_artists_insert', 'trg_admit_artists_update')`).get().n, 0);
  sqlite.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, created_at, updated_at)
    VALUES ('alb_youtube_MPREb_legacy', 'youtube', 'MPREb_legacy', 'Legacy Album', 'legacy album', ?, ?)`)
    .run(stamp, stamp);
  sqlite.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, created_at, updated_at)
    VALUES ('alb_mocksrc_rel_01', 'mocksrc', 'rel_01', 'Mock Album', 'mock album', ?, ?)`).run(stamp, stamp);
  const artist = (source, sourceId, name) => ({ id: `art_${source}_${sourceId}`, sourceId, name,
    normalized: name.toLowerCase(), romanized: '', grams: name.toLowerCase() });
  const metadata = {
    providerAlbumId: 'alb_mocksrc_rel_01',
    youtubeAlbumId: 'alb_youtube_MPREb_legacy',
    providerArtists: [artist('mocksrc', 's1', 'Mock One'), artist('mocksrc', 's2', 'Mock Two')],
    youtubeArtists: [artist('youtube', 'UCleg1', 'Legacy One')],
  };
  insertTrack(sqlite, { id: 'trk_mocksrc_ins01', source: 'mocksrc', sourceId: 'ins01', metadata });
  insertTrack(sqlite, { id: 'trk_youtube_ins01', source: 'youtube', sourceId: 'ins01',
    metadata: { youtubeAlbumId: 'alb_youtube_MPREb_legacy', youtubeArtists: [artist('youtube', 'UCleg1', 'Legacy One')] } });
  insertTrack(sqlite, { id: 'trk_mocksrc_upd01', source: 'mocksrc', sourceId: 'upd01', metadata: {},
    catalogedAt: null });
  sqlite.prepare('UPDATE tracks SET cataloged_at = ?, metadata_json = ? WHERE id = ?')
    .run(stamp, JSON.stringify(metadata), 'trk_mocksrc_upd01');

  for (const id of ['trk_mocksrc_ins01', 'trk_youtube_ins01', 'trk_mocksrc_upd01']) {
    assert.deepEqual({ ...sqlite.prepare('SELECT album_id, artist_id FROM tracks WHERE id = ?').get(id) },
      { album_id: null, artist_id: null }, id);
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM artists').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM track_contributors').get().n, 0);

  insertTrack(sqlite, { id: 'trk_loc_ignore1', source: 'local', sourceId: 'ignore1', metadata });
  assert.deepEqual({ ...sqlite.prepare('SELECT album_id, artist_id FROM tracks WHERE id = ?').get('trk_loc_ignore1') },
    { album_id: null, artist_id: null });
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM artists').get().n, 0);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('lyric_records is independent of tracks and 0011 preserves stored lyric rows without foreign keys', t => {
  const legacy = new DatabaseSync(':memory:');
  t.after(() => legacy.close());
  legacy.exec('PRAGMA foreign_keys = ON');
  const later = [...migrationSql.keys()].filter(n => n >= 11).sort((a, b) => a - b);
  for (const n of [...migrationSql.keys()].filter(n => n <= 10).sort((a, b) => a - b)) {
    for (const statement of splitSqlStatements(migrationSql.get(n))) legacy.exec(statement);
  }
  legacy.prepare(`INSERT INTO tracks (id, source, source_id, title, created_at, updated_at)
    VALUES ('trk_youtube_aBcDefGhijk', 'youtube', 'aBcDefGhijk', 'Cold', ?, ?)`).run(stamp, stamp);
  legacy.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, source, r2_key, revision, updated_at)
    VALUES ('trk_youtube_aBcDefGhijk', 'v1', 'ready', 'manual', 'lyrics/key.json', 3, ?)`).run(stamp);
  for (const n of later) {
    for (const statement of splitSqlStatements(migrationSql.get(n))) legacy.exec(statement);
  }
  const independent = legacy.prepare('SELECT * FROM lyric_records').all();
  assert.deepEqual(independent.map(row => [row.track_id, row.revision, row.recording_version, row.r2_key]), [
    ['trk_youtube_aBcDefGhijk', 3, 'v1', 'lyrics/key.json'],
  ]);
  assert.deepEqual(legacy.prepare('PRAGMA foreign_key_list(lyric_records)').all(), []);
  legacy.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, source, r2_key, revision, updated_at)
    VALUES ('trk_youtube_coldNoTrack', 'v1', 'ready', 'manual', 'lyrics/cold.json', 1, ?)`).run(stamp);
  legacy.prepare(`DELETE FROM tracks WHERE id = 'trk_youtube_aBcDefGhijk'`).run();
  assert.equal(legacy.prepare('SELECT COUNT(*) n FROM lyric_records').get().n, 2,
    'lyrics survive without a backing tracks row');
  assert.equal(legacy.prepare('SELECT COUNT(*) n FROM tracks').get().n, 0);
  assert.deepEqual(legacy.prepare('PRAGMA foreign_key_check').all(), []);
});

test('0013 drops retired artistLinks sync triggers and unused member_play_event_ranges table', t => {
  const sqlite = createDb(t);
  assert.equal(sqlite.prepare(`SELECT COUNT(*) n FROM sqlite_schema
    WHERE type = 'trigger' AND name IN (
      'trg_catalog_sync_artist_links_insert',
      'trg_catalog_sync_artist_links_update',
      'trg_catalog_sync_artist_links_delete'
    )`).get().n, 0);
  assert.equal(sqlite.prepare(`SELECT COUNT(*) n FROM sqlite_schema
    WHERE type = 'table' AND name = 'member_play_event_ranges'`).get().n, 0);
});

test('0014 triggers bump catalog_sync on same-dimension photo overwrite and ignore group visit leases', t => {
  const sqlite = createDb(t);
  const rev = () => sqlite.prepare('SELECT revision FROM catalog_sync WHERE id = 1').get().revision;
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, metadata_json, created_at, updated_at)
    VALUES ('art_loc_p1', 'local', 'p1', 'Artist P1', 'artist p1', ?, ?, ?)`)
    .run(JSON.stringify({ artistPhotos: { revision: 1, mode: 'manual', photo: { ref: 'current', width: 2048, height: 1152 } } }), stamp, stamp);
  const afterArtistInsert = rev();
  // Same photo dimensions/JSON with incremented revision MUST bump catalog_sync.
  sqlite.prepare('UPDATE artists SET metadata_json = ? WHERE id = ?')
    .run(JSON.stringify({ artistPhotos: { revision: 2, mode: 'manual', photo: { ref: 'current', width: 2048, height: 1152 } } }), 'art_loc_p1');
  assert.equal(rev(), afterArtistInsert + 1);
  // Updating only retryAfter / autoMatchVersion on artist MUST NOT bump catalog_sync.
  sqlite.prepare('UPDATE artists SET metadata_json = ? WHERE id = ?')
    .run(JSON.stringify({ artistPhotos: { revision: 2, mode: 'manual', photo: { ref: 'current', width: 2048, height: 1152 }, retryAfter: 99999, autoMatchVersion: 5 } }), 'art_loc_p1');
  assert.equal(rev(), afterArtistInsert + 1);

  const gid = 'art_grp_00000000-0000-4000-8000-000000000123';
  sqlite.prepare(`INSERT INTO artist_groups (id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES (?, 'Group P1', 'group p1', '', '', ?, ?, ?)`)
    .run(gid, JSON.stringify({ aliases: [] }), stamp, stamp);
  const afterGroupInsert = rev();
  // Visit lease write (retryAfter/autoMatchVersion) on artist_groups MUST NOT bump catalog_sync.
  sqlite.prepare('UPDATE artist_groups SET metadata_json = ? WHERE id = ?')
    .run(JSON.stringify({ aliases: [], artistPhotos: { revision: 0, autoMatchVersion: 5, retryAfter: 99999 } }), gid);
  assert.equal(rev(), afterGroupInsert);
  // Publishing a group photo MUST bump catalog_sync.
  sqlite.prepare('UPDATE artist_groups SET metadata_json = ? WHERE id = ?')
    .run(JSON.stringify({ aliases: [], artistPhotos: { revision: 1, mode: 'manual', photo: { ref: 'current', width: 2048, height: 1152 } } }), gid);
  assert.equal(rev(), afterGroupInsert + 1);
  // Same-dimension overwrite bumping revision MUST also bump catalog_sync.
  sqlite.prepare('UPDATE artist_groups SET metadata_json = ? WHERE id = ?')
    .run(JSON.stringify({ aliases: [], artistPhotos: { revision: 2, mode: 'manual', photo: { ref: 'current', width: 2048, height: 1152 } } }), gid);
  assert.equal(rev(), afterGroupInsert + 2);
});
