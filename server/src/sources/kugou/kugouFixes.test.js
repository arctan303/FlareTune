import assert from 'node:assert/strict';
import test from 'node:test';
import { setupTwoAccounts } from '../../../../tooling/verify/fresh-api-fixture.mjs';
import { proxiedCoverUrl } from './catalog.js';
import { normalizeSearchSong, extractKugouSongSourceId } from './client.js';
import {
  getKugouExtensionStatus,
  pollKugouQrLogin,
  startKugouQrLogin,
} from './admin.js';
import { createKugouSource } from './index.js';
import { resolveRequestedQuality } from './media.js';
import { markKugouAuthExpired } from './extension-store.js';

const TEST_SECRET = 'kugou-regression-test-secret-at-least-32-bytes-long';

function enableMockFetch(extra = {}) {
  return async (url) => {
    const parsed = new URL(url);
    const href = parsed.href;
    if (href.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-reg' } });
    if (href.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-reg' } });
    if (href.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 9001, token: 'tok-reg', nickname: 'Reg', vip_type: 6 } });
    }
    if (extra.handle) {
      const handled = await extra.handle(parsed, url);
      if (handled) return handled;
    }
    throw new Error(`Unexpected URL: ${href}`);
  };
}

async function connectProvider(ctx, provider, key = 'qr-reg') {
  await startKugouQrLogin(ctx);
  await pollKugouQrLogin(ctx, { key });
  const status = await getKugouExtensionStatus(ctx);
  return status;
}

test('kugou archived R2 cover_ref is preserved via proxiedCoverUrl and getTrack metadata reconstruction', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = TEST_SECRET;
  const now = new Date().toISOString();
  const mockFetch = enableMockFetch();
  const provider = createKugouSource({ fetcher: mockFetch });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await connectProvider(ctx, provider);

  assert.equal(proxiedCoverUrl('cover/abcd1234abcd1234.jpg'), '/media/covers/abcd1234abcd1234.jpg');
  assert.equal(proxiedCoverUrl('/media/covers/abcd.jpg'), '/media/covers/abcd.jpg');
  assert.equal(proxiedCoverUrl('https://imge.kugou.com/stdmusic/{size}/a.jpg'),
    '/media/covers/kugou?url=https%3A%2F%2Fimge.kugou.com%2Fstdmusic%2F400%2Fa.jpg');

  const hash128 = 'a'.repeat(32);
  await db.prepare(
    `INSERT INTO tracks (
       id, source, source_id, media_type, availability, title, artist_display, album_display,
       duration_sec, cover_ref, metadata_json, created_at, updated_at
     ) VALUES (?, 'kugou', '112233', 'audio', 'available', 'Stored Song', 'Stored Artist', 'Stored Album',
       180, 'cover/abcd1234abcd1234.jpg', ?, ?, ?)`,
  ).bind(
    'trk_kugou_112233',
    JSON.stringify({
      kugouHashes: { '128': hash128 },
      providerAlbumId: 'alb_kugou_77',
      providerArtists: [{ id: 'art_kugou_55', sourceId: '55', name: 'Stored Artist' }],
    }),
    now,
    now,
  ).run();

  const track = await provider.getTrack(ctx, 'trk_kugou_112233');
  assert.equal(track.coverUrl, '/media/covers/abcd1234abcd1234.jpg');
  assert.equal(track.artistId, 'art_kugou_55');
});

test('kugou getArtist page 2+ keeps cached name/cover and cross-isolate KV backfills track artist IDs', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = TEST_SECRET;
  const kvStore = new Map();
  env.YTM_KV = {
    get: async (key) => (kvStore.has(key) ? JSON.parse(kvStore.get(key)) : null),
    put: async (key, value) => { kvStore.set(key, value); },
  };
  const hash128 = 'b'.repeat(32);
  const song = (id) => ({
    album_audio_id: id,
    audio_name: `Song ${id}`,
    author_name: '周杰伦',
    album_id: 966846,
    album_name: '叶惠美',
    timelength: 240000,
    hash_128: hash128,
  });
  const mockFetch = enableMockFetch({
    handle: async (parsed) => {
      if (parsed.pathname === '/kmr/v3/author') {
        return Response.json({
          status: 1,
          error_code: 0,
          data: {
            author_id: '3520',
            author_name: '周杰伦',
            sizable_avatar: 'http://singerimg.kugou.com/uploadpic/softhead/{size}/jay.jpg',
            song_count: 40,
            album_count: 2,
          },
        });
      }
      if (parsed.pathname === '/kmr/v1/author/albums') {
        return Response.json({ status: 1, error_code: 0, total: 0, data: [] });
      }
      if (parsed.pathname === '/v2/get_res_privilege/lite') return null;
      return null;
    },
  });
  // Need request body for page detection; wrap fetch to read init.body.
  const fetchWithBody = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/kmr/v1/audio_group/author') {
      const page = Number(JSON.parse(init?.body || '{}').page || 1);
      return Response.json({
        status: 1,
        error_code: 0,
        total: 40,
        data: [song(page === 1 ? 111 : 222)],
      });
    }
    return mockFetch(url, init);
  };
  const provider = createKugouSource({ fetcher: fetchWithBody });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: fetchWithBody } };
  await connectProvider(ctx, provider);

  const page1 = await provider.getArtist(ctx, 'art_kugou_3520', { limit: 20 });
  assert.equal(page1.name, '周杰伦');
  assert.ok(page1.coverUrl.includes('jay.jpg'));
  assert.equal(page1.nextCursor, '2');
  assert.ok(kvStore.has('kugou:artist:3520'), 'artist page 1 must warm artist metadata KV');
  assert.ok(kvStore.has('kugou:track:111'), 'artist songs should warm track metadata KV');

  // A fresh isolate has empty in-memory caches and must recover from KV.
  const freshProvider = createKugouSource({ fetcher: fetchWithBody });
  const page2 = await freshProvider.getArtist(ctx, 'art_kugou_3520', { limit: 20, cursor: '2' });
  assert.equal(page2.name, '周杰伦');
  assert.ok(page2.coverUrl.includes('jay.jpg'));
  assert.equal(page2.tracks[0].artistId, 'art_kugou_3520');
  assert.ok(kvStore.has('kugou:track:222'), 'page 2 songs warm KV with backfilled artist IDs');

  const freshTrackProvider = createKugouSource({
    fetcher: async () => { throw new Error('getTrack should resolve from KV without upstream'); },
  });
  const cached = await freshTrackProvider.getTrack(ctx, 'trk_kugou_222');
  assert.equal(cached.artistId, 'art_kugou_3520');

  // A cold isolate paging directly to page 2 without KV still fetches artist
  // info once so the response keeps its display name and cover.
  kvStore.delete('kugou:artist:3520');
  kvStore.delete('kugou:track:222');
  const coldProvider = createKugouSource({ fetcher: fetchWithBody });
  const coldPage2 = await coldProvider.getArtist(ctx, 'art_kugou_3520', { limit: 20, cursor: '2' });
  assert.equal(coldPage2.name, '周杰伦');
  assert.ok(coldPage2.coverUrl.includes('jay.jpg'));
  assert.ok(kvStore.has('kugou:artist:3520'));
});

test('kugou parseId enforces numeric artist/album ids and sourceId extraction priority is unified', () => {
  const provider = createKugouSource({ fetcher: async () => Response.json({}) });
  assert.equal(provider.parseId('art_kugou_3520', 'artist'), '3520');
  assert.equal(provider.parseId('alb_kugou_966846', 'album'), '966846');
  assert.equal(provider.parseId('art_kugou_abc', 'artist'), null);
  assert.equal(provider.parseId('art_kugou_0', 'artist'), null);
  assert.equal(provider.parseId('alb_kugou_12ab', 'album'), null);
  assert.equal(provider.parseId('trk_kugou_32100650', 'track'), '32100650');
  assert.equal(provider.parseId('trk_kugou_' + 'a'.repeat(32), 'track'), 'a'.repeat(32));

  assert.equal(extractKugouSongSourceId({
    album_audio_id: 1001, audio_id: 2002, MixSongID: 3003, hash_128: 'c'.repeat(32),
  }), '1001');
  assert.equal(extractKugouSongSourceId({
    album_audio_id: '', MixSongID: 3003, audio_id: 2002, hash_128: 'c'.repeat(32),
  }), '3003');
  assert.equal(extractKugouSongSourceId({
    album_audio_id: '', audio_id: 2002, hash_128: 'c'.repeat(32),
  }), '2002');
  assert.equal(extractKugouSongSourceId({
    mixsongid: 4004, audioId: 2002, hash_128: 'C'.repeat(32),
  }), '4004');
  assert.equal(extractKugouSongSourceId({
    album_audio_id: '0', hash_128: 'C'.repeat(32),
  }), 'c'.repeat(32));
  assert.equal(extractKugouSongSourceId({
    base: { audio_id: 3003 }, audio_info: { hash_128: 'd'.repeat(32) },
  }), '3003');
  assert.equal(extractKugouSongSourceId({
    base: {}, audio_info: { hash_128: 'D'.repeat(32) },
  }), 'd'.repeat(32));
  assert.equal(normalizeSearchSong({ album_audio_id: 10, SongName: 'A' }).sourceId, '10');
  assert.equal(normalizeSearchSong({ audio_id: 20, SongName: 'B' }).sourceId, '20');
  assert.equal(normalizeSearchSong({ FileHash: 'E'.repeat(32), SongName: 'C' }).sourceId, 'e'.repeat(32));
});

test('kugou getTrack bypassStored skips cache/DB snapshot and queries upstream, warming KV', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = TEST_SECRET;
  const kvStore = new Map();
  env.YTM_KV = {
    get: async (key) => (kvStore.has(key) ? JSON.parse(kvStore.get(key)) : null),
    put: async (key, value) => { kvStore.set(key, value); },
  };
  let coldCalls = 0;
  const hash128 = 'f'.repeat(32);
  const mockFetch = enableMockFetch({
    handle: async (parsed) => {
      if (parsed.pathname === '/v2/get_res_privilege/lite') {
        coldCalls += 1;
        return Response.json({
          status: 1,
          data: [{
            album_audio_id: 778899,
            name: 'Fresh Title',
            singername: 'Fresh Artist',
            album_id: 123,
            hash: hash128,
            info: { duration: 180000, image: 'http://imge.kugou.com/stdmusic/{size}/fresh.jpg' },
          }],
        });
      }
      return null;
    },
  });
  const provider = createKugouSource({ fetcher: mockFetch });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await connectProvider(ctx, provider);

  provider._cacheTrack({
    sourceId: '778899',
    title: 'Stale Cached',
    artistDisplay: 'Old',
    durationSec: 1,
    hashes: { '128': hash128 },
  });
  const stored = await provider.getTrack(ctx, 'trk_kugou_778899');
  assert.equal(stored.title, 'Stale Cached');
  assert.equal(coldCalls, 0);

  const fresh = await provider.getTrack(ctx, 'trk_kugou_778899', { bypassStored: true });
  assert.equal(coldCalls, 1);
  assert.equal(fresh.title, 'Fresh Title');
  assert.ok(kvStore.has('kugou:track:778899'));
});

test('kugou quality mapping: default/high/standard/lossless and invalid 400', async () => {
  assert.equal(resolveRequestedQuality('https://x.test/media/tracks/a'), '320');
  assert.equal(resolveRequestedQuality('https://x.test/media/tracks/a?quality='), '320');
  assert.equal(resolveRequestedQuality('https://x.test/media/tracks/a?quality=standard'), '128');
  assert.equal(resolveRequestedQuality('https://x.test/media/tracks/a?quality=high'), '320');
  assert.equal(resolveRequestedQuality('https://x.test/media/tracks/a?quality=lossless'), 'flac');
  for (const invalid of ['hi-res', 'flac', 'hires', '320']) {
    assert.throws(
      () => resolveRequestedQuality(`https://x.test/media/tracks/a?quality=${encodeURIComponent(invalid)}`),
      (err) => err.code === 'INVALID_REQUEST' && err.status === 400,
    );
  }
  const provider = createKugouSource({ fetcher: async () => Response.json({}) });
  await assert.rejects(
    () => provider.streamMedia({}, 'trk_kugou_1', new Request('https://x.test/media/tracks/trk_kugou_1?quality=hi-res')),
    (err) => err.code === 'INVALID_REQUEST' && err.status === 400,
  );
});

test('kugou admin silently ignores legacy config_json preferredQuality and preserves lyricsEnabled', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = TEST_SECRET;
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at)
     VALUES ('kugou', 'source', 1, '1', 'ready', ?, 1, ?)
     ON CONFLICT(id) DO UPDATE SET enabled = 1, epoch = '1', status = 'ready',
       config_json = excluded.config_json, revision = 1, updated_at = excluded.updated_at`,
  ).bind(JSON.stringify({ preferredQuality: 'high', lyricsEnabled: true }), now).run();
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: enableMockFetch() } };
  const status = await getKugouExtensionStatus(ctx);
  assert.equal(status.enabled, true);
  assert.equal(status.config.lyricsEnabled, true);
  assert.equal(Object.hasOwn(status.config, 'preferredQuality'), false);
});

test('kugou markKugouAuthExpired refuses to overwrite a freshly refreshed revision', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = TEST_SECRET;
  const mockFetch = enableMockFetch();
  const provider = createKugouSource({ fetcher: mockFetch });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await connectProvider(ctx, provider);
  const before = await db.prepare("SELECT revision, epoch, status FROM extensions WHERE id = 'kugou'").first();
  assert.equal(before.status, 'ready');
  await db.prepare("UPDATE extensions SET revision = revision + 1 WHERE id = 'kugou'").run();
  assert.equal(await markKugouAuthExpired(ctx, before.epoch, before.revision), false);
  const unchanged = await db.prepare("SELECT status FROM extensions WHERE id = 'kugou'").first();
  assert.equal(unchanged.status, 'ready');
  const current = await db.prepare("SELECT revision, epoch FROM extensions WHERE id = 'kugou'").first();
  assert.equal(await markKugouAuthExpired(ctx, current.epoch, current.revision), true);
  const expired = await db.prepare("SELECT status FROM extensions WHERE id = 'kugou'").first();
  assert.equal(expired.status, 'auth_expired');
});

test('kugou track KV warming dedupes recent writes, caps each batch and never overwrites complete artist IDs', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = TEST_SECRET;
  const writes = [];
  const kvMap = new Map();
  kvMap.set('kugou:track:101', JSON.stringify({
    sourceId: '101', title: 'Preset', artists: [{ id: '55', name: 'Old Artist' }], hashes: { '128': '1'.repeat(32) },
  }));
  env.YTM_KV = {
    get: async (key) => (kvMap.has(key) ? JSON.parse(kvMap.get(key)) : null),
    put: async (key, value) => { writes.push(key); kvMap.set(key, value); },
  };
  const makeSong = (index) => ({
    album_audio_id: 101 + index,
    SongName: `Warm ${index}`,
    ...(index === 0 ? { SingerName: 'No Id Artist' } : { Singers: [{ id: 55 + index, name: `Artist ${index}` }] }),
    AlbumID: 9000 + index,
    AlbumName: 'Warm Album',
    Duration: 180,
    FileHash: String((index % 10)).repeat(32).slice(0, 32),
  });
  const mockFetch = enableMockFetch({
    handle: async (parsed) => {
      if (parsed.pathname !== '/v2/search/song') return null;
      return Response.json({ status: 1, errcode: 0, data: { total: 12, lists: Array.from({ length: 12 }, (_, i) => makeSong(i)) } });
    },
  });
  const provider = createKugouSource({ fetcher: mockFetch });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await connectProvider(ctx, provider);

  await provider.search(ctx, { query: 'Warm', type: 'tracks', limit: 20 });
  assert.equal(writes.length, 9, 'at most 10 warmed songs and one protected existing complete entry');
  assert.equal(kvMap.has('kugou:track:111'), false, 'songs beyond the per-batch cap are not written');
  const protectedEntry = JSON.parse(kvMap.get('kugou:track:101'));
  assert.equal(protectedEntry.title, 'Preset');
  assert.equal(protectedEntry.artists[0].id, '55');

  await provider.search(ctx, { query: 'Warm', type: 'tracks', limit: 20 });
  assert.deepEqual(writes.slice(9).sort(), ['kugou:track:111', 'kugou:track:112'],
    'recently warmed keys are skipped while remaining un-warmed keys use the next batch budget');
  assert.equal(JSON.parse(kvMap.get('kugou:track:101')).title, 'Preset');
  await provider.search(ctx, { query: 'Warm', type: 'tracks', limit: 20 });
  assert.equal(writes.length, 11, 'all recently warmed keys are skipped for the dedupe window');
});
