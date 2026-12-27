import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { hashPassword } from '../../auth/local/crypto.js';
import { SourceRegistry } from '../../sources/registry.js';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { handleFreshSubsonic, writeFreshSubsonicSettings } from '../freshSubsonic.js';
import { saveTrackLyrics } from '../freshLyrics.js';

const password = 'fixture-edge-password';
const timestamp = '2026-06-01T00:00:00.000Z';
const setupSecret = 'fixture-subsonic-edge-secret-value-0001';
const coverBytes = new Uint8Array([255, 216, 255, 224]);
const webpBytes = new Uint8Array([82, 73, 70, 70]);
const avatarUuid = '22222222-3333-4444-8555-666666666666';
const plCoverUuid = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const mixedGroupId = 'art_grp_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const sharedGroupId = 'art_grp_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const material = await hashPassword(password);

function createEdgeFixture(t, { kugouReady = true, youtubeReady = true } = {}) {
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

  for (const id of ['alice', 'bob']) {
    sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, avatar_ref, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?, ?)`).run(id, id, id, id === 'alice' ? avatarUuid : null, timestamp, timestamp);
    sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(
      id, material.kdf, JSON.parse(material.kdf_params_json).iterations, material.salt, material.password_hash, timestamp,
    );
    sqlite.prepare(`INSERT INTO account_sessions (token_hash, account_id, mode, created_at, expires_at)
      VALUES (?, ?, 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(`${id}-key`, id, timestamp);
    sqlite.prepare(`INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at)
      VALUES (?, ?, 'favorite', 'Favorites', ?, ?)`).run(`fav_${id}`, id, timestamp, timestamp);
  }
  sqlite.prepare(`INSERT INTO member_playlists (id, account_id, kind, name, cover_ref, created_at, updated_at)
    VALUES ('pl_alice_private', 'alice', 'regular', 'Alice Private', ?, ?, ?)`).run(plCoverUuid, timestamp, timestamp);
  sqlite.prepare(`INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at)
    VALUES ('pl_no_cover', 'alice', 'regular', 'No Cover List', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at)
    VALUES ('lyrics.ai', '{"onlineEnabled":false}', 1, ?)`).run(timestamp);

  // Artists & groups:
  // 1) mixedGroupId: disabled youtube member (position 0, external cover) + local member (position 1, usable cover).
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('art_youtube_off', 'youtube', 'offch', 'YT Off', 'yt off', '', 'yt off',
      '/media/covers/youtube?url=https%3A%2F%2Flh3.googleusercontent.com%2Foff.jpg', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('art_loc_fallback', 'local', 'fb', 'Local Fallback', 'local fallback', '', 'local fallback',
      'cover/1111111111111111.jpg', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO artist_groups (id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES (?, 'Mixed Group', 'mixed group', '', 'mixed group', '{}', ?, ?)`).run(mixedGroupId, timestamp, timestamp);
  sqlite.prepare(`INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
    VALUES (?, 'art_youtube_off', 0, ?), (?, 'art_loc_fallback', 1, ?)`).run(mixedGroupId, timestamp, mixedGroupId, timestamp);

  // 2) sharedGroupId: two local members collaborating on the SAME album -> albumCount MUST be 1, not 2.
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES ('art_loc_m1', 'local', 'm1', 'Member One', 'member one', '', 'member one', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES ('art_loc_m2', 'local', 'm2', 'Member Two', 'member two', '', 'member two', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO artist_groups (id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
    VALUES (?, 'Shared Group', 'shared group', '', 'shared group', '{"aliases":["SG"]}', ?, ?)`).run(sharedGroupId, timestamp, timestamp);
  sqlite.prepare(`INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
    VALUES (?, 'art_loc_m1', 0, ?), (?, 'art_loc_m2', 1, ?)`).run(sharedGroupId, timestamp, sharedGroupId, timestamp);

  // 3) External KuGou artist & album & real NULL mime_type / NULL media_ref tracks.
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('art_kugou_live', 'kugou', 'live', 'KG Live', 'kg live', '', 'kg live',
      '/media/covers/kugou?url=https%3A%2F%2Fimge.kugou.com%2Flive.jpg', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('alb_loc_shared', 'local', 'shared', 'Shared Album', 'shared album', '', 'shared album', 'Member One', 'art_loc_m1', 2023, NULL, '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('alb_loc_hist', 'local', 'hist', 'History Album', 'history album', '', 'history album', 'Local Fallback', 'art_loc_fallback', 2024, 'cover/1111111111111111.jpg', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('alb_kugou_live', 'kugou', 'kglive', 'KG Album', 'kg album', '', 'kg album', 'KG Live', 'art_kugou_live', 2025,
      '/media/covers/kugou?url=https%3A%2F%2Fimge.kugou.com%2Fkg.jpg', '{}', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref, metadata_json, created_at, updated_at)
    VALUES ('alb_youtube_off', 'youtube', 'ytoff', 'YT Album', 'yt album', '', 'yt album', 'YT Off', 'art_youtube_off', 2025,
      '/media/covers/youtube?url=https%3A%2F%2Flh3.googleusercontent.com%2Fyt.jpg', '{}', ?, ?)`).run(timestamp, timestamp);

  // Local tracks.
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, title_norm, romanized_norm, search_grams,
    artist_id, artist_display, artist_norm, album_id, album_display, album_norm, language, mime_type, duration_sec, media_ref, created_at, updated_at)
    VALUES ('trk_loc_shared', 'local', 's1', 'v1', 'Collab Song', 'collab song', '', 'collab song',
      'art_loc_m1', 'Member One', 'member one', 'alb_loc_shared', 'Shared Album', 'shared album', 'en', 'audio/mpeg', 120, 'audio/1111111111111111.mp3', ?, ?)`).run(timestamp, timestamp);
  sqlite.prepare(`INSERT INTO track_contributors (track_id, position, artist_id) VALUES ('trk_loc_shared', 1, 'art_loc_m2')`).run();

  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, title_norm, romanized_norm, search_grams,
    artist_id, artist_display, artist_norm, album_id, album_display, album_norm, language, mime_type, duration_sec, media_ref, created_at, updated_at)
    VALUES ('trk_loc_hist', 'local', 'h1', 'v1', 'Hist Song', 'hist song', '', 'hist song',
      'art_loc_fallback', 'Local Fallback', 'local fallback', 'alb_loc_hist', 'History Album', 'history album', 'en', 'audio/mpeg', 100, 'audio/2222222222222222.mp3', ?, ?)`).run(timestamp, timestamp);

  // Real-world external tracks: BOTH media_ref = NULL AND mime_type = NULL!
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, title_norm, romanized_norm, search_grams,
    artist_id, artist_display, artist_norm, album_id, album_display, album_norm, language, mime_type, media_ref, duration_sec,
    cataloged_at, source_verified_at, created_at, updated_at)
    VALUES ('trk_kugou_real', 'kugou', 'real1', 'rec-kg-1', 'KG Real', 'kg real', '', 'kg real',
      'art_kugou_live', 'KG Live', 'kg live', 'alb_kugou_live', 'KG Album', 'kg album', 'zh', NULL, NULL, 200,
      ?, ?, ?, ?)`).run(timestamp, timestamp, timestamp, timestamp);

  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, title_norm, romanized_norm, search_grams,
    artist_id, artist_display, artist_norm, album_id, album_display, album_norm, language, mime_type, media_ref, duration_sec,
    cataloged_at, source_verified_at, created_at, updated_at)
    VALUES ('trk_youtube_real', 'youtube', 'ytreal12345', 'rec-yt-1', 'YT Real', 'yt real', '', 'yt real',
      'art_youtube_off', 'YT Off', 'yt off', 'alb_youtube_off', 'YT Album', 'yt album', 'ja', NULL, NULL, 180,
      ?, ?, ?, ?)`).run(timestamp, timestamp, timestamp, timestamp);

  sqlite.prepare(`INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at)
    VALUES ('pl_no_cover', 'trk_loc_shared', 0, ?)`).run(timestamp);

  // Seed member_history (1 album) + member_track_plays (different newer album) for recent pagination test.
  sqlite.prepare(`INSERT INTO member_history (account_id, kind, item_id, played_at, event_id, play_count, manual_count)
    VALUES ('alice', 'album', 'alb_loc_hist', '2026-06-01T10:00:00.000Z', 'ev_old', 1, 1)`).run();
  sqlite.prepare(`INSERT INTO member_track_plays (account_id, track_id, play_count, last_played_at)
    VALUES ('alice', 'trk_loc_shared', 2, '2026-06-01T11:00:00.000Z')`).run();

  const objects = new Map([
    ['media/cover/1111111111111111.jpg', { data: coverBytes, contentType: 'image/jpeg', etag: '"fb-cover"' }],
    [`users/alice/avatars/${avatarUuid}.webp`, { data: webpBytes, contentType: 'image/webp', etag: '"alice-av"' }],
    [`users/alice/playlist-covers/${plCoverUuid}.webp`, { data: webpBytes, contentType: 'image/webp', etag: '"alice-pl"' }],
  ]);
  const bucket = {
    async head(key) { return getObj(key); },
    async get(key) { return getObj(key); },
    async put(key, input) {
      const data = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
      const etag = `etag-${crypto.randomUUID()}`;
      objects.set(key, { data, contentType: 'application/json', etag });
      return { etag };
    },
    async delete(key) { objects.delete(key); },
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
      text: async () => new TextDecoder().decode(val.data),
    };
  }

  const makeProvider = (id, ready) => ({
    id,
    isExternal: true,
    displayName: id,
    async getStatus() { return { enabled: ready, status: ready ? 'ready' : 'disabled', connected: ready, epoch: ready ? '1' : '0' }; },
    async search() { return { tracks: [], artists: [], albums: [] }; },
    async getTrack() { return null; },
    async streamMedia(_ctx, trackId, request) {
      return new Response(new Uint8Array([9, 8, 7]), {
        status: 200,
        headers: { 'Content-Type': id === 'youtube' ? 'audio/webm' : 'audio/mpeg', 'X-Track': trackId, 'X-Quality': new URL(request.url).searchParams.get('quality') || '' },
      });
    },
    async proxyCoverImage() {
      return new Response(coverBytes, { status: 200, headers: { 'Content-Type': 'image/jpeg', ETag: `"${id}-ext-etag"` } });
    },
  });
  const registry = new SourceRegistry().register(makeProvider('kugou', kugouReady)).register(makeProvider('youtube', youtubeReady));
  const env = { DB: db, MEDIA_BUCKET: bucket, SETUP_SECRET: setupSecret };
  const enable = async id => writeFreshSubsonicSettings(
    db, { mode: 'normal', tokenHash: `${id}-key`, account: { accountId: id, role: 'member' } },
    { enabled: true, expectedRevision: 0, currentPassword: password }, env,
    new Request('https://subsonic.fixture/api/account/subsonic', { headers: { 'CF-Connecting-IP': '192.0.2.1' } }),
  );
  const call = (method, { user = 'alice', query = {}, format = 'json', httpMethod = 'GET', headers = {}, rawBody, contentType } = {}) => {
    const salt = 'fixture-salt-edge';
    const params = new URLSearchParams();
    params.set('v', '1.16.1');
    params.set('c', 'Symfonium');
    if (format) params.set('f', format);
    params.set('u', user);
    params.set('s', salt);
    params.set('t', createHash('md5').update(password + salt, 'utf8').digest('hex'));
    for (const [k, v] of Object.entries(query)) {
      for (const item of Array.isArray(v) ? v : [v]) params.append(k, String(item));
    }
    const url = new URL(`https://subsonic.fixture/rest/${method}.view`);
    const init = { method: httpMethod, headers: { 'CF-Connecting-IP': '192.0.2.20', ...headers } };
    if (httpMethod === 'POST') {
      if (contentType !== null) init.headers['Content-Type'] = contentType || 'application/x-www-form-urlencoded';
      init.body = rawBody !== undefined ? rawBody : params.toString();
    } else {
      url.search = params.toString();
    }
    return handleFreshSubsonic(new Request(url, init), env, undefined, { registry });
  };
  return { sqlite, db, env, enable, call };
}

const parseJson = async res => (await res.json())['subsonic-response'];

test('real NULL mime_type/media_ref external tracks, dual sources, ETag 304 proxy and external enhanced lyrics', async t => {
  const f = createEdgeFixture(t, { kugouReady: true, youtubeReady: true });
  await f.enable('alice');

  // KuGou real row defaults to mp3 / audio/mpeg.
  const kg = (await parseJson(await f.call('getSong', { query: { id: 'trk_kugou_real' } }))).song;
  assert.equal(kg.suffix, 'mp3');
  assert.equal(kg.contentType, 'audio/mpeg');

  // YouTube real row defaults to webm / audio/webm, and m4a / audio/mp4 for Safari/iOS UA.
  const ytWeb = (await parseJson(await f.call('getSong', { query: { id: 'trk_youtube_real' } }))).song;
  assert.equal(ytWeb.suffix, 'webm');
  assert.equal(ytWeb.contentType, 'audio/webm');
  const ytIos = (await parseJson(await f.call('getSong', {
    query: { id: 'trk_youtube_real' },
    headers: { 'User-Agent': 'Amperfy/1.0 iPhone iOS' },
  }))).song;
  assert.equal(ytIos.suffix, 'm4a');
  assert.equal(ytIos.contentType, 'audio/mp4');

  // Dual ready sources stream properly and proxy covers support 304.
  assert.equal((await f.call('stream', { query: { id: 'trk_youtube_real' } })).headers.get('X-Quality'), 'high');
  const extCover = await f.call('getCoverArt', { query: { id: 'cover_trk_kugou_real' } });
  assert.equal(extCover.status, 200);
  const ext304 = await f.call('getCoverArt', {
    query: { id: 'cover_trk_kugou_real' },
    headers: { 'If-None-Match': '"kugou-ext-etag"' },
  });
  assert.equal(ext304.status, 304);

  // External track lyrics via getLyricsBySongId?enhanced=true.
  await saveTrackLyrics(
    { db: f.db, env: f.env, accountId: 'alice', session: { mode: 'normal', tokenHash: 'alice-key', account: { accountId: 'alice', role: 'member' } } },
    'trk_kugou_real',
    {
      expectedRevision: 0, etag: null, recordingVersion: 'rec-kg-1', offsetMs: 0, translationLanguage: 'en',
      lines: [{ time: 2, endTime: 4, text: '你好', tlyric: 'Hello', words: [{ text: '你好', startTime: 2, endTime: 4 }] }],
    },
  );
  const lyrics = await parseJson(await f.call('getLyricsBySongId', { query: { id: 'trk_kugou_real', enhanced: 'true' } }));
  assert.equal(lyrics.lyricsList.structuredLyrics[0].line[0].value, '你好');
  assert.equal(lyrics.lyricsList.structuredLyrics[1].line[0].value, 'Hello');
});

test('formPost bounds, search3 query="", albumInfo2 shape, duplicate indexBasedQueue, recent pagination and deduped counts', async t => {
  const f = createEdgeFixture(t, { kugouReady: true, youtubeReady: false });
  await f.enable('alice');

  // formPost rejects >64 KiB body and invalid Content-Type with code 10.
  const tooLargeXml = await (await f.call('ping', {
    httpMethod: 'POST', rawBody: 'x=' + 'a'.repeat(65 * 1024),
  })).text();
  assert.match(tooLargeXml, /code="10"/u);
  const badTypeXml = await (await f.call('ping', {
    httpMethod: 'POST', contentType: 'application/json', rawBody: '{}',
  })).text();
  assert.match(badTypeXml, /code="10"/u);

  // Symfonium default search3?query="" (literal double quotes) returns full playable catalog.
  const syncAll = (await parseJson(await f.call('search3', { query: { query: '""' } }))).searchResult3;
  assert.equal(syncAll.song.length, 3);

  // getAlbumInfo2 returns { albumInfo: {} } (JSON & XML).
  const aiJson = await parseJson(await f.call('getAlbumInfo2', { query: { id: 'alb_loc_hist' } }));
  assert.deepEqual(aiJson.albumInfo, {});
  const aiXml = await (await f.call('getAlbumInfo2', { query: { id: 'alb_loc_hist' }, format: 'xml' })).text();
  assert.match(aiXml, /<albumInfo><\/albumInfo>/u);

  // savePlayQueueByIndex with duplicate track IDs maps currentIndex BEFORE deduplication.
  const pqSave = await parseJson(await f.call('savePlayQueueByIndex', {
    query: { id: ['trk_loc_shared', 'trk_loc_hist', 'trk_loc_shared'], currentIndex: 2 },
    httpMethod: 'POST',
  }));
  assert.equal(pqSave.status, 'ok');
  const pqRead = (await parseJson(await f.call('getPlayQueue'))).playQueue;
  assert.equal(pqRead.current, 'trk_loc_shared');

  // type=recent merges member_history and member_track_plays cleanly across pagination.
  const page0 = (await parseJson(await f.call('getAlbumList2', { query: { type: 'recent', size: 1, offset: 0 } }))).albumList2.album;
  const page1 = (await parseJson(await f.call('getAlbumList2', { query: { type: 'recent', size: 1, offset: 1 } }))).albumList2.album;
  assert.equal(page0[0].id, 'alb_loc_shared');
  assert.equal(page1[0].id, 'alb_loc_hist');

  // Shared album across two group members counts as 1 (not 2).
  const artists = (await parseJson(await f.call('getArtists'))).artists.index.flatMap(b => b.artist);
  assert.equal(artists.find(a => a.id === sharedGroupId).albumCount, 1);

  // Playlist with track whose album has NO cover does NOT emit broken al-*.
  const pl = (await parseJson(await f.call('getPlaylist', { query: { id: 'pl_no_cover' } }))).playlist;
  assert.equal(pl.coverArt, undefined);
  const pls = (await parseJson(await f.call('getPlaylists'))).playlists.playlist;
  assert.equal(pls.find(p => p.id === 'pl_no_cover').coverArt, undefined);
});

test('disabled source boundaries, member ID folding, mixed group cover fallback, starred albumCount and cross-user isolation', async t => {
  const f = createEdgeFixture(t, { kugouReady: true, youtubeReady: false });
  await f.enable('alice');
  await f.enable('bob');

  // Disabled external artist/album rejected everywhere.
  assert.equal((await parseJson(await f.call('star', { query: { artistId: 'art_youtube_off' } }))).error.code, 70);
  assert.equal((await parseJson(await f.call('star', { query: { albumId: 'alb_youtube_off' } }))).error.code, 70);
  assert.equal((await parseJson(await f.call('getSimilarSongs2', { query: { id: 'alb_youtube_off' } }))).error.code, 70);

  // Seed a stale pinned disabled youtube artist directly -> hidden from getStarred2.
  f.sqlite.prepare(`INSERT INTO member_library_refs (account_id, ref_type, ref_id, sort_order, metadata_json, created_at)
    VALUES ('alice', 'layout', 'personal', 1, ?, ?)`).run(
    JSON.stringify([{ kind: 'artist', id: 'art_youtube_off', source: 'youtube', title: 'YT Off', addedAt: Date.now() }]), timestamp,
  );
  assert.deepEqual((await parseJson(await f.call('getStarred2'))).starred2.artist, []);

  // Star shared group -> getStarred2 returns real albumCount = 1 (not 0).
  await parseJson(await f.call('star', { query: { artistId: sharedGroupId } }));
  const starredArtist = (await parseJson(await f.call('getStarred2'))).starred2.artist;
  assert.equal(starredArtist[0].id, sharedGroupId);
  assert.equal(starredArtist[0].albumCount, 1);

  // Calling getArtist / getArtistInfo2 with merged member ID folds to group and excludes itself from similarArtist.
  const memberArtist = (await parseJson(await f.call('getArtist', { query: { id: 'art_loc_m1' } }))).artist;
  assert.equal(memberArtist.id, sharedGroupId);
  const memberInfo = (await parseJson(await f.call('getArtistInfo2', { query: { id: 'art_loc_m1' } }))).artistInfo2;
  assert.equal(memberInfo.similarArtist.some(a => a.id === sharedGroupId), false);

  // Mixed group skips disabled youtube member cover and falls back cleanly to local member cover.
  const mixedCover = await f.call('getCoverArt', { query: { id: `ar-${mixedGroupId}` } });
  assert.equal(mixedCover.status, 200);
  assert.deepEqual(new Uint8Array(await mixedCover.arrayBuffer()), coverBytes);

  // Cross-user isolation: bob cannot access alice's pl-* cover, avatar, or playlist.
  assert.equal((await f.call('getCoverArt', { user: 'bob', query: { id: 'pl-pl_alice_private' } })).status, 404);
  assert.equal((await f.call('getAvatar', { user: 'bob', query: { username: 'alice' } })).status, 403);
  assert.equal((await parseJson(await f.call('getPlaylist', { user: 'bob', query: { id: 'pl_alice_private' } }))).error.code, 70);
  assert.deepEqual(await parseJson(await f.call('getPlayQueue', { user: 'bob' })), {
    status: 'ok', version: '1.16.1', type: 'FlareTune', serverVersion: '1.1.0', openSubsonic: true,
  });
});
