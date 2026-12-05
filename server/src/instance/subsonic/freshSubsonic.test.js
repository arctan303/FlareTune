import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { hashPassword } from '../../auth/local/crypto.js';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { PASSWORD_KDF_ROUNDS } from '../credentialFormat.js';
import { changeFreshPassword } from '../freshAuth.js';
import { readAccountPlaylist } from '../freshLibrary.js';
import { saveTrackLyrics } from '../freshLyrics.js';
import { handleFreshSubsonic, readFreshSubsonicSettings, writeFreshSubsonicSettings } from '../freshSubsonic.js';

const password = 'fixture-original-password';
const timestamp = '2026-01-01T00:00:00.000Z';
const trackId = 'trk_loc_fixture';
const trackId2 = 'trk_loc_fixture_2';
const externalId = 'trk_youtube_aBcDefGhijk';
const audio = new Uint8Array([73, 68, 51, 2, 4, 6, 8, 10]);
const setupSecret = 'fixture-native-subsonic-secret-not-production';
const material = await hashPassword(password);

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  const tool = { beforeBatch: null };
  const db = {
    prepare(sql, parameters = []) {
      const stmt = sqlite.prepare(sql);
      return { sql,
        bind: (...values) => db.prepare(sql, values),
        async run() { return { meta: { changes: Number(stmt.run(...parameters).changes) } }; },
        async first() { return stmt.get(...parameters) ?? null; },
        async all() { return { results: stmt.all(...parameters) }; },
      };
    },
    async batch(statements) {
      tool.beforeBatch?.(statements);
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) {
          results.push(/^\s*SELECT\b|\bRETURNING\b/u.test(statement.sql) ? await statement.all() : await statement.run());
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  for (const id of ['listener', 'another']) {
    sqlite.prepare(`INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?)`).run(id, id, id, timestamp, timestamp);
    sqlite.prepare(`INSERT INTO account_credentials(account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, material.kdf, JSON.parse(material.kdf_params_json).iterations,
      material.salt, material.password_hash, timestamp);
    sqlite.prepare(`INSERT INTO account_sessions(token_hash, account_id, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(`${id}-key`, id, timestamp);
    sqlite.prepare(`INSERT INTO member_playlists(id, account_id, kind, name, created_at, updated_at)
      VALUES (?, ?, 'favorite', 'Favorites', ?, ?)`).run(`fav_${id}`, id, timestamp, timestamp);
  }
  sqlite.prepare(`INSERT INTO artists(id, source, source_id, name, name_norm, created_at, updated_at)
    VALUES ('local_artist', 'local', 'artist', 'Fixture Artist', 'fixture artist', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO albums(id, source, source_id, title, title_norm, artist_display, artist_id, cover_ref, created_at, updated_at)
    VALUES ('local_album', 'local', 'album', 'Fixture Album', 'fixture album', 'Fixture Artist', 'local_artist',
      'cover/0123456789abcdef.jpg', ?, ?)`).run(timestamp, timestamp);
  const insertTrack = sqlite.prepare(`INSERT INTO tracks(id, source, source_id, recording_version, title, title_norm,
    artist_id, artist_display, artist_norm, album_id, album_display, album_norm, language, mime_type, duration_sec,
    media_ref, cover_ref, created_at, updated_at)
    VALUES (?, 'local', ?, 'recording-1', ?, ?, 'local_artist', 'Fixture Artist', 'fixture artist', 'local_album',
      'Fixture Album', 'fixture album', 'en', 'audio/mpeg', 5, 'audio/0123456789abcdef.mp3',
      'cover/0123456789abcdef.jpg', ?, ?)`);
  insertTrack.run(trackId, 'physical-1', 'Fixture Track', 'fixture track', timestamp, timestamp);
  insertTrack.run(trackId2, 'physical-2', 'Second Tune', 'second tune', timestamp, timestamp);
  sqlite.prepare("INSERT INTO instance_settings (key, value_json, revision, updated_at) VALUES ('lyrics.ai', ?, 1, ?)")
    .run('{"onlineEnabled":false}', timestamp);
  const objects = new Map([
    ['media/audio/0123456789abcdef.mp3', { data: audio, contentType: 'audio/mpeg', etag: 'sound' }],
    ['media/cover/0123456789abcdef.jpg', { data: new Uint8Array([255, 216, 255]), contentType: 'image/jpeg', etag: 'cover' }],
  ]);
  const bucket = {
    async head(key) { return object(key); },
    async get(key, options) { return object(key, options?.range?.get('Range')); },
    async put(key, input) {
      const data = new TextEncoder().encode(input);
      const etag = crypto.randomUUID();
      objects.set(key, { data, contentType: 'application/json', etag });
      return { etag };
    },
    async delete(key) { objects.delete(key); },
  };
  function object(key, range) {
    const value = objects.get(key);
    if (!value) return null;
    const match = /^bytes=(\d+)-(\d+)$/u.exec(range || '');
    const data = match ? value.data.slice(Number(match[1]), Number(match[2]) + 1) : value.data;
    return { size: value.data.length, etag: value.etag, httpMetadata: { contentType: value.contentType },
      body: new Blob([data]).stream(), text: async () => new TextDecoder().decode(data) };
  }
  const env = { DB: db, MEDIA_BUCKET: bucket, SETUP_SECRET: setupSecret };
  const session = (id = 'listener') => ({ mode: 'normal', tokenHash: `${id}-key`, account: { accountId: id, role: 'member' } });
  const setupRequest = new Request('https://subsonic.fixture/api/account/subsonic', { headers: { 'CF-Connecting-IP': '192.0.2.9' } });
  const set = (enabled, revision, owner = 'listener', currentPassword = password) => writeFreshSubsonicSettings(db, session(owner),
    { enabled, expectedRevision: revision, currentPassword }, env, setupRequest);
  return { sqlite, db, env, set, session, tool };
}

let requestSequence = 0;
function call(env, method, { id, query = {}, owner = 'listener', authenticated = true, format = 'json', headers, verb = 'GET' } = {}) {
  const salt = 'fixture-request-salt';
  const url = new URL(`https://subsonic.fixture/rest/${method}.view`);
  url.searchParams.set('v', '1.16.1');
  url.searchParams.set('c', 'fixture');
  if (format) url.searchParams.set('f', format);
  if (id) url.searchParams.set('id', id);
  if (authenticated) {
    url.searchParams.set('u', owner);
    url.searchParams.set('s', salt);
    url.searchParams.set('t', createHash('md5').update(password + salt, 'utf8').digest('hex'));
  }
  for (const [name, value] of Object.entries(query)) for (const item of Array.isArray(value) ? value : [value]) {
    url.searchParams.append(name, item);
  }
  return handleFreshSubsonic(new Request(url, {
    method: verb, headers: { 'CF-Connecting-IP': `192.0.2.${++requestSequence}`, ...headers },
  }), env);
}

async function json(reply) {
  assert.equal(reply.status, 200);
  return (await reply.json())['subsonic-response'];
}

test('fresh credentials opt in, encryption does not expose the password, rotation and password change revoke protocol', async t => {
  const { sqlite, db, env, set, session } = fixture(t);
  const value = await readFreshSubsonicSettings(db, session(), env);
  assert.deepEqual(value, { enabled: false, revision: 0 });
  assert.equal((await json(await call(env, 'ping'))).error.code, 40);
  await assert.rejects(set(true, 0, 'listener', 'wrong-password'), { status: 401 });
  const enabled = await set(true, 0);
  assert.equal(enabled.enabled, true);
  assert.equal((await json(await call(env, 'ping'))).status, 'ok');
  assert.equal((await json(await call(env, 'ping', { owner: 'another' }))).error.code, 40);
  const credential = sqlite.prepare('SELECT * FROM subsonic_credentials WHERE account_id = ?').get('listener');
  assert.equal(credential.enabled, 1);
  assert.ok(credential.password_enc && credential.password_iv);
  assert.ok(!JSON.stringify(credential).includes(password));
  await assert.rejects(set(false, 0), { status: 409 });
  const rotated = { ...env, SETUP_SECRET: `${setupSecret}-rotated` };
  assert.deepEqual(await readFreshSubsonicSettings(db, session(), rotated), { ...enabled, enabled: false });
  assert.equal((await json(await call(rotated, 'ping'))).error.code, 40);

  const deriveBits = t.mock.method(crypto.subtle, 'deriveBits');
  await changeFreshPassword(db, session(), { currentPassword: password, newPassword: 'new-fixture-password' });
  assert.equal(deriveBits.mock.callCount(), 2 * PASSWORD_KDF_ROUNDS);
  const cleared = sqlite.prepare('SELECT * FROM subsonic_credentials WHERE account_id = ?').get('listener');
  assert.deepEqual([cleared.enabled, cleared.password_enc, cleared.password_iv], [0, '', '']);
  assert.equal((await json(await call(env, 'ping'))).error.code, 40);
  assert.equal((await json(await call(env, 'getOpenSubsonicExtensions', { authenticated: false }))).openSubsonicExtensions[0].name, 'songLyrics');
});

test('catalog, private original media and Workbench OpenSubsonic lyrics use the native records', async t => {
  const { db, env, set, session } = fixture(t);
  await set(true, 0);
  const search = (await json(await call(env, 'search3', { query: { query: 'fixture' } }))).searchResult3;
  assert.deepEqual(search.artist.map(row => row.id), ['local_artist']);
  assert.deepEqual(search.album.map(row => row.id), ['local_album']);
  assert.deepEqual(search.song.map(row => row.id), [trackId, trackId2]);
  const album = (await json(await call(env, 'getAlbum', { id: 'local_album' }))).album;
  assert.equal(album.songCount, 2);
  assert.equal(album.duration, 10);
  assert.equal(album.song[0].contentType, 'audio/mpeg');
  const range = await call(env, 'stream', { id: trackId, headers: { Range: 'bytes=2-4' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('Content-Range'), 'bytes 2-4/8');
  assert.equal(range.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), audio.slice(2, 5));
  const unauthorized = await call(env, 'stream', { id: trackId, authenticated: false, verb: 'HEAD' });
  assert.equal(unauthorized.status, 400);
  assert.equal(unauthorized.headers.get('Content-Type'), 'text/xml; charset=utf-8');
  assert.equal(await unauthorized.text(), '');
  const audioOptions = await call(env, 'stream', { id: trackId, query: { format: 'aac' } });
  assert.equal(audioOptions.status, 400);
  const cover = await call(env, 'getCoverArt', { id: album.coverArt });
  assert.equal(cover.status, 200);
  assert.equal(cover.headers.get('Content-Type'), 'image/jpeg');

  await saveTrackLyrics({ db, env, accountId: 'listener', session: session() }, trackId, {
    expectedRevision: 0, etag: null, recordingVersion: 'recording-1', offsetMs: 50, translationLanguage: 'zh',
    lines: [{ time: 1, endTime: 2, text: 'Hello', tlyric: '你好', words: [{ text: 'Hello', startTime: 1, endTime: 2 }] }],
  });
  const layered = await json(await call(env, 'getLyricsBySongId', { id: trackId, query: { enhanced: 'true' } }));
  assert.equal(layered.lyricsList.structuredLyrics[0].line[0].start, 1050);
  assert.equal(layered.lyricsList.structuredLyrics[0].cueLine[0].cue[0].byteEnd, 4);
  assert.equal(layered.lyricsList.structuredLyrics[1].line[0].value, '你好');
  const plain = await json(await call(env, 'getLyrics', { query: { title: 'Fixture Track', artist: 'Fixture Artist' } }));
  assert.equal(plain.lyrics.value, 'Hello');
});

test('protocol playlist writes are private and atomic and preserve Web-only mixed items', async t => {
  const { sqlite, db, env, set, tool } = fixture(t);
  await set(true, 0);
  await set(true, 0, 'another');
  const created = (await json(await call(env, 'createPlaylist', { query: { name: 'Private list', songId: trackId } }))).playlist;
  const other = await json(await call(env, 'getPlaylist', { id: created.id, owner: 'another' }));
  assert.equal(other.error.code, 70);
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, title, created_at, updated_at, cataloged_at, source_verified_at)
    VALUES (?, 'youtube', 'aBcDefGhijk', 'Same name', ?, ?, ?, ?)`).run(externalId, timestamp, timestamp, timestamp, timestamp);
  sqlite.prepare(`INSERT INTO member_playlist_items(playlist_id, track_id, sort_order, added_at)
    VALUES (?, ?, 1, ?)`).run(created.id, externalId, timestamp);
  assert.equal((await json(await call(env, 'updatePlaylist', { query: { playlistId: created.id,
    songIndexToRemove: '0', songIdToAdd: trackId2, name: 'Edited through Subsonic' } }))).status, 'ok');
  assert.deepEqual((await readAccountPlaylist(db, 'listener', created.id)).playlist.tracks.map(row => row.id), [trackId2, externalId]);
  const detail = (await json(await call(env, 'getPlaylist', { id: created.id }))).playlist;
  assert.equal(detail.name, 'Edited through Subsonic');
  assert.deepEqual(detail.entry.map(row => row.id), [trackId2]);
  assert.equal((await json(await call(env, 'star', { id: trackId2 }))).status, 'ok');
  assert.deepEqual((await readAccountPlaylist(db, 'listener', 'fav_listener')).playlist.tracks.map(row => row.id), [trackId2]);

  tool.beforeBatch = statements => {
    if (statements.some(statement => statement.sql.includes('UPDATE member_playlists SET'))) {
      sqlite.prepare("UPDATE subsonic_credentials SET enabled = 0 WHERE account_id = 'listener'").run();
    }
  };
  assert.equal((await json(await call(env, 'unstar', { id: trackId2 }))).status, 'failed');
  assert.deepEqual((await readAccountPlaylist(db, 'listener', 'fav_listener')).playlist.tracks.map(row => row.id), [trackId2]);
  assert.equal((await json(await call(env, 'ping'))).error.code, 40);
});
