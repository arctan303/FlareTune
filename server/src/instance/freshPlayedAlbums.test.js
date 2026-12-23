import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { admitExternalTracks } from './externalTrackRegistration.js';
import { sealExtensionSecrets } from '../sources/youtube/crypto.js';

const stamp = '2026-01-01T00:00:00.000Z';
const albumId = 'alb_youtube_MPREb_Release';
const one = 'trk_youtube_aBcDefGhijk';
const two = 'trk_youtube_ZBcDefGhijk';
const three = 'trk_youtube_NBcDefGhijk';
const coverUrl = '/media/covers/youtube?url=https%3A%2F%2Flh3.googleusercontent.com%2Fcover';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+bD1sAAAAASUVORK5CYII=', 'base64');
const secretEnv = { SETUP_SECRET: 'fresh-played-albums-synthetic-fixture-secret' };
const { secretsEnc, secretsIv } = await sealExtensionSecrets(secretEnv, {
  binding: { credentials: { clientId: 'syntheticClient', clientSecret: 'syntheticSecret', refreshToken: 'syntheticRefresh' } },
});

function setup(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  sqlite.prepare(`UPDATE extensions SET enabled = 1, status = 'ready', epoch = 'first', secrets_enc = ?, secrets_iv = ?
    WHERE id = 'youtube'`).run(secretsEnc, secretsIv);
  for (const accountId of ['member', 'other']) {
    sqlite.prepare(`INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?)`).run(accountId, accountId, accountId, stamp, stamp);
  }
  const db = {
    prepare(sql, values = []) {
      const statement = sqlite.prepare(sql);
      return {
        bind: (...bound) => db.prepare(sql, bound),
        async first() { return statement.get(...values) ?? null; },
        async all() { return { results: statement.all(...values) }; },
        async run() { return { meta: { changes: Number(statement.run(...values).changes) } }; },
        execute() {
          if (statement.columns().length > 0) return { results: statement.all(...values) };
          return { meta: { changes: Number(statement.run(...values).changes) } };
        },
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const calls = { tracks: [], albums: [], images: [], stored: [] };
  const objects = new Map();
  const context = {
    db,
    assertPublicVideo() {},
    env: { ...secretEnv, MEDIA_BUCKET: {
      async put(key, bytes, options) {
        calls.stored.push(key);
        if (objects.has(key)) return null;
        const value = { ...options, bytes };
        objects.set(key, value);
        return value;
      },
      async head(key) { return objects.get(key); },
    } },
    services: { async youtubeArtworkFetch(url) {
      calls.images.push(url);
      return new Response(png, { headers: { 'Content-Type': 'image/png' } });
    } },
    youtube: {
      async getTrack(_context, id, options) {
        calls.tracks.push(id);
        const track = { id, source: 'youtube', sourceId: id.slice('trk_youtube_'.length), title: 'A title',
          artist: 'The Artist', album: 'The Release', albumId, mediaType: 'audio', duration: 200,
          coverUrl, recordingVersion: 'fixture-version', availability: { status: 'available' } };
        if (options?.creditEvidence) {
          return { ...track, artistId: 'art_youtube_UCartist', artists: [
            { id: 'art_youtube_UCartist', sourceId: 'UCartist', name: 'The Artist' },
          ] };
        }
        return track;
      },
      async getAlbum(_context, id) {
        calls.albums.push(id);
        return { id, source: 'youtube', sourceId: id.slice('alb_youtube_'.length),
          title: 'The Release', artist: 'The Artist', artistId: 'art_youtube_UCartist', year: 2024, coverUrl };
      },
    },
  };
  const albums = () => sqlite.prepare('SELECT id, title, artist_display, artist_id, cover_ref FROM albums ORDER BY id')
    .all().map(row => ({ ...row }));
  const track = id => ({ ...sqlite.prepare('SELECT album_id, album_display, cover_ref, availability FROM tracks WHERE id = ?').get(id) });
  const admit = ids => admitExternalTracks(context, ids);
  return { sqlite, context, calls, objects, albums, track, admit };
}

test('admission writes the album and archives one shared cover for every track of that release', async t => {
  const { albums, track, admit, calls, objects } = setup(t);
  const result = await admit([one, two]);
  assert.deepEqual(result.admitted, [one, two]);
  assert.equal(calls.albums.filter(id => id === albumId).length, 1);
  assert.equal(calls.images.length, 1);
  assert.equal(objects.size, 1);
  const [saved, ...extras] = albums();
  assert.deepEqual(extras, []);
  assert.equal(saved.id, albumId);
  assert.equal(saved.title, 'The Release');
  assert.equal(saved.artist_display, 'The Artist');
  assert.equal(saved.artist_id, 'art_youtube_UCartist');
  assert.match(saved.cover_ref, /^cover\/[0-9a-f]{16}\.png$/);
  assert.deepEqual(track(one), { album_id: albumId, album_display: 'The Release', cover_ref: saved.cover_ref, availability: 'available' });
  assert.equal(track(two).album_id, albumId);
  assert.equal(track(two).cover_ref, saved.cover_ref);
  const before = { albums: calls.albums.length, images: calls.images.length, tracks: calls.tracks.length };
  await admit([one]);
  assert.deepEqual({ albums: calls.albums.length, images: calls.images.length }, { albums: before.albums, images: before.images });
  assert.equal(calls.tracks.length, before.tracks);
});

test('an existing album cover avoids refetching artwork while a custom track cover is preserved', async t => {
  const { sqlite, albums, track, admit, calls } = setup(t);
  const savedCover = 'cover/0123456789abcdef.jpg';
  await admit([one]);
  assert.equal(calls.images.length, 1);
  sqlite.prepare('UPDATE tracks SET cover_ref = ? WHERE id = ?').run(savedCover, one);
  sqlite.prepare('UPDATE albums SET cover_ref = ? WHERE id = ?').run(savedCover, albumId);
  sqlite.prepare('UPDATE tracks SET cataloged_at = NULL WHERE id = ?').run(one);
  await admit([one]);
  assert.equal(calls.images.length, 1);
  assert.equal(albums()[0].cover_ref, savedCover);
  assert.equal(track(one).cover_ref, savedCover);
});

test('mismatched release metadata is discarded and an epoch rotation rolls the whole admission back', async t => {
  const { sqlite, albums, track, admit, calls, context } = setup(t);
  const readAlbum = context.youtube.getAlbum;
  context.youtube.getAlbum = async (...args) => ({ ...await readAlbum(...args), sourceId: 'MPREb_Foreign' });
  await admit([one]);
  assert.equal(albums().length, 0);
  assert.equal(calls.images.length, 0);
  assert.equal(track(one).album_id, null);

  // A rotated source epoch prevents the verified plan from committing any row.
  const { sqlite: freshSqlite, albums: freshAlbums, track: freshTrack, admit: freshAdmit, calls: freshCalls, context: fresh } = setup(t);
  const fetchTrack = fresh.youtube.getTrack;
  fresh.youtube.getTrack = async (...args) => {
    const result = await fetchTrack(...args);
    freshSqlite.prepare("UPDATE extensions SET epoch = 'rotated' WHERE id = 'youtube'").run();
    return result;
  };
  await assert.rejects(freshAdmit([two]), { code: 'SOURCE_CHANGED', status: 409 });
  assert.deepEqual(freshAlbums(), []);
  assert.equal(freshCalls.images.length, 0);
  assert.equal(freshSqlite.prepare('SELECT COUNT(*) n FROM tracks WHERE source = ?').get('youtube').n, 0);
  assert.equal(track(one).album_id, null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM tracks WHERE source = ?').get('youtube').n, 1);
});
