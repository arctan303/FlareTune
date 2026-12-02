import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import {
  SourceError,
  SourceRegistry,
  buildExternalTrackId,
  formatUnifiedTrack,
  registerExternalTrackTx,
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
    'google_oauth_states', 'subsonic_credentials', 'xiaomi_connections',
    'ai_providers', 'ai_model_profiles',
    'artists', 'albums', 'tracks', 'track_audio_properties', 'tracks_fts',
    'catalog_upload_receipts', 'account_track_registrations',
    'member_playlists', 'member_playlist_items', 'member_library_refs',
    'member_play_events', 'member_track_plays', 'member_play_receipt_counts',
    'member_play_event_ranges', 'lyric_records',
  ]) {
    assert.ok(tables.includes(required), `Missing table ${required}`);
  }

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

test('same source_id across different sources coexists cleanly via registerExternalTrackTx', async (t) => {
  const db = createMemoryD1(t);
  seedAccount(db, 'acc_a');
  seedAccount(db, 'acc_b');

  const ytId = await buildExternalTrackId('youtube', 'shared-123');
  const kgId = await buildExternalTrackId('kugou', 'shared-123');
  assert.notEqual(ytId, kgId);

  const ytReg = await registerExternalTrackTx(db, 'acc_a', {
    source: 'youtube',
    sourceId: 'shared-123',
    title: '夜に駆ける',
    artist: 'YOASOBI',
    album: 'THE BOOK',
    duration: 261,
  }, 'play');

  const kgReg = await registerExternalTrackTx(db, 'acc_b', {
    source: 'kugou',
    sourceId: 'shared-123',
    title: '晴天',
    artist: '周杰伦',
    album: '叶惠美',
    duration: 269,
  }, 'favorite');

  assert.equal(ytReg.trackId, ytId);
  assert.equal(kgReg.trackId, kgId);
  assert.equal(ytReg.track.mediaUrl, `/media/tracks/${ytId}`);
  assert.equal(kgReg.track.mediaUrl, `/media/tracks/${kgId}`);

  // Re-registering same track for same account is idempotent
  const replay = await registerExternalTrackTx(db, 'acc_a', {
    source: 'youtube',
    sourceId: 'shared-123',
    title: '夜に駆ける',
    artist: 'YOASOBI',
  }, 'playlist');
  assert.equal(replay.trackId, ytId);

  const count = db.sqlite.prepare('SELECT COUNT(*) AS n FROM tracks').get().n;
  assert.equal(count, 2);
  const regCount = db.sqlite.prepare('SELECT COUNT(*) AS n FROM account_track_registrations').get().n;
  assert.equal(regCount, 2);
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
