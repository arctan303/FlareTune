import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { LocalSourceProvider } from '../sources/local/index.js';
import { formatUnifiedTrack } from '../sources/registry.js';
import { routeFreshRequest } from './freshRouter.js';
import { claimFreshInstance, FRESH_SCHEMA_VERSION } from './freshAuth.js';
import { splitSqlStatements } from '../../../tooling/build/generate-migration-bundle.mjs';

const readMigration = (name) => readFileSync(new URL(`../../db/migrations-flaretune/${name}`, import.meta.url), 'utf8');

class InstrumentedStatement {
  constructor(sqlite, queries, sql, params = []) {
    this.sqlite = sqlite;
    this.queries = queries;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new InstrumentedStatement(this.sqlite, this.queries, this.sql, params);
  }
  async first(column) {
    this.queries.push(this.sql);
    const row = this.sqlite.prepare(this.sql).get(...this.params) ?? null;
    if (!row) return null;
    return column ? row[column] : row;
  }
  async all() {
    this.queries.push(this.sql);
    return { results: this.sqlite.prepare(this.sql).all(...this.params) };
  }
  async run() {
    this.queries.push(this.sql);
    const stmt = this.sqlite.prepare(this.sql);
    if (/^\s*SELECT\b|\bRETURNING\b/iu.test(this.sql)) return { results: stmt.all(...this.params) };
    const info = stmt.run(...this.params);
    return { meta: { changes: Number(info.changes ?? 0) } };
  }
}

function createMemoryD1(t, { applyAll = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  if (applyAll) {
    for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  }
  const queries = [];
  const db = {
    sqlite,
    queries,
    prepare(sql) {
      return new InstrumentedStatement(sqlite, queries, sql);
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

function createMemoryBucket(entries = {}) {
  const objects = new Map(Object.entries(entries));
  return {
    objects,
    async head(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        key,
        size: entry.size ?? 1024,
        httpEtag: entry.etag ?? '"etag-v1"',
        httpMetadata: { contentType: entry.contentType ?? 'audio/mpeg' },
      };
    },
  };
}

test('0004_track_loudness.sql backfills tracks from track_audio_properties and updates catalog_sync trigger', (t) => {
  const db = createMemoryD1(t, { applyAll: false });
  for (const name of ['0001_baseline.sql', '0002_browse_read_indexes.sql', '0003_sync_revisions.sql']) {
    for (const stmt of splitSqlStatements(readMigration(name))) db.sqlite.exec(stmt);
  }
  const now = '2026-12-09T00:00:00.000Z';
  db.sqlite.prepare(`
    INSERT INTO tracks (id, source, source_id, recording_version, title, created_at, updated_at)
    VALUES ('trk_loc_legacy', 'local', 'trk_loc_legacy', '"etag-legacy"', 'Legacy Track', ?, ?)
  `).run(now, now);
  db.sqlite.prepare(`
    INSERT INTO track_audio_properties (track_id, replaygain_track_db, replaygain_track_peak, object_generation, updated_at)
    VALUES ('trk_loc_legacy', -7.25, 0.96, '"etag-legacy"', ?)
  `).run(now);

  for (const stmt of splitSqlStatements(readMigration('0004_track_loudness.sql'))) {
    db.sqlite.exec(stmt);
  }

  const row = db.sqlite.prepare('SELECT replaygain_track_db, replaygain_track_peak FROM tracks WHERE id = ?')
    .get('trk_loc_legacy');
  assert.equal(row.replaygain_track_db, -7.25);
  assert.equal(row.replaygain_track_peak, 0.96);

  const revBefore = db.sqlite.prepare('SELECT revision FROM catalog_sync WHERE id = 1').get().revision;
  db.sqlite.prepare('UPDATE tracks SET replaygain_track_db = ?, replaygain_track_peak = ? WHERE id = ?')
    .run(-5.5, 0.91, 'trk_loc_legacy');
  const revAfter = db.sqlite.prepare('SELECT revision FROM catalog_sync WHERE id = 1').get().revision;
  assert.equal(revAfter, revBefore + 1);
});

test('formatUnifiedTrack exposes canonical trackGainDb and trackPeak matching Android DTO', () => {
  const withLoudness = formatUnifiedTrack({
    id: 'trk_loc_1',
    source: 'local',
    title: 'Loudness Song',
    replaygain_track_db: 0,
    replaygain_track_peak: 0.88,
  });
  assert.equal(withLoudness.trackGainDb, 0);
  assert.equal(withLoudness.trackPeak, 0.88);

  const missing = formatUnifiedTrack({ id: 'trk_loc_2', source: 'local', title: 'No Loudness' });
  assert.equal(missing.trackGainDb, null);
  assert.equal(missing.trackPeak, null);

  const invalid = formatUnifiedTrack({
    id: 'trk_loc_3',
    source: 'local',
    title: 'Invalid Bounds',
    replaygain_track_db: -999,
    replaygain_track_peak: 0,
  });
  assert.equal(invalid.trackGainDb, null);
  assert.equal(invalid.trackPeak, null);
});

test('LocalSourceProvider persists loudness on tracks & track_audio_properties and reads with 0 extra JOINs', async (t) => {
  const db = createMemoryD1(t);
  const bucket = createMemoryBucket({
    'media/audio/1111111111111111.mp3': { etag: '"etag-1"', size: 4096 },
    'media/audio/2222222222222222.mp3': { etag: '"etag-2"', size: 8192 },
  });
  const local = new LocalSourceProvider();
  const ctx = { db, bucket, env: { MEDIA_BUCKET: bucket, R2_MEDIA_PREFIX: 'media' } };

  const created = await local.createTrackIdempotent(ctx, {
    title: 'Measured Track',
    artist: 'Tester',
    mediaRef: 'audio/1111111111111111.mp3',
    trackGainDb: -6.4,
    trackPeak: 0.94,
  });
  assert.equal(created.track.trackGainDb, -6.4);
  assert.equal(created.track.trackPeak, 0.94);

  const propRow = db.sqlite.prepare('SELECT * FROM track_audio_properties WHERE track_id = ?').get(created.track.id);
  assert.equal(propRow.replaygain_track_db, -6.4);
  assert.equal(propRow.replaygain_track_peak, 0.94);

  // Verify 0 extra JOIN reads on listTracks & getTrack
  db.queries.length = 0;
  const listed = await local.listTracks(ctx, { limit: 10 });
  const fetched = await local.getTrack(ctx, created.track.id);
  assert.equal(listed.tracks[0].trackGainDb, -6.4);
  assert.equal(listed.tracks[0].trackPeak, 0.94);
  assert.equal(fetched.trackGainDb, -6.4);
  assert.equal(fetched.trackPeak, 0.94);
  assert.equal(db.queries.some((sql) => /track_audio_properties/i.test(sql)), false);

  // missingLoudness filter skips already-measured track
  const missingBefore = await local.listTracks(ctx, { limit: 10, missingLoudness: true });
  assert.equal(missingBefore.tracks.length, 0);

  // Replacing mediaRef without loudness clears stale loudness
  const replaced = await local.updateTrack(ctx, created.track.id, {
    expectedUpdatedAt: created.track.updatedAt,
    mediaRef: 'audio/2222222222222222.mp3',
  });
  assert.equal(replaced.trackGainDb, null);
  assert.equal(replaced.trackPeak, null);
  assert.equal(db.sqlite.prepare('SELECT * FROM track_audio_properties WHERE track_id = ?').get(created.track.id), undefined);

  const missingAfter = await local.listTracks(ctx, { limit: 10, missingLoudness: true });
  assert.equal(missingAfter.tracks.length, 1);

  // Stale recordingVersion is rejected with 409 CONFLICT
  await assert.rejects(
    () => local.updateTrackLoudness(ctx, created.track.id, {
      trackGainDb: -4.2,
      trackPeak: 0.89,
      expectedRecordingVersion: '"etag-1"',
    }),
    (err) => err.code === 'CONFLICT' && err.status === 409,
  );

  // Matching recordingVersion updates both tracks and track_audio_properties
  const updated = await local.updateTrackLoudness(ctx, created.track.id, {
    trackGainDb: -4.2,
    trackPeak: 0.89,
    expectedRecordingVersion: '"etag-2"',
  });
  assert.equal(updated.trackGainDb, -4.2);
  assert.equal(updated.trackPeak, 0.89);

  // Replace the recording after the backfill read but before its write transaction.
  const originalBatch = db.batch.bind(db);
  db.batch = async (statements) => {
    db.batch = originalBatch;
    await local.updateTrack(ctx, created.track.id, {
      expectedUpdatedAt: updated.updatedAt,
      mediaRef: 'audio/1111111111111111.mp3',
    });
    return originalBatch(statements);
  };
  await assert.rejects(
    () => local.updateTrackLoudness(ctx, created.track.id, {
      trackGainDb: -8,
      trackPeak: 0.8,
      expectedRecordingVersion: '"etag-2"',
    }),
    err => err.code === 'CONFLICT' && err.status === 409,
  );
  const current = await local.getTrack(ctx, created.track.id);
  assert.equal(current.recordingVersion, '"etag-1"');
  assert.equal(current.trackGainDb, null);
  assert.equal(db.sqlite.prepare('SELECT * FROM track_audio_properties WHERE track_id = ?').get(created.track.id), undefined);
});

test('freshRouter exposes PUT /api/admin/catalog/tracks/:id/loudness and returns loudness on /api/tracks/resolve with 0 JOINs', async (t) => {
  const db = createMemoryD1(t);
  const bucket = createMemoryBucket({
    'media/audio/aaaaaaaaaaaaaaaa.mp3': { etag: '"etag-a"', size: 2048 },
  });
  const env = { DB: db, MEDIA_BUCKET: bucket, R2_MEDIA_PREFIX: 'media' };

  await claimFreshInstance(db, { state: 'setup_required', schemaVersion: FRESH_SCHEMA_VERSION }, {
    username: 'admin',
    displayName: 'Admin',
    password: 'StrongPassword123!',
  });

  const origin = 'https://flaretune.test';
  const loginRes = await routeFreshRequest(new Request(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Requested-With': 'FlareTune' },
    body: JSON.stringify({ username: 'admin', password: 'StrongPassword123!' }),
  }), env);
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get('set-cookie').split(';', 1)[0];
  const { data: loginData } = await loginRes.json();
  const authHeaders = {
    Cookie: cookie,
    Origin: origin,
    'X-Requested-With': 'FlareTune',
    'X-CSRF-Token': loginData.csrfToken,
    'X-FlareTune-Expected-Account': loginData.user.accountId,
    'Content-Type': 'application/json',
  };

  const createRes = await routeFreshRequest(new Request(`${origin}/api/admin/catalog/tracks`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      title: 'Router Track',
      artist: 'Artist',
      mediaRef: 'audio/aaaaaaaaaaaaaaaa.mp3',
      clientRequestId: 'req_loudness_1',
    }),
  }), env);
  assert.equal(createRes.status, 201);
  const { data: created } = await createRes.json();
  assert.equal(created.track.trackGainDb, null);

  const listMissing = await routeFreshRequest(new Request(`${origin}/api/admin/catalog/tracks?missingLoudness=1`, {
    method: 'GET',
    headers: { Cookie: cookie },
  }), env);
  assert.equal(listMissing.status, 200);
  assert.equal((await listMissing.json()).data.tracks.length, 1);

  const putLoudness = await routeFreshRequest(new Request(`${origin}/api/admin/catalog/tracks/${created.track.id}/loudness`, {
    method: 'PUT',
    headers: authHeaders,
    body: JSON.stringify({
      trackGainDb: -5.1,
      trackPeak: 0.92,
      expectedRecordingVersion: created.track.recordingVersion,
    }),
  }), env);
  assert.equal(putLoudness.status, 200);
  const updatedTrack = (await putLoudness.json()).data;
  assert.equal(updatedTrack.trackGainDb, -5.1);
  assert.equal(updatedTrack.trackPeak, 0.92);

  // Verify /api/tracks/resolve returns loudness with 0 queries touching track_audio_properties
  db.queries.length = 0;
  const resolveRes = await routeFreshRequest(new Request(`${origin}/api/tracks/resolve`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ trackIds: [created.track.id] }),
  }), env);
  assert.equal(resolveRes.status, 200);
  const resolvedTracks = (await resolveRes.json()).data.tracks;
  assert.equal(resolvedTracks[0].trackGainDb, -5.1);
  assert.equal(resolvedTracks[0].trackPeak, 0.92);
  assert.equal(db.queries.some((sql) => /track_audio_properties/i.test(sql)), false);
});
