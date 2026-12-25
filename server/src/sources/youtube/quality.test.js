import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  YouTubeError,
  createYouTubeSourceProvider,
  importConnection,
  setYouTubeEnabled,
} from './index.js';
import { chooseAudio } from './core.js';
import { streamOptions, streamResponse, streamThroughRuntime } from './media.js';
import { YouTubeMediaRuntime } from './runtime.js';

const TEST_SECRET = 'flaretune-test-setup-secret-at-least-32-chars-long';
const TEST_CREDS = {
  clientId: 'client-id-1234567890',
  clientSecret: 'client-secret-1234567890',
  refreshToken: 'refresh-token-1234567890',
};

function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE extensions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('source','output','protocol','ai','feature')),
      enabled INTEGER NOT NULL DEFAULT 0,
      epoch TEXT,
      status TEXT NOT NULL DEFAULT 'disabled' CHECK (status IN ('disabled','ready','auth_expired','error')),
      config_json TEXT NOT NULL DEFAULT '{}',
      secrets_enc TEXT,
      secrets_iv TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
  `);
  const db = {
    prepare(sql) {
      const values = [];
      return {
        bind(...args) { values.push(...args); return this; },
        async first() { return sqlite.prepare(sql).get(...values) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...values) }; },
        async run() { return { meta: { changes: sqlite.prepare(sql).run(...values).changes } }; },
      };
    },
  };
  return { sqlite, db };
}

const format = (itag, mime, bitrate = 128000) => ({
  itag,
  mime_type: mime,
  average_bitrate: bitrate,
  bitrate,
  has_audio: true,
  has_video: false,
  url: `https://rr1---sn-test.googlevideo.com/videoplayback?id=test&itag=${itag}`,
});
const OPUS_256 = format(774, 'audio/webm; codecs="opus"', 256000);
const OPUS_128 = format(251, 'audio/webm; codecs="opus"', 128000);
const AAC_256 = format(141, 'audio/mp4; codecs="mp4a.40.2"', 256000);
const AAC_128 = format(140, 'audio/mp4; codecs="mp4a.40.2"', 128000);
const ALL_FORMATS = [OPUS_256, OPUS_128, AAC_256, AAC_128];

test('YouTube streamOptions validates and defaults the unified three-tier quality', () => {
  assert.equal(streamOptions(new Request('https://x.test/a')).quality, 'high');
  assert.equal(streamOptions(new Request('https://x.test/a?quality=standard')).quality, 'standard');
  assert.equal(streamOptions(new Request('https://x.test/a?quality=high')).quality, 'high');
  assert.equal(streamOptions(new Request('https://x.test/a?quality=lossless')).quality, 'lossless');
  for (const invalid of ['hi-res', 'flac', 'ultra', '320']) {
    assert.throws(
      () => streamOptions(new Request(`https://x.test/a?quality=${encodeURIComponent(invalid)}`)),
      (error) => error instanceof YouTubeError && error.code === 'INVALID_REQUEST' && error.status === 400,
    );
  }
  const safari = streamOptions(new Request('https://x.test/a?quality=standard', {
    headers: { 'User-Agent': 'Version/18.0 Safari/605.1.15' },
  }));
  assert.deepEqual([safari.codec, safari.quality], ['aac', 'standard']);
});

test('YouTube streamMedia validates quality before reading extension state', async () => {
  let dbPrepared = 0;
  const provider = createYouTubeSourceProvider({ useMediaRuntime: false });
  const ctx = {
    db: { prepare() { dbPrepared += 1; throw new Error('D1 must not be read for an invalid quality'); } },
    env: {},
    accountId: 'account-1',
  };
  await assert.rejects(
    () => provider.streamMedia(
      ctx,
      'trk_youtube_dQw4w9WgXcQ',
      new Request('https://x.test/media/tracks/trk_youtube_dQw4w9WgXcQ?quality=hi-res'),
    ),
    (error) => error instanceof YouTubeError && error.code === 'INVALID_REQUEST' && error.status === 400,
  );
  assert.equal(dbPrepared, 0);
});

test('YouTube chooseAudio falls back to remaining same-codec formats and standard stays below 256k', () => {
  const OPUS_LOW = format(249, 'audio/webm; codecs="opus"', 50000);
  const AAC_LOW = format(139, 'audio/mp4; codecs="mp4a.40.2"', 48000);
  assert.equal(chooseAudio([OPUS_LOW], { codec: 'opus', quality: 'standard' }).itag, 249);
  assert.equal(chooseAudio([AAC_LOW], { codec: 'aac', quality: 'standard' }).itag, 139);
  assert.equal(chooseAudio([OPUS_LOW, OPUS_256], { codec: 'opus', quality: 'standard' }).itag, 249,
    'standard must exclude 774/141 even as fallback');
  assert.equal(chooseAudio([OPUS_LOW, OPUS_256], { codec: 'opus', quality: 'high' }).itag, 774);
  assert.equal(chooseAudio([AAC_LOW], { codec: 'aac', quality: 'lossless' }).itag, 139);
  assert.throws(
    () => chooseAudio([OPUS_256], { codec: 'opus', quality: 'standard' }),
    (error) => error instanceof YouTubeError && error.status === 422,
  );
});

test('YouTube chooseAudio maps standard to 128k only and high/lossless prefer 256k with 128k fallback', () => {
  assert.equal(chooseAudio(ALL_FORMATS, { codec: 'opus', quality: 'standard' }).itag, 251);
  assert.equal(chooseAudio(ALL_FORMATS, { codec: 'aac', quality: 'standard' }).itag, 140);
  assert.equal(chooseAudio(ALL_FORMATS, { codec: 'opus', quality: 'high' }).itag, 774);
  assert.equal(chooseAudio(ALL_FORMATS, { codec: 'aac', quality: 'high' }).itag, 141);
  assert.equal(chooseAudio(ALL_FORMATS, { codec: 'opus', quality: 'lossless' }).itag, 774);
  assert.equal(chooseAudio(ALL_FORMATS, { codec: 'aac', quality: 'lossless' }).itag, 141);
  assert.equal(chooseAudio(ALL_FORMATS, { codec: 'opus' }).itag, 774, 'missing quality defaults to high');

  const onlyLow = [OPUS_128, AAC_128];
  assert.equal(chooseAudio(onlyLow, { codec: 'opus', quality: 'high' }).itag, 251);
  assert.equal(chooseAudio(onlyLow, { codec: 'aac', quality: 'high' }).itag, 140);
  assert.equal(chooseAudio(onlyLow, { codec: 'opus', quality: 'lossless' }).itag, 251);
  assert.equal(chooseAudio(ALL_FORMATS, { itag: 141, quality: 'standard' }).itag, 141,
    'explicit itag remains authoritative');

  assert.throws(
    () => chooseAudio([OPUS_256], { codec: 'aac', quality: 'standard' }),
    (error) => error instanceof YouTubeError && error.status === 422,
  );
});

test('YouTube 403 retry keeps the selected standard format instead of falling back to 256k', async () => {
  let resolves = 0;
  const player = { resolve: async () => { resolves += 1; return { formats: ALL_FORMATS }; } };
  const requested = [];
  const fetcher = async (url) => {
    requested.push(String(url));
    if (requested.length === 1) return new Response(null, { status: 403 });
    return new Response(new Uint8Array([1]), {
      status: 206,
      headers: { 'Content-Type': 'audio/webm', 'Content-Range': 'bytes 0-0/1' },
    });
  };
  const response = await streamResponse(
    new Request('https://x.test/media/tracks/trk_youtube_dQw4w9WgXcQ?quality=standard'),
    'dQw4w9WgXcQ',
    player,
    fetcher,
  );
  assert.equal(response.status, 206);
  assert.equal(resolves, 2);
  assert.equal(requested.length, 2);
  for (const url of requested) assert.ok(url.includes('itag=251'), url);
  assert.equal(response.headers.get('X-FlareTune-Audio-Quality'), '251');
});

test('YouTube streamResponse requests the selected itag and emits X-FlareTune-Audio-Quality header', async () => {
  const player = { resolve: async () => ({ formats: ALL_FORMATS }) };
  const requested = [];
  const fetcher = async (url) => {
    requested.push(String(url));
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 206,
      headers: { 'Content-Type': 'audio/webm', 'Content-Range': 'bytes 0-2/10' },
    });
  };
  for (const [query, expectedItag] of [
    ['quality=standard', '251'],
    ['quality=high', '774'],
    ['quality=lossless&codec=aac', '141'],
    ['quality=standard&codec=aac', '140'],
    ['', '774'],
  ]) {
    const response = await streamResponse(
      new Request(`https://x.test/media/tracks/trk_youtube_dQw4w9WgXcQ${query ? '?' + query : ''}`),
      'dQw4w9WgXcQ',
      player,
      fetcher,
    );
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('X-FlareTune-Audio-Quality'), expectedItag);
    assert.ok(requested.at(-1).includes(`itag=${expectedItag}`));
  }
  await assert.rejects(
    () => streamResponse(
      new Request('https://x.test/media/tracks/trk_youtube_dQw4w9WgXcQ?quality=hi-res'),
      'dQw4w9WgXcQ',
      player,
      fetcher,
    ),
    (error) => error instanceof YouTubeError && error.code === 'INVALID_REQUEST' && error.status === 400,
  );
});

test('YouTube streamThroughRuntime validates and forwards quality to the Durable Object runtime', async () => {
  const seen = [];
  const namespace = {
    idFromName: (name) => `id:${name}`,
    get: (id) => ({
      async fetch(target, init) {
        seen.push({ id, target: String(target), init });
        return new Response(new Uint8Array([1]), { status: 206, headers: { 'Content-Type': 'audio/webm' } });
      },
    }),
  };
  const response = await streamThroughRuntime(
    namespace,
    new Request('https://x.test/media/tracks/trk_youtube_dQw4w9WgXcQ?quality=standard&codec=opus&itag=251'),
    'dQw4w9WgXcQ',
    'epoch-1',
  );
  assert.equal(response.status, 206);
  assert.equal(seen.length, 1);
  const target = new URL(seen[0].target);
  assert.equal(target.origin, 'https://youtube-media.internal');
  assert.equal(target.pathname, '/audio/dQw4w9WgXcQ');
  assert.deepEqual(
    [target.searchParams.get('quality'), target.searchParams.get('codec'), target.searchParams.get('itag')],
    ['standard', 'opus', '251'],
  );
  assert.equal(seen[0].init.headers.get('X-FlareTune-YouTube-Epoch'), 'epoch-1');

  await assert.rejects(
    () => streamThroughRuntime(
      namespace,
      new Request('https://x.test/media/tracks/trk_youtube_dQw4w9WgXcQ?quality=hi-res'),
      'dQw4w9WgXcQ',
      'epoch-1',
    ),
    (error) => error instanceof YouTubeError && error.code === 'INVALID_REQUEST' && error.status === 400,
  );
  assert.equal(seen.length, 1, 'invalid quality must not reach the runtime actor');
});

test('YouTubeMediaRuntime rejects invalid quality with a structured 400 error header', async () => {
  const runtime = new YouTubeMediaRuntime({}, {});
  const response = await runtime.fetch(new Request(
    'https://youtube-media.internal/audio/dQw4w9WgXcQ?codec=opus&quality=hi-res',
    { headers: { 'X-FlareTune-YouTube-Epoch': 'epoch-1' } },
  ));
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('X-FlareTune-YouTube-Error'), 'INVALID_REQUEST');
});

test('YouTube search rejects non-empty language filter with warning and zero upstream calls', async () => {
  const { sqlite, db } = createTestDb();
  let serviceCreated = 0;
  const ctx = {
    env: { DB: db, SETUP_SECRET: TEST_SECRET },
    actorId: 'admin-1',
    services: {
      createService: () => ({
        validateAuth: async () => true,
      }),
      assertPublicVideo: async () => {},
    },
  };
  try {
    await setYouTubeEnabled(ctx, true);
    await importConnection(ctx, TEST_CREDS);
    const provider = createYouTubeSourceProvider({
      createService: () => {
        serviceCreated += 1;
        return {
          async search() {
            return { tracks: [], artists: [], albums: [], hasMore: false };
          },
        };
      },
    });
    const result = await provider.search(ctx, { query: '晴天', type: 'all', language: 'zh' });
    assert.deepEqual(result.tracks, []);
    assert.deepEqual(result.artists, []);
    assert.deepEqual(result.albums, []);
    assert.equal(result.nextCursor, null);
    assert.deepEqual(result.warning, { code: 'language_filter' });
    assert.equal(serviceCreated, 0);

    const allowed = await provider.search(ctx, { query: '晴天', type: 'all', language: 'all' });
    assert.equal(serviceCreated, 1, 'language=all continues to query upstream normally');
    assert.ok(allowed);
  } finally {
    sqlite.close();
  }
});
