import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';

const dir = new URL('../../db/migrations-flaretune/', import.meta.url);

test('output retirement on an upgraded instance preserves members, library, history and unrelated integrations', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  const files = readdirSync(dir).filter(name => /^000[1-5]_.*\.sql$/.test(name)).sort();
  assert.equal(files.length, 5);
  for (const name of files) db.exec(readFileSync(new URL(name, dir), 'utf8'));
  db.exec(`
    INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at)
      VALUES ('a','listener','Listener','member','1','1');
    INSERT INTO xiaomi_connections VALUES ('a','synthetic','synthetic','ready','1');
    INSERT INTO tracks(id, source, source_id, title, created_at, updated_at) VALUES ('a','local','a','Test','1','1');
    INSERT INTO member_playlists(id, account_id, name, created_at, updated_at) VALUES ('p','a','Test','1','1');
    INSERT INTO member_playlist_items VALUES ('p','a',0,'1');
    INSERT INTO member_play_events VALUES ('a','e','a','1','1');`);
  const snapshot = () => ['accounts','tracks','member_playlists','member_playlist_items','member_play_events',
    'member_track_plays','member_library_sync','catalog_sync'].map(table => db.prepare('SELECT * FROM ' + table).all());
  const before = snapshot();
  const others = db.prepare("SELECT * FROM extensions WHERE id <> 'xiaomi' ORDER BY id").all();
  const migration = readFileSync(new URL('0006_retire_xiaomi_output.sql', dir), 'utf8');
  db.exec(migration);
  db.exec(migration);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(db.prepare('SELECT * FROM extensions ORDER BY id').all(), others);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'xiaomi_connections'").get(), undefined);
  const fresh = new DatabaseSync(':memory:');
  t.after(() => fresh.close());
  for (const stmt of BASELINE_STATEMENTS) fresh.exec(stmt);
  assert.equal(fresh.prepare("SELECT name FROM sqlite_schema WHERE name = 'xiaomi_connections'").get(), undefined);
  assert.equal(fresh.prepare("SELECT id FROM extensions WHERE id = 'xiaomi'").get(), undefined);
});
