import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { archivePlayedYouTubeAlbums } from './freshPlayedAlbums.js';

const stamp = '2026-01-01T00:00:00.000Z';
const albumId = 'alb_youtube_MPREb_Release';
const secondAlbumId = 'alb_youtube_MPREb_Other';
const one = 'trk_youtube_aBcDefGhijk';
const two = 'trk_youtube_ZBcDefGhijk';
const three = 'trk_youtube_NBcDefGhijk';
const four = 'trk_youtube_4BcDefGhijk';
const five = 'trk_youtube_5BcDefGhijk';
const coverUrl = '/media/covers/youtube?url=https%3A%2F%2Flh3.googleusercontent.com%2Fcover';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+bD1sAAAAASUVORK5CYII=', 'base64');

function setup(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  sqlite.prepare("UPDATE extensions SET enabled = 1, status = 'ready', epoch = 'first' WHERE id = 'youtube'").run();
  for (const accountId of ['member', 'other']) {
    sqlite.prepare(`INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?)`).run(accountId, accountId, accountId, stamp, stamp);
  }
  const db = {
    prepare(sql, values = []) {
      const statement = sqlite.prepare(sql);
      return {
        bind: (...values) => db.prepare(sql, values),
        async first() { return statement.get(...values) ?? null; },
        async all() { return { results: statement.all(...values) }; },
        async run() { return statement.run(...values); },
      };
    },
  };
  const calls = { tracks: [], albums: [], images: [], stored: [] };
  const objects = new Map();
  const context = {
    db,
    accountId: 'member',
    env: { MEDIA_BUCKET: {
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
      async getTrack(_context, id) {
        calls.tracks.push(id);
        return { id, source: 'youtube', sourceId: id.slice('trk_youtube_'.length), albumId,
          mediaType: 'audio', availability: { status: 'available' } };
      },
      async getAlbum(_context, id) {
        calls.albums.push(id);
        return { id, source: 'youtube', sourceId: id.slice('alb_youtube_'.length),
          title: 'The Release', artist: 'The Artist', coverUrl };
      },
    },
  };
  function addTrack(id, providerAlbumId, { accountId = 'member', played = true, admitted = true, verified = true, coverRef = coverUrl } = {}) {
    sqlite.prepare(`INSERT INTO tracks (id, source, source_id, title, metadata_json, cover_ref,
        created_at, updated_at, cataloged_at, source_verified_at)
      VALUES (?, 'youtube', ?, 'A title', ?, ?, ?, ?, ?, ?)`)
      .run(id, id.slice('trk_youtube_'.length), JSON.stringify({ youtubeAlbumId: providerAlbumId }), coverRef, stamp, stamp,
        admitted ? stamp : null, verified ? stamp : null);
    if (played) sqlite.prepare('INSERT INTO member_play_events VALUES (?, ?, ?, ?, ?)').run(accountId, 'event_' + id, id, stamp, stamp);
  }
  const albums = () => sqlite.prepare('SELECT id, title, artist_display, cover_ref FROM albums ORDER BY id').all().map(row => ({ ...row }));
  const track = id => ({ ...sqlite.prepare('SELECT album_id, album_display, cover_ref FROM tracks WHERE id = ?').get(id) });
  const archive = ids => archivePlayedYouTubeAlbums(context, ids);
  return { sqlite, context, calls, objects, addTrack, track, albums, archive };
}

test('archives admitted tracks with this account’s accepted plays and shares one cover per album', async t => {
  const { addTrack, archive, albums, track, calls, objects } = setup(t);
  addTrack(one, albumId);
  addTrack(two, secondAlbumId, { played: false });
  addTrack(three, secondAlbumId, { accountId: 'other' });
  addTrack(four, secondAlbumId, { admitted: false });
  addTrack(five, secondAlbumId, { verified: false });
  await archive([one, two, three, four, five, one]);
  assert.deepEqual(calls.albums, [albumId]);
  assert.deepEqual(calls.tracks, []);
  assert.equal(calls.images.length, 1);
  assert.equal(objects.size, 1);
  const [saved, ...extras] = albums();
  assert.deepEqual(extras, []);
  assert.equal(saved.id, albumId);
  assert.equal(saved.title, 'The Release');
  assert.equal(saved.artist_display, 'The Artist');
  assert.match(saved.cover_ref, /^cover\/[0-9a-f]{16}\.png$/);
  assert.deepEqual(track(one), { album_id: albumId, album_display: 'The Release', cover_ref: saved.cover_ref });
  assert.equal(track(two).album_id, null);
  assert.equal(track(three).album_id, null);
  assert.equal(track(four).album_id, null);
  assert.equal(track(five).album_id, null);
  await archive([one]);
  assert.deepEqual(calls.albums, [albumId]);
  assert.equal(calls.images.length, 1);
});

test('looks up old tracks by exact provider ID and leaves an existing track cover intact', async t => {
  const { addTrack, archive, albums, track, calls } = setup(t);
  const savedCover = 'cover/0123456789abcdef.jpg';
  addTrack(one, undefined, { coverRef: savedCover });
  addTrack(two, albumId);
  await archive([one, two]);
  assert.deepEqual(calls.tracks, [one]);
  assert.deepEqual(calls.albums, [albumId]);
  assert.equal(calls.images.length, 1);
  assert.equal(track(one).album_id, albumId);
  assert.equal(track(one).cover_ref, savedCover);
  assert.equal(track(two).album_id, albumId);
  assert.equal(track(two).cover_ref, albums()[0].cover_ref);
});

test('retains metadata across image failure and fills the cover when the album is played again', async t => {
  const { context, addTrack, archive, albums, track, calls } = setup(t);
  addTrack(one, albumId);
  const imageFetcher = context.services.youtubeArtworkFetch;
  context.services.youtubeArtworkFetch = async () => new Response(null, { status: 503 });
  await archive([one]);
  assert.equal(albums()[0].cover_ref, null);
  assert.equal(track(one).cover_ref, coverUrl);
  context.services.youtubeArtworkFetch = imageFetcher;
  await archive([one]);
  assert.equal(calls.albums.length, 2);
  assert.ok(albums()[0].cover_ref);
  assert.equal(track(one).cover_ref, albums()[0].cover_ref);
});

test('discards a mismatched provider album or obsolete configuration before attaching a cover', async t => {
  const { sqlite, context, addTrack, archive, albums, track, calls } = setup(t);
  addTrack(one, albumId);
  const readAlbum = context.youtube.getAlbum;
  context.youtube.getAlbum = async (...args) => ({ ...await readAlbum(...args), sourceId: 'MPREb_Foreign' });
  await archive([one]);
  assert.deepEqual(albums(), []);
  assert.equal(calls.images.length, 0);
  context.youtube.getAlbum = async (...args) => {
    const result = await readAlbum(...args);
    sqlite.prepare("UPDATE extensions SET epoch = 'rotated' WHERE id = 'youtube'").run();
    return result;
  };
  await archive([one]);
  assert.deepEqual(albums(), []);
  assert.equal(calls.images.length, 0);
  assert.equal(track(one).album_id, null);
});
