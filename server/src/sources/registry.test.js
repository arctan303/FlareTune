import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import {
  SourceError,
  SourceRegistry,
  formatUnifiedTrack,
  resolveTrackAvailability,
} from './registry.js';

const BASELINE_SQL = readFileSync(
  new URL('../../db/migrations-flaretune/0001_baseline.sql', import.meta.url),
  'utf8',
);

class D1Statement {
  constructor(sqlite, sql, params = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new D1Statement(this.sqlite, this.sql, params);
  }
  async first() {
    return this.sqlite.prepare(this.sql).get(...this.params) ?? null;
  }
  async all() {
    return { results: this.sqlite.prepare(this.sql).all(...this.params) };
  }
  async run() {
    const info = this.sqlite.prepare(this.sql).run(...this.params);
    return { meta: { changes: Number(info.changes ?? 0) } };
  }
}

function createMemoryD1(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(BASELINE_SQL);
  const db = {
    sqlite,
    prepare(sql) {
      return new D1Statement(sqlite, sql);
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const stmt of statements) results.push(await stmt.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
  return db;
}

function seedAccount(db, accountId = 'acc_1') {
  const now = new Date().toISOString();
  db.sqlite.prepare(`
    INSERT INTO accounts (account_id, username, display_name, role, status, created_at, updated_at)
    VALUES (?, ?, ?, 'member', 'active', ?, ?)
  `).run(accountId, `user_${accountId}`, 'Tester', now, now);
}

test('0001_baseline.sql initializes clean schema, extensions, playlist count & play event triggers', async (t) => {
  const db = createMemoryD1(t);

  const tables = db.sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name")
    .all()
    .map((r) => r.name);

  for (const required of [
    'ft_instance', 'instance_settings', 'extensions', 'audit_events',
    'accounts', 'account_credentials', 'account_sessions', 'account_google_links',
    'google_oauth_states', 'subsonic_credentials',
    'ai_providers', 'ai_model_profiles',
    'artists', 'albums', 'artist_groups', 'artist_group_members', 'artist_groups_fts',
    'tracks', 'track_audio_properties', 'tracks_fts',
    'catalog_upload_receipts',
    'member_playlists', 'member_playlist_items', 'member_library_refs',
    'member_play_events', 'member_track_plays', 'member_play_receipt_counts',
    'lyric_records',
  ]) {
    assert.ok(tables.includes(required), `Missing table ${required}`);
  }
  for (const retired of ['account_track_registrations', 'xiaomi_connections', 'offline_device_proofs', 'member_play_event_ranges']) {
    assert.equal(tables.includes(retired), false, `Retired table ${retired} must not be in baseline`);
  }
  const trackColumns = db.sqlite.prepare('PRAGMA table_info(tracks)').all().map(row => row.name);
  assert.ok(trackColumns.includes('cataloged_at'));
  assert.ok(trackColumns.includes('source_verified_at'));

  // Verify pre-seeded extensions
  const localExt = await new SourceRegistry().getExtensionState(db, 'local');
  assert.equal(localExt.enabled, true);
  assert.equal(localExt.status, 'ready');
  const ytExt = await new SourceRegistry().getExtensionState(db, 'youtube');
  assert.equal(ytExt.enabled, false);
  assert.equal(ytExt.status, 'disabled');

  // Verify playlist item triggers & play event triggers
  seedAccount(db, 'acc_trigger');
  const now = new Date().toISOString();
  db.sqlite.prepare(`
    INSERT INTO tracks (id, source, source_id, title, created_at, updated_at)
    VALUES ('trk_1', 'local', 'trk_1', 'Song', ?, ?)
  `).run(now, now);
  db.sqlite.prepare(`
    INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at)
    VALUES ('pl_1', 'acc_trigger', 'favorite', 'Favorites', ?, ?)
  `).run(now, now);
  db.sqlite.prepare(`
    INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at)
    VALUES ('pl_1', 'trk_1', 1, ?)
  `).run(now);

  assert.equal(db.sqlite.prepare('SELECT cached_item_count FROM member_playlists WHERE id = ?').get('pl_1').cached_item_count, 1);
  db.sqlite.prepare('DELETE FROM member_playlist_items WHERE playlist_id = ? AND track_id = ?').run('pl_1', 'trk_1');
  assert.equal(db.sqlite.prepare('SELECT cached_item_count FROM member_playlists WHERE id = ?').get('pl_1').cached_item_count, 0);

  db.sqlite.prepare(`
    INSERT INTO member_play_events (account_id, event_id, track_id, played_at, received_at)
    VALUES ('acc_trigger', 'evt_1', 'trk_1', ?, ?)
  `).run(now, now);
  assert.equal(
    db.sqlite.prepare('SELECT play_count FROM member_track_plays WHERE account_id = ? AND track_id = ?').get('acc_trigger', 'trk_1').play_count,
    1,
  );
  assert.equal(
    db.sqlite.prepare('SELECT total_count FROM member_play_receipt_counts WHERE account_id = ?').get('acc_trigger').total_count,
    1,
  );
});

test('the instance catalog permits matching external identifiers from distinct sources', (t) => {
  const db = createMemoryD1(t);
  const now = new Date().toISOString();
  const insert = db.sqlite.prepare(`INSERT INTO tracks
    (id, source, source_id, title, created_at, updated_at, cataloged_at, source_verified_at)
    VALUES (?, ?, 'shared-123', ?, ?, ?, ?, ?)`);
  insert.run('trk_youtube_shared-123', 'youtube', '夜に駆ける', now, now, now, now);
  insert.run('trk_kugou_shared-123', 'kugou', '晴天', now, now, now, now);
  assert.throws(() => insert.run('trk_youtube_duplicate', 'youtube', 'Duplicate', now, now, now, now), /UNIQUE constraint failed/u);
  const tracks = db.sqlite.prepare('SELECT * FROM tracks ORDER BY source').all().map(row => formatUnifiedTrack(row));
  assert.deepEqual(tracks.map(({ id, mediaUrl }) => [id, mediaUrl]), [
    ['trk_kugou_shared-123', '/media/tracks/trk_kugou_shared-123'],
    ['trk_youtube_shared-123', '/media/tracks/trk_youtube_shared-123'],
  ]);
});

test('SourceRegistry manages extension state, epoch bumps, and alwaysEnabled guard', async (t) => {
  const db = createMemoryD1(t);
  const registry = new SourceRegistry();
  registry.register({
    id: 'local',
    alwaysEnabled: true,
    getStatus: async () => ({ enabled: true, status: 'ready' }),
    search: async () => ({ tracks: [] }),
    getTrack: async () => null,
    streamMedia: async () => new Response(null, { status: 200 }),
  });

  await assert.rejects(
    () => registry.setExtensionState(db, 'local', { enabled: false }),
    (err) => err instanceof SourceError && err.code === 'CONFLICT',
  );

  const enabledYt = await registry.setExtensionState(db, 'youtube', {
    enabled: true,
    config: { region: 'JP' },
    updatedBy: 'admin_1',
  });
  assert.equal(enabledYt.enabled, true);
  assert.equal(enabledYt.status, 'ready');
  assert.equal(enabledYt.epoch, '1');
  assert.equal(enabledYt.revision, 2);
  assert.deepEqual(enabledYt.config, { region: 'JP' });

  const disabledYt = await registry.setExtensionState(db, 'youtube', { enabled: false, updatedBy: 'admin_1' });
  assert.equal(disabledYt.enabled, false);
  assert.equal(disabledYt.status, 'disabled');
  assert.equal(disabledYt.epoch, '2');

  const trackDto = formatUnifiedTrack(
    { id: 'trk_youtube_abc', source: 'youtube', source_id: 'abc', title: 'Test', availability: 'available' },
    resolveTrackAvailability({ availability: 'available' }, disabledYt),
  );
  assert.equal(trackDto.availability.status, 'source_disabled');
  assert.equal(trackDto.mediaUrl, '/media/tracks/trk_youtube_abc');
});

test('SourceRegistry.searchAll fans out concurrently and isolates timeouts/errors via sourceWarnings', async (t) => {
  const db = createMemoryD1(t);
  const registry = new SourceRegistry();

  registry.register({
    id: 'local',
    alwaysEnabled: true,
    getStatus: async () => ({ enabled: true, status: 'ready' }),
    async search(_ctx, { query }) {
      return {
        tracks: [formatUnifiedTrack({ id: 'trk_loc_1', source: 'local', title: `Local ${query}` })],
        nextCursor: 'loc-c2',
      };
    },
    getTrack: async () => null,
    streamMedia: async () => new Response(null, { status: 200 }),
  });

  registry.register({
    id: 'youtube',
    alwaysEnabled: false,
    getStatus: async () => ({ enabled: true, status: 'ready' }),
    async search(_ctx, { signal }) {
      // Simulate hanging upstream that respects AbortSignal
      return await new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    getTrack: async () => null,
    streamMedia: async () => new Response(null, { status: 200 }),
  });

  registry.register({
    id: 'kugou',
    alwaysEnabled: false,
    getStatus: async () => ({ enabled: true, status: 'ready' }),
    async search() {
      throw new SourceError('SOURCE_UNAVAILABLE', 'Upstream 502', 502);
    },
    getTrack: async () => null,
    streamMedia: async () => new Response(null, { status: 200 }),
  });

  await registry.setExtensionState(db, 'youtube', { enabled: true, status: 'ready' });
  await registry.setExtensionState(db, 'kugou', { kind: 'source', enabled: true, status: 'ready' });

  const startedAt = performance.now();
  const res = await registry.searchAll({ db }, { query: 'sakura', type: 'tracks', limit: 10, timeoutMs: 80 });
  const elapsed = performance.now() - startedAt;

  assert.ok(elapsed < 500, `Expected fast timeout isolation, took ${elapsed}ms`);
  assert.equal(res.tracks.length, 1);
  assert.equal(res.tracks[0].id, 'trk_loc_1');
  assert.equal(res.sourceWarnings.length, 2);
  assert.deepEqual(
    res.sourceWarnings.map((w) => [w.source, w.code]).sort(),
    [['kugou', 'SOURCE_UNAVAILABLE'], ['youtube', 'SOURCE_TIMEOUT']],
  );
  assert.ok(res.nextCursor);

  // Explicit filter on disabled source produces SOURCE_DISABLED warning
  await registry.setExtensionState(db, 'youtube', { enabled: false });
  const ytOnly = await registry.searchAll({ db }, { query: 'sakura', source: 'youtube' });
  assert.equal(ytOnly.tracks.length, 0);
  assert.equal(ytOnly.sourceWarnings[0].code, 'SOURCE_DISABLED');
});

test('combined search returns every result exactly once as sources exhaust at different times', async (t) => {
  const db = createMemoryD1(t);
  const registry = new SourceRegistry();
  const calls = [];
  for (const [id, items] of [['local', ['l1', 'l2']], ['youtube', ['y1', 'y2', 'y3']]]) {
    registry.register({
      id,
      alwaysEnabled: id === 'local',
      getStatus: async () => ({ enabled: true, status: 'ready' }),
      getTrack: async () => null,
      streamMedia: async () => new Response(),
      async search(_ctx, { cursor, limit }) {
        calls.push([id, cursor]);
        const offset = Number(cursor ?? 0);
        return {
          tracks: items.slice(offset, offset + limit).map(id => ({ id })),
          nextCursor: offset + limit < items.length ? String(offset + limit) : null,
        };
      },
    });
  }
  await registry.setExtensionState(db, 'youtube', { enabled: true });

  for (const limit of [1, 2]) {
    calls.length = 0;
    const ids = [];
    let cursor = null;
    for (let pageCount = 0; pageCount < 6; pageCount++) {
      const page = await registry.searchAll({ db }, { query: 'sakura', type: 'tracks', limit, cursor });
      assert.ok(page.tracks.length <= limit);
      ids.push(...page.tracks.map(track => track.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    assert.equal(cursor, null);
    assert.deepEqual(ids.sort(), ['l1', 'l2', 'y1', 'y2', 'y3']);
    assert.equal(calls.filter(([id, cursor]) => id === 'local' && cursor === null).length, 1);
  }
});

test('SourceRegistry multi-source contract helpers: metadata defaults, resolveById, isColdExternalTrackId, availability & readiness', async () => {
  const { createYouTubeSourceProvider } = await import('./youtube/index.js');
  const registry = new SourceRegistry();

  const localProvider = {
    id: 'local',
    alwaysEnabled: true,
    getStatus: async () => ({ enabled: true, status: 'ready' }),
    search: async () => ({ tracks: [] }),
    getTrack: async () => null,
    streamMedia: async () => new Response(null, { status: 200 }),
  };

  const ytProvider = createYouTubeSourceProvider();

  let mockStatus = { enabled: true, status: 'ready' };
  let mockUnavailable = undefined;
  const mockSrcProvider = {
    id: 'mocksrc',
    alwaysEnabled: false,
    getStatus: async () => mockStatus,
    getUnavailableTrackState: async () => mockUnavailable,
    search: async () => ({ tracks: [] }),
    getTrack: async () => null,
    streamMedia: async () => new Response(null, { status: 200 }),
  };

  let frozenStatus = { enabled: false, status: 'disabled' };
  const frozenMinimalProvider = Object.freeze({
    id: 'frozensrc',
    getStatus: async () => frozenStatus,
    search: async () => ({ tracks: [] }),
    getTrack: async () => null,
    streamMedia: async () => new Response(null, { status: 200 }),
  });

  registry
    .register(localProvider)
    .register(ytProvider)
    .register(mockSrcProvider)
    .register(frozenMinimalProvider);

  // Normalized metadata defaults (extensible providers populated; frozen provider accepted safely)
  assert.equal(localProvider.isExternal, false);
  assert.equal(localProvider.displayName, 'local');
  assert.deepEqual(localProvider.idPrefixes, { track: 'trk_loc_', artist: 'art_loc_', album: 'alb_loc_' });

  assert.equal(mockSrcProvider.isExternal, true);
  assert.equal(mockSrcProvider.displayName, 'mocksrc');
  assert.deepEqual(mockSrcProvider.idPrefixes, { track: 'trk_mocksrc_', artist: 'art_mocksrc_', album: 'alb_mocksrc_' });

  assert.deepEqual(registry.validSourceIds(), ['local', 'youtube', 'mocksrc', 'frozensrc']);
  assert.deepEqual(registry.externalProviders().map((p) => p.id), ['youtube', 'mocksrc', 'frozensrc']);

  // resolveById across youtube (custom parseId), mocksrc (default prefixes), and local (trk_loc_*)
  assert.deepEqual(registry.resolveById('trk_youtube_dQw4w9WgXcQ', 'track'), { provider: ytProvider, sourceId: 'dQw4w9WgXcQ' });
  assert.deepEqual(registry.resolveById('art_youtube_UC1234567890abcdef', 'artist'), { provider: ytProvider, sourceId: 'UC1234567890abcdef' });
  assert.deepEqual(registry.resolveById('alb_youtube_MPREb_1234567890', 'album'), { provider: ytProvider, sourceId: 'MPREb_1234567890' });
  assert.equal(registry.resolveById('trk_youtube_bad', 'track'), null);
  assert.equal(registry.resolveById('art_youtube_bad', 'artist'), null);
  assert.equal(registry.resolveById('alb_youtube_bad', 'album'), null);

  assert.deepEqual(registry.resolveById('trk_mocksrc_song42', 'track'), { provider: mockSrcProvider, sourceId: 'song42' });
  assert.deepEqual(registry.resolveById('art_mocksrc_a9', 'artists'), { provider: mockSrcProvider, sourceId: 'a9' });
  assert.deepEqual(registry.resolveById('alb_mocksrc_b9', 'albums'), { provider: mockSrcProvider, sourceId: 'b9' });
  assert.deepEqual(registry.resolveById('trk_frozensrc_f1', 'tracks'), { provider: frozenMinimalProvider, sourceId: 'f1' });

  // 11-char local ID must resolve to local, never hijacked by YouTube's 11-char videoId rule
  assert.deepEqual(registry.resolveById('trk_loc_abc', 'track'), { provider: localProvider, sourceId: 'abc' });
  assert.deepEqual(registry.resolveById('art_loc_123', 'artist'), { provider: localProvider, sourceId: '123' });
  assert.deepEqual(registry.resolveById('alb_loc_456', 'album'), { provider: localProvider, sourceId: '456' });

  assert.equal(registry.resolveById('trk_unknown_1', 'track'), null);
  assert.equal(registry.resolveById('trk_mocksrc_', 'track'), null);
  assert.equal(registry.resolveById('trk_mocksrc_song42', 'playlist'), null);
  assert.equal(registry.resolveById(null, 'track'), null);

  // isColdExternalTrackId
  assert.equal(registry.isColdExternalTrackId('trk_youtube_dQw4w9WgXcQ'), true);
  assert.equal(registry.isColdExternalTrackId('trk_mocksrc_song42'), true);
  assert.equal(registry.isColdExternalTrackId('trk_frozensrc_f1'), true);
  assert.equal(registry.isColdExternalTrackId('trk_loc_abc'), false);
  assert.equal(registry.isColdExternalTrackId('trk_youtube_bad'), false);
  assert.equal(registry.isColdExternalTrackId('trk_unknown_1'), false);
  assert.equal(registry.isColdExternalTrackId('art_mocksrc_a9'), false);

  // resolveUnavailableStates & readyExternalSources with multi-source registry
  const multi = new SourceRegistry();
  let ytStatus = { enabled: true, status: 'ready', connected: false };
  let ytUnavailable = { status: 'temporarily_unavailable', reason: 'YOUTUBE_NOT_CONNECTED' };
  multi
    .register(localProvider)
    .register({
      id: 'youtube',
      isExternal: true,
      getStatus: async () => ytStatus,
      getUnavailableTrackState: async () => ytUnavailable,
      search: async () => ({ tracks: [] }),
      getTrack: async () => null,
      streamMedia: async () => new Response(null, { status: 200 }),
    })
    .register(mockSrcProvider)
    .register(frozenMinimalProvider);

  // mocksrc is ready/available; youtube is not connected; frozensrc is disabled (falls back to getStatus)
  const unavailableMap = await multi.resolveUnavailableStates({}, ['local', 'youtube', 'mocksrc', 'frozensrc', 'unknown']);
  assert.equal(unavailableMap.has('local'), false);
  assert.equal(unavailableMap.has('mocksrc'), false);
  assert.equal(unavailableMap.has('unknown'), false);
  assert.deepEqual(unavailableMap.get('youtube'), { status: 'temporarily_unavailable', reason: 'YOUTUBE_NOT_CONNECTED' });
  assert.equal(unavailableMap.get('frozensrc')?.status, 'source_disabled');

  assert.deepEqual(await multi.readyExternalSources({}), ['mocksrc']);

  // Transition youtube to connected & frozensrc to ready, mocksrc to auth_expired
  ytStatus = { enabled: true, status: 'ready', connected: true };
  ytUnavailable = undefined;
  mockStatus = { enabled: true, status: 'auth_expired' };
  mockUnavailable = { status: 'auth_expired', reason: 'SOURCE_AUTH_EXPIRED' };
  frozenStatus = { enabled: true, status: 'ready' };

  const updatedUnavailable = await multi.resolveUnavailableStates({}, new Set(['youtube', 'mocksrc', 'frozensrc']));
  assert.equal(updatedUnavailable.size, 1);
  assert.deepEqual(updatedUnavailable.get('mocksrc'), { status: 'auth_expired', reason: 'SOURCE_AUTH_EXPIRED' });
  assert.deepEqual(await multi.readyExternalSources({}), ['youtube', 'frozensrc']);
});

test('SourceRegistry.searchAll rebalances all-source budgets and gives a single-source query its full page quota', async (t) => {
  const db = createMemoryD1(t);
  const calls = [];
  const make = id => ({
    id,
    alwaysEnabled: id === 'local',
    getStatus: async () => ({ enabled: true, status: 'ready', connected: true }),
    async search(_ctx, opts) { calls.push([id, opts.limit, opts.source]); return { tracks: [], artists: [], albums: [], nextCursor: null }; },
    getTrack: async () => null,
    streamMedia: async () => new Response(null, { status: 200 }),
  });
  const registry = new SourceRegistry().register(make('local')).register(make('youtube')).register(make('kugou'));
  await registry.setExtensionState(db, 'youtube', { enabled: true, status: 'ready' });
  await registry.setExtensionState(db, 'kugou', { enabled: true, status: 'ready', kind: 'source' });

  await registry.searchAll({ db }, { query: 'sakura', type: 'tracks', limit: 15 });
  assert.deepEqual(calls.map(([id, limit]) => [id, limit]), [['local', 5], ['youtube', 5], ['kugou', 5]]);

  calls.length = 0;
  await registry.searchAll({ db }, { query: 'sakura', type: 'tracks', source: 'youtube', limit: 20 });
  assert.deepEqual(calls.map(([id, limit]) => [id, limit]), [['youtube', 20]]);
});
