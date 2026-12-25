import assert from 'node:assert/strict';
import test from 'node:test';
import { setupTwoAccounts } from '../../../../tooling/verify/fresh-api-fixture.mjs';
import {
  KUGOU_ANDROID_SALT,
  KUGOU_LOGIN_TOKEN_AES_IV,
  KUGOU_LOGIN_TOKEN_AES_KEY,
  aes256CbcDecryptHex,
  aes256CbcEncryptHex,
  buildTokenRefreshBody,
  md5,
  rsaEncryptRawRightZeroHex,
} from './crypto.js';
import { KugouError, normalizeKugouLanguage, normalizeSearchSong, refreshAuthToken } from './client.js';
import {
  getKugouExtensionStatus,
  pollKugouQrLogin,
  startKugouQrLogin,
} from './admin.js';
import { fetchAlbumSongs, fetchArtistSongs, searchAlbums, searchArtists } from './catalog.js';
import { readKugouState } from './extension-store.js';
import { createKugouSource } from './index.js';

test('kugou catalog: searchArtists and searchAlbums parse real KuGou schemas and handle singerid="0"', async () => {
  const seen = [];
  const mockFetch = async (url, init) => {
    const parsed = new URL(url);
    seen.push({ path: parsed.pathname, router: init.headers['x-router'], params: Object.fromEntries(parsed.searchParams) });
    if (parsed.pathname === '/v1/search/author') {
      return Response.json({
        status: 1,
        error_code: 0,
        data: {
          total: 29,
          lists: [
            {
              AuthorId: 3520,
              AuthorName: '<em>周杰伦</em>',
              Avatar: 'http://singerimg.kugou.com/uploadpic/softhead/240/20230101.jpg',
              AudioCount: 1904,
              AlbumCount: 49,
            },
            {
              AuthorId: 34450,
              AuthorName: 'Taylor Swift',
              Avatar: '',
              FirstFrameImage: 'http://singerimg.kugou.com/uploadpic/softhead/{size}/ts.jpg',
              AudioCount: 1730,
              AlbumCount: 220,
            },
          ],
        },
      });
    }
    if (parsed.pathname === '/v1/search/album') {
      return Response.json({
        status: 1,
        error_code: 0,
        data: {
          total: 56,
          lists: [
            {
              albumid: 966846,
              albumname: '<em>叶惠美</em>',
              singer: '<em>周杰伦</em>',
              singerid: '0',
              singers: [{ name: '周杰伦', id: 3520 }],
              singerids: [3520],
              publish_time: '2003-07-31',
              img: 'http://imge.kugou.com/stdmusic/{size}/yhm.jpg',
              songcount: 11,
            },
            {
              albumid: 966847,
              albumname: '七里香',
              singer: '周杰伦',
              singerid: '0',
              singerids: [3520],
              publish_time: '2004-08-03',
              img: 'http://imge.kugou.com/stdmusic/400/qlx.jpg',
              songcount: 10,
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const artistRes = await searchArtists('周杰伦', { dfid: 'df1', mid: '123', page: 1, limit: 20, fetcher: mockFetch });
  assert.equal(artistRes.total, 29);
  assert.equal(artistRes.hasMore, true);
  assert.equal(artistRes.artists.length, 2);
  assert.deepEqual(artistRes.artists[0], {
    id: 'art_kugou_3520',
    source: 'kugou',
    sourceId: '3520',
    name: '周杰伦',
    coverUrl: `/media/covers/kugou?url=${encodeURIComponent('https://singerimg.kugou.com/uploadpic/softhead/240/20230101.jpg')}`,
    songCount: 1904,
    albumCount: 49,
  });
  assert.equal(
    artistRes.artists[1].coverUrl,
    `/media/covers/kugou?url=${encodeURIComponent('https://singerimg.kugou.com/uploadpic/softhead/400/ts.jpg')}`,
  );

  const albumRes = await searchAlbums('叶惠美', { dfid: 'df1', mid: '123', page: 1, limit: 20, fetcher: mockFetch });
  assert.equal(albumRes.total, 56);
  assert.equal(albumRes.hasMore, true);
  assert.equal(albumRes.albums.length, 2);
  assert.deepEqual(albumRes.albums[0], {
    id: 'alb_kugou_966846',
    source: 'kugou',
    sourceId: '966846',
    title: '叶惠美',
    artist: '周杰伦',
    artistId: 'art_kugou_3520',
    year: 2003,
    coverUrl: `/media/covers/kugou?url=${encodeURIComponent('https://imge.kugou.com/stdmusic/400/yhm.jpg')}`,
    trackCount: 11,
  });
  assert.equal(albumRes.albums[1].artistId, 'art_kugou_3520', 'falls back to singerids[0] when singers[] absent');
  assert.equal(seen[0].router, 'complexsearch.kugou.com');
  assert.equal(seen[1].router, 'complexsearch.kugou.com');
});

test('kugou provider: search(all/partial failure/singular), getArtist (p1+p2), getAlbum, and trackCache hydration', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-catalog-test-secret-at-least-32-bytes-long';
  const hash128 = '1'.repeat(32);
  const hash320 = '2'.repeat(32);
  const hashFlac = '3'.repeat(32);
  const hashHigh = '4'.repeat(32);

  let failArtistSearch = false;
  const calledPaths = [];

  const mockFetch = async (url, init) => {
    const parsed = new URL(url);
    calledPaths.push(parsed.pathname);
    if (parsed.pathname.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-cat' } });
    if (parsed.pathname.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-cat' } });
    if (parsed.pathname.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 1001, token: 'tok-cat', nickname: 'CatUser', vip_type: 6 } });
    }
    if (parsed.pathname === '/v2/search/song') {
      return Response.json({
        status: 1,
        errcode: 0,
        data: {
          total: 1,
          lists: [{
            album_audio_id: 32100650,
            SongName: '晴天',
            Singers: [{ id: 3520, name: '周杰伦' }],
            AlbumID: 966846,
            AlbumName: '叶惠美',
            Duration: 269,
            FileHash: hash128,
            SQFileHash: hashFlac,
          }],
        },
      });
    }
    if (parsed.pathname === '/v1/search/author') {
      if (failArtistSearch) return new Response('Bad Gateway', { status: 502 });
      return Response.json({
        status: 1,
        error_code: 0,
        data: { total: 1, lists: [{ AuthorId: 3520, AuthorName: '周杰伦', Avatar: '', AudioCount: 1904, AlbumCount: 49 }] },
      });
    }
    if (parsed.pathname === '/v1/search/album') {
      return Response.json({
        status: 1,
        error_code: 0,
        data: {
          total: 1,
          lists: [{
            albumid: 966846,
            albumname: '叶惠美',
            singer: '周杰伦',
            singerid: '0',
            singers: [{ id: 3520, name: '周杰伦' }],
            publish_time: '2003-07-31',
            img: 'http://imge.kugou.com/stdmusic/400/yhm.jpg',
            songcount: 11,
          }],
        },
      });
    }
    if (parsed.pathname === '/kmr/v3/author') {
      assert.equal(init.headers['x-router'], 'openapi.kugou.com');
      assert.equal(init.headers['kg-tid'], '36');
      return Response.json({
        status: 1,
        error_code: 0,
        data: {
          author_id: '3520',
          author_name: '周杰伦',
          sizable_avatar: 'http://singerimg.kugou.com/uploadpic/softhead/{size}/jay.jpg',
          song_count: 1904,
          album_count: 49,
        },
      });
    }
    if (parsed.pathname === '/kmr/v1/audio_group/author') {
      assert.equal(init.headers['kg-tid'], '220');
      const body = JSON.parse(init.body);
      assert.equal(
        body.key,
        md5(`1005${KUGOU_ANDROID_SALT}20489${body.clienttime}`),
        'audio_group/author key must match md5(1005 + salt + 20489 + clienttime)',
      );
      if (body.page === 1) {
        return Response.json({
          status: 1,
          error_code: 0,
          total: 40,
          data: [
            {
              album_audio_id: 32100650,
              audio_name: '晴天',
              author_name: '五月天、周杰伦',
              album_id: 966846,
              album_name: '叶惠美',
              timelength: 269000,
              hash_128: hash128,
              hash_320: hash320,
              hash_flac: hashFlac,
              hash_high: hashHigh,
              trans_param: { union_cover: 'http://imge.kugou.com/stdmusic/{size}/qt.jpg' },
              privilege: 8,
              pay_type: 3,
            },
          ],
        });
      }
      return Response.json({
        status: 1,
        error_code: 0,
        total: 40,
        data: [
          {
            album_audio_id: 64473829,
            audio_name: '退后',
            author_name: '周杰伦',
            album_id: 966847,
            album_name: '依然范特西',
            timelength: 261000,
            hash_128: hash128,
            hash_flac: hashFlac,
          },
        ],
      });
    }
    if (parsed.pathname === '/kmr/v1/author/albums') {
      assert.equal(init.headers['kg-tid'], '36');
      return Response.json({
        status: 1,
        error_code: 0,
        total: 49,
        data: [
          {
            album_id: 966846,
            album_name: '叶惠美',
            publish_date: '2003-07-31',
            cover: 'only_filename_do_not_use.jpg',
            sizable_cover: 'http://imge.kugou.com/stdmusic/{size}/yhm_alb.jpg',
            author_name: '周杰伦',
            authors: [{ author_id: 3520, author_name: '周杰伦' }],
          },
        ],
      });
    }
    if (parsed.pathname === '/kmr/v2/albums') {
      assert.equal(init.headers['kg-tid'], '255');
      return Response.json({
        status: 1,
        error_code: 0,
        data: [
          {
            album_id: '966846',
            album_name: '叶惠美',
            author_name: '周杰伦',
            authors: [{ author_id: '3520', author_name: '周杰伦' }],
            publish_date: '2003-07-31',
            sizable_cover: 'http://imge.kugou.com/stdmusic/{size}/yhm_detail.jpg',
          },
        ],
      });
    }
    if (parsed.pathname === '/v1/album_audio/lite') {
      assert.equal(init.headers['kg-tid'], '255');
      return Response.json({
        status: 1,
        error_code: 0,
        data: {
          total: 1,
          songs: [
            {
              base: {
                album_audio_id: 32100651,
                album_id: 966846,
                audio_id: 999,
                audio_name: '以父之名',
                author_name: '周杰伦',
              },
              audio_info: {
                hash_128: hash128,
                hash_320: hash320,
                hash_flac: hashFlac,
                hash_high: hashHigh,
                duration: 342047,
              },
              extend: { disc: 1, sort: 1 },
              authors: [{ author_id: 3520, author_name: '周杰伦' }],
              album_info: { cover: 'http://imge.kugou.com/stdmusic/{size}/yhm_song.jpg' },
              copyright: { privilege: 8 },
              deprecated: { pay_type: 3 },
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const provider = createKugouSource({ fetcher: mockFetch });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await startKugouQrLogin(ctx);
  await pollKugouQrLogin(ctx, { key: 'qr-cat' });

  // 1. search(type='all') returns tracks + artists + albums
  const allRes = await provider.search(ctx, { query: '周杰伦', type: 'all' });
  assert.equal(allRes.tracks.length, 1);
  assert.equal(allRes.artists.length, 1);
  assert.equal(allRes.albums.length, 1);

  // 2. Partial failure in type='all' preserves succeeded buckets
  failArtistSearch = true;
  const partialRes = await provider.search(ctx, { query: '周杰伦', type: 'all' });
  assert.equal(partialRes.tracks.length, 1);
  assert.equal(partialRes.artists.length, 0);
  assert.equal(partialRes.albums.length, 1);
  failArtistSearch = false;

  // 3. Singular aliases work
  const onlyAlbum = await provider.search(ctx, { query: '叶惠美', type: 'album' });
  assert.equal(onlyAlbum.tracks.length, 0);
  assert.equal(onlyAlbum.albums.length, 1);

  // 4. getArtist page 1 calls all 3 endpoints, converts ms -> s, backfills matching author_id, uses sizable_cover
  calledPaths.length = 0;
  const artist = await provider.getArtist(ctx, 'art_kugou_3520', { limit: 20 });
  assert.deepEqual(
    calledPaths.slice().sort(),
    ['/kmr/v1/audio_group/author', '/kmr/v1/author/albums', '/kmr/v3/author'],
  );
  assert.equal(artist.id, 'art_kugou_3520');
  assert.equal(artist.name, '周杰伦');
  assert.equal(artist.tracks[0].duration, 269);
  assert.equal(artist.tracks[0].artists[0].id, null, 'non-matching co-artist stays null');
  assert.equal(artist.tracks[0].artists[1].id, 'art_kugou_3520', 'matching artist name backfilled with author_id');
  assert.equal(artist.tracks[0].hashes.high, hashHigh);
  assert.equal(artist.albums[0].year, 2003);
  assert.ok(artist.albums[0].coverUrl.includes('yhm_alb.jpg'), 'must use sizable_cover, not cover filename');
  assert.equal(artist.nextCursor, '2');
  assert.equal(artist.hasMore, true);

  // 5. getArtist page 2 ONLY calls /kmr/v1/audio_group/author
  calledPaths.length = 0;
  const artistP2 = await provider.getArtist(ctx, 'art_kugou_3520', { limit: 20, cursor: '2' });
  assert.deepEqual(calledPaths, ['/kmr/v1/audio_group/author']);
  assert.equal(artistP2.tracks[0].id, 'trk_kugou_64473829');
  assert.equal(artistP2.tracks[0].duration, 261);
  assert.equal(artistP2.tracks[0].artistId, 'art_kugou_3520');
  assert.equal(artistP2.nextCursor, null);
  assert.equal(artistP2.hasMore, false);

  // 6. getAlbum parses data[0] + nested song fields, caches all songs in trackCache
  const album = await provider.getAlbum(ctx, 'alb_kugou_966846');
  assert.equal(album.id, 'alb_kugou_966846');
  assert.equal(album.title, '叶惠美');
  assert.equal(album.artist, '周杰伦');
  assert.equal(album.artistId, 'art_kugou_3520');
  assert.equal(album.year, 2003);
  assert.equal(album.tracks.length, 1);
  assert.equal(album.tracks[0].id, 'trk_kugou_32100651');
  assert.equal(album.tracks[0].duration, 342);
  assert.equal(album.tracks[0].discNumber, 1);
  assert.equal(album.tracks[0].trackNumber, 1);
  assert.equal(album.tracks[0].hashes.high, hashHigh);

  // Verify trackCache hydration: getTrack hits in-memory cache without calling upstream!
  calledPaths.length = 0;
  const cachedTrack = await provider.getTrack(ctx, 'trk_kugou_32100651');
  assert.equal(cachedTrack.id, 'trk_kugou_32100651');
  assert.equal(cachedTrack.hashes.flac, hashFlac);
  assert.deepEqual(calledPaths, [], 'track from getAlbum must already be cached in trackCache');
});

test('kugou token refresh crypto, refreshAuthToken secu_params decrypt, and background keep-alive without bumping epoch', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-refresh-test-secret-at-least-32-bytes-long';

  // 1. AES-256-CBC roundtrip & Raw RSA right-zero-padded hex
  const encHex = await aes256CbcEncryptHex('{"ok":true}', KUGOU_LOGIN_TOKEN_AES_KEY, KUGOU_LOGIN_TOKEN_AES_IV);
  assert.match(encHex, /^[0-9a-f]+$/u);
  const decStr = await aes256CbcDecryptHex(encHex, KUGOU_LOGIN_TOKEN_AES_KEY, KUGOU_LOGIN_TOKEN_AES_IV);
  assert.equal(decStr, '{"ok":true}');

  const rawRsa = rsaEncryptRawRightZeroHex('{"clienttime_ms":1700000000000,"key":"0123456789abcdef"}');
  assert.equal(rawRsa.length, 256);
  assert.match(rawRsa, /^[0-9a-f]{256}$/u);

  const built = await buildTokenRefreshBody({
    dfid: 'df-1',
    userid: '12345',
    token: 'tok-old',
    nowMs: 1700000000000,
    tempKey: '0123456789abcdef',
  });
  assert.equal(built.tempKey, '0123456789abcdef');
  assert.equal(built.body.plat, 1);
  assert.equal(built.body.t1, 0);
  assert.equal(built.body.t2, 0);
  assert.equal(built.body.t3, 'MCwwLDAsMCwwLDAsMCwwLDA=');
  assert.equal(built.body.pk.length, 256);
  const decryptedP3 = JSON.parse(await aes256CbcDecryptHex(built.body.p3, KUGOU_LOGIN_TOKEN_AES_KEY, KUGOU_LOGIN_TOKEN_AES_IV));
  assert.deepEqual(decryptedP3, { clienttime: 1700000000, token: 'tok-old' });

  // 2. refreshAuthToken decrypts secu_params & distinguishes 20018 auth error vs transient 502
  let fakeNow = Date.parse('2026-12-22T00:00:00.000Z');
  let refreshCalls = 0;

  const mockFetch = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-ref' } });
    if (parsed.pathname.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-ref' } });
    if (parsed.pathname.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 555, token: 'tok-initial', nickname: 'RefUser', vip_type: 1 } });
    }
    if (parsed.pathname === '/v5/login_by_token') {
      refreshCalls += 1;
      assert.equal(init.headers['x-router'], 'login.user.kugou.com');
      return Response.json({
        status: 1,
        error_code: 0,
        data: { userid: 555, token: 'tok-refreshed-2', vip_type: 6 },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  // Direct secu_params decryption verification via refreshAuthToken
  const fixedTempKey = 'abcdef0123456789';
  const tempMd5 = md5(fixedTempKey);
  const secuParamsHex = await aes256CbcEncryptHex(
    JSON.stringify({ token: 'tok-from-secu-params', vip_type: 6 }),
    tempMd5,
    tempMd5.slice(16, 32),
  );
  const decryptedRefresh = await refreshAuthToken(
    { dfid: 'df', mid: '1', userid: '555', token: 'old' },
    {
      tempKey: fixedTempKey,
      now: () => fakeNow,
      fetcher: async () => Response.json({
        status: 1,
        error_code: 0,
        data: { userid: 555, secu_params: secuParamsHex },
      }),
    },
  );
  assert.equal(decryptedRefresh.token, 'tok-from-secu-params');
  assert.equal(decryptedRefresh.vipType, 6);
  assert.equal(decryptedRefresh.userid, '555');

  await assert.rejects(
    () => refreshAuthToken(
      { dfid: 'df', mid: '1', userid: '555', token: 'bad' },
      { fetcher: async () => Response.json({ status: 0, error_code: 20018, data: null }) },
    ),
    (err) => err instanceof KugouError && err.code === 'SOURCE_AUTH_EXPIRED' && err.status === 503,
  );
  await assert.rejects(
    () => refreshAuthToken(
      { dfid: 'df', mid: '1', userid: '555', token: 'old' },
      { fetcher: async () => Response.json({ status: 0, error_code: 50000, data: null }) },
    ),
    (err) => err instanceof KugouError && err.code === 'SOURCE_UNAVAILABLE' && err.status === 502,
  );

  // 3. Background keep-alive via executionContext.waitUntil after >12h without bumping epoch
  const pending = [];
  const provider = createKugouSource({ fetcher: mockFetch, now: () => fakeNow });
  const ctx = {
    db,
    env,
    accountId: alice.accountId,
    executionContext: { waitUntil: (p) => pending.push(p) },
    services: { kugouFetch: mockFetch },
  };
  await startKugouQrLogin(ctx, { now: () => fakeNow });
  await pollKugouQrLogin(ctx, { key: 'qr-ref' }, { now: () => fakeNow });
  const before = await getKugouExtensionStatus(ctx);

  // Status probes stay pure read-only and never schedule background refresh.
  fakeNow += 13 * 60 * 60 * 1000;
  await provider.getStatus(ctx);
  assert.equal(pending.length, 0, 'getStatus must not schedule background refresh');

  // Within 12h: search must NOT trigger refresh
  fakeNow -= 13 * 60 * 60 * 1000;
  await provider.search(ctx, { query: 'x', language: 'zh' });
  assert.equal(pending.length, 0);
  assert.equal(refreshCalls, 0);

  // Advance 13 hours: metadata/search path schedules single-flight refresh via waitUntil
  fakeNow += 13 * 60 * 60 * 1000;
  await Promise.all([
    provider.search(ctx, { query: 'x', language: 'zh' }),
    provider.search(ctx, { query: 'x', language: 'zh' }),
  ]);
  assert.equal(pending.length, 1, 'single-flight should schedule only 1 background refresh');
  await Promise.all(pending);
  assert.equal(refreshCalls, 1);

  const afterState = await readKugouState(ctx);
  assert.equal(afterState.epoch, before.epoch, 'background token refresh must NOT bump epoch');
  assert.equal(afterState.revision, before.revision + 1);
  assert.equal(afterState.credentials.token, 'tok-refreshed-2');
  assert.equal(afterState.credentials.vipType, 6);
  assert.equal(afterState.credentials.refreshedAt, new Date(fakeNow).toISOString());
});

test('kugou language: maps 15 whitelist languages, folds other non-empty values to other, and leaves missing/unknown null', async () => {
  const cases = [
    ['国语', 'zh'],
    ['普通话', 'zh'],
    ['中文', 'zh'],
    ['粤语', 'yue'],
    ['英语', 'en'],
    ['日语', 'ja'],
    ['韩语', 'ko'],
    ['纯音乐', 'instrumental'],
    ['伴奏', 'instrumental'],
    ['俄语', 'ru'],
    ['西班牙语', 'es'],
    ['法语', 'fr'],
    ['德语', 'de'],
    ['瑞典语', 'sv'],
    ['越南语', 'vi'],
    ['意大利语', 'it'],
    ['泰语', 'th'],
    ['葡萄牙语', 'pt'],
    ['闽南语', 'other'],
    ['阿拉伯语', 'other'],
    ['印度语', 'other'],
    ['小语种', 'other'],
    ['其他', 'other'],
    ['', null],
    ['   ', null],
    [null, null],
    [undefined, null],
    ['未知', null],
    ['暂无', null],
    ['unknown', null],
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeKugouLanguage(input), expected, `normalizeKugouLanguage(${JSON.stringify(input)})`);
  }

  const songFromSearch = normalizeSearchSong({
    MixSongID: 32100650,
    SongName: '富士山下',
    SingerName: '陈奕迅',
    AlbumName: 'What\'s Going On...?',
    Duration: 259,
    FileHash: 'a'.repeat(32),
    trans_param: { language: '粤语' },
  });
  assert.equal(songFromSearch.language, 'yue');

  const songMissingLang = normalizeSearchSong({
    MixSongID: 32100651,
    SongName: 'Summer (黑胶版)',
    SingerName: '久石让',
    Duration: 150,
    FileHash: 'b'.repeat(32),
    trans_param: {},
  });
  assert.equal(songMissingLang.language, null);

  const mockFetch = async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/kmr/v1/audio_group/author') {
      return Response.json({
        status: 1,
        error_code: 0,
        total: 2,
        data: [
          {
            album_audio_id: 101,
            audio_name: '晴天',
            author_name: '周杰伦',
            timelength: 269000,
            hash_128: 'a'.repeat(32),
            trans_param: { language: '国语' },
          },
          {
            album_audio_id: 102,
            audio_name: '志明与春娇',
            author_name: '五月天',
            timelength: 277000,
            hash_128: 'b'.repeat(32),
            trans_param: { language: '闽南语' },
          },
        ],
      });
    }
    if (pathname === '/v1/album_audio/lite') {
      return Response.json({
        status: 1,
        error_code: 0,
        data: {
          total: 2,
          songs: [
            {
              base: { album_audio_id: 201, audio_name: 'Summer (PIANO VER.)', author_name: '久石让' },
              audio_info: { duration: 180000, hash_128: 'c'.repeat(32) },
              trans_param: { language: '纯音乐' },
            },
            {
              base: { album_audio_id: 202, audio_name: 'Untagged Bonus', author_name: '久石让' },
              audio_info: { duration: 120000, hash_128: 'd'.repeat(32) },
              trans_param: { language: '未知' },
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const artistRes = await fetchArtistSongs('3520', { fetcher: mockFetch });
  assert.deepEqual(artistRes.songs.map((s) => s.language), ['zh', 'other']);

  const albumRes = await fetchAlbumSongs('966846', { fetcher: mockFetch });
  assert.deepEqual(albumRes.songs.map((s) => s.language), ['instrumental', null]);
});
