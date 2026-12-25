import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  YouTubeError,
  createYouTubeSourceProvider,
  importConnection,
  setYouTubeEnabled,
} from './index.js';
import { clearIsolateCache } from './cache.js';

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
        bind(...args) {
          values.push(...args);
          return this;
        },
        async first() {
          return sqlite.prepare(sql).get(...values) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...values) };
        },
        async run() {
          return { meta: { changes: sqlite.prepare(sql).run(...values).changes } };
        },
      };
    },
  };

  return { sqlite, db };
}

test('YouTube SourceProvider implements extended multi-source contract methods', async () => {
  clearIsolateCache();
  const { sqlite, db } = createTestDb();
  const verifiedVideos = [];
  const ctx = {
    env: { DB: db, SETUP_SECRET: TEST_SECRET },
    actorId: 'admin-1',
    services: {
      createService: () => ({ validateAuth: async () => true }),
      assertPublicVideo: async (videoId) => {
        verifiedVideos.push(videoId);
      },
      fetchImage: async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    },
  };

  try {
    const provider = createYouTubeSourceProvider();

    // Metadata properties
    assert.equal(provider.displayName, 'YouTube Music');
    assert.equal(provider.isExternal, true);
    assert.equal(provider.coverProxyPrefix, '/media/covers/youtube');
    assert.deepEqual(provider.idPrefixes, {
      track: 'trk_youtube_',
      artist: 'art_youtube_',
      album: 'alb_youtube_',
    });

    // parseId
    assert.equal(provider.parseId('trk_youtube_dQw4w9WgXcQ', 'track'), 'dQw4w9WgXcQ');
    assert.equal(provider.parseId('art_youtube_UC1234567890abcdef', 'artist'), 'UC1234567890abcdef');
    assert.equal(provider.parseId('alb_youtube_MPREb_1234567890', 'album'), 'MPREb_1234567890');
    assert.equal(provider.parseId('dQw4w9WgXcQ', 'track'), null);
    assert.equal(provider.parseId('trk_loc_abc', 'track'), null);
    assert.equal(provider.parseId('trk_youtube_short', 'track'), null);
    assert.equal(provider.parseId('art_youtube_bad', 'artist'), null);
    assert.equal(provider.parseId('alb_youtube_bad', 'album'), null);
    assert.equal(provider.parseId('trk_youtube_dQw4w9WgXcQ', 'other'), null);

    // verifyTrackForRegistration
    await provider.verifyTrackForRegistration(ctx, 'dQw4w9WgXcQ');
    assert.deepEqual(verifiedVideos, ['dQw4w9WgXcQ']);

    // isTransientUpstreamError
    assert.equal(provider.isTransientUpstreamError(new YouTubeError('SOURCE_UNAVAILABLE', 503)), true);
    assert.equal(provider.isTransientUpstreamError(new YouTubeError('SOURCE_UNAVAILABLE', 502)), true);
    assert.equal(provider.isTransientUpstreamError(new YouTubeError('INVALID_REQUEST', 400)), false);
    assert.equal(provider.isTransientUpstreamError(Object.assign(new Error('other'), { status: 503 })), false);

    // getUnavailableTrackState & assertReadyForRegistration lifecycle
    assert.deepEqual(await provider.getUnavailableTrackState(ctx), {
      status: 'source_disabled',
      reason: 'SOURCE_DISABLED',
    });
    await assert.rejects(
      () => provider.assertReadyForRegistration(ctx),
      error => error instanceof YouTubeError && error.code === 'SOURCE_DISABLED',
    );

    await setYouTubeEnabled(ctx, true);
    assert.deepEqual(await provider.getUnavailableTrackState(ctx), {
      status: 'temporarily_unavailable',
      reason: 'YOUTUBE_NOT_CONNECTED',
    });
    await assert.rejects(
      () => provider.assertReadyForRegistration(ctx),
      error => error instanceof YouTubeError && error.code === 'SOURCE_UNAVAILABLE',
    );

    await importConnection(ctx, TEST_CREDS);
    assert.equal(await provider.getUnavailableTrackState(ctx), undefined);
    const readyState = await provider.assertReadyForRegistration(ctx);
    assert.equal(readyState.enabled, true);
    assert.ok(readyState.epoch);

    // fetchArtworkResponse
    assert.equal(await provider.fetchArtworkResponse(ctx, '/media/covers/other?url=https%3A%2F%2Fi.ytimg.com%2Fvi%2FdQw4w9WgXcQ%2Fhqdefault.jpg'), null);
    assert.equal(await provider.fetchArtworkResponse(ctx, '/media/covers/youtube?url=https%3A%2F%2Fevil.example%2Fa.jpg'), null);
    const artRes = await provider.fetchArtworkResponse(
      ctx,
      '/media/covers/youtube?url=' + encodeURIComponent('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'),
    );
    assert.equal(artRes.status, 200);
    assert.equal(artRes.headers.get('Content-Type'), 'image/jpeg');

    // handleAdminRoute
    const helpers = {
      success: (data, status = 200) => Response.json({ ok: true, data }, { status }),
      failure: (error, status, message) => Response.json({ ok: false, error, message }, { status }),
      readBoundedJson: async (req) => req.json(),
    };
    const statusRes = await provider.handleAdminRoute(
      new Request('https://example.test/api/admin/extensions/youtube', { method: 'GET' }),
      '',
      ctx,
      helpers,
    );
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.data.enabled, true);
    assert.equal(statusJson.data.revision, 2);

    const badRevRes = await provider.handleAdminRoute(
      new Request('https://example.test/api/admin/extensions/youtube/state', {
        method: 'PUT',
        body: JSON.stringify({ enabled: false, expectedRevision: 0 }),
      }),
      '/state',
      ctx,
      helpers,
    );
    assert.equal(badRevRes.status, 400);

    const disableRes = await provider.handleAdminRoute(
      new Request('https://example.test/api/admin/extensions/youtube/state', {
        method: 'PUT',
        body: JSON.stringify({ enabled: false, expectedRevision: statusJson.data.revision }),
      }),
      '/state',
      ctx,
      helpers,
    );
    assert.equal(disableRes.status, 200);
    const disableJson = await disableRes.json();
    assert.equal(disableJson.data.enabled, false);

    const unknownRes = await provider.handleAdminRoute(
      new Request('https://example.test/api/admin/extensions/youtube/unknown', { method: 'POST' }),
      '/unknown',
      ctx,
      helpers,
    );
    assert.equal(unknownRes, null);
  } finally {
    sqlite.close();
  }
});
