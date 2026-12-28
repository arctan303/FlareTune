import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { hashPassword } from '../../auth/local/crypto.js';
import { SourceRegistry } from '../../sources/registry.js';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { readAccountPlaylist } from '../freshLibrary.js';
import { handleFreshSubsonic, writeFreshSubsonicSettings } from '../freshSubsonic.js';

const password = 'fixture-subsonic-password';
const timestamp = '2026-06-01T00:00:00.000Z';
const setupSecret = 'fixture-subsonic-extended-secret-value-0001';
const audioBytes = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 1, 2, 3]);
const coverBytes = new Uint8Array([255, 216, 255, 224]);
const photoBytes = new Uint8Array([255, 216, 255, 225]);
const webpBytes = new Uint8Array([82, 73, 70, 70]);
const avatarUuid = '11111111-2222-4333-8444-555555555555';
const plCoverUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const groupId = 'art_grp_12345678-1234-4123-8123-123456789abc';
const material = await hashPassword(password);

function createFixture(t, { externalReady = true, chineseScript = 'original', uiLanguage = 'auto' } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);

  const db = {
    prepare(sql, parameters = []) {
      const stmt = sqlite.prepare(sql);
      return {
        sql,
        bind: (...values) => db.prepare(sql, values),
        async run() { return { meta: { changes: Number(stmt.run(...parameters).changes) } }; },
        async first() { return stmt.get(...parameters) ?? null; },
        async all() { return { results: stmt.all(...parameters) }; },
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) {
          results.push(/^\s*SELECT\b|\bRETURNING\b/u.test(statement.sql)
            ? await statement.all()
            : await statement.run());
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };

  sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, avatar_ref, created_at, updated_at)
    VALUES ('listener', 'listener', 'Listener', 'member', ?, ?, ?)`).run(avatarUuid, timestamp, timestamp);
  sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
    VALUES ('listener', ?, ?, ?, ?, ?)`).run(
    material.kdf, JSON.parse(material.kdf_params_json).iterations, material.salt, material.password_hash, timestamp,
  );
  sqlite.prepare(`INSERT INTO account_sessions (token_hash, account_id, mode, created_at, expires_at)
    VALUES ('listener-key', 'listener', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(timestamp);
  sqlite.prepare(`INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at)
    VALUES ('fav_listener', 'listener', 'favorite', 'Favorites', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO member_playlists (id, account_id, kind, name, cover_ref, created_at, updated_at)
    VALUES ('pl_custom', 'listener', 'regular', 'Mix List', ?, ?, ?)`).run(plCoverUuid, timestamp, timestamp);

  sqlite.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at)
    VALUES ('lyrics.ai', ?, 1, ?)`).run(JSON.stringify({ onlineEnabled: false, chineseScript }), timestamp);
  sqlite.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at)
    VALUES ('account.ui_language.listener', ?, 1, ?)`).run(JSON.stringify(uiLanguage), timestamp);

  // Artists: local artist with fixed photo & alias, collab artist, external artist merged into group.
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES ('art_loc_alpha', 'local', 'alpha', 'Alpha Artist', 'alpha artist', '', 'alpha artist', ?, ?, ?)`).run(
    JSON.stringify({ displayName: 'Alpha Display', aliases: ['AlphaAlias'], artistPhotos: { revision: 2, photo: { ref: 'current', type: 'image/jpeg' } } }),
    timestamp, timestamp,
  );
  sqlite.prepare(`INSERT INTO catalog_aliases (kind, entity_id, name, normalized)
    VALUES ('artist', 'art_loc_alpha', 'AlphaAlias', 'alphaalias')`).run();
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES ('art_loc_beta', 'local', 'beta', '周杰伦', '周杰伦', '', '周杰伦', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES ('art_kugou_9001', 'kugou', '9001', 'Kugou Singer', 'kugou singer', '', 'kugou singer', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO artist_groups (id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES (?, 'Merged Star', 'merged star', '', 'merged star', ?, ?, ?)`).run(
    groupId, JSON.stringify({ aliases: ['StarAlias'], artistPhotos: { revision: 1, photo: { ref: 'current', type: 'image/jpeg' } } }),
    timestamp, timestamp,
  );
  sqlite.prepare(`INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
    VALUES (?, 'art_loc_alpha', 0, ?), (?, 'art_kugou_9001', 1, ?)`).run(groupId, timestamp, groupId, timestamp);
  sqlite.prepare(`INSERT INTO catalog_aliases (kind, entity_id, name, normalized)
    VALUES ('artist', ?, 'StarAlias', 'staralias')`).run(groupId);

  // Albums: 2022 local album (with cover), 2024 external album (with cover).
  sqlite.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('alb_loc_1', 'local', 'alb1', 'First Album', 'first album', '', 'first album', 'Alpha Artist', 'art_loc_alpha', 2022, 'cover/0123456789abcdef.jpg', ?, ?, ?)`).run(
    JSON.stringify({ displayName: 'First Album Edit' }), timestamp, timestamp,
  );
  sqlite.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('alb_kugou_1', 'kugou', 'ka1', 'Cloud Album', 'cloud album', '', 'cloud album', 'Kugou Singer', 'art_kugou_9001', 2024, '/media/covers/kugou?url=https%3A%2F%2Fimge.kugou.com%2Fcover.jpg', '{}', ?, ?)`).run(
    timestamp, timestamp,
  );

  // Tracks: local track 1 (placeholder cover -> falls back to album cover, replaygain, zh, contributor beta),
  // external kugou track (cataloged + verified, en), disabled youtube track (cataloged + verified).
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, title_norm, romanized_norm, search_grams,
    artist_id, artist_display, artist_norm, album_id, album_display, album_norm, language, mime_type, duration_sec, file_size,
    media_ref, cover_ref, replaygain_track_db, replaygain_track_peak, created_at, updated_at)
    VALUES ('trk_loc_1', 'local', 'l1', 'v1', '繁體歌曲', '繁體歌曲', '', '繁體歌曲',
      'art_loc_alpha', 'Alpha Artist', 'alpha artist', 'alb_loc_1', 'First Album', 'first album', 'zh', 'audio/mpeg', 180, 12345,
      'audio/0123456789abcdef.mp3', '/placeholder-album.svg', -6.5, 0.92, ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO track_contributors (track_id, position, artist_id) VALUES ('trk_loc_1', 1, 'art_loc_beta')`).run();

  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, title_norm, romanized_norm, search_grams,
    artist_id, artist_display, artist_norm, album_id, album_display, album_norm, language, mime_type, duration_sec,
    cover_ref, cataloged_at, source_verified_at, created_at, updated_at)
    VALUES ('trk_kugou_ext1', 'kugou', 'ext1', 'v1', 'Sky High', 'sky high', '', 'sky high',
      'art_kugou_9001', 'Kugou Singer', 'kugou singer', 'alb_kugou_1', 'Cloud Album', 'cloud album', 'en', 'audio/flac', 210,
      '/media/covers/kugou?url=https%3A%2F%2Fimge.kugou.com%2Ftrack.jpg', ?, ?, ?, ?)`).run(timestamp, timestamp, timestamp, timestamp);

  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, title_norm, romanized_norm, search_grams,
    artist_id, artist_display, artist_norm, album_id, album_display, album_norm, language, mime_type, duration_sec,
    cataloged_at, source_verified_at, created_at, updated_at)
    VALUES ('trk_youtube_off1', 'youtube', 'off1', 'v1', 'Offline YT', 'offline yt', '', 'offline yt',
      'art_loc_alpha', 'Alpha Artist', 'alpha artist', 'alb_loc_1', 'First Album', 'first album', 'ja', 'audio/webm', 150,
      ?, ?, ?, ?)`).run(timestamp, timestamp, timestamp, timestamp);

  sqlite.prepare(`INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at)
    VALUES ('pl_custom', 'trk_loc_1', 0, ?), ('pl_custom', 'trk_kugou_ext1', 1, ?), ('pl_custom', 'trk_youtube_off1', 2, ?)`).run(
    timestamp, timestamp, timestamp,
  );

  const objects = new Map([
    ['media/audio/0123456789abcdef.mp3', { data: audioBytes, contentType: 'audio/mpeg', etag: '"audio-1"' }],
    ['media/cover/0123456789abcdef.jpg', { data: coverBytes, contentType: 'image/jpeg', etag: '"cover-1"' }],
    [`media/artist-photos/${groupId}`, { data: photoBytes, contentType: 'image/jpeg', etag: '"group-photo-1"' }],
    [`users/listener/avatars/${avatarUuid}.webp`, { data: webpBytes, contentType: 'image/webp', etag: '"avatar-1"' }],
    [`users/listener/playlist-covers/${plCoverUuid}.webp`, { data: webpBytes, contentType: 'image/webp', etag: '"pl-cover-1"' }],
  ]);
  const bucket = {
    async head(key) { return getObj(key); },
    async get(key) { return getObj(key); },
  };
  function getObj(key) {
    const val = objects.get(key);
    if (!val) return null;
    return {
      size: val.data.length,
      etag: val.etag,
      httpEtag: val.etag,
      httpMetadata: { contentType: val.contentType },
      body: new Blob([val.data]).stream(),
    };
  }

  const streamCalls = [];
  const coverCalls = [];
  const kugouProvider = {
    id: 'kugou',
    isExternal: true,
    displayName: 'KuGou Music',
    async getStatus() {
      return { enabled: externalReady, status: externalReady ? 'ready' : 'disabled', connected: externalReady, epoch: '1' };
    },
    async search() { return { tracks: [], artists: [], albums: [] }; },
    async getTrack() { return null; },
    async streamMedia(_ctx, id, request) {
      const quality = new URL(request.url).searchParams.get('quality');
      streamCalls.push({ id, quality, method: request.method });
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg', 'X-Resolved-Quality': quality || '' },
      });
    },
    async proxyCoverImage(_ctx, request) {
      coverCalls.push(request.url);
      return new Response(coverBytes, { status: 200, headers: { 'Content-Type': 'image/jpeg', ETag: '"ext-cover-1"' } });
    },
  };
  const youtubeProvider = {
    id: 'youtube',
    isExternal: true,
    displayName: 'YouTube Music',
    async getStatus() { return { enabled: false, status: 'disabled', connected: false, epoch: '0' }; },
    async search() { return { tracks: [], artists: [], albums: [] }; },
    async getTrack() { return null; },
    async streamMedia() { throw new Error('Should not stream disabled source'); },
  };
  const registry = new SourceRegistry().register(kugouProvider).register(youtubeProvider);

  const env = { DB: db, MEDIA_BUCKET: bucket, SETUP_SECRET: setupSecret };
  const session = { mode: 'normal', tokenHash: 'listener-key', account: { accountId: 'listener', role: 'member' } };
  const enable = () => writeFreshSubsonicSettings(
    db, session, { enabled: true, expectedRevision: 0, currentPassword: password }, env,
    new Request('https://subsonic.fixture/api/account/subsonic', { headers: { 'CF-Connecting-IP': '192.0.2.1' } }),
  );

  const call = (method, { query = {}, format = 'json', httpMethod = 'GET', headers = {}, ip = '192.0.2.10', pwd = password } = {}) => {
    const salt = 'fixture-salt-value';
    const baseParams = new URLSearchParams();
    baseParams.set('v', '1.16.1');
    baseParams.set('c', 'Symfonium');
    if (format) baseParams.set('f', format);
    baseParams.set('u', 'listener');
    baseParams.set('s', salt);
    baseParams.set('t', createHash('md5').update(pwd + salt, 'utf8').digest('hex'));
    for (const [k, v] of Object.entries(query)) {
      for (const item of Array.isArray(v) ? v : [v]) baseParams.append(k, String(item));
    }
    const url = new URL(`https://subsonic.fixture/rest/${method}.view`);
    let init = { method: httpMethod, headers: { 'CF-Connecting-IP': ip, ...headers } };
    if (httpMethod === 'POST') {
      init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      init.body = baseParams.toString();
    } else {
      url.search = baseParams.toString();
    }
    return handleFreshSubsonic(new Request(url, init), env, undefined, { registry });
  };

  return { sqlite, db, env, enable, call, streamCalls, coverCalls };
}

const parseJson = async res => (await res.json())['subsonic-response'];

test('P0 rate limiting: 25 valid requests from same IP succeed with zero audit_events writes, failures stay isolated', async t => {
  const f = createFixture(t);
  await f.enable();
  for (let i = 0; i < 25; i += 1) {
    const data = await parseJson(await f.call('ping'));
    assert.equal(data.status, 'ok');
  }
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS total FROM audit_events WHERE action LIKE 'auth.attempt.%'").get().total, 1);

  for (let i = 0; i < 15; i += 1) {
    const res = await parseJson(await f.call('ping', { pwd: 'wrong-password' }));
    assert.equal(res.error.code, 40);
  }
  const blocked = await parseJson(await f.call('ping'));
  assert.equal(blocked.error.code, 40);
  assert.match(blocked.error.message, /Too many/u);
});

test('multi-source catalog, quality mapping, download restriction, local tolerance, covers, avatars and ETag 304', async t => {
  const f = createFixture(t, { chineseScript: 'simplified', uiLanguage: 'zh' });
  await f.enable();

  const ext = await parseJson(await f.call('getOpenSubsonicExtensions'));
  assert.deepEqual(ext.openSubsonicExtensions.map(e => e.name), ['songLyrics', 'formPost', 'indexBasedQueue']);

  // Local track tolerates maxBitRate and estimateContentLength; placeholder cover falls back to album cover.
  const localStream = await f.call('stream', { query: { id: 'trk_loc_1', maxBitRate: 320, estimateContentLength: 'true' } });
  assert.equal(localStream.status, 200);
  assert.deepEqual(new Uint8Array(await localStream.arrayBuffer()), audioBytes);

  // External quality mapping: omitted/0 -> high, 128 -> standard, 320 -> high, 512/flac -> lossless.
  assert.equal((await f.call('stream', { query: { id: 'trk_kugou_ext1' } })).headers.get('X-Resolved-Quality'), 'high');
  assert.equal((await f.call('stream', { query: { id: 'trk_kugou_ext1', maxBitRate: 128 } })).headers.get('X-Resolved-Quality'), 'standard');
  assert.equal((await f.call('stream', { query: { id: 'trk_kugou_ext1', maxBitRate: 320 } })).headers.get('X-Resolved-Quality'), 'high');
  assert.equal((await f.call('stream', { query: { id: 'trk_kugou_ext1', maxBitRate: 512 } })).headers.get('X-Resolved-Quality'), 'lossless');
  assert.equal((await f.call('stream', { query: { id: 'trk_kugou_ext1', format: 'flac' } })).headers.get('X-Resolved-Quality'), 'lossless');

  // External download is denied with code 50 (HTTP 403 on binary endpoint).
  const extDownload = await f.call('download', { query: { id: 'trk_kugou_ext1' } });
  assert.equal(extDownload.status, 403);
  assert.match(await extDownload.text(), /code="50"/u);

  // Disabled external source is hidden.
  const songRes = await parseJson(await f.call('getSong', { query: { id: 'trk_youtube_off1' } }));
  assert.equal(songRes.error.code, 70);

  // Playlist shows local + ready external tracks, hides disabled youtube, uses custom cover pl-*.
  const pl = (await parseJson(await f.call('getPlaylist', { query: { id: 'pl_custom' } }))).playlist;
  assert.equal(pl.coverArt, 'pl-pl_custom');
  assert.deepEqual(pl.entry.map(e => e.id), ['trk_loc_1', 'trk_kugou_ext1']);
  const localSong = pl.entry[0];
  assert.equal(localSong.coverArt, 'al-alb_loc_1');
  assert.equal(localSong.genre, '中文');
  assert.equal(localSong.title, '繁体歌曲');
  assert.deepEqual(localSong.replayGain, { trackGain: -6.5, trackPeak: 0.92 });
  assert.equal(localSong.artists[0].id, groupId);
  assert.equal(localSong.artists[1].id, 'art_loc_beta');

  // Cover art: custom playlist cover, group fixed photo, external cover proxy, ETag 304.
  const plCover = await f.call('getCoverArt', { query: { id: 'pl-pl_custom' } });
  assert.equal(plCover.status, 200);
  assert.equal(plCover.headers.get('Cache-Control'), 'private, max-age=86400');
  const pl304 = await f.call('getCoverArt', { query: { id: 'pl-pl_custom' }, headers: { 'If-None-Match': '"pl-cover-1"' } });
  assert.equal(pl304.status, 304);

  const artistPhoto = await f.call('getCoverArt', { query: { id: `ar-${groupId}` } });
  assert.equal(artistPhoto.status, 200);
  assert.deepEqual(new Uint8Array(await artistPhoto.arrayBuffer()), photoBytes);

  const extCover = await f.call('getCoverArt', { query: { id: 'cover_trk_kugou_ext1' } });
  assert.equal(extCover.status, 200);
  assert.equal(f.coverCalls.length, 1);

  const avatar = await f.call('getAvatar', { query: { username: 'listener' } });
  assert.equal(avatar.status, 200);
  assert.deepEqual(new Uint8Array(await avatar.arrayBuffer()), webpBytes);
});

test('formPost, folding, indexes, genres, scrobble, playQueue, entity pins and discovery endpoints', async t => {
  const f = createFixture(t, { uiLanguage: 'en' });
  await f.enable();

  // getArtists folds alpha + kugou_9001 into groupId and splits A-Z / #.
  const artistsRes = (await parseJson(await f.call('getArtists'))).artists;
  const bucketNames = artistsRes.index.map(b => b.name);
  assert.deepEqual(bucketNames, ['M', '#']);
  assert.equal(artistsRes.index[0].artist[0].id, groupId);
  assert.equal(artistsRes.index[0].artist[0].coverArt, `ar-${groupId}`);

  // Alias search hits group via StarAlias.
  const search = (await parseJson(await f.call('search3', { query: { query: 'StarAlias' }, httpMethod: 'POST' }))).searchResult3;
  assert.equal(search.artist[0].id, groupId);

  // Scrobble submission=false writes nothing; submission=true writes idempotently and powers recent/frequent/topSongs.
  assert.equal((await parseJson(await f.call('scrobble', { query: { id: 'trk_loc_1', submission: 'false' }, httpMethod: 'POST' }))).status, 'ok');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS total FROM member_play_events').get().total, 0);

  const playedAt = Date.UTC(2026, 5, 1, 12, 0, 0);
  await parseJson(await f.call('scrobble', { query: { id: 'trk_loc_1', time: playedAt, submission: 'true' }, httpMethod: 'POST' }));
  await parseJson(await f.call('scrobble', { query: { id: 'trk_loc_1', time: playedAt, submission: 'true' }, httpMethod: 'POST' }));
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS total FROM member_play_events').get().total, 1);
  assert.equal((await parseJson(await f.call('getAlbumList2', { query: { type: 'recent' } }))).albumList2.album[0].id, 'alb_loc_1');
  assert.equal((await parseJson(await f.call('getAlbumList2', { query: { type: 'frequent' } }))).albumList2.album[0].id, 'alb_loc_1');
  assert.equal((await parseJson(await f.call('getAlbumList2', { query: { type: 'byYear', fromYear: 2024, toYear: 2022 } }))).albumList2.album[0].id, 'alb_kugou_1');
  assert.equal((await parseJson(await f.call('getAlbumList2', { query: { type: 'byGenre', genre: 'Chinese' } }))).albumList2.album[0].id, 'alb_loc_1');
  assert.equal((await parseJson(await f.call('getGenres'))).genres.genre.some(g => g.value === 'Chinese' && g.songCount === 1), true);
  assert.equal((await parseJson(await f.call('getSongsByGenre', { query: { genre: '中文' } }))).songsByGenre.song[0].id, 'trk_loc_1');
  assert.equal((await parseJson(await f.call('getRandomSongs', { query: { genre: 'en', fromYear: 2024, toYear: 2024 } }))).randomSongs.song[0].id, 'trk_kugou_ext1');

  // PlayQueue & IndexBasedQueue sync with member_playback_checkpoint.
  assert.equal((await parseJson(await f.call('savePlayQueueByIndex', {
    query: { id: ['trk_loc_1', 'trk_kugou_ext1'], currentIndex: 1, position: 42500 },
    httpMethod: 'POST',
  }))).status, 'ok');
  const pq = (await parseJson(await f.call('getPlayQueue'))).playQueue;
  assert.equal(pq.current, 'trk_kugou_ext1');
  assert.equal(pq.position, 42500);
  const pqi = (await parseJson(await f.call('getPlayQueueByIndex'))).playQueueByIndex;
  assert.equal(pqi.currentIndex, 1);

  // Star/unstar artist & album syncs with member_library_refs (Pins) and getStarred2.
  await parseJson(await f.call('star', { query: { artistId: groupId, albumId: 'alb_kugou_1', id: 'trk_kugou_ext1' } }));
  const starred = (await parseJson(await f.call('getStarred2'))).starred2;
  assert.deepEqual(starred.artist.map(a => a.id), [groupId]);
  assert.deepEqual(starred.album.map(a => a.id), ['alb_kugou_1']);
  assert.deepEqual(starred.song.map(s => s.id), ['trk_kugou_ext1']);
  assert.equal((await parseJson(await f.call('getAlbumList2', { query: { type: 'starred' } }))).albumList2.album[0].id, 'alb_kugou_1');
  assert.ok((await parseJson(await f.call('getSong', { query: { id: 'trk_kugou_ext1' } }))).song.starred);
  assert.equal((await parseJson(await f.call('getSong', { query: { id: 'trk_loc_1' } }))).song.playCount, 1);

  await parseJson(await f.call('unstar', { query: { artistId: groupId, albumId: 'alb_kugou_1' } }));
  const starredAfter = (await parseJson(await f.call('getStarred2'))).starred2;
  assert.deepEqual(starredAfter.artist, []);
  assert.deepEqual(starredAfter.album, []);
  assert.deepEqual((await readAccountPlaylist(f.db, 'listener', 'fav_listener')).playlist.tracks.map(r => r.id), ['trk_kugou_ext1']);

  // Discovery endpoints & XML child-element formatting for artistInfo2.
  const infoXml = await (await f.call('getArtistInfo2', { query: { id: groupId }, format: 'xml' })).text();
  assert.match(infoXml, /<artistInfo2><biography>Aliases: StarAlias<\/biography>/u);
  assert.equal((await parseJson(await f.call('getAlbumInfo2', { query: { id: 'alb_loc_1' } }))).status, 'ok');
  assert.equal((await parseJson(await f.call('getTopSongs', { query: { id: groupId } }))).topSongs.song[0].id, 'trk_loc_1');
  assert.equal((await parseJson(await f.call('getSimilarSongs2', { query: { id: 'trk_loc_1' } }))).similarSongs2.song[0].id, 'trk_kugou_ext1');
  assert.deepEqual((await parseJson(await f.call('getNowPlaying'))).nowPlaying.entry, []);
});

test('mid-flight Subsonic disable blocks scrobble, playQueue and entity pin writes', async t => {
  const f = createFixture(t);
  await f.enable();
  const origBatch = f.db.batch.bind(f.db);
  const origPrepare = f.db.prepare.bind(f.db);
  let revokeOnNextWrite = false;
  const maybeRevoke = sql => {
    if (revokeOnNextWrite && /INSERT INTO (?:member_play_context|member_playback_checkpoint|member_library_refs)/u.test(sql)) {
      revokeOnNextWrite = false;
      f.sqlite.prepare("UPDATE subsonic_credentials SET enabled = 0 WHERE account_id = 'listener'").run();
    }
  };
  f.db.batch = async stmts => {
    for (const s of stmts) maybeRevoke(s.sql);
    return origBatch(stmts);
  };
  f.db.prepare = (sql, params) => {
    const wrapped = origPrepare(sql, params);
    return {
      ...wrapped,
      bind: (...args) => f.db.prepare(sql, args),
      async first() { maybeRevoke(sql); return wrapped.first(); },
    };
  };

  revokeOnNextWrite = true;
  assert.equal((await parseJson(await f.call('scrobble', { query: { id: 'trk_loc_1', time: Date.UTC(2026, 5, 2) } }))).error.code, 40);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS total FROM member_play_events').get().total, 0);

  f.sqlite.prepare("UPDATE subsonic_credentials SET enabled = 1 WHERE account_id = 'listener'").run();
  revokeOnNextWrite = true;
  assert.equal((await parseJson(await f.call('savePlayQueue', { query: { id: 'trk_loc_1' } }))).error.code, 40);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS total FROM member_playback_checkpoint').get().total, 0);

  f.sqlite.prepare("UPDATE subsonic_credentials SET enabled = 1 WHERE account_id = 'listener'").run();
  revokeOnNextWrite = true;
  assert.equal((await parseJson(await f.call('star', { query: { albumId: 'alb_loc_1' } }))).error.code, 40);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS total FROM member_library_refs').get().total, 0);
});
