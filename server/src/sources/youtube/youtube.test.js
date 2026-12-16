import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import baseVariant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';

import {
  DEFAULT_YOUTUBE_CONFIG,
  YouTubeError,
  createYouTubeSourceProvider,
  disconnectConnection,
  getYouTubeExtensionStatus,
  importConnection,
  pollDeviceOAuth,
  setYouTubeEnabled,
  startDeviceOAuth,
  toUnifiedTrackDTO,
  updateYouTubeConfig,
} from './index.js';
import { clearIsolateCache } from './cache.js';
import { evaluatePlayerInEngine } from './evaluator-core.js';
import { availabilityOfState, readExtensionState } from './extension-store.js';
import { item } from './normalize.js';
import { createPlayer } from './player.js';

const TEST_SECRET = 'flaretune-test-setup-secret-at-least-32-chars-long';
const TEST_CREDS = {
  clientId: 'client-id-1234567890',
  clientSecret: 'client-secret-1234567890',
  refreshToken: 'refresh-token-1234567890',
};

function createTestDb({ beforeWrite } = {}) {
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

  const stats = { reads: 0, writes: 0, statements: [] };
  const isWriteSql = sql => /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);

  const db = {
    stats,
    prepare(sql) {
      const values = [];
      return {
        bind(...args) {
          values.push(...args);
          return this;
        },
        async first() {
          stats.reads++;
          stats.statements.push(sql.trim().split(/\s+/)[0].toUpperCase());
          return sqlite.prepare(sql).get(...values) ?? null;
        },
        async all() {
          stats.reads++;
          stats.statements.push(sql.trim().split(/\s+/)[0].toUpperCase());
          return { results: sqlite.prepare(sql).all(...values) };
        },
        async run() {
          if (isWriteSql(sql)) await beforeWrite?.(sql);
          if (isWriteSql(sql)) stats.writes++;
          else stats.reads++;
          stats.statements.push(sql.trim().split(/\s+/)[0].toUpperCase());
          return { meta: { changes: sqlite.prepare(sql).run(...values).changes } };
        },
      };
    },
  };

  return { sqlite, db, stats };
}

function createFakeSessionFactory({
  onSearch,
  onSong,
  onRefresh,
  onGetBasicInfo,
  oembedTitle = 'Original Publisher Title',
  trackId = 'dQw4w9WgXcQ',
} = {}) {
  let refreshCount = 0;
  let searchCount = 0;
  let songCount = 0;
  let oembedCount = 0;

  const createSession = async options => {
    const isTv = options?.client_type === 'TVHTML5';
    const session = {
      context: { client: { hl: options?.lang || 'en', gl: options?.location || 'US' } },
      user_agent: options?.user_agent || '',
      on() {},
      oauth: {
        client_id: null,
        oauth2_tokens: null,
        async refreshAccessToken() {
          refreshCount++;
          if (onRefresh) await onRefresh(refreshCount, this);
          this.oauth2_tokens = {
            access_token: 'access-token-' + refreshCount,
            expiry_date: new Date(Date.now() + 3600_000).toISOString(),
          };
        },
      },
      async signIn(tokens) {
        this.oauth.oauth2_tokens = tokens;
      },
      player: {
        async decipher(url) {
          return url;
        },
      },
    };

    return {
      isTv,
      session,
      actions: {
        async execute(endpoint) {
          if (endpoint === '/next') {
            return {
              data: {
                contents: {
                  tabRenderer: {
                    endpoint: { browseEndpoint: { browseId: 'MPLYt_1234567890' } },
                  },
                },
              },
            };
          }
          if (endpoint === '/browse') {
            return {
              data: {
                contents: {
                  elementRenderer: {
                    newElement: {
                      type: {
                        componentType: {
                          model: {
                            timedLyricsModel: {
                              lyricsData: {
                                sourceMessage: 'Source: Test',
                                timedLyricsData: [
                                  { lyricLine: 'Line 1', cueRange: { startTimeMilliseconds: '1000', endTimeMilliseconds: '3000' } },
                                  { lyricLine: 'Line 2', cueRange: { startTimeMilliseconds: '4000', endTimeMilliseconds: '6000' } },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            };
          }
          return { data: {} };
        },
      },
      music: {
        async search(query, opts) {
          searchCount++;
          if (onSearch) return onSearch(query, opts, searchCount);
          return {
            has_continuation: false,
            contents: [
              {
                title: 'Songs',
                contents: [
                  {
                    id: trackId,
                    item_type: 'song',
                    title: 'Music Track Title',
                    artists: [{ channel_id: 'UC1234567890abcdef', name: 'Test Artist' }],
                    album: { id: 'MPREb_1234567890', name: 'Test Album' },
                    duration: { seconds: 215 },
                    thumbnail: [{ url: 'https://lh3.googleusercontent.com/cover=w120-h120', width: 120, height: 120 }],
                  },
                ],
              },
            ],
          };
        },
        async getUpNext(id) {
          songCount++;
          if (onSong) return onSong(id, songCount);
          return {
            contents: [
              {
                video_id: id,
                item_type: 'song',
                title: 'Music Track Title',
                artists: [{ channel_id: 'UC1234567890abcdef', name: 'Test Artist' }],
                album: { id: 'MPREb_1234567890', name: 'Test Album' },
                duration: { seconds: 215 },
              },
            ],
          };
        },
        async getInfo(id) {
          return { basic_info: { id, title: 'Fallback Track ' + id } };
        },
        async getLyrics() {
          return { description: 'Line 1\nLine 2', footer: 'Source: Test' };
        },
      },
      async getBasicInfo(id) {
        if (onGetBasicInfo) return onGetBasicInfo(id);
        const expireSec = Math.floor((Date.now() + 3600_000) / 1000);
        return {
          streaming_data: {
            expires: new Date(expireSec * 1000).toISOString(),
            adaptive_formats: [
              {
                itag: 251,
                mime_type: 'audio/webm; codecs="opus"',
                bitrate: 160000,
                average_bitrate: 160000,
                has_audio: true,
                has_video: false,
                url: `https://rr1---sn-test.googlevideo.com/videoplayback?expire=${expireSec}&id=${id}`,
              },
            ],
          },
        };
      },
    };
  };

  const originalTitleFetch = async url => {
    oembedCount++;
    assert.match(String(url), /^https:\/\/www\.youtube\.com\/oembed\?/);
    return new Response(
      JSON.stringify({
        provider_name: 'YouTube',
        type: 'video',
        title: oembedTitle,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  return {
    createSession,
    originalTitleFetch,
    counts: () => ({ refreshCount, searchCount, songCount, oembedCount }),
  };
}

test('disabled by default: search, getTrack, streamMedia reject immediately with 0 upstream fetches', async () => {
  clearIsolateCache();
  const { sqlite, db, stats } = createTestDb();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('upstream fetch must not be called when disabled');
  };

  try {
    const provider = createYouTubeSourceProvider();
    assert.equal(provider.id, 'youtube');
    assert.equal(provider.alwaysEnabled, false);

    const ctx = { env: { DB: db, SETUP_SECRET: TEST_SECRET }, actorId: 'admin-1' };
    const status = await provider.getStatus(ctx);
    assert.equal(status.enabled, false);
    assert.equal(status.status, 'disabled');
    assert.equal(status.epoch, null);
    assert.deepEqual(status.config, DEFAULT_YOUTUBE_CONFIG);

    await assert.rejects(
      () => provider.search(ctx, { query: 'test song', type: 'tracks' }),
      error => error instanceof YouTubeError && error.code === 'SOURCE_DISABLED',
    );
    await assert.rejects(
      () => provider.getTrack(ctx, 'dQw4w9WgXcQ'),
      error => error instanceof YouTubeError && error.code === 'SOURCE_DISABLED',
    );
    await assert.rejects(
      () => provider.streamMedia(ctx, 'trk_youtube_dQw4w9WgXcQ', new Request('https://example.test/media/tracks/trk_youtube_dQw4w9WgXcQ')),
      error => error instanceof YouTubeError && error.code === 'SOURCE_DISABLED',
    );

    assert.equal(fetchCalls, 0);
    assert.equal(stats.writes, 0);
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});

test('admin lifecycle: enable, encrypted credentials, config update, disable preserves config/secrets & invalidates epoch, re-enable rotates epoch', async () => {
  clearIsolateCache();
  const { sqlite, db } = createTestDb();
  const fake = createFakeSessionFactory();
  const ctx = {
    env: { DB: db, SETUP_SECRET: TEST_SECRET },
    actorId: 'admin-1',
    services: { createSession: fake.createSession },
  };

  try {
    // 1. Enable extension
    const enabled = await setYouTubeEnabled(ctx, true);
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.status, 'ready');
    assert.ok(enabled.epoch);
    assert.equal(enabled.revision, 1);
    const firstEpoch = enabled.epoch;

    // 2. Import encrypted credentials & update config
    const imported = await importConnection(ctx, TEST_CREDS);
    assert.equal(imported.connected, true);
    assert.equal(imported.revision, 2);

    const rawRow = sqlite.prepare('SELECT secrets_enc, secrets_iv, config_json FROM extensions WHERE id = ?').get('youtube');
    assert.ok(rawRow.secrets_enc && rawRow.secrets_iv);
    assert.doesNotMatch(rawRow.secrets_enc, new RegExp(TEST_CREDS.refreshToken));
    assert.doesNotMatch(rawRow.secrets_enc, new RegExp(TEST_CREDS.clientSecret));

    const configured = await updateYouTubeConfig(ctx, { region: 'JP', enrichOriginalTitles: true });
    assert.equal(configured.config.region, 'JP');
    assert.equal(configured.config.enrichOriginalTitles, true);
    assert.equal(configured.revision, 3);

    // 3. Disable preserves config & encrypted credentials, invalidates epoch, increments revision
    const disabled = await setYouTubeEnabled(ctx, false);
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.status, 'disabled');
    assert.equal(disabled.epoch, null);
    assert.equal(disabled.revision, 4);
    assert.equal(disabled.config.region, 'JP');
    assert.equal(disabled.config.enrichOriginalTitles, true);
    assert.equal(disabled.hasCredentials, true);

    // 4. Re-enable preserves config & credentials and generates a new epoch
    const reenabled = await setYouTubeEnabled(ctx, true);
    assert.equal(reenabled.enabled, true);
    assert.equal(reenabled.status, 'ready');
    assert.ok(reenabled.epoch);
    assert.notEqual(reenabled.epoch, firstEpoch);
    assert.equal(reenabled.revision, 5);
    assert.equal(reenabled.config.region, 'JP');
    assert.equal(reenabled.connected, true);

    const status = await getYouTubeExtensionStatus(ctx);
    assert.equal(status.epoch, reenabled.epoch);
    assert.equal(status.connected, true);

    // 5. Disconnect clears secrets
    const disconnected = await disconnectConnection(ctx);
    assert.equal(disconnected.connected, false);
    assert.equal(disconnected.hasCredentials, false);
  } finally {
    sqlite.close();
  }
});

test('in-flight request disabled mid-flight discards late metadata results and cancels stream body', async () => {
  clearIsolateCache();
  const { sqlite, db } = createTestDb();
  let streamBodyCancelled = false;
  let changeConnection = () => setYouTubeEnabled(ctx, false);
  let releaseSearch;
  let markSearchStarted;
  const searchStarted = new Promise(resolve => { markSearchStarted = resolve; });

  const fake = createFakeSessionFactory({
    onSearch: async () => {
      markSearchStarted();
      await new Promise(resolve => { releaseSearch = resolve; });
      return {
        has_continuation: false,
        contents: [{ title: 'Songs', contents: [{ id: 'dQw4w9WgXcQ', item_type: 'song', title: 'Late Result' }] }],
      };
    },
  });

  const ctx = {
    env: { DB: db, SETUP_SECRET: TEST_SECRET },
    actorId: 'admin-1',
    services: {
      createSession: fake.createSession,
      assertPublicVideo: async () => {},
      fetchMedia: async () => {
        await changeConnection();
        const body = new ReadableStream({
          cancel() {
            streamBodyCancelled = true;
          },
        });
        return new Response(body, {
          status: 206,
          headers: {
            'Content-Type': 'audio/webm',
            'Content-Range': 'bytes 0-99/1000',
            'Content-Length': '100',
          },
        });
      },
    },
  };

  try {
    await setYouTubeEnabled(ctx, true);
    await importConnection(ctx, TEST_CREDS);
    const provider = createYouTubeSourceProvider();

    // Case A: search disabled mid-flight -> late result discarded
    const pendingSearch = provider.search(ctx, { query: 'hello', type: 'tracks' });
    await searchStarted;
    await setYouTubeEnabled(ctx, false);
    releaseSearch();
    await assert.rejects(
      () => pendingSearch,
      error => error instanceof YouTubeError && error.code === 'SOURCE_DISABLED',
    );

    // Re-enable for streamMedia test
    await setYouTubeEnabled(ctx, true);

    // Case B: streamMedia disabled mid-flight -> stream body cancelled immediately
    await assert.rejects(
      () => provider.streamMedia(
        ctx,
        'trk_youtube_dQw4w9WgXcQ',
        new Request('https://example.test/media/tracks/trk_youtube_dQw4w9WgXcQ', { headers: { Range: 'bytes=0-99' } }),
      ),
      error => error instanceof YouTubeError && error.code === 'SOURCE_DISABLED',
    );
    assert.equal(streamBodyCancelled, true);

    await setYouTubeEnabled(ctx, true);
    for (const revoke of [
      () => disconnectConnection(ctx),
      () => importConnection(ctx, { ...TEST_CREDS, refreshToken: 'replacement-token' }, { skipValidation: true }),
    ]) {
      await importConnection(ctx, TEST_CREDS);
      streamBodyCancelled = false;
      changeConnection = revoke;
      await assert.rejects(
        () => provider.streamMedia(
          ctx, 'trk_youtube_dQw4w9WgXcQ',
          new Request('https://example.test/media/tracks/trk_youtube_dQw4w9WgXcQ', { headers: { Range: 'bytes=0-99' } }),
        ),
        error => error instanceof YouTubeError && error.code === 'CONFLICT',
      );
      assert.equal(streamBodyCancelled, true);
    }
  } finally {
    sqlite.close();
  }
});

test('OAuth refresh 401 persists status=auth_expired circuit breaker and blocks retry storm until admin reconnects', async () => {
  clearIsolateCache();
  const persistence = Promise.withResolvers();
  const pending = [];
  const { sqlite, db } = createTestDb({ beforeWrite: (sql) =>
    sql.includes("SET status = 'auth_expired'") ? persistence.promise : undefined });
  let failRefresh = false;

  const fake = createFakeSessionFactory({
    onRefresh: async () => {
      if (failRefresh) {
        throw new Error('Failed to refresh access token: 401');
      }
    },
  });

  const ctx = {
    env: { DB: db, SETUP_SECRET: TEST_SECRET },
    actorId: 'admin-1',
    services: { createSession: fake.createSession, assertPublicVideo: async () => {} },
    executionContext: { waitUntil: task => pending.push(task) },
  };

  try {
    await setYouTubeEnabled(ctx, true);
    await importConnection(ctx, TEST_CREDS);
    const beforeRefreshCount = fake.counts().refreshCount;

    // Now force 401 on refresh and clear cache so tv() must refresh
    clearIsolateCache();
    failRefresh = true;

    const provider = createYouTubeSourceProvider();
    await assert.rejects(
      () => provider.streamMedia(
        ctx,
        'trk_youtube_dQw4w9WgXcQ',
        new Request('https://example.test/media/tracks/trk_youtube_dQw4w9WgXcQ'),
      ),
      error => error instanceof YouTubeError && error.code === 'SOURCE_AUTH_EXPIRED',
    );
    assert.equal(fake.counts().refreshCount, beforeRefreshCount + 1);
    assert.equal(pending.length, 1);
    assert.equal(sqlite.prepare("SELECT status FROM extensions WHERE id = 'youtube'").get().status, 'ready');
    persistence.resolve();
    await Promise.all(pending);

    // Verify D1 persisted status = 'auth_expired'
    const row = sqlite.prepare('SELECT status FROM extensions WHERE id = ?').get('youtube');
    assert.equal(row.status, 'auth_expired');

    // Subsequent streamMedia calls MUST short-circuit without calling OAuth refresh again
    await assert.rejects(
      () => provider.streamMedia(
        ctx,
        'trk_youtube_dQw4w9WgXcQ',
        new Request('https://example.test/media/tracks/trk_youtube_dQw4w9WgXcQ'),
      ),
      error => error instanceof YouTubeError && error.code === 'SOURCE_AUTH_EXPIRED',
    );
    assert.equal(fake.counts().refreshCount, beforeRefreshCount + 1);

    // Track metadata availability reflects 'auth_expired'
    const track = await provider.getTrack(ctx, 'dQw4w9WgXcQ');
    assert.equal(track.availability.status, 'auth_expired');
    assert.equal(track.availability.reason, 'SOURCE_AUTH_EXPIRED');

    // Admin reconnect clears circuit breaker
    failRefresh = false;
    const reconnected = await importConnection(ctx, {
      ...TEST_CREDS,
      refreshToken: 'fresh-refresh-token-99999',
    });
    assert.equal(reconnected.status, 'ready');
    assert.equal(reconnected.connected, true);
  } finally {
    persistence.resolve();
    sqlite.close();
  }
});

test('streamMedia returns 206 Range with 0 D1 writes, strips browser headers, and works without YTM_KV binding', async () => {
  clearIsolateCache();
  const { sqlite, db, stats } = createTestDb();
  const fake = createFakeSessionFactory();
  let capturedMediaInit = null;

  const ctx = {
    // Intentionally omit YTM_KV to verify isolate LRU fallback
    env: { DB: db, SETUP_SECRET: TEST_SECRET },
    actorId: 'admin-1',
    services: {
      createSession: fake.createSession,
      assertPublicVideo: async () => {},
      fetchMedia: async (_url, init) => {
        capturedMediaInit = init;
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 206,
          headers: {
            'Content-Type': 'audio/webm; codecs="opus"',
            'Content-Length': '4',
            'Content-Range': 'bytes 0-3/100',
            'Accept-Ranges': 'bytes',
            ETag: '"yt-etag-1"',
          },
        });
      },
    },
  };

  try {
    await setYouTubeEnabled(ctx, true);
    await importConnection(ctx, TEST_CREDS);
    const provider = createYouTubeSourceProvider();

    // Reset write counter before streamMedia
    stats.writes = 0;
    stats.reads = 0;

    const req = new Request('https://example.test/media/tracks/trk_youtube_dQw4w9WgXcQ', {
      headers: {
        Range: 'bytes=0-3',
        Cookie: 'ft_session=secret-cookie',
        Authorization: 'Bearer browser-secret',
        'X-FlareTune-Expected-Account': 'acc_123',
      },
    });
    const res = await provider.streamMedia(ctx, { id: 'trk_youtube_dQw4w9WgXcQ', source: 'youtube', sourceId: 'dQw4w9WgXcQ' }, req);

    assert.equal(res.status, 206);
    assert.equal(res.headers.get('Content-Range'), 'bytes 0-3/100');
    assert.equal(res.headers.get('ETag'), '"yt-etag-1"');
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));

    // Strictly 0 D1 writes during streaming!
    assert.equal(stats.writes, 0);

    // Browser headers stripped, Range forwarded
    const sentHeaders = new Headers(capturedMediaInit.headers);
    assert.equal(sentHeaders.get('Range'), 'bytes=0-3');
    assert.equal(sentHeaders.get('Cookie'), null);
    assert.equal(sentHeaders.get('Authorization'), null);
    assert.equal(sentHeaders.get('X-FlareTune-Expected-Account'), null);

    // Second request hits isolate LRU cache (getBasicInfo not called again)
    const statsBeforeSecond = stats.writes;
    const res2 = await provider.streamMedia(ctx, 'trk_youtube_dQw4w9WgXcQ', new Request('https://example.test/media/tracks/trk_youtube_dQw4w9WgXcQ', { headers: { Range: 'bytes=4-7' } }));
    assert.equal(res2.status, 206);
    await res2.arrayBuffer();
    assert.equal(stats.writes, statsBeforeSecond);
  } finally {
    sqlite.close();
  }
});

test('the player can load public SDK data from KV on a script cache miss', async () => {
  const stored = new Uint8Array([1, 2, 3]).buffer;
  const fresh = new Uint8Array([4, 5, 6]).buffer;
  const operations = [];
  const tasks = [];
  const kv = {
    async get(key, type) {
      operations.push(['get', key, type]);
      return stored;
    },
    async put(key, value, options) {
      operations.push(['put', key, value, options]);
    },
  };
  const stop = new Error('Stop after exercising the SDK cache');
  const manager = {
    scope: async () => 'test-public-player',
    async tv(_locale, options) {
      assert.equal(await options.cache.get('session_data'), undefined);
      assert.equal(await options.cache.get('0123abcd'), stored);
      assert.equal(await options.cache.get('0123abcd'), stored);
      await options.cache.set('0123abce', fresh);
      await options.cache.set('session_data', fresh);
      throw stop;
    },
  };
  const player = createPlayer({
    env: { YTM_KV: kv },
    manager,
    ctx: { waitUntil(task) { tasks.push(task); } },
    cache: { get: async () => null },
  });
  await assert.rejects(player.resolve('dQw4w9WgXcQ'), error => error === stop);
  await Promise.all(tasks);
  assert.deepEqual(operations, [
    ['get', 'yt:public-player:0123abcd', 'arrayBuffer'],
    ['put', 'yt:public-player:0123abce', fresh, { expirationTtl: 86400 }],
  ]);
});

test('Smart content locale enriches original titles and explicit presets use regional titles', async () => {
  clearIsolateCache();
  const { sqlite, db } = createTestDb();
  const fake = createFakeSessionFactory({ oembedTitle: 'Publisher Original Title' });
  const ctx = {
    env: { DB: db, SETUP_SECRET: TEST_SECRET },
    actorId: 'admin-1',
    services: {
      createSession: fake.createSession,
      originalTitleFetch: fake.originalTitleFetch,
      originalTitleCache: new Map(),
      cacheNamespace: 'oembed-test',
    },
  };

  try {
    await setYouTubeEnabled(ctx, true);
    const provider = createYouTubeSourceProvider();

    // Enabled but not yet connected -> availability is temporarily_unavailable
    const unconnTrack = await provider.getTrack(ctx, 'trk_youtube_dQw4w9WgXcQ');
    assert.equal(unconnTrack.availability.status, 'temporarily_unavailable');
    assert.equal(unconnTrack.availability.reason, 'YOUTUBE_NOT_CONNECTED');

    // Connect -> availability becomes available
    await importConnection(ctx, TEST_CREDS);
    // Isolate the cold search from the exact same video's getTrack lookup.
    ctx.services.originalTitleCache.clear();
    const beforeSmart = fake.counts().oembedCount;
    const resultDefault = await provider.search(ctx, { query: 'test', type: 'tracks' });
    const smartRequests = fake.counts().oembedCount;
    assert.ok(smartRequests > beforeSmart);
    assert.equal(resultDefault.tracks.length, 1);
    assert.equal(resultDefault.tracks[0].title, 'Publisher Original Title');
    const localized = await updateYouTubeConfig(ctx, { contentLocale: 'ja-JP' });
    assert.equal(localized.config.metadataLanguage, 'ja');
    assert.equal(localized.config.region, 'JP');
    assert.equal(localized.config.enrichOriginalTitles, false);
    const regional = await provider.search(ctx, { query: 'test', type: 'tracks' });
    assert.equal(fake.counts().oembedCount, smartRequests);

    const dto = regional.tracks[0];
    assert.equal(dto.id, 'trk_youtube_dQw4w9WgXcQ');
    assert.equal(dto.mediaType, 'audio');
    assert.equal(dto.source, 'youtube');
    assert.equal(dto.mediaUrl, '/media/tracks/trk_youtube_dQw4w9WgXcQ');
    assert.equal(dto.title, 'Music Track Title');
    assert.deepEqual(dto.capabilities, { stream: true, seek: true, cacheable: false, offline: false });
    assert.deepEqual(dto.availability, { status: 'available', reason: null });

    await updateYouTubeConfig(ctx, { contentLocale: 'auto' });
    const resultEnriched = await provider.search(ctx, { query: 'test', type: 'tracks' });
    assert.equal(resultEnriched.tracks[0].title, 'Publisher Original Title');

    // Also verify availabilityOfState for source_disabled & toUnifiedTrackDTO
    await setYouTubeEnabled(ctx, false);
    const disabledState = await readExtensionState(ctx);
    const disabledDto = toUnifiedTrackDTO(dto, availabilityOfState(disabledState));
    assert.equal(disabledDto.availability.status, 'source_disabled');
    assert.equal(disabledDto.availability.reason, 'SOURCE_DISABLED');
  } finally {
    sqlite.close();
  }
});

test('device OAuth start & poll saves encrypted credentials and clears pending state', async () => {
  clearIsolateCache();
  const { sqlite, db } = createTestDb();
  let pollAttempt = 0;

  const ctx = {
    env: { DB: db, SETUP_SECRET: TEST_SECRET },
    actorId: 'admin-1',
    services: {
      createOAuth: async () => ({
        async getClientID() {
          return { client_id: TEST_CREDS.clientId, client_secret: TEST_CREDS.clientSecret };
        },
        async getDeviceAndUserCode() {
          return {
            device_code: 'dev-code-xyz',
            user_code: 'ABCD-EFGH',
            verification_url: 'https://www.google.com/device',
            expires_in: 300,
            interval: 5,
          };
        },
      }),
      fetch: async () => {
        pollAttempt++;
        return new Response(
          JSON.stringify({ refresh_token: TEST_CREDS.refreshToken }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    },
  };

  try {
    await setYouTubeEnabled(ctx, true);
    const started = await startDeviceOAuth(ctx);
    assert.equal(started.pending.userCode, 'ABCD-EFGH');
    assert.equal(started.pending.verificationUrl, 'https://www.google.com/device');
    const otherAdmin = { ...ctx, actorId: 'admin-2' };
    assert.equal((await getYouTubeExtensionStatus(otherAdmin)).pending, null);
    await assert.rejects(
      () => pollDeviceOAuth(otherAdmin, { pendingId: started.pending.pendingId, expectedRevision: started.revision }),
      error => error instanceof YouTubeError && error.code === 'SOURCE_AUTH_EXPIRED',
    );

    // Backdate/advance clock via options.now to test RATE_LIMITED before wait window, then success after wait window
    await assert.rejects(
      () => pollDeviceOAuth(ctx, { pendingId: started.pending.pendingId }),
      error => error instanceof YouTubeError && error.code === 'RATE_LIMITED',
    );
    assert.equal(pollAttempt, 0);

    const completed = await pollDeviceOAuth(ctx, { pendingId: started.pending.pendingId }, { now: () => Date.now() + 10_000 });
    assert.equal(completed.authorized, true);
    assert.equal(completed.connected, true);
    assert.equal(completed.pending, null);
    assert.equal(pollAttempt, 1);
  } finally {
    sqlite.close();
  }
});

test('OAuth 400 and 403 also trip auth_expired circuit breaker; YTM_KV, fetchLyrics, getArtist, getAlbum, proxyCoverImage work cleanly', async () => {
  for (const httpStatus of [400, 403]) {
    clearIsolateCache();
    const { sqlite, db } = createTestDb();
    const pending = [];
    const fake = createFakeSessionFactory({
      onRefresh: async () => {
        throw new Error(`Failed to refresh access token: ${httpStatus}`);
      },
    });
    const ctx = {
      env: { DB: db, SETUP_SECRET: TEST_SECRET },
      actorId: 'admin-1',
      services: { createSession: fake.createSession },
      executionContext: { waitUntil: task => pending.push(task) },
    };
    try {
      await setYouTubeEnabled(ctx, true);
      await importConnection(ctx, TEST_CREDS, { skipValidation: true });
      const provider = createYouTubeSourceProvider();
      await assert.rejects(
        () => provider.streamMedia(ctx, 'dQw4w9WgXcQ', new Request('https://example.test/media/tracks/trk_youtube_dQw4w9WgXcQ')),
        error => error instanceof YouTubeError && error.code === 'SOURCE_AUTH_EXPIRED',
      );
      assert.equal(pending.length, 1);
      await Promise.all(pending);
      const row = sqlite.prepare('SELECT status FROM extensions WHERE id = ?').get('youtube');
      assert.equal(row.status, 'auth_expired');
    } finally {
      sqlite.close();
    }
  }

  // Verify YTM_KV usage, getArtist, getAlbum, fetchLyrics, proxyCoverImage
  clearIsolateCache();
  const { sqlite, db } = createTestDb();
  const kvStore = new Map();
  const kv = {
    async get(k) { return kvStore.has(k) ? JSON.parse(kvStore.get(k)) : null; },
    async put(k, v) { kvStore.set(k, v); },
    async delete(k) { kvStore.delete(k); },
  };
  const fake = createFakeSessionFactory();
  const ctx = {
    env: { DB: db, SETUP_SECRET: TEST_SECRET, YTM_KV: kv },
    actorId: 'admin-1',
    services: {
      createSession: async options => {
        const s = await fake.createSession(options);
        s.music.getAlbum = async id => ({
          header: { title: 'Album Title', author: { name: 'Album Artist' } },
          contents: [{ id: 'dQw4w9WgXcQ', item_type: 'song', title: 'Album Song' }],
          sections: [],
        });
        s.music.getArtist = async id => ({
          header: { title: 'Artist Name', description: 'Bio' },
          sections: [],
          getAllSongs: async () => ({
            contents: [{ id: 'dQw4w9WgXcQ', item_type: 'song', title: 'Artist Song' }],
          }),
        });
        return s;
      },
      fetchImage: async () => new Response(new Uint8Array([0x89, 0x50]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }),
    },
  };
  try {
    await setYouTubeEnabled(ctx, true);
    await importConnection(ctx, TEST_CREDS);
    const provider = createYouTubeSourceProvider();
    const status = await provider.getStatus(ctx);
    assert.equal(status.cacheAvailable, true);

    const album = await provider.getAlbum(ctx, 'alb_youtube_MPREb_1234567890');
    assert.equal(album.id, 'alb_youtube_MPREb_1234567890');
    assert.equal(album.tracks[0].id, 'trk_youtube_dQw4w9WgXcQ');

    const artist = await provider.getArtist(ctx, 'art_youtube_UC1234567890abcdef');
    assert.equal(artist.id, 'art_youtube_UC1234567890abcdef');
    assert.equal(artist.tracks[0].id, 'trk_youtube_dQw4w9WgXcQ');

    const lyricTrack = { id: 'trk_youtube_dQw4w9WgXcQ', sourceId: 'dQw4w9WgXcQ', title: 'Song' };
    assert.equal(await provider.fetchLyrics(ctx, lyricTrack), null);
    await updateYouTubeConfig(ctx, { lyricsEnabled: true });
    const lyrics = await provider.fetchLyrics(ctx, lyricTrack);
    assert.equal(lyrics.document.source, 'youtube');
    assert.equal(lyrics.document.lines.length, 2);

    const coverRes = await provider.proxyCoverImage(
      ctx,
      new Request('https://example.test/media/covers/youtube?url=' + encodeURIComponent('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg')),
    );
    assert.equal(coverRes.status, 200);
    assert.equal(coverRes.headers.get('Content-Type'), 'image/png');
  } finally {
    sqlite.close();
  }
});

test('song metadata reads an album link after the play-count column without treating unlinked labels as albums', () => {
  const column = (text, browseId) => ({ title: { runs: [
    { text, ...(browseId && { endpoint: { payload: { browseId } } }) },
  ] } });
  const track = {
    id: 'SJKoWAd5ySo', item_type: 'song', title: '晴天',
    flex_columns: [column('晴天'), column('周杰倫', 'UCL2MDNdwEtV6aYUgNjFQGZA'),
      column('209M plays'), column('葉惠美', 'MPREb_nqKuADavt3c')],
  };
  const result = item(track);
  assert.equal(result.album, '葉惠美');
  assert.equal(result.albumId, 'alb_youtube_MPREb_nqKuADavt3c');

  const parsed = item({ ...track, album: { id: 'MPREb_other', name: 'Parsed album relation' } });
  assert.equal(parsed.album, 'Parsed album relation');
  assert.equal(parsed.albumId, 'alb_youtube_MPREb_other');

  const unlinked = item({ ...track, flex_columns: [...track.flex_columns.slice(0, 3), column('葉惠美'),
    column('Another label', 'VLPLnot_an_album')] });
  assert.equal(unlinked.album, '');
  assert.equal(unlinked.albumId, null);
});

test('copied vendor/quickjs-release.wasm instantiates and evaluates player n/sig sandbox safely', async () => {
  const wasmBytes = readFileSync(new URL('./vendor/quickjs-release.wasm', import.meta.url));
  const wasmModule = await WebAssembly.compile(wasmBytes);
  const variant = newVariant(baseVariant, { wasmModule });
  const engine = await newQuickJSWASMModuleFromVariant(variant);
  const output = evaluatePlayerInEngine(engine, {
    output: 'return { n: "abc123", sig: "sig456" };',
  });
  assert.deepEqual(output, { n: 'abc123', sig: 'sig456' });
});
