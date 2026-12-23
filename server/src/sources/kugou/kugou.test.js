import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { headersFor, origin, setupTwoAccounts } from '../../../../tooling/verify/fresh-api-fixture.mjs';
import { routeFreshRequest } from '../../instance/freshRouter.js';
import {
  KUGOU_ANDROID_SALT,
  KUGOU_KEY_SALT,
  KUGOU_WEB_SALT,
  aes128CbcDecrypt,
  aes128CbcEncrypt,
  calculateMid,
  encryptRegisterDevPayload,
  md5,
  renderQrSvg,
  rsaEncryptPkcs1v15,
  signKey,
  signatureAndroidParams,
  signatureWebParams,
} from './crypto.js';
import {
  KugouError,
  normalizeSearchSong,
  resolvePlayUrl,
  searchSongs,
} from './client.js';
import {
  disconnectKugou,
  getKugouExtensionStatus,
  pollKugouQrLogin,
  setKugouEnabled,
  startKugouQrLogin,
  updateKugouConfig,
} from './admin.js';
import { createKugouSource } from './index.js';
import { normalizeKugouCoverTarget } from './media.js';

const KRC_XOR_KEY = Uint8Array.from([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);

function encodeKrcBase64(plainKrcText) {
  const compressed = deflateSync(Buffer.from(plainKrcText, 'utf8'));
  const encrypted = new Uint8Array(compressed.length + 4);
  encrypted.set([0x6b, 0x72, 0x63, 0x31], 0); // 'krc1'
  for (let i = 0; i < compressed.length; i += 1) {
    encrypted[4 + i] = compressed[i] ^ KRC_XOR_KEY[i % KRC_XOR_KEY.length];
  }
  return Buffer.from(encrypted).toString('base64');
}

test('kugou crypto: MD5, Android/Web signatures, signKey, calculateMid, AES-128-CBC, RSA-1024, and QR SVG', async () => {
  assert.equal(md5(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5('hello'), '5d41402abc4b2a76b9719d911017c592');

  const androidSig = signatureAndroidParams({ b: '2', a: '1' }, 'BODY');
  assert.equal(androidSig, md5(`${KUGOU_ANDROID_SALT}a=1b=2BODY${KUGOU_ANDROID_SALT}`));

  const webSig = signatureWebParams({ z: '9', a: '1' });
  assert.equal(webSig, md5(`${KUGOU_WEB_SALT}a=1z=9${KUGOU_WEB_SALT}`));

  const key = signKey('AABBCCDD', { appid: '1005', mid: '12345', userid: '67890' });
  assert.equal(key, md5(`AABBCCDD${KUGOU_KEY_SALT}10051234567890`));

  const mid = calculateMid('test-guid-123');
  assert.match(mid, /^\d+$/u);
  assert.equal(mid, BigInt(`0x${md5('test-guid-123')}`).toString(10));

  const cipher = await aes128CbcEncrypt('{"hello":"kugou"}', '0123456789abcdef', '0123456789abcdef');
  const plain = await aes128CbcDecrypt(cipher, '0123456789abcdef', '0123456789abcdef');
  assert.equal(plain, '{"hello":"kugou"}');

  const rsaOut = rsaEncryptPkcs1v15(new TextEncoder().encode('0123456789abcdef'));
  assert.equal(rsaOut.length, 128);

  const reg = await encryptRegisterDevPayload({ mid: '123', uuid: 'abc' });
  assert.equal(reg.p.length, 256);
  assert.ok(reg.bodyBase64.length > 0);

  const svg = renderQrSvg('https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&qrcode=TESTKEY123');
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes('<path d="M'));
  assert.ok(svg.endsWith('</svg>'));
});

test('kugou resolvePlayUrl: lossless chain falls back flac -> 320 -> 128 while skipping encrypted streams and never requesting Hi-Res', async () => {
  const hashHigh = 'a'.repeat(32);
  const hashFlac = 'b'.repeat(32);
  const hash320 = 'c'.repeat(32);
  const hash128 = 'd'.repeat(32);
  const requestedHashes = [];

  const mockFetch = async (url) => {
    const parsed = new URL(url);
    const hash = parsed.searchParams.get('hash');
    requestedHashes.push(hash);
    if (hash === hashHigh) {
      return Response.json({ status: 1, ekey: 'ENCRYPTED_KEY', url: ['https://cdn.kugou.com/a.kgm'] });
    }
    if (hash === hashFlac) {
      return Response.json({ status: 1, url: ['https://cdn.kugou.com/b.vpr'] });
    }
    if (hash === hash320) {
      return Response.json({ status: 1, extName: 'mp3', bitRate: 320, url: ['https://cdn.kugou.com/c.mp3'] });
    }
    if (hash === hash128) {
      return Response.json({ status: 1, extName: 'mp3', bitRate: 128, url: ['https://cdn.kugou.com/d.mp3'] });
    }
    return Response.json({ status: 0, url: [] });
  };

  const trackMeta = {
    sourceId: '987654',
    albumId: '112233',
    hashes: { high: hashHigh, flac: hashFlac, '320': hash320, '128': hash128 },
  };
  const auth = { dfid: 'dfid-1', mid: '12345', userid: '999', token: 'tok-xyz', vipType: 6 };

  const result = await resolvePlayUrl(trackMeta, auth, 'flac', { fetcher: mockFetch });
  assert.deepEqual(requestedHashes, [hashFlac, hash320]);
  assert.equal(result.quality, '320');
  assert.equal(result.url, 'https://cdn.kugou.com/c.mp3');
  assert.equal(result.contentType, 'audio/mpeg');

  requestedHashes.length = 0;
  const highResult = await resolvePlayUrl(trackMeta, auth, '320', { fetcher: mockFetch });
  assert.deepEqual(requestedHashes, [hash320]);
  assert.equal(highResult.quality, '320');

  requestedHashes.length = 0;
  const standardResult = await resolvePlayUrl(trackMeta, auth, '128', { fetcher: mockFetch });
  assert.deepEqual(requestedHashes, [hash128]);
  assert.equal(standardResult.quality, '128');
  assert.equal(standardResult.url, 'https://cdn.kugou.com/d.mp3');
  assert.ok(!requestedHashes.includes(hashHigh), 'Hi-Res hash must never be requested');

  await assert.rejects(
    () => resolvePlayUrl(trackMeta, null, 'flac', { fetcher: mockFetch }),
    (err) => err instanceof KugouError && err.code === 'SOURCE_AUTH_REQUIRED' && err.status === 401,
  );
});

test('kugou searchSongs normalizes song metadata and cover URLs', async () => {
  const hash128 = '1'.repeat(32);
  const hash320 = '2'.repeat(32);
  const hashFlac = '3'.repeat(32);
  const mockFetch = async (url, init) => {
    assert.equal(init.headers['x-router'], 'complexsearch.kugou.com');
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('appid'), '1005');
    assert.equal(parsed.searchParams.get('clientver'), '20489');
    return Response.json({
      status: 1,
      errcode: 0,
      data: {
        total: 1,
        lists: [{
          album_audio_id: 556677,
          SongName: '<em>夜曲</em>',
          Singers: [{ id: 100, name: '<em>周杰伦</em>' }],
          AlbumID: 8899,
          AlbumName: '<em>十一月的萧邦</em>',
          Duration: 226,
          Image: 'http://imge.kugou.com/stdmusic/{size}/20200101/test.jpg',
          FileHash: hash128,
          HQFileHash: hash320,
          SQFileHash: hashFlac,
          Privilege: 8,
          PayType: 3,
        }],
      },
    });
  };

  const res = await searchSongs('夜曲', { dfid: 'df1', mid: '999', fetcher: mockFetch });
  assert.equal(res.songs.length, 1);
  const song = res.songs[0];
  assert.equal(song.sourceId, '556677');
  assert.equal(song.title, '夜曲');
  assert.equal(song.artists[0].name, '周杰伦');
  assert.equal(song.albumId, '8899');
  assert.equal(song.albumName, '十一月的萧邦');
  assert.equal(song.durationSec, 226);
  assert.equal(song.coverUrl, 'https://imge.kugou.com/stdmusic/400/20200101/test.jpg');
  assert.deepEqual(song.hashes, { '128': hash128, '320': hash320, flac: hashFlac, high: '' });
  assert.equal(normalizeSearchSong(null), null);

  await assert.rejects(
    () => searchSongs('夜曲', {
      dfid: 'df1',
      mid: '999',
      fetcher: async () => Response.json({ status: 0, errcode: 10001, data: { lists: [] } }),
    }),
    (err) => err instanceof KugouError && err.code === 'SOURCE_UNAVAILABLE',
  );
});

test('kugou admin lifecycle: QR login, encrypted persistence, status redaction, config, toggle, and disconnect', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-test-setup-secret-at-least-32-bytes-long';
  let qrPollStatus = 1;

  const mockFetch = async (url) => {
    const href = String(url);
    if (href.includes('/risk/v3/r_register_dev')) {
      return Response.json({ status: 1, data: { dfid: 'secret-dfid-12345' } });
    }
    if (href.includes('/v2/qrcode')) {
      return Response.json({ status: 1, data: { qrcode: 'qr-key-abc' } });
    }
    if (href.includes('/v2/get_userinfo_qrcode')) {
      if (qrPollStatus === 1) return Response.json({ status: 1, data: { status: 1 } });
      if (qrPollStatus === 2) return Response.json({ status: 1, data: { status: 2, nickname: '酷狗听众' } });
      return Response.json({
        status: 1,
        data: {
          status: 4,
          userid: 12345678,
          token: 'super-secret-kugou-token',
          nickname: '酷狗听众',
          vip_type: 6,
        },
      });
    }
    throw new Error(`Unexpected URL: ${href}`);
  };

  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };

  const initial = await getKugouExtensionStatus(ctx);
  assert.equal(initial.id, 'kugou');
  assert.equal(initial.enabled, false);
  assert.equal(initial.status, 'unconfigured');
  assert.equal(initial.hasCredentials, false);
  assert.equal(initial.connected, false);
  assert.equal(initial.config.preferredQuality, undefined);
  assert.equal(initial.config.lyricsEnabled, false);
  assert.equal(initial.account, null);

  // Enabling before QR login keeps DB status='ready' while apiStatus='unconfigured' (aligned with YouTube)
  const enabledWithoutCreds = await setKugouEnabled(ctx, { enabled: true, expectedRevision: initial.revision });
  assert.equal(enabledWithoutCreds.enabled, true);
  assert.equal(enabledWithoutCreds.status, 'unconfigured');
  assert.equal(enabledWithoutCreds.hasCredentials, false);
  assert.equal(enabledWithoutCreds.connected, false);
  const rawEnabledRow = db.sqlite.prepare("SELECT enabled, status FROM extensions WHERE id = 'kugou'").get();
  assert.equal(rawEnabledRow.enabled, 1);
  assert.equal(rawEnabledRow.status, 'ready');

  const started = await startKugouQrLogin(ctx);
  assert.equal(started.key, 'qr-key-abc');
  assert.equal(
    started.qrcodeUrl,
    'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&qrcode=qr-key-abc',
  );
  assert.ok(started.qrSvg.startsWith('<svg '));
  assert.equal(started.expiresInSec, 180);

  assert.deepEqual(await pollKugouQrLogin(ctx, { key: 'qr-key-abc' }), { state: 'waiting' });

  qrPollStatus = 2;
  assert.deepEqual(await pollKugouQrLogin(ctx, { key: 'qr-key-abc' }), { state: 'scanned', nickname: '酷狗听众' });

  qrPollStatus = 4;
  const confirmed = await pollKugouQrLogin(ctx, { key: 'qr-key-abc' });
  assert.equal(confirmed.state, 'confirmed');
  assert.equal(confirmed.nickname, '酷狗听众');
  assert.equal(confirmed.vipType, 6);
  assert.equal(confirmed.status.enabled, true, 'QR confirmation should auto-enable KuGou');
  assert.equal(confirmed.status.status, 'ready');
  assert.equal(confirmed.status.account.connected, true);

  const afterConfirm = await getKugouExtensionStatus(ctx);
  assert.equal(afterConfirm.enabled, true);
  assert.equal(afterConfirm.status, 'ready');
  assert.equal(afterConfirm.account.connected, true);
  assert.equal(afterConfirm.account.nickname, '酷狗听众');
  assert.equal(afterConfirm.account.vipType, 6);
  assert.equal(JSON.stringify(afterConfirm).includes('super-secret-kugou-token'), false);
  assert.equal(JSON.stringify(afterConfirm).includes('secret-dfid-12345'), false);

  const updatedConfig = await updateKugouConfig(ctx, { preferredQuality: 'high', lyricsEnabled: true, expectedRevision: afterConfirm.revision });
  assert.equal(updatedConfig.config.preferredQuality, undefined);
  assert.equal(updatedConfig.config.lyricsEnabled, true);

  // Also supports nested { config: { ... }, expectedRevision } payload (YT-aligned)
  // and silently ignores legacy preferredQuality fields without rejecting the request.
  const nestedConfig = await updateKugouConfig(ctx, {
    config: { preferredQuality: '320', lyricsEnabled: false },
    expectedRevision: updatedConfig.revision,
  });
  assert.equal(nestedConfig.config.preferredQuality, undefined);
  assert.equal(nestedConfig.config.lyricsEnabled, false);

  await assert.rejects(
    () => updateKugouConfig(ctx, { config: { lyricsEnabled: 'yes' }, expectedRevision: nestedConfig.revision }),
    (err) => err instanceof KugouError && err.status === 400,
  );

  const disconnected = await disconnectKugou(ctx, { expectedRevision: nestedConfig.revision });
  assert.equal(disconnected.enabled, false);
  assert.equal(disconnected.status, 'unconfigured');
  assert.equal(disconnected.account, null);

  // Starting QR login again after disconnect should reuse preserved device without re-calling r_register_dev
  const restarted = await startKugouQrLogin(ctx, {
    fetcher: async (url) => {
      if (String(url).includes('/risk/v3/r_register_dev')) {
        throw new Error('Should not re-register device after disconnect');
      }
      return Response.json({ status: 1, data: { qrcode: 'qr-key-reused' } });
    },
  });
  assert.equal(restarted.key, 'qr-key-reused');
});

test('kugou streamMedia: Range proxy, 403 refresh, quality override, cover whitelist, and ZERO D1 writes', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-test-setup-secret-at-least-32-bytes-long';
  const hashFlac = 'F'.repeat(32);
  const hash128 = '1'.repeat(32);
  let urlCallCount = 0;
  let mediaCallCount = 0;
  let lastRequestedQualityHash = '';

  const mockFetch = async (url) => {
    const href = String(url);
    if (href.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-media' } });
    if (href.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-media' } });
    if (href.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 42, token: 'tok-media', nickname: 'U', vip_type: 6 } });
    }
    if (href.includes('/v5/url')) {
      urlCallCount += 1;
      lastRequestedQualityHash = new URL(href).searchParams.get('hash');
      return Response.json({
        status: 1,
        extName: lastRequestedQualityHash === hash128 ? 'mp3' : 'flac',
        url: [`https://cdn.kugou.com/stream-${urlCallCount}.${lastRequestedQualityHash === hash128 ? 'mp3' : 'flac'}`],
      });
    }
    throw new Error(`Unexpected API URL: ${href}`);
  };

  const mockMediaFetch = async (_url, init) => {
    mediaCallCount += 1;
    if (mediaCallCount === 1) {
      return new Response('Forbidden', { status: 403 });
    }
    assert.equal(init.headers.get('Range'), 'bytes=0-3');
    assert.ok(init.headers.get('User-Agent')?.startsWith('Android15-'), 'media request must include Android UA');
    assert.equal(init.headers.get('Referer'), 'https://www.kugou.com/');
    return new Response(new Uint8Array([0x66, 0x4c, 0x61, 0x43]), {
      status: 206,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Range': 'bytes 0-3/100',
        'Content-Length': '4',
        'Accept-Ranges': 'bytes',
      },
    });
  };

  const provider = createKugouSource({ fetcher: mockFetch, mediaFetcher: mockMediaFetch });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };

  await startKugouQrLogin(ctx);
  await pollKugouQrLogin(ctx, { key: 'qr-media' });
  const status = await getKugouExtensionStatus(ctx);
  await setKugouEnabled(ctx, { enabled: true, expectedRevision: status.revision });

  provider._cacheTrack({
    sourceId: '778899',
    albumId: '101',
    title: 'Test Track',
    artistDisplay: 'Tester',
    durationSec: 180,
    hashes: { flac: hashFlac, '128': hash128, '320': '', high: '' },
  });

  const writesBefore = db.queries.filter((q) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/iu.test(q.sql)).length;
  const req = new Request(`${origin}/media/tracks/trk_kugou_778899?quality=standard`, {
    headers: { Range: 'bytes=0-3' },
  });
  const res = await provider.streamMedia(ctx, 'trk_kugou_778899', req);
  const writesAfter = db.queries.filter((q) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/iu.test(q.sql)).length;

  assert.equal(writesAfter, writesBefore, 'streamMedia hot path must perform ZERO D1 writes');
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('Content-Type'), 'audio/mpeg', 'application/octet-stream must be rewritten to audio/mpeg');
  assert.equal(res.headers.get('Content-Range'), 'bytes 0-3/100');
  assert.equal(urlCallCount, 2, '403 should force-refresh direct URL once');
  assert.equal(mediaCallCount, 2);
  assert.equal(lastRequestedQualityHash, hash128, '?quality=standard should map to 128 hash');

  // Cover whitelist & {size} replacement
  assert.equal(
    normalizeKugouCoverTarget('http://imge.kugou.com/stdmusic/{size}/cover.jpg'),
    'https://imge.kugou.com/stdmusic/400/cover.jpg',
  );
  assert.equal(
    normalizeKugouCoverTarget('https://imgessl.kugou.com/stdmusic/{size}/cover.jpg'),
    'https://imgessl.kugou.com/stdmusic/400/cover.jpg',
  );
  assert.equal(
    normalizeKugouCoverTarget('https://img.kugou.com/stdmusic/{size}/cover.jpg'),
    'https://img.kugou.com/stdmusic/400/cover.jpg',
  );
  assert.throws(() => normalizeKugouCoverTarget('https://evil.example.com/a.jpg'), /Disallowed KuGou cover host/);
});

test('kugou prepareTrackLyrics: KRC decode preserves Chinese translation for zh and strips it for non-zh targetLanguage', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-test-setup-secret-at-least-32-bytes-long';
  const langJson = JSON.stringify({
    content: [{ type: 1, lyricContent: [['你好世界'], ['再见月光']] }],
  });
  const krcPlain = [
    `[language:${Buffer.from(langJson, 'utf8').toString('base64')}]`,
    '[0,2000]<0,1000,0>Hello <1000,1000,0>world',
    '[2500,2000]<0,1000,0>Goodbye <1000,1000,0>moon',
  ].join('\n');
  const krcEncoded = encodeKrcBase64(krcPlain);

  const mockFetch = async (url) => {
    const href = String(url);
    if (href.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-lyr' } });
    if (href.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-lyr' } });
    if (href.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 77, token: 'tok-lyr', nickname: 'L', vip_type: 0 } });
    }
    if (href.includes('lyrics.kugou.com/search')) {
      return Response.json({ candidates: [{ id: '1001', accesskey: 'ACCKEY' }] });
    }
    if (href.includes('lyrics.kugou.com/download')) {
      return Response.json({ content: krcEncoded, fmt: 'krc' });
    }
    throw new Error(`Unexpected URL: ${href}`);
  };

  const provider = createKugouSource({ fetcher: mockFetch });
  const adminCtx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await startKugouQrLogin(adminCtx);
  await pollKugouQrLogin(adminCtx, { key: 'qr-lyr' });
  const status = await getKugouExtensionStatus(adminCtx);
  const enabledStatus = await setKugouEnabled(adminCtx, { enabled: true, expectedRevision: status.revision });

  const ctx = {
    ...adminCtx,
    session: { mode: 'normal', account: { accountId: alice.accountId } },
  };

  const track = {
    id: 'trk_kugou_555',
    source: 'kugou',
    availability: 'available',
    media_type: 'audio',
    title: 'Hello World',
    artist_display: 'Tester',
    duration_sec: 120,
  };

  // lyricsEnabled defaults to false -> prepareTrackLyrics & fetchLyrics both return null
  assert.equal(await provider.prepareTrackLyrics(ctx, track), null);
  assert.equal(await provider.fetchLyrics(ctx, track), null);

  await updateKugouConfig(adminCtx, { config: { lyricsEnabled: true }, expectedRevision: enabledStatus.revision });

  const fetched = await provider.fetchLyrics(ctx, track, { targetLanguage: 'zh' });
  assert.equal(fetched?.document?.source, 'kugou');
  assert.equal(fetched?.document?.lines?.length, 2);

  const loader = await provider.prepareTrackLyrics(ctx, track);
  assert.equal(typeof loader, 'function');

  // Chinese target language preserves KRC Chinese translation with metadata
  const zhDoc = await loader({ targetLanguage: 'zh' });
  assert.equal(zhDoc.source, 'kugou');
  assert.equal(zhDoc.format, 'krc');
  assert.equal(zhDoc.syncMode, 'word');
  assert.equal(zhDoc.lines[0].tlyric, '你好世界');
  assert.equal(zhDoc.lines[1].tlyric, '再见月光');
  assert.equal(zhDoc.providerMeta.translationLanguage, 'zh');
  assert.equal(zhDoc.providerMeta.translationProvider, 'kugou');

  // Non-Chinese target language (e.g. en, ja, zh-Hant) MUST NOT stuff Chinese KRC translation
  for (const nonZh of ['en', 'ja', 'ko', 'zh-Hant']) {
    const doc = await loader({ targetLanguage: nonZh });
    assert.equal(doc.source, 'kugou');
    assert.equal(doc.lines[0].tlyric, undefined, `targetLanguage=${nonZh} must not receive Chinese tlyric`);
    assert.equal(doc.lines[1].tlyric, undefined, `targetLanguage=${nonZh} must not receive Chinese tlyric`);
    assert.equal(doc.providerMeta.translationLanguage, undefined);
  }
});

test('freshRouter automatically routes /api/admin/extensions/kugou/status via defaultSourceRegistry', async (t) => {
  const { env, alice } = await setupTwoAccounts(t);
  const request = new Request(`${origin}/api/admin/extensions/kugou/status`, {
    method: 'GET',
    headers: headersFor(alice),
  });
  const response = await routeFreshRequest(request, env, null);
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.data.id, 'kugou');
  assert.equal(json.data.status, 'unconfigured');
  assert.equal(json.data.config.preferredQuality, undefined);
  assert.equal(json.data.config.lyricsEnabled, false);
});

test('kugou VIP 20010/20018 restrictions fall back without auth_expired, while 401 marks auth_expired in D1', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-test-setup-secret-at-least-32-bytes-long';
  const hashFlac = 'a'.repeat(32);
  const hash320 = 'c'.repeat(32);
  const hash128 = 'b'.repeat(32);
  const requested = [];
  let mode = 'vip_20018';

  const mockFetch = async (url) => {
    const href = String(url);
    if (href.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-vip' } });
    if (href.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-vip' } });
    if (href.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 99, token: 'tok-vip', nickname: 'FreeUser', vip_type: 0 } });
    }
    if (href.includes('/v5/url')) {
      const h = new URL(href).searchParams.get('hash');
      requested.push(h);
      if (mode === 'vip_20018') {
        return Response.json({ status: 0, err_code: h === hash320 ? 20018 : 20010, fail_process: 4 });
      }
      return Response.json({ status: 0, err_code: 401 });
    }
    throw new Error(`Unexpected URL: ${href}`);
  };

  const provider = createKugouSource({ fetcher: mockFetch });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await startKugouQrLogin(ctx);
  await pollKugouQrLogin(ctx, { key: 'qr-vip' });
  provider._cacheTrack({
    sourceId: '32100650',
    albumId: '966846',
    title: '晴天',
    artistDisplay: '周杰伦',
    durationSec: 269,
    hashes: { flac: hashFlac, '128': hash128, '320': hash320, high: '' },
  });

  await assert.rejects(
    () => provider.streamMedia(ctx, 'trk_kugou_32100650', new Request(`${origin}/media/tracks/trk_kugou_32100650`)),
    (err) => err instanceof KugouError
      && err.code === 'KUGOU_STREAM_ENCRYPTED_OR_RESTRICTED'
      && err.status === 403
      && err.details?.errCode === 20010,
  );
  assert.deepEqual(requested, [hash320, hash128], 'default high tries 320 then falls back to 128; 20018/20010 should not mark auth expired');
  const stillReady = await getKugouExtensionStatus(ctx);
  assert.equal(stillReady.status, 'ready');
  assert.equal(stillReady.account.connected, true);

  mode = 'real_expired';
  await assert.rejects(
    () => provider.streamMedia(ctx, 'trk_kugou_32100650', new Request(`${origin}/media/tracks/trk_kugou_32100650`)),
    (err) => err instanceof KugouError && err.code === 'SOURCE_AUTH_EXPIRED' && err.status === 503,
  );
  const expired = await getKugouExtensionStatus(ctx);
  assert.equal(expired.status, 'auth_expired');
  assert.equal(expired.account.connected, false);
});

test('kugou cover proxy enforces enabled state & epoch, follows whitelisted redirects and rejects evil redirect targets', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-test-setup-secret-at-least-32-bytes-long';
  let bodyCanceled = false;
  let bumpEpochOnFetch = false;

  const provider = createKugouSource({
    artworkFetcher: async (url) => {
      if (bumpEpochOnFetch) {
        db.sqlite.prepare("UPDATE extensions SET epoch = '777' WHERE id = 'kugou'").run();
        const stream = new ReadableStream({ cancel() { bodyCanceled = true; } });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      }
      if (String(url).startsWith('https://imge.kugou.com/')) {
        return new Response(null, { status: 302, headers: { Location: 'https://imgessl.kugou.com/final.jpg' } });
      }
      if (String(url).startsWith('https://imgessl.kugou.com/final.jpg')) {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      return new Response(null, { status: 302, headers: { Location: 'https://evil.example.com/x.jpg' } });
    },
  });
  const ctx = { db, env, accountId: alice.accountId };

  // Disabled KuGou must reject cover proxy requests
  await assert.rejects(
    () => provider.proxyCoverImage(
      ctx,
      new Request(`${origin}/media/covers/kugou?url=${encodeURIComponent('https://imge.kugou.com/start.jpg')}`),
    ),
    (err) => err instanceof KugouError && err.code === 'SOURCE_DISABLED' && err.status === 503,
  );

  // Enable KuGou extension
  const initialStatus = await getKugouExtensionStatus(ctx);
  await setKugouEnabled(ctx, { enabled: true, expectedRevision: initialStatus.revision });

  const okRes = await provider.proxyCoverImage(
    ctx,
    new Request(`${origin}/media/covers/kugou?url=${encodeURIComponent('https://imge.kugou.com/start.jpg')}`),
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('Content-Type'), 'image/jpeg');

  await assert.rejects(
    () => provider.proxyCoverImage(
      ctx,
      new Request(`${origin}/media/covers/kugou?url=${encodeURIComponent('https://img.kugou.com/bad-redir.jpg')}`),
    ),
    (err) => err instanceof KugouError && err.code === 'SOURCE_UNAVAILABLE' && err.status === 502,
  );

  // Epoch change mid-proxy cancels stream and throws 409 CONFLICT
  bumpEpochOnFetch = true;
  await assert.rejects(
    () => provider.proxyCoverImage(
      ctx,
      new Request(`${origin}/media/covers/kugou?url=${encodeURIComponent('https://imge.kugou.com/start.jpg')}`),
    ),
    (err) => err instanceof KugouError && err.code === 'CONFLICT' && err.status === 409,
  );
  assert.equal(bodyCanceled, true, 'cover proxy body must be canceled on epoch mismatch');
});

test('kugou search language_filter, D1 track reconstruction, cold track fallback, KRC hash fallback & offset clamping', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-test-setup-secret-at-least-32-bytes-long';
  const hash128 = 'c'.repeat(32);
  const hashFlac = 'd'.repeat(32);
  const lyricSearchUrls = [];

  const langJson = JSON.stringify({ content: [{ type: 1, lyricContent: [['第一行译文'], ['第二行译文']] }] });
  const krcPlain = [
    '[offset:-500]',
    `[language:${Buffer.from(langJson, 'utf8').toString('base64')}]`,
    '[200,1000]<0,500,1>First <500,500,2>line',
    '[2000,1000]<0,1000,0>Second',
  ].join('\n');
  const krcEncoded = encodeKrcBase64(krcPlain);

  const mockFetch = async (url) => {
    const href = String(url);
    if (href.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-misc' } });
    if (href.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-misc' } });
    if (href.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 88, token: 'tok-misc', nickname: 'M', vip_type: 0 } });
    }
    if (href.includes('/v2/get_res_privilege/lite')) {
      return Response.json({
        status: 1,
        data: [{
          album_audio_id: 998877,
          name: 'Cold Track',
          singername: 'Cold Artist',
          album_id: 4455,
          hash: hash128,
          relate_goods: [{ hash: hashFlac, level: 5 }],
          info: { duration: 200_000, image: 'https://imgessl.kugou.com/stdmusic/{size}/cold.jpg' },
        }],
      });
    }
    if (href.includes('lyrics.kugou.com/search')) {
      lyricSearchUrls.push(href);
      const parsed = new URL(href);
      if (parsed.searchParams.get('hash')) {
        return Response.json({ candidates: [] });
      }
      return Response.json({ candidates: [{ id: '2002', accesskey: 'ACC2' }] });
    }
    if (href.includes('lyrics.kugou.com/download')) {
      return Response.json({ content: krcEncoded, fmt: 'krc' });
    }
    throw new Error(`Unexpected URL: ${href}`);
  };

  const kvStore = new Map();
  env.YTM_KV = {
    get: async (k) => (kvStore.has(k) ? JSON.parse(kvStore.get(k)) : null),
    put: async (k, v) => { kvStore.set(k, v); },
  };

  const provider = createKugouSource({ fetcher: mockFetch });
  const adminCtx = {
    db,
    env,
    accountId: alice.accountId,
    services: { kugouFetch: mockFetch },
  };
  const ctx = {
    ...adminCtx,
    session: { mode: 'normal', account: { accountId: alice.accountId } },
  };
  await startKugouQrLogin(adminCtx);
  const confirmed = await pollKugouQrLogin(adminCtx, { key: 'qr-misc' });
  await updateKugouConfig(adminCtx, { lyricsEnabled: true, expectedRevision: confirmed.status.revision });

  // 1. Language filter returns warning without calling upstream
  const langRes = await provider.search(ctx, { query: '晴天', language: 'zh' });
  assert.deepEqual(langRes.tracks, []);
  assert.deepEqual(langRes.warning, { code: 'language_filter' });

  // 2. Cold track fallback calls get_res_privilege/lite and writes 1 KV entry
  const coldTrack = await provider.getTrack(ctx, 'trk_kugou_998877');
  assert.equal(coldTrack.id, 'trk_kugou_998877');
  assert.equal(coldTrack.title, 'Cold Track');
  assert.equal(coldTrack.hashes['128'], hash128);
  assert.equal(coldTrack.hashes.flac, hashFlac);
  assert.equal(kvStore.size, 1);

  // 3. D1 reconstruction preserves proxied coverUrl & restores providerArtists
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO tracks (
       id, source, source_id, media_type, availability, title, artist_display, album_display,
       duration_sec, cover_ref, metadata_json, created_at, updated_at
     ) VALUES (?, 'kugou', '112233', 'audio', 'available', 'Stored Song', 'Stored Artist', 'Stored Album',
       180, '/media/covers/kugou?url=https%3A%2F%2Fimge.kugou.com%2Fa.jpg', ?, ?, ?)`,
  ).bind(
    'trk_kugou_112233',
    JSON.stringify({
      kugouHashes: { '128': hash128, flac: hashFlac },
      providerAlbumId: 'alb_kugou_77',
      providerArtists: [{ id: 'art_kugou_55', sourceId: '55', name: 'Stored Artist' }],
    }),
    now,
    now,
  ).run();

  const storedTrack = await provider.getTrack(ctx, 'trk_kugou_112233');
  assert.equal(storedTrack.coverUrl, '/media/covers/kugou?url=https%3A%2F%2Fimge.kugou.com%2Fa.jpg');
  assert.equal(storedTrack.artistId, 'art_kugou_55');
  assert.equal(storedTrack.artists[0].name, 'Stored Artist');

  // 4. KRC lyric search prefers 128 hash, falls back to keyword+duration, and clamps negative offset
  const loader = await provider.prepareTrackLyrics(ctx, {
    id: 'trk_kugou_112233',
    source: 'kugou',
    availability: 'available',
    media_type: 'audio',
    title: 'Stored Song',
    artist_display: 'Stored Artist',
    duration_sec: 180,
  });
  const doc = await loader({ targetLanguage: 'zh' });
  assert.equal(lyricSearchUrls.length, 2);
  assert.equal(new URL(lyricSearchUrls[0]).searchParams.get('hash'), hash128);
  assert.equal(new URL(lyricSearchUrls[1]).searchParams.get('hash'), '');
  assert.equal(doc.lines.length, 2);
  assert.equal(doc.lines[0].time, 0, 'negative offset should clamp to 0 without dropping line');
  assert.equal(doc.lines[0].text, 'First line');
  assert.equal(doc.lines[0].tlyric, '第一行译文');
  assert.equal(doc.lines[1].tlyric, '第二行译文');
});

test('freshRouter falls back to stored detail for archived KuGou artist and album without 404', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO artists (id, source, source_id, name, created_at, updated_at)
     VALUES ('art_kugou_3520', 'kugou', '3520', '周杰伦', ?, ?)`,
  ).bind(now, now).run();
  await db.prepare(
    `INSERT INTO albums (id, source, source_id, title, artist_id, artist_display, created_at, updated_at)
     VALUES ('alb_kugou_966846', 'kugou', '966846', '叶惠美', 'art_kugou_3520', '周杰伦', ?, ?)`,
  ).bind(now, now).run();

  const artistRes = await routeFreshRequest(
    new Request(`${origin}/api/artists/art_kugou_3520`, { headers: headersFor(alice) }),
    env,
    null,
  );
  assert.equal(artistRes.status, 200);
  const artistJson = await artistRes.json();
  assert.equal(artistJson.data.id, 'art_kugou_3520');
  assert.equal(artistJson.data.name, '周杰伦');

  const albumRes = await routeFreshRequest(
    new Request(`${origin}/api/albums/alb_kugou_966846`, { headers: headersFor(alice) }),
    env,
    null,
  );
  assert.equal(albumRes.status, 200);
  const albumJson = await albumRes.json();
  assert.equal(albumJson.data.id, 'alb_kugou_966846');
  assert.equal(albumJson.data.title, '叶惠美');
});

test('kugou streamMedia post-checks epoch change and cancels stream; isTransientUpstreamError classifies 502/503', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-test-setup-secret-at-least-32-bytes-long';
  const hashFlac = 'a'.repeat(32);
  let bodyCanceled = false;

  const mockFetch = async (url) => {
    const href = String(url);
    if (href.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-ep' } });
    if (href.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-ep' } });
    if (href.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 55, token: 'tok-ep', nickname: 'E', vip_type: 6 } });
    }
    if (href.includes('/v5/url')) {
      return Response.json({ status: 1, extName: 'flac', url: ['https://cdn.kugou.com/ep.flac'] });
    }
    throw new Error(`Unexpected URL: ${href}`);
  };

  const mockMediaFetch = async () => {
    // Simulate admin bumping epoch mid-stream
    db.sqlite.prepare("UPDATE extensions SET epoch = '999' WHERE id = 'kugou'").run();
    const stream = new ReadableStream({
      cancel() {
        bodyCanceled = true;
      },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'audio/flac' } });
  };

  const provider = createKugouSource({ fetcher: mockFetch, mediaFetcher: mockMediaFetch });
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await startKugouQrLogin(ctx);
  await pollKugouQrLogin(ctx, { key: 'qr-ep' });
  provider._cacheTrack({
    sourceId: '888111',
    albumId: '101',
    title: 'Epoch Song',
    artistDisplay: 'Artist',
    durationSec: 200,
    hashes: { flac: hashFlac, '128': '', '320': '', high: '' },
  });

  await assert.rejects(
    () => provider.streamMedia(ctx, 'trk_kugou_888111', new Request(`${origin}/media/tracks/trk_kugou_888111?quality=lossless`)),
    (err) => err instanceof KugouError && err.code === 'CONFLICT' && err.status === 409,
  );
  assert.equal(bodyCanceled, true, 'response body must be canceled when epoch changes mid-stream');

  assert.equal(provider.isTransientUpstreamError(new KugouError('SOURCE_UNAVAILABLE', '502', 502)), true);
  assert.equal(provider.isTransientUpstreamError(new KugouError('SOURCE_DISABLED', '503', 503)), true);
  assert.equal(provider.isTransientUpstreamError(new KugouError('NOT_FOUND', '404', 404)), false);
  assert.equal(provider.isTransientUpstreamError(new Error('generic')), false);
});

test('kugou fetchLyrics rejects non-kugou tracks, getTrack enforces error/epoch guards, and concurrent disconnect wins over background token refresh', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = 'kugou-test-setup-secret-at-least-32-bytes-long';
  let lyricCalls = 0;
  let releaseRefresh = null;
  const refreshStarted = new Promise((resolve) => { releaseRefresh = { started: resolve }; });
  let resolveRefreshFetch = null;

  const mockFetch = async (url) => {
    const href = String(url);
    if (href.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-guard' } });
    if (href.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-guard' } });
    if (href.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 99, token: 'tok-old', nickname: 'G', vip_type: 6 } });
    }
    if (href.includes('/v5/login_by_token')) {
      releaseRefresh.started();
      await new Promise((resolve) => { resolveRefreshFetch = resolve; });
      return Response.json({ status: 1, error_code: 0, data: { userid: 99, token: 'tok-new-stale', vip_type: 6 } });
    }
    if (href.includes('/v2/get_res_privilege/lite')) {
      // Simulate epoch change during cold metadata fetch
      db.sqlite.prepare("UPDATE extensions SET epoch = '555' WHERE id = 'kugou'").run();
      return Response.json({
        status: 1,
        data: [{ album_audio_id: 777666, name: 'Race Song', singername: 'S', info: { duration: 185000 } }],
      });
    }
    if (href.includes('lyrics.kugou.com/')) {
      lyricCalls += 1;
      return Response.json({ candidates: [] });
    }
    throw new Error(`Unexpected URL: ${href}`);
  };

  let nowValue = Date.parse('2026-12-22T00:00:00.000Z');
  const waitUntilJobs = [];
  const provider = createKugouSource({ fetcher: mockFetch, now: () => nowValue });
  const ctx = {
    db,
    env,
    accountId: alice.accountId,
    services: { kugouFetch: mockFetch },
    executionContext: { waitUntil: (p) => waitUntilJobs.push(p) },
  };
  await startKugouQrLogin(ctx, { now: () => nowValue });
  const confirmed = await pollKugouQrLogin(ctx, { key: 'qr-guard' }, { now: () => nowValue });
  await updateKugouConfig(ctx, { config: { preferredQuality: 'flac', lyricsEnabled: true }, expectedRevision: confirmed.status.revision });

  // 1. fetchLyrics must reject local/youtube tracks without calling KuGou lyric API
  assert.equal(await provider.fetchLyrics(ctx, { id: 'trk_loc_123', source: 'local', title: 'Local', artist: 'A' }), null);
  assert.equal(await provider.fetchLyrics(ctx, { id: 'trk_youtube_abcdefghijk', source: 'youtube', title: 'YT', artist: 'A' }), null);
  assert.equal(await provider.fetchLyrics(ctx, { id: 'trk_loc_123', title: 'NoSource', artist: 'A' }), null);
  assert.equal(lyricCalls, 0);

  // 2. Concurrent disconnect during in-flight background token refresh must NOT resurrect credentials
  nowValue += 13 * 60 * 60 * 1000;
  await provider.search(ctx, { query: 'x', language: 'zh' });
  await refreshStarted;
  const beforeDisconnect = await getKugouExtensionStatus(ctx);
  await disconnectKugou(ctx, { expectedRevision: beforeDisconnect.revision });
  resolveRefreshFetch();
  await Promise.all(waitUntilJobs);
  const afterDisconnect = await getKugouExtensionStatus(ctx);
  assert.equal(afterDisconnect.enabled, false);
  assert.equal(afterDisconnect.hasCredentials, false);
  assert.equal(afterDisconnect.account, null);

  // 3. getTrack rejects error state and rejects epoch mismatch after remote lookup
  db.sqlite.prepare("UPDATE extensions SET enabled = 1, status = 'error', epoch = '10' WHERE id = 'kugou'").run();
  await assert.rejects(
    () => provider.getTrack(ctx, 'trk_kugou_777666'),
    (err) => err instanceof KugouError && err.code === 'SOURCE_UNAVAILABLE' && err.status === 503,
  );
  db.sqlite.prepare("UPDATE extensions SET enabled = 1, status = 'ready', epoch = '11' WHERE id = 'kugou'").run();
  await assert.rejects(
    () => provider.getTrack(ctx, 'trk_kugou_777666'),
    (err) => err instanceof KugouError && err.code === 'CONFLICT' && err.status === 409,
  );
});
