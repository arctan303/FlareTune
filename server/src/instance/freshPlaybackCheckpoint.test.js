import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { routeFreshRequest } from './freshRouter.js';
import { claimFreshInstance, FRESH_SCHEMA_VERSION } from './freshAuth.js';
import { readFreshSyncState } from './freshSyncState.js';
import { sealExtensionSecrets } from '../sources/youtube/crypto.js';
import {
  deletePlaybackCheckpoint,
  readPlaybackCheckpoint,
  readPlaybackCheckpointSummary,
  MAX_CHECKPOINT_POSITION_SEC,
  MAX_CHECKPOINT_QUEUE_TRACKS,
  writePlaybackCheckpoint,
} from './freshPlaybackCheckpoint.js';
import { splitSqlStatements } from '../../../tooling/build/generate-migration-bundle.mjs';

const origin = 'https://flaretune.test';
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
  return {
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
}

async function login(env, username, password) {
  const res = await routeFreshRequest(new Request(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Requested-With': 'FlareTune' },
    body: JSON.stringify({ username, password }),
  }), env);
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';', 1)[0];
  const { data } = await res.json();
  return {
    cookie,
    csrfToken: data.csrfToken,
    accountId: data.user.accountId,
    mustChangePassword: data.mustChangePassword,
  };
}

function headersFor(session, overrides = {}) {
  return {
    Cookie: session.cookie,
    Origin: origin,
    'X-Requested-With': 'FlareTune',
    'X-CSRF-Token': session.csrfToken,
    'X-FlareTune-Expected-Account': session.accountId,
    'Content-Type': 'application/json',
    ...overrides,
  };
}

async function setupTwoAccounts(t) {
  const db = createMemoryD1(t);
  const env = { DB: db };
  await claimFreshInstance(db, { state: 'setup_required', schemaVersion: FRESH_SCHEMA_VERSION }, {
    username: 'alice',
    displayName: 'Alice',
    password: 'StrongPassword123!',
  });
  const alice = await login(env, 'alice', 'StrongPassword123!');

  // Create second account (bob) via admin HTTP route, then clear must_change_password for normal session.
  const createBobRes = await routeFreshRequest(new Request(`${origin}/api/admin/accounts`, {
    method: 'POST',
    headers: headersFor(alice),
    body: JSON.stringify({
      username: 'bob',
      displayName: 'Bob',
      role: 'member',
      temporaryPassword: 'BobPassword123!',
    }),
  }), env);
  assert.equal(createBobRes.status, 201);
  const createdBob = (await createBobRes.json()).data;
  db.sqlite.prepare('UPDATE account_credentials SET must_change_password = 0 WHERE account_id = ?')
    .run(createdBob.account.accountId);
  const bob = await login(env, 'bob', 'BobPassword123!');

  // Also create a limited account still requiring password change.
  const createCharlieRes = await routeFreshRequest(new Request(`${origin}/api/admin/accounts`, {
    method: 'POST',
    headers: headersFor(alice),
    body: JSON.stringify({
      username: 'charlie',
      displayName: 'Charlie',
      role: 'member',
      temporaryPassword: 'CharliePassword123!',
    }),
  }), env);
  assert.equal(createCharlieRes.status, 201);
  const charlie = await login(env, 'charlie', 'CharliePassword123!');
  assert.equal(charlie.mustChangePassword, true);

  return { db, env, alice, bob, charlie };
}

function insertTrack(db, {
  id,
  source = 'local',
  title = id,
  availability = 'available',
  sourceVerifiedAt = null,
}) {
  const now = '2026-12-09T00:00:00.000Z';
  db.sqlite.prepare(`
    INSERT INTO tracks (id, source, source_id, title, availability, source_verified_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, source, id, title, availability, sourceVerifiedAt, now, now);
}

test('0005_playback_checkpoint.sql applies cleanly on 0001..0004, is idempotent, cascades on account delete, and sync-state degrades before migration', async (t) => {
  const db = createMemoryD1(t, { applyAll: false });
  for (const name of ['0001_baseline.sql', '0002_browse_read_indexes.sql', '0003_sync_revisions.sql', '0004_track_loudness.sql']) {
    for (const stmt of splitSqlStatements(readMigration(name))) db.sqlite.exec(stmt);
  }
  const now = '2026-12-09T00:00:00.000Z';
  db.sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
    VALUES ('acct_legacy', 'legacy', 'Legacy', 'member', ?, ?)`).run(now, now);

  // Before 0005 is applied, sync-state with checkpoint flag gracefully returns null instead of throwing.
  const before = await readFreshSyncState(db, 'acct_legacy', { includePlaybackCheckpoint: true });
  assert.equal(before.playbackCheckpoint, null);

  for (const stmt of splitSqlStatements(readMigration('0005_playback_checkpoint.sql'))) db.sqlite.exec(stmt);
  // Idempotent reapply
  for (const stmt of splitSqlStatements(readMigration('0005_playback_checkpoint.sql'))) db.sqlite.exec(stmt);

  db.sqlite.prepare(`INSERT INTO member_playback_checkpoint
    (account_id, track_id, position_sec, queue_track_ids_json, queue_index, device_id, device_label, revision, updated_at)
    VALUES ('acct_legacy', 'trk_loc_1', 12.5, '["trk_loc_1"]', 0, 'dev1', 'Web', 1, 1765280000000)`).run();

  const after = await readFreshSyncState(db, 'acct_legacy', { includePlaybackCheckpoint: true });
  assert.deepEqual(after.playbackCheckpoint, {
    revision: 1,
    updatedAt: 1765280000000,
    trackId: 'trk_loc_1',
    positionSec: 12.5,
    deviceId: 'dev1',
    deviceLabel: 'Web',
  });

  // Deleting account cascades to member_playback_checkpoint
  db.sqlite.prepare("DELETE FROM accounts WHERE account_id = 'acct_legacy'").run();
  const leftover = db.sqlite.prepare("SELECT * FROM member_playback_checkpoint WHERE account_id = 'acct_legacy'").get();
  assert.equal(leftover, undefined);
});

test('multi-account isolation: A and B cannot read, overwrite, or delete each other checkpoints', async (t) => {
  const { db, env, alice, bob } = await setupTwoAccounts(t);
  insertTrack(db, { id: 'trk_loc_a1', title: 'Alice Song 1' });
  insertTrack(db, { id: 'trk_loc_a2', title: 'Alice Song 2' });
  insertTrack(db, { id: 'trk_loc_b1', title: 'Bob Song 1' });

  // Initially both have null checkpoint
  const initA = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'GET',
    headers: { Cookie: alice.cookie, 'X-FlareTune-Expected-Account': alice.accountId },
  }), env);
  assert.equal(initA.status, 200);
  assert.deepEqual((await initA.json()).data, { checkpoint: null });

  // Alice saves checkpoint
  const putA1 = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(alice),
    body: JSON.stringify({
      trackId: 'trk_loc_a1',
      positionSec: 42.5,
      queueTrackIds: ['trk_loc_a1', 'trk_loc_a2'],
      queueIndex: 0,
      deviceId: 'alice-web',
      deviceLabel: 'Alice Chrome',
    }),
  }), env);
  assert.equal(putA1.status, 200);
  const savedA1 = (await putA1.json()).data.checkpoint;
  assert.equal(savedA1.revision, 1);
  assert.equal(savedA1.trackId, 'trk_loc_a1');
  assert.equal(savedA1.positionSec, 42.5);
  assert.deepEqual(savedA1.queueTrackIds, ['trk_loc_a1', 'trk_loc_a2']);
  assert.equal(savedA1.queueIndex, 0);
  assert.equal(savedA1.deviceId, 'alice-web');
  assert.equal(savedA1.deviceLabel, 'Alice Chrome');
  assert.ok(Number.isSafeInteger(savedA1.updatedAt) && savedA1.updatedAt > 0);

  // Bob cannot see Alice's checkpoint on GET /api/account/playback-checkpoint or /api/account/sync-state
  const getB = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'GET',
    headers: { Cookie: bob.cookie, 'X-FlareTune-Expected-Account': bob.accountId },
  }), env);
  assert.equal(getB.status, 200);
  assert.deepEqual((await getB.json()).data, { checkpoint: null });

  const syncB = await routeFreshRequest(new Request(`${origin}/api/account/sync-state`, {
    method: 'GET',
    headers: { Cookie: bob.cookie, 'X-FlareTune-Expected-Account': bob.accountId },
  }), env);
  assert.equal(syncB.status, 200);
  assert.equal((await syncB.json()).data.playbackCheckpoint, null);

  // Bob writes his own checkpoint; Alice's checkpoint stays untouched
  const putB = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(bob),
    body: JSON.stringify({
      trackId: 'trk_loc_b1',
      positionSec: 10,
      deviceId: 'bob-android',
      deviceLabel: 'Pixel',
    }),
  }), env);
  assert.equal(putB.status, 200);
  assert.equal((await putB.json()).data.checkpoint.revision, 1);

  // Bob deletes his checkpoint; Alice's checkpoint stays intact
  const delB = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'DELETE',
    headers: headersFor(bob),
  }), env);
  assert.equal(delB.status, 200);
  assert.deepEqual((await delB.json()).data, { cleared: true, checkpoint: null });
  assert.equal(await readPlaybackCheckpointSummary(db, bob.accountId), null);
  const rePutB = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(bob),
    body: JSON.stringify({ trackId: 'trk_loc_b1' }),
  }), env);
  assert.equal(rePutB.status, 200);
  assert.equal((await rePutB.json()).data.checkpoint.revision, 3);

  // Alice updates her checkpoint -> revision increments to 2
  const putA2 = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(alice),
    body: JSON.stringify({
      trackId: 'trk_loc_a2',
      positionSec: 99.125,
      queueTrackIds: ['trk_loc_a1', 'trk_loc_a2'],
      queueIndex: 1,
      deviceId: 'alice-android',
      deviceLabel: 'Alice Phone',
    }),
  }), env);
  assert.equal(putA2.status, 200);
  const savedA2 = (await putA2.json()).data.checkpoint;
  assert.equal(savedA2.revision, 2);
  assert.equal(savedA2.trackId, 'trk_loc_a2');
  assert.equal(savedA2.queueIndex, 1);

  // PUT { clear: true } clears Alice's checkpoint
  const clearA = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(alice),
    body: JSON.stringify({ clear: true }),
  }), env);
  assert.equal(clearA.status, 200);
  assert.deepEqual((await clearA.json()).data, { cleared: true, checkpoint: null });

  const afterClearA = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'GET',
    headers: { Cookie: alice.cookie },
  }), env);
  assert.deepEqual((await afterClearA.json()).data, { checkpoint: null });
  const syncAfterClear = await routeFreshRequest(new Request(`${origin}/api/account/sync-state`, {
    headers: { Cookie: alice.cookie },
  }), env);
  assert.equal((await syncAfterClear.json()).data.playbackCheckpoint, null);
  const cleared = db.sqlite.prepare(`SELECT track_id, position_sec, queue_track_ids_json, queue_index,
    device_id, device_label FROM member_playback_checkpoint WHERE account_id = ?`).get(alice.accountId);
  assert.deepEqual({ ...cleared }, {
    track_id: '', position_sec: 0, queue_track_ids_json: '[]', queue_index: 0, device_id: '', device_label: '',
  });
  const rePutA = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(alice),
    body: JSON.stringify({ trackId: 'trk_loc_a1' }),
  }), env);
  assert.equal(rePutA.status, 200);
  assert.equal((await rePutA.json()).data.checkpoint.revision, 4);
});

test('R2 security gates: 401 unauthenticated, 403 CSRF/Origin/mustChangePassword, 409 account mismatch, and revoked session guard', async (t) => {
  const { db, env, alice, bob, charlie } = await setupTwoAccounts(t);
  insertTrack(db, { id: 'trk_loc_sec', title: 'Security Song' });
  const payload = JSON.stringify({ trackId: 'trk_loc_sec', positionSec: 5 });

  // 401 when unauthenticated
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const res = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
      method,
      headers: method === 'GET' ? {} : { Origin: origin, 'X-Requested-With': 'FlareTune', 'Content-Type': 'application/json' },
      body: method === 'PUT' ? payload : undefined,
    }), env);
    assert.equal(res.status, 401, `${method} without session must be 401`);
  }

  // 403 when CSRF is missing or wrong on PUT & DELETE
  for (const method of ['PUT', 'DELETE']) {
    const missingCsrf = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
      method,
      headers: headersFor(alice, { 'X-CSRF-Token': '' }),
      body: method === 'PUT' ? payload : undefined,
    }), env);
    assert.equal(missingCsrf.status, 403);

    const wrongCsrf = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
      method,
      headers: headersFor(alice, { 'X-CSRF-Token': bob.csrfToken }),
      body: method === 'PUT' ? payload : undefined,
    }), env);
    assert.equal(wrongCsrf.status, 403);

    const badOrigin = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
      method,
      headers: headersFor(alice, { Origin: 'https://evil.example' }),
      body: method === 'PUT' ? payload : undefined,
    }), env);
    assert.equal(badOrigin.status, 403);
  }

  // 409 ACCOUNT_MISMATCH when X-FlareTune-Expected-Account does not match session account
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const res = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
      method,
      headers: headersFor(alice, { 'X-FlareTune-Expected-Account': bob.accountId }),
      body: method === 'PUT' ? payload : undefined,
    }), env);
    assert.equal(res.status, 409);
    const json = await res.json();
    assert.equal(json.error, 'ACCOUNT_MISMATCH');
  }

  // 403 for limited session (must_change_password)
  const limitedGet = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'GET',
    headers: { Cookie: charlie.cookie },
  }), env);
  assert.equal(limitedGet.status, 403);

  const limitedPut = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(charlie),
    body: payload,
  }), env);
  assert.equal(limitedPut.status, 403);

  // Revoked session cannot write or delete even if called directly with a stale session object
  const revokedSession = {
    tokenHash: 'revoked_hash',
    account: { accountId: alice.accountId },
  };
  await assert.rejects(
    () => writePlaybackCheckpoint(db, revokedSession, { trackId: 'trk_loc_sec', positionSec: 1 }),
    (err) => err.status === 401 && err.code === 'UNAUTHORIZED',
  );
  await assert.rejects(
    () => deletePlaybackCheckpoint(db, revokedSession),
    (err) => err.status === 401 && err.code === 'UNAUTHORIZED',
  );
});

test('input validation: rejects invalid fields, deduplicates and truncates queueTrackIds to 50, clamps positionSec', async (t) => {
  const { env, alice } = await setupTwoAccounts(t);

  const invalidBodies = [
    {},
    { trackId: '' },
    { trackId: 'bad track id with spaces!' },
    { trackId: 'trk_loc_1', positionSec: -1 },
    { trackId: 'trk_loc_1', positionSec: '12' },
    { trackId: 'trk_loc_1', queueTrackIds: 'trk_loc_1' },
    { trackId: 'trk_loc_1', queueTrackIds: ['trk_loc_1', 'invalid id!'] },
    { trackId: 'trk_loc_1', queueTrackIds: ['trk_loc_1', 'trk_loc_2'], queueIndex: -1 },
    { trackId: 'trk_loc_1', queueTrackIds: ['trk_loc_1', 'trk_loc_2'], queueIndex: 1.5 },
    { trackId: 'trk_loc_1', queueTrackIds: ['trk_loc_1', 'trk_loc_2'], queueIndex: 2 },
    { trackId: 'trk_loc_1', deviceId: 'a'.repeat(129) },
    { trackId: 'trk_loc_1', deviceId: 'bad\u0007device' },
    { trackId: 'trk_loc_1', deviceLabel: 'x'.repeat(121) },
    { trackId: 'trk_loc_1', deviceLabel: 'line\nbreak' },
  ];

  for (const body of invalidBodies) {
    const res = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
      method: 'PUT',
      headers: headersFor(alice),
      body: JSON.stringify(body),
    }), env);
    assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(body)}`);
  }

  // Queue with 65 items (including duplicates) is deduplicated in order and truncated to 50;
  // positionSec > MAX_CHECKPOINT_POSITION_SEC is clamped.
  const rawQueue = [
    'trk_loc_0',
    'trk_loc_1',
    'trk_loc_0', // duplicate
    ...Array.from({ length: 62 }, (_, i) => `trk_loc_${i + 2}`),
  ];
  const putRes = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(alice),
    body: JSON.stringify({
      trackId: 'trk_loc_0',
      positionSec: 999_999,
      queueTrackIds: rawQueue,
      queueIndex: 60,
      deviceId: 'web-1',
      deviceLabel: 'Desktop Browser',
    }),
  }), env);
  assert.equal(putRes.status, 200);
  const cp = (await putRes.json()).data.checkpoint;
  assert.equal(cp.positionSec, MAX_CHECKPOINT_POSITION_SEC);
  assert.equal(cp.queueTrackIds.length, MAX_CHECKPOINT_QUEUE_TRACKS);
  assert.equal(new Set(cp.queueTrackIds).size, MAX_CHECKPOINT_QUEUE_TRACKS);
  assert.equal(cp.queueTrackIds[0], 'trk_loc_0');
  assert.equal(cp.queueTrackIds[1], 'trk_loc_1');
  assert.equal(cp.queueTrackIds[2], 'trk_loc_2');
  assert.equal(cp.queueIndex, MAX_CHECKPOINT_QUEUE_TRACKS - 1);
});

test('graceful degradation for deleted, missing, and disabled-source tracks without 500', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  insertTrack(db, { id: 'trk_loc_ok', title: 'Playable Song', availability: 'available' });
  insertTrack(db, { id: 'trk_loc_del', title: 'Soft Deleted', availability: 'deleted' });
  insertTrack(db, {
    id: 'trk_yt_disabled',
    source: 'youtube',
    title: 'Disabled YouTube',
    availability: 'available',
    sourceVerifiedAt: '2026-12-09T00:00:00.000Z',
  });
  // youtube extension is disabled by default in 0001_baseline.sql

  const putRes = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(alice),
    body: JSON.stringify({
      trackId: 'trk_loc_missing',
      positionSec: 33.25,
      queueTrackIds: ['trk_loc_missing', 'trk_loc_ok', 'trk_loc_del', 'trk_yt_disabled'],
      queueIndex: 0,
      deviceId: 'web-desktop',
      deviceLabel: 'Edge',
    }),
  }), env);
  assert.equal(putRes.status, 200);

  const getRes = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'GET',
    headers: { Cookie: alice.cookie, 'X-FlareTune-Expected-Account': alice.accountId },
  }), env);
  assert.equal(getRes.status, 200);
  const { checkpoint } = (await getRes.json()).data;

  assert.equal(checkpoint.trackId, 'trk_loc_missing');
  assert.equal(checkpoint.track, null);
  assert.deepEqual(checkpoint.queueTrackIds, ['trk_loc_missing', 'trk_loc_ok', 'trk_loc_del', 'trk_yt_disabled']);
  assert.deepEqual(checkpoint.queueTracks.map(track => track.id), ['trk_loc_ok', 'trk_loc_del', 'trk_yt_disabled']);
  assert.equal(checkpoint.queueTracks[0].availability.status, 'available');
  assert.equal(checkpoint.queueTracks[1].availability.status, 'deleted');
  assert.equal(checkpoint.queueTracks[2].availability.status, 'source_disabled');
  assert.deepEqual(checkpoint.unavailableTrackIds, ['trk_loc_missing', 'trk_loc_del', 'trk_yt_disabled']);
});

test('the current unregistered YouTube track is resolved first with a bounded queue lookup and no registration', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  const sourceEnv = { ...env, SETUP_SECRET: 'synthetic-checkpoint-youtube-test-secret' };
  const { secretsEnc, secretsIv } = await sealExtensionSecrets(sourceEnv, {
    binding: { credentials: { clientId: 'syntheticClient', clientSecret: 'syntheticSecret', refreshToken: 'syntheticRefresh' } },
  });
  db.sqlite.prepare(`UPDATE extensions SET enabled = 1, status = 'ready', epoch = 'checkpoint',
    secrets_enc = ?, secrets_iv = ? WHERE id = 'youtube'`).run(secretsEnc, secretsIv);

  const ids = Array.from({ length: 8 }, (_, index) => 'trk_youtube_' + String(index).padStart(11, 'A'));
  const trackId = ids.at(-1);
  insertTrack(db, { id: trackId, source: 'youtube' });
  const write = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT', headers: headersFor(alice),
    body: JSON.stringify({ trackId, queueTrackIds: ids, queueIndex: ids.length - 1 }),
  }), env);
  assert.equal(write.status, 200);

  const requests = [];
  const context = {
    db, env: sourceEnv,
    youtube: {
      async getTrack(_context, id) {
        requests.push(id);
        if (id === ids[2]) throw new Error('Synthetic upstream outage for one song');
        return { id, source: 'youtube', title: 'Unregistered track', availability: { status: 'available' } };
      },
    },
  };
  const { checkpoint } = await readPlaybackCheckpoint(db, alice.accountId, context);
  assert.deepEqual(requests, [trackId, ...ids.slice(0, 5)]);
  assert.equal(checkpoint.track.id, trackId);
  assert.deepEqual(checkpoint.queueTracks.map(track => track.id), [ids[0], ids[1], ids[3], ids[4], trackId]);
  assert.deepEqual(checkpoint.unavailableTrackIds, [ids[2], ids[5], ids[6]]);
  assert.equal(db.sqlite.prepare('SELECT source_verified_at FROM tracks WHERE id = ?').get(trackId).source_verified_at, null);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS count FROM tracks WHERE source = 'youtube'").get().count, 1);

  db.sqlite.prepare("UPDATE extensions SET enabled = 0 WHERE id = 'youtube'").run();
  const disabled = await readPlaybackCheckpoint(db, alice.accountId, context);
  assert.equal(disabled.checkpoint.track, null);
  assert.equal(requests.length, 6);
});

test('GET /api/account/sync-state returns lightweight playbackCheckpoint summary with single PK lookup and no queue expansion', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  insertTrack(db, { id: 'trk_loc_sync', title: 'Sync Song' });

  const putRes = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint`, {
    method: 'PUT',
    headers: headersFor(alice),
    body: JSON.stringify({
      trackId: 'trk_loc_sync',
      positionSec: 77.5,
      queueTrackIds: ['trk_loc_sync', 'trk_loc_other'],
      queueIndex: 0,
      deviceId: 'android-1',
      deviceLabel: 'Pixel 9',
    }),
  }), env);
  assert.equal(putRes.status, 200);
  const saved = (await putRes.json()).data.checkpoint;

  db.queries.length = 0;
  const syncRes = await routeFreshRequest(new Request(`${origin}/api/account/sync-state`, {
    method: 'GET',
    headers: { Cookie: alice.cookie, 'X-FlareTune-Expected-Account': alice.accountId },
  }), env);
  assert.equal(syncRes.status, 200);
  const syncData = (await syncRes.json()).data;

  assert.deepEqual(syncData.playbackCheckpoint, {
    revision: saved.revision,
    updatedAt: saved.updatedAt,
    trackId: 'trk_loc_sync',
    positionSec: 77.5,
    deviceId: 'android-1',
    deviceLabel: 'Pixel 9',
  });
  assert.equal('queueTrackIds' in syncData.playbackCheckpoint, false);
  assert.equal('queueTracks' in syncData.playbackCheckpoint, false);

  // Verify sync-state did NOT query tracks or extensions, and only did 1 PK lookup on member_playback_checkpoint
  const checkpointQueries = db.queries.filter(sql => /member_playback_checkpoint/i.test(sql));
  assert.equal(checkpointQueries.length, 1);
  assert.equal(db.queries.some(sql => /\bFROM\s+tracks\b/i.test(sql)), false);
  assert.equal(db.queries.some(sql => /\bextensions\b/i.test(sql)), false);
  db.queries.length = 0;
  const summaryRes = await routeFreshRequest(new Request(`${origin}/api/account/playback-checkpoint?summary=1`, {
    headers: { Cookie: alice.cookie, 'X-FlareTune-Expected-Account': alice.accountId },
  }), env);
  assert.equal(summaryRes.status, 200);
  assert.deepEqual((await summaryRes.json()).data, { checkpoint: syncData.playbackCheckpoint });
  assert.equal(db.queries.filter(sql => /member_playback_checkpoint/i.test(sql)).length, 1);
  assert.equal(db.queries.some(sql => /\bFROM\s+tracks\b|\bextensions\b/i.test(sql)), false);
  db.queries.length = 0;
  const browseRes = await routeFreshRequest(new Request(`${origin}/api/account/sync-state?includePlaybackCheckpoint=0`, {
    headers: { Cookie: alice.cookie, 'X-FlareTune-Expected-Account': alice.accountId },
  }), env);
  assert.equal(browseRes.status, 200);
  assert.equal(Object.hasOwn((await browseRes.json()).data, 'playbackCheckpoint'), false);
  assert.equal(db.queries.some(sql => /member_playback_checkpoint/i.test(sql)), false);
});

test('listening preferences merge independent fields and stay scoped to the signed-in member', async (t) => {
  const { db, env, alice, bob } = await setupTwoAccounts(t);
  const target = `${origin}/api/account/listening-preferences`;
  const read = account => routeFreshRequest(new Request(target, { headers: headersFor(account) }), env);
  const write = (account, value, expected = account) => routeFreshRequest(new Request(target, {
    method: 'PATCH',
    headers: { ...headersFor(account), 'X-FlareTune-Expected-Account': expected.accountId },
    body: JSON.stringify(value),
  }), env);
  const defaults = { songClickAction: 'insert', showLyricInterludes: true };
  assert.deepEqual((await (await read(alice)).json()).data.preferences, defaults);
  assert.equal((await write(alice, { showLyricInterludes: false }, bob)).status, 409);
  assert.equal((await write(alice, { showLyricInterludes: 'false' })).status, 400);
  assert.equal((await write(alice, { unknownSetting: false })).status, 400);
  assert.equal((await write(alice, { songClickAction: 'replace' })).status, 200);
  assert.equal((await write(alice, { showLyricInterludes: false })).status, 200);
  assert.deepEqual((await (await read(alice)).json()).data.preferences, { songClickAction: 'replace', showLyricInterludes: false });
  assert.deepEqual((await (await read(bob)).json()).data.preferences, defaults);
  db.sqlite.prepare("UPDATE instance_settings SET value_json = json_set(value_json, '$.future', 4) WHERE key = ?")
    .run(`account.listening_preferences.${alice.accountId}`);
  assert.equal((await write(alice, { songClickAction: 'insert' })).status, 200);
  const row = db.sqlite.prepare('SELECT value_json FROM instance_settings WHERE key = ?')
    .get(`account.listening_preferences.${alice.accountId}`);
  assert.deepEqual(JSON.parse(row.value_json), { songClickAction: 'insert', showLyricInterludes: false, future: 4 });
});
