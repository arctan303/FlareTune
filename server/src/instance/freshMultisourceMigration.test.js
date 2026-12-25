import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';

const directory = new URL('../../db/migrations-flaretune/', import.meta.url);
const sql = new Map(readdirSync(directory)
  .filter(file => /^\d{4}_.*\.sql$/.test(file))
  .map(file => [Number(file.slice(0, 4)), readFileSync(new URL(file, directory), 'utf8')]));

test('a staged upgrade can be retried around an old client play without replacing source or member identities', t => {
  const db = new DatabaseSync(':memory:');
  const fresh = new DatabaseSync(':memory:');
  t.after(() => { db.close(); fresh.close(); });
  for (const connection of [db, fresh]) connection.exec('PRAGMA foreign_keys=ON');
  for (const stmt of BASELINE_STATEMENTS) fresh.exec(stmt);
  for (let i = 1; i <= 5; i++) db.exec(sql.get(i));
  db.exec(`
    INSERT INTO accounts(account_id,username,display_name,role,created_at,updated_at)
      VALUES ('one','listener','Listener','member','1','1'),('two','other','Other','member','1','1');
    INSERT INTO xiaomi_connections VALUES ('one','fixture','fixture','ready','1');
    INSERT INTO artists(id,source,source_id,name,created_at,updated_at) VALUES
      ('art_local_1','local','1','周杰伦','1','1'), ('art_youtube_2','youtube','2','Jay Chou','1','1');
    INSERT INTO albums(id,source,source_id,title,artist_id,created_at,updated_at)
      VALUES ('a','local','a','七里香','art_local_1','1','1');
    INSERT INTO tracks(id,source,source_id,source_verified_at,cataloged_at,title,artist_id,album_id,
      artist_display,album_display,recording_version,media_ref,cover_ref,created_at,updated_at) VALUES
      ('l','local','l','1','1','七里香','art_local_1','a','周杰伦','七里香','v1','file','cover','1','1'),
      ('y','youtube','y','1','1','七里香',NULL,NULL,'Jay Chou','七里香','v2',NULL,NULL,'1','1'),
      ('s','youtube','s','1',NULL,'Lyrics snapshot',NULL,NULL,'','', 'v3',NULL,NULL,'1','1');
    INSERT INTO lyric_records(track_id,recording_version,r2_key,updated_at) VALUES ('s','v3','snapshot','1');
    INSERT INTO member_playlists(id,account_id,name,created_at,updated_at) VALUES ('p','one','Mix','1','1');
    INSERT INTO member_playlist_items VALUES ('p','l',1,'1'),('p','y',3,'2');
    INSERT INTO member_library_refs(account_id,ref_type,ref_id,metadata_json,created_at)
      VALUES ('one','layout','personal','[{"kind":"artist","id":"art_youtube_2","source":"youtube","title":"Jay Chou"},{"kind":"playlist","id":"p"}]','1');
    INSERT INTO instance_settings(key,value_json,updated_at)
      VALUES ('catalog.artistLinks','{"art_youtube_2":"art_local_1"}','1');
    INSERT INTO member_play_events VALUES ('one','e1','l','1','1'),('two','e2','l','1','1');
  `);
  function stable() {
    return ['accounts', 'artists', 'albums', 'tracks', 'lyric_records', 'member_playlists', 'member_playlist_items',
      'member_library_refs', 'instance_settings', 'catalog_sync']
      .map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all());
  }
  const before = stable();
  for (const n of [7, 8]) db.exec(sql.get(n));
  db.exec("INSERT INTO member_play_events VALUES ('one','old-client','l','3','3')");
  for (const n of [7, 8]) db.exec(sql.get(n));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM xiaomi_connections').get().n, 1);
  assert.deepEqual(db.prepare(`SELECT account_id,kind,item_id,play_count,manual_count,played_at
    FROM member_history ORDER BY account_id`).all().map(Object.values),
  [['one', 'track', 'l', 2, 0, '3'], ['two', 'track', 'l', 1, 0, '1']]);
  db.exec(`
    INSERT INTO member_history_clears VALUES ('one','track','l','4');
    DELETE FROM member_history WHERE account_id = 'one';
  `);
  for (const n of [6, 6, 7, 8]) db.exec(sql.get(n));
  const afterCore = stable();
  assert.deepEqual(afterCore, before);
  const later = [...sql.keys()].filter(n => n > 8 && n < 15).sort((a, b) => a - b);
  for (const n of later) db.exec(sql.get(n));
  const afterSeed = stable();
  // Seeding new source extension rows (e.g. 0010 kugou) increments catalog_sync once; re-running must be idempotent.
  for (const n of later) db.exec(sql.get(n));
  assert.deepEqual(stable(), afterSeed);
  // Apply one-shot schema migration 0015 once and verify upgraded schema matches BASELINE_STATEMENTS.
  if (sql.has(15)) db.exec(sql.get(15));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM member_history').get().n, 1);
  assert.equal(db.prepare('SELECT SUM(play_count) n FROM member_track_plays').get().n, 3);
  assert.deepEqual(db.prepare(`SELECT name FROM sqlite_schema WHERE name IN ('member_source_connections',
    'member_source_authorizations', 'member_playlist_bindings', 'member_playlist_jobs')`).all(), []);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  // 0011 removes the unreferenced lyrics-only snapshot while keeping its
  // independent lyric row; 0012 adds only the group revision row and keeps the
  // legacy catalog.artistLinks JSON intact as a lossless snapshot.
  const expectedSeed = before.slice(0, -1).map((rows, index) => index === 3 ? rows.filter(row => row.id !== 's') : rows);
  const seeded = afterSeed.slice(0, -1).map((rows, index) => index === 8
    ? rows.filter(row => row.key !== 'catalog.artistGroups') : rows);
  assert.deepEqual(seeded, expectedSeed);
  const groupRevision = afterSeed[8].find(row => row.key === 'catalog.artistGroups');
  assert.deepEqual({ ...groupRevision }, {
    key: 'catalog.artistGroups', value_json: '{}', revision: 1, updated_at: '1', updated_by: null,
  });
  assert.ok(afterSeed[8].some(row => row.key === 'catalog.artistLinks'
    && row.value_json === '{"art_youtube_2":"art_local_1"}'));
  assert.ok(db.prepare("SELECT 1 AS kept FROM lyric_records WHERE track_id = 's'").get()?.kept);
  const migratedGroups = db.prepare('SELECT id, name, metadata_json FROM artist_groups').all();
  assert.equal(migratedGroups.length, 1);
  assert.match(migratedGroups[0].id, /^art_grp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  assert.equal(migratedGroups[0].name, '周杰伦');
  assert.deepEqual(db.prepare('SELECT artist_id, position FROM artist_group_members ORDER BY position').all()
    .map(row => [row.artist_id, row.position]), [['art_local_1', 0], ['art_youtube_2', 1]]);
  // One kugou extension seed plus the migrated group and its two member rows.
  assert.equal(afterSeed.at(-1)[0].revision, before.at(-1)[0].revision + 4);
  const schema = connection => connection.prepare(`SELECT type,name,sql FROM sqlite_schema
    WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name`).all();
  assert.deepEqual(schema(db), schema(fresh));
});
