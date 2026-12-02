import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLocalSourceProvider } from '../sources/local/index.js';
import { disconnectConnection } from '../sources/youtube/admin.js';
import { unavailableYouTubeTrackState } from '../sources/youtube/extension-store.js';
import { sealExtensionSecrets } from '../sources/youtube/crypto.js';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { createAccountPlaylist, readAccountPlaylist, readAccountPlaylists, updateAccountPlaylist } from './freshLibrary.js';
import { readPlaybackEvents, recordPlaybackEvents } from './freshPlayEvents.js';
import { handleFreshPersonalLibrary } from './freshPersonalLibrary.js';

const stamp = '2026-01-01T00:00:00.000Z';
const localId = 'trk_loc_fixture';
const firstId = 'trk_youtube_aBcDefGhijk';
const secondId = 'trk_youtube_ZBcDefGhijk';
const hiddenId = 'trk_youtube_NBcDefGhijk';
const privateError = Object.assign(new Error('Not visible'), { status: 404 });
const env = { SETUP_SECRET: 'external-registration-synthetic-fixture-setup-secret' };
const { secretsEnc, secretsIv } = await sealExtensionSecrets(env, {
  binding: { credentials: { clientId: 'syntheticClient', clientSecret: 'syntheticSecret', refreshToken: 'syntheticRefresh' } },
});

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  for (const id of ['listener', 'another']) {
    sqlite.prepare(`INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?)`).run(id, id, id, stamp, stamp);
    sqlite.prepare(`INSERT INTO account_credentials(account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'fixture', 1, 'salt', 'hash', ?)`).run(id, stamp);
    sqlite.prepare(`INSERT INTO account_sessions(token_hash, account_id, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(`${id}-key`, id, stamp);
    sqlite.prepare(`INSERT INTO member_playlists(id, account_id, kind, name, created_at, updated_at)
      VALUES (?, ?, 'favorite', 'Favorites', ?, ?)`).run(`fav_${id}`, id, stamp, stamp);
  }
  sqlite.prepare(`INSERT INTO tracks(id, source, source_id, title, created_at, updated_at)
    VALUES (?, 'local', 'same-local-name', 'Same title', ?, ?)`).run(localId, stamp, stamp);
  sqlite.prepare(`UPDATE extensions SET enabled = 1, status = 'ready', epoch = 'existing', secrets_enc = ?, secrets_iv = ?
    WHERE id = 'youtube'`).run(secretsEnc, secretsIv);
  const db = {
    prepare(sql, parameters = []) {
      const stmt = sqlite.prepare(sql);
      return { sql, stmt,
        bind: (...values) => db.prepare(sql, values),
        async first() { return stmt.get(...parameters) ?? null; },
        async all() { return { results: stmt.all(...parameters) }; },
        async run() { return { meta: { changes: Number(stmt.run(...parameters).changes) } }; },
        execute() {
          if (stmt.columns().length > 0) return { results: stmt.all(...parameters) };
          return { meta: { changes: Number(stmt.run(...parameters).changes) } };
        },
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const calls = { visibility: [], metadata: [], beforeResponse: null };
  const sourceContext = { db, env, async assertPublicVideo(id) {
    calls.visibility.push(id);
    if (id === hiddenId.replace('trk_youtube_', '')) throw privateError;
  }, youtube: { async getTrack(_context, id) {
    calls.metadata.push(id);
    await calls.beforeResponse?.(id);
    return { id, source: 'youtube', sourceId: id.replace('trk_youtube_', ''), title: 'Same title',
      artist: 'Fixture performer', album: 'Fixture release', mediaType: 'audio', duration: 123,
      recordingVersion: 'validated-fixture-edit', availability: { status: 'available' } };
  } } };
  const session = (accountId = 'listener') => ({ mode: 'normal', tokenHash: `${accountId}-key`, account: { accountId } });
  const registrations = () => sqlite.prepare('SELECT account_id, track_id, registered_via FROM account_track_registrations ORDER BY account_id, track_id').all();
  const playlist = (name, trackIds) => createAccountPlaylist(db, session(), { name, trackIds }, { sourceContext });
  const received = Date.now();
  const play = events => recordPlaybackEvents(db, session(), { events }, received, { sourceContext });
  return { db, sqlite, calls, sourceContext, session, registrations, playlist, play, received };
}

test('first external favorite and mixed playlist have ordered, account-owned verified snapshots', async t => {
  const { db, sqlite, sourceContext, session, calls, registrations } = fixture(t);
  const favorite = await updateAccountPlaylist(db, session(), 'fav_listener', 'add', {
    expectedRevision: 1, trackIds: [firstId], title: 'Untrusted override',
  }, { sourceContext });
  assert.deepEqual(favorite.playlist.tracks.map(row => [row.id, row.title]), [[firstId, 'Same title']]);
  assert.equal(favorite.playlist.tracks[0].capabilities.offline, false);

  const mixed = { name: 'Ordered', idempotencyKey: 'mixed-first', trackIds: [localId, secondId, firstId] };
  const playlist = await createAccountPlaylist(db, session(), mixed, { sourceContext });
  assert.deepEqual(playlist.playlist.tracks.map(row => row.id), mixed.trackIds);
  assert.deepEqual(calls.metadata, [firstId, secondId]);
  assert.deepEqual(calls.visibility, ['aBcDefGhijk', 'ZBcDefGhijk']);
  assert.deepEqual(registrations().map(row => [row.account_id, row.track_id, row.registered_via]),
    [['listener', secondId, 'playlist'], ['listener', firstId, 'favorite']]);
  await assert.rejects(readAccountPlaylist(db, 'another', playlist.playlist.id), { status: 404 });
  sqlite.prepare("UPDATE extensions SET enabled = 0, status = 'disabled' WHERE id = 'youtube'").run();
  const replay = await createAccountPlaylist(db, session(), mixed, { sourceContext });
  assert.equal(replay.playlist.id, playlist.playlist.id);
  assert.equal(replay.outcome, 'noop');
  assert.deepEqual(replay.playlist.tracks.map(row => row.availability.status), ['available', 'source_disabled', 'source_disabled']);
  await assert.rejects(createAccountPlaylist(db, session('another'), { name: 'Cross-user', trackIds: [firstId] }, { sourceContext }),
    { code: 'SOURCE_DISABLED' });
  assert.deepEqual(calls.metadata, [firstId, secondId]);
});

test('mixed playlist detail, index and owned shelf share the first real track cover', async t => {
  const { db, sqlite, playlist, session, sourceContext } = fixture(t);
  const youtubeCover = '/media/covers/youtube?url=https%3A%2F%2Fi.ytimg.com%2Ffixture.webp';
  const localCoverRef = 'cover/0123456789abcdef.webp';
  const localCover = '/media/covers/0123456789abcdef.webp';
  const { id } = (await playlist('Mixed artwork', [localId, firstId, secondId])).playlist;
  const setCover = sqlite.prepare('UPDATE tracks SET cover_ref = ? WHERE id = ?');
  setCover.run('/placeholder-album.svg', localId);
  setCover.run(youtubeCover, firstId);
  setCover.run(localCoverRef, secondId);
  const libraryUrl = new URL('https://instance.test/api/account/library');
  const readShelf = accountId => handleFreshPersonalLibrary(new Request(libraryUrl), libraryUrl,
    { db, accountId, session: session(accountId) }, sourceContext.youtube, data => data);
  async function assertCovers(expected) {
    const list = (await readAccountPlaylists(db, 'listener')).playlists;
    assert.deepEqual(list.find(entry => entry.id === id)?.previewCovers, [expected]);
    assert.deepEqual(list.find(entry => entry.kind === 'favorite')?.previewCovers, []);
    assert.deepEqual((await readAccountPlaylist(db, 'listener', id, sourceContext)).playlist.previewCovers, [expected]);
    assert.deepEqual((await readShelf('listener')).items.find(entry => entry.id === id)?.previewCovers, [expected]);
  }
  await assertCovers(youtubeCover);
  await updateAccountPlaylist(db, session(), id, 'replace', { trackIds: [secondId, firstId, localId], expectedRevision: 1 }, { sourceContext });
  await assertCovers(localCover);
  assert.equal((await readShelf('another')).items.some(entry => entry.id === id), false);
});

test('unknown/nonpublic IDs and stale source/playlist/session never commit collateral snapshots', async t => {
  const { db, sqlite, calls, session, sourceContext, registrations, playlist } = fixture(t);
  await assert.rejects(playlist('Mixed with missing local', [firstId, 'trk_loc_missing']), { status: 404 });
  await assert.rejects(playlist('Mixed with restricted entry', [firstId, hiddenId]), { status: 404 });
  assert.equal(calls.metadata.includes(hiddenId), false);
  assert.equal(sqlite.prepare("SELECT count(*) count FROM tracks WHERE source='youtube'").get().count, 0);
  assert.deepEqual(registrations(), []);

  calls.beforeResponse = () => sqlite.prepare("UPDATE extensions SET epoch = 'rotated' WHERE id = 'youtube'").run();
  await assert.rejects(playlist('Stale epoch', [firstId]), { code: 'SOURCE_CHANGED', status: 409 });
  assert.deepEqual(registrations(), []);
  calls.beforeResponse = () => sqlite.prepare("UPDATE member_playlists SET revision = 2 WHERE id = 'fav_listener'").run();
  await assert.rejects(updateAccountPlaylist(db, session(), 'fav_listener', 'add', {
    expectedRevision: 1, trackIds: [firstId],
  }, { sourceContext }), { code: 'REVISION_CONFLICT', status: 409 });
  assert.deepEqual(registrations(), []);

  calls.beforeResponse = () => sqlite.prepare("UPDATE account_sessions SET revoked_at = ? WHERE account_id = 'listener'").run(stamp);
  await assert.rejects(playlist('Revoked', [firstId]), { code: 'UNAUTHORIZED', status: 401 });
  assert.equal(sqlite.prepare("SELECT count(*) count FROM tracks WHERE source='youtube'").get().count, 0);
  assert.deepEqual(registrations(), []);
});

test('first external play records registration and count once, receipts skip source calls, unknown stays pending', async t => {
  const { sqlite, calls, registrations, play, received } = fixture(t);
  const events = [
    { eventId: 'valid-yt', trackId: firstId, playedAt: received - 20 },
    { eventId: 'unknown-yt', trackId: hiddenId, playedAt: received - 30 },
    { eventId: 'valid-local', trackId: localId, playedAt: received - 40 },
  ];
  const started = await play(events);
  assert.deepEqual(started, { recorded: 2, acceptedEventIds: ['valid-yt', 'valid-local'], deferredEventIds: ['unknown-yt'], rejectedEventIds: [] });
  assert.deepEqual(registrations().map(row => [row.track_id, row.registered_via]), [[firstId, 'play']]);
  assert.deepEqual(calls.metadata, [firstId]);
  const sourcesBeforeReplay = calls.visibility.length;
  const recovered = await play([{ ...events[0], trackId: secondId }, events[2]]);
  assert.deepEqual(recovered, { recorded: 0, acceptedEventIds: ['valid-local'], deferredEventIds: [], rejectedEventIds: ['valid-yt'] });
  assert.equal(calls.visibility.length, sourcesBeforeReplay);
  assert.equal(sqlite.prepare("SELECT play_count FROM member_track_plays WHERE account_id='listener' AND track_id=?")
    .get(firstId).play_count, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS tally FROM tracks WHERE id = ?').get(secondId).tally, 0);
});

test('disconnect keeps the saved position and count, but all stored projections stop offering YouTube for playback', async t => {
  const { db, sourceContext, playlist, received, play } = fixture(t);
  const mixed = (await playlist('Stored selection', [localId, firstId])).playlist;
  await play([{ eventId: 'remote-play', trackId: firstId, playedAt: received }]);
  assert.equal((await readAccountPlaylist(db, 'listener', mixed.id, sourceContext)).playlist.tracks[1].availability.status, 'available');
  const disconnected = await disconnectConnection(sourceContext);
  assert.equal(disconnected.enabled, true);
  assert.equal(disconnected.connected, false);
  const saved = (await readAccountPlaylist(db, 'listener', mixed.id, sourceContext)).playlist.tracks;
  assert.deepEqual(saved.map(row => [row.id, row.availability.status]), [[localId, 'available'], [firstId, 'temporarily_unavailable']]);
  const plays = await readPlaybackEvents(db, 'listener', new URLSearchParams(), received, sourceContext);
  assert.equal(plays.playCounts[firstId], 1);
  assert.deepEqual(plays.tracks[0].availability, { status: 'temporarily_unavailable', reason: 'YOUTUBE_NOT_CONNECTED' });
  const local = createLocalSourceProvider();
  const externalSources = await unavailableYouTubeTrackState(sourceContext) ? [] : ['youtube'];
  const random = await local.sampleRandom(sourceContext, { accountId: 'listener', externalSources });
  assert.deepEqual(random.map(row => row.id), [localId]);
});

test('deferred external events can progress even when retries stay in the same time slot', async t => {
  const { play, received, calls } = fixture(t);
  const events = Array.from({ length: 10 }, (_, index) => ({ eventId: `event-${index}`,
    trackId: `trk_youtube_${index}BcDefGhijk`, playedAt: received }));
  const sourceError = Object.assign(new Error('temporarily unavailable'), { status: 503 });
  calls.beforeResponse = id => { if (id !== events[9].trackId) throw sourceError; };
  let offset = 0;
  t.mock.method(crypto, 'getRandomValues', buffer => { buffer[0] = offset; return buffer; });
  assert.equal((await play(events)).recorded, 0);
  offset = 5;
  const next = await play(events);
  assert.deepEqual(next.acceptedEventIds, [events[9].eventId]);
  assert.equal(next.deferredEventIds.length, 9);
});
