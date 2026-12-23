import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { admitExternalTracks, prepareTrackAdmission, resolveColdLyricTrack } from './externalTrackRegistration.js';
import { readLyricTrack } from './lyrics/storage.js';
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
  const sourceContext = { db, env, assertPublicVideo(id) {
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
  const admittedTracks = () => sqlite.prepare(`SELECT id FROM tracks WHERE source = 'youtube'
    AND cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL ORDER BY id`)
    .all().map(row => row.id);
  const playlist = (name, trackIds) => createAccountPlaylist(db, session(), { name, trackIds }, { sourceContext });
  const received = Date.now();
  const play = (events, now = received) => recordPlaybackEvents(db, session(), { events }, now);
  const admit = ids => admitExternalTracks(sourceContext, ids);
  return { db, sqlite, calls, sourceContext, session, admittedTracks, playlist, play, received, admit };
}

test('a cold lyric read keeps the artist list without registering it until the recording is admitted', async t => {
  const { db, sqlite, sourceContext, calls, playlist } = fixture(t);
  const fetch = sourceContext.youtube.getTrack;
  sourceContext.youtube.getTrack = async (...args) => ({
    ...await fetch(...args), artist: 'One / Two', artists: [
      { id: 'art_youtube_UCone', name: 'One' }, { id: 'art_youtube_UCtwo', name: 'Two' },
      { id: 'art_youtube_UCfake', sourceId: 'mismatch', name: 'Ignored' },
    ],
  });
  const record = await readLyricTrack(sourceContext, firstId);
  assert.equal(record.tracks_backed, false);
  assert.equal(record.id, firstId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM artists').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM tracks').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM lyric_records').get().n, 0);
  calls.metadata.length = 0;
  await playlist('Admitted', [firstId]);
  assert.deepEqual(calls.metadata, [firstId]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM artists').get().n, 2);
  assert.equal(sqlite.prepare('SELECT artist_id FROM tracks WHERE id = ?').get(firstId).artist_id, 'art_youtube_UCone');
  assert.equal(sqlite.prepare('SELECT artist_id FROM track_contributors WHERE track_id = ?').get(firstId).artist_id, 'art_youtube_UCtwo');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').stmt.all(), []);
});

test('admission writes tracks, artists, contributors and albums together and is idempotent', async t => {
  const { db, sqlite, sourceContext, calls, admit, admittedTracks } = fixture(t);
  const readTrack = sourceContext.youtube.getTrack;
  sourceContext.youtube.getTrack = async (...args) => ({
    ...await readTrack(...args), albumId: 'alb_youtube_MPREb_Release', artistId: 'art_youtube_UCprimary',
    artists: [{ id: 'art_youtube_UCprimary', sourceId: 'UCprimary', name: 'Primary' },
      { id: 'art_youtube_UCsecond', sourceId: 'UCsecond', name: 'Second' }],
  });
  sourceContext.youtube.getAlbum = async (_context, id) => ({
    id, source: 'youtube', sourceId: id.slice('alb_youtube_'.length), title: 'Fixture release',
    artist: 'Primary', artistId: 'art_youtube_UCprimary', year: 2024,
  });
  const result = await admit([firstId]);
  assert.deepEqual(result, { trackIds: [firstId], admitted: [firstId], alreadyAdmitted: [] });
  assert.deepEqual(admittedTracks(), [firstId]);
  const track = sqlite.prepare('SELECT artist_id, album_id, album_display, recording_version FROM tracks WHERE id = ?').get(firstId);
  assert.deepEqual({ ...track }, { artist_id: 'art_youtube_UCprimary', album_id: 'alb_youtube_MPREb_Release',
    album_display: 'Fixture release', recording_version: 'validated-fixture-edit' });
  assert.equal(sqlite.prepare('SELECT artist_id FROM track_contributors WHERE track_id = ? AND position = 1').get(firstId).artist_id,
    'art_youtube_UCsecond');
  assert.deepEqual({ ...sqlite.prepare('SELECT id, title, artist_display, artist_id, year FROM albums WHERE id = ?')
    .get('alb_youtube_MPREb_Release') }, { id: 'alb_youtube_MPREb_Release', title: 'Fixture release',
    artist_display: 'Primary', artist_id: 'art_youtube_UCprimary', year: 2024 });
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM artists').get().n, 2);
  const count = () => ({ tracks: sqlite.prepare('SELECT COUNT(*) n FROM tracks').get().n,
    artists: sqlite.prepare('SELECT COUNT(*) n FROM artists').get().n,
    albums: sqlite.prepare('SELECT COUNT(*) n FROM albums').get().n });
  const before = count();
  const metadataBefore = calls.metadata.length;
  const again = await admit([firstId]);
  assert.deepEqual(again, { trackIds: [firstId], admitted: [], alreadyAdmitted: [firstId] });
  assert.deepEqual(count(), before);
  assert.equal(calls.metadata.length, metadataBefore);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').stmt.all(), []);
});

test('a withdrawn or deleted external track can be cleanly readmitted', async t => {
  const { db, sqlite, admit, playlist, admittedTracks, sourceContext } = fixture(t);
  await playlist('Initial', [firstId]);
  assert.deepEqual(admittedTracks(), [firstId]);
  sqlite.prepare('UPDATE tracks SET cataloged_at = NULL WHERE id = ?').run(firstId);
  assert.deepEqual(admittedTracks(), []);
  const reAdmitted = await admit([firstId]);
  assert.deepEqual(reAdmitted.admitted, [firstId]);
  assert.ok(sqlite.prepare('SELECT cataloged_at FROM tracks WHERE id = ?').get(firstId).cataloged_at);
  sqlite.prepare("UPDATE tracks SET availability = 'deleted' WHERE id = ?").run(firstId);
  assert.deepEqual((await admit([firstId])).admitted, [firstId]);
  const restored = sqlite.prepare('SELECT availability, cataloged_at, source_verified_at FROM tracks WHERE id = ?').get(firstId);
  assert.equal(restored.availability, 'available');
  assert.ok(restored.cataloged_at && restored.source_verified_at);
  await admitExternalTracks({ ...sourceContext, db: db }, [secondId]);
  sqlite.prepare('DELETE FROM tracks WHERE id = ?').run(secondId);
  assert.deepEqual(admittedTracks(), [firstId]);
  const fresh = await admit([secondId]);
  assert.deepEqual(fresh.admitted, [secondId]);
  assert.deepEqual(admittedTracks(), [secondId, firstId]);
});

test('changing one of 500 members only writes its delta, even through a full replacement', async t => {
  const { db, sqlite, session, sourceContext, playlist } = fixture(t);
  const ids = Array.from({ length: 498 }, (_, i) => 'trk_loc_' + i);
  const insert = sqlite.prepare("INSERT INTO tracks(id, source, source_id, title, created_at, updated_at) VALUES (?, 'local', ?, ?, ?, ?)");
  for (const id of ids) insert.run(id, id, id, stamp, stamp);
  const all = [firstId, ...ids, localId];
  const { playlist: { id } } = await playlist('Mixed', all);
  sqlite.exec(`UPDATE extensions SET enabled = 0, status = 'disabled' WHERE id = 'youtube';
    UPDATE member_playlist_items SET added_at = '2025-11-11T00:00:00.000Z';
    CREATE TEMP TABLE touched(op TEXT, track_id TEXT);
    CREATE TEMP TRIGGER changed AFTER UPDATE ON member_playlist_items BEGIN INSERT INTO touched VALUES ('update', new.track_id); END;
    CREATE TEMP TRIGGER removed AFTER DELETE ON member_playlist_items BEGIN INSERT INTO touched VALUES ('remove', old.track_id); END;
    CREATE TEMP TRIGGER added AFTER INSERT ON member_playlist_items BEGIN INSERT INTO touched VALUES ('add', new.track_id); END;`);
  const writes = () => sqlite.prepare('SELECT * FROM touched ORDER BY rowid').all().map(r => [r.op, r.track_id]);
  const edit = (mode, trackIds, expectedRevision, owner = session()) =>
    updateAccountPlaylist(db, owner, id, mode, { trackIds, expectedRevision }, { sourceContext });
  const removed = await edit('remove', [localId], 1);
  assert.deepEqual(writes(), [['remove', localId]]);
  assert.equal(removed.playlist.songCount, 499);
  assert.equal(removed.playlist.tracks[0].availability.status, 'source_disabled');
  assert.deepEqual(removed.playlist.tracks.map(r => r.id), all.slice(0, -1));
  assert.ok(removed.playlist.tracks.every(r => r.addedAt === Date.parse('2025-11-11T00:00:00.000Z')));
  const kept = [firstId, ...ids.slice(1), localId];
  const replaced = await edit('replace', kept, 2);
  assert.deepEqual(writes(), [['remove', localId], ['remove', ids[0]], ['add', localId]]);
  assert.deepEqual(replaced.playlist.tracks.map(r => r.id), kept);
  assert.equal(replaced.playlist.tracks[0].sortOrder, 0);
  assert.equal(replaced.playlist.tracks[1].sortOrder, 2);
  const added = await edit('add', [ids[0], localId], 3);
  assert.deepEqual(added.playlist.tracks.map(r => r.id), [...kept, ids[0]]);
  assert.deepEqual(added.noopTrackIds, [localId]);
  assert.equal(added.playlist.songCount, 500);
  assert.equal((await edit('add', [localId], 4)).outcome, 'noop');
  await assert.rejects(edit('remove', [localId], 4, session('another')), { status: 404 });
  await assert.rejects(edit('remove', [firstId], 3), { status: 409 });
  assert.deepEqual(writes(), [['remove', localId], ['remove', ids[0]], ['add', localId], ['add', ids[0]]]);
  const reversed = await edit('replace', [...kept, ids[0]].reverse(), 4);
  assert.deepEqual(reversed.playlist.tracks.map(r => r.id), [...kept, ids[0]].reverse());
  assert.equal(reversed.playlist.tracks.at(-1).addedAt, Date.parse('2025-11-11T00:00:00.000Z'));
});

test('first favorite and mixed playlist admit shared tracks while favorites and playlists remain private', async t => {
  const { db, sqlite, sourceContext, session, calls, admittedTracks } = fixture(t);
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
  assert.deepEqual(admittedTracks(), [secondId, firstId]);
  await assert.rejects(readAccountPlaylist(db, 'another', playlist.playlist.id), { status: 404 });
  assert.deepEqual((await readAccountPlaylist(db, 'another', 'fav_another')).playlist.tracks, []);
  const admission = sqlite.prepare('SELECT cataloged_at FROM tracks WHERE id = ?').get(firstId).cataloged_at;
  const shared = await createAccountPlaylist(db, session('another'), { name: 'Own selection', trackIds: [firstId] }, { sourceContext });
  assert.deepEqual(shared.playlist.tracks.map(row => row.id), [firstId]);
  assert.equal(sqlite.prepare('SELECT cataloged_at FROM tracks WHERE id = ?').get(firstId).cataloged_at, admission);
  await assert.rejects(readAccountPlaylist(db, 'listener', shared.playlist.id), { status: 404 });
  sqlite.prepare("UPDATE extensions SET enabled = 0, status = 'disabled' WHERE id = 'youtube'").run();
  const replay = await createAccountPlaylist(db, session(), mixed, { sourceContext });
  assert.equal(replay.playlist.id, playlist.playlist.id);
  assert.equal(replay.outcome, 'noop');
  assert.deepEqual(replay.playlist.tracks.map(row => row.availability.status), ['available', 'source_disabled', 'source_disabled']);
  await assert.rejects(createAccountPlaylist(db, session('another'), { name: 'Unavailable new track', trackIds: [hiddenId] },
    { sourceContext }), (error) => ['SOURCE_DISABLED', 'TRACK_NOT_FOUND'].includes(error.code));
});

test('a saved independent lyric stays intact when the recording is later admitted', async t => {
  const { db, sqlite, sourceContext, session, admittedTracks, calls } = fixture(t);
  const sourceId = firstId.slice('trk_youtube_'.length);
  sqlite.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, source, r2_key, revision, updated_at)
    VALUES (?, 'lyrics-recording-version', 'ready', 'manual', 'fixture-lyric-key', 7, ?)`).run(firstId, stamp);
  const previous = sqlite.prepare('SELECT * FROM lyric_records WHERE track_id = ?').get(firstId);
  assert.deepEqual(admittedTracks(), []);

  const record = await readLyricTrack(sourceContext, firstId);
  assert.equal(record.tracks_backed, false);
  assert.equal(record.recording_version, 'lyrics-recording-version');
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM tracks WHERE id = ?').get(firstId).n, 0);

  const favorite = await updateAccountPlaylist(db, session(), 'fav_listener', 'add', {
    expectedRevision: 1, trackIds: [firstId],
  }, { sourceContext });
  assert.deepEqual(favorite.playlist.tracks.map(track => track.id), [firstId]);
  assert.deepEqual(admittedTracks(), [firstId]);
  assert.equal(sqlite.prepare('SELECT recording_version FROM tracks WHERE id = ?').get(firstId).recording_version, 'validated-fixture-edit');
  assert.deepEqual(sqlite.prepare('SELECT * FROM lyric_records WHERE track_id = ?').get(firstId), previous);
  assert.deepEqual(calls.visibility, ['aBcDefGhijk']);
  assert.deepEqual(calls.metadata, [firstId]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM tracks WHERE id = ?').get(firstId).n, 1);
});

test('unverified external snapshots must pass source verification before admission', async t => {
  const { sqlite, admittedTracks, playlist, calls } = fixture(t);
  const insert = sqlite.prepare(`INSERT INTO tracks (id, source, source_id, title, created_at, updated_at)
    VALUES (?, 'youtube', ?, 'Imported snapshot', ?, ?)`);
  for (const id of [firstId, hiddenId]) insert.run(id, id.slice('trk_youtube_'.length), stamp, stamp);

  await assert.rejects(playlist('Hidden snapshot', [hiddenId]), { code: 'TRACK_NOT_FOUND', status: 404 });
  assert.deepEqual(admittedTracks(), []);
  assert.equal(sqlite.prepare('SELECT source_verified_at FROM tracks WHERE id = ?').get(hiddenId).source_verified_at, null);

  assert.deepEqual((await playlist('Public snapshot', [firstId])).playlist.tracks.map(track => [track.id, track.title]),
    [[firstId, 'Same title']]);
  assert.deepEqual(admittedTracks(), [firstId]);
  assert.deepEqual(calls.visibility, [hiddenId, firstId].map(id => id.slice('trk_youtube_'.length)));
  assert.deepEqual(calls.metadata, [firstId]);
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

test('personal library reads current local artist artwork for existing pins without changing the layout', async t => {
  const { db, sqlite, session, sourceContext } = fixture(t);
  const libraryUrl = new URL('https://instance.test/api/account/library');
  const artist = { kind: 'artist', source: 'local', id: 'art_loc_photo_fixture' };
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, created_at, updated_at)
    VALUES (?, 'local', ?, 'Photo Artist', 'photo artist', ?, ?)`).run(artist.id, artist.id, stamp, stamp);
  const call = (accountId, body) => handleFreshPersonalLibrary(new Request(libraryUrl, body && {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), libraryUrl, { db, accountId, session: session(accountId) }, sourceContext.youtube, data => data);

  const pinned = await call('listener', { action: 'add', item: artist });
  assert.equal(pinned.items.find(item => item.id === artist.id).coverUrl, null);
  const photoRef = '01234567-89ab-4cde-8fab-0123456789ab.webp';
  sqlite.prepare('UPDATE artists SET metadata_json = ? WHERE id = ?')
    .run(JSON.stringify({ artistPhotos: { photo: { ref: photoRef, source: 'manual' } } }), artist.id);
  const refreshed = await call('listener');
  assert.equal(refreshed.items.find(item => item.id === artist.id).coverUrl, `/media/artist-photos/${artist.id}/${photoRef}`);
  assert.equal(refreshed.revision, pinned.revision);
  assert.deepEqual(refreshed.items.map(item => item.id), pinned.items.map(item => item.id));
  assert.equal((await call('another')).items.some(item => item.id === artist.id), false);

  sqlite.prepare("UPDATE artists SET metadata_json = '{}' WHERE id = ?").run(artist.id);
  assert.equal((await call('listener')).items.find(item => item.id === artist.id).coverUrl, null);
});

test('unknown/nonpublic IDs and stale source/playlist/session never commit collateral snapshots', async t => {
  const { db, sqlite, calls, session, sourceContext, admittedTracks, playlist } = fixture(t);
  await assert.rejects(playlist('Mixed with missing local', [firstId, 'trk_loc_missing']), { status: 404 });
  await assert.rejects(playlist('Mixed with restricted entry', [firstId, hiddenId]), { status: 404 });
  assert.equal(calls.metadata.includes(hiddenId), false);
  assert.equal(sqlite.prepare("SELECT count(*) count FROM tracks WHERE source='youtube'").get().count, 0);
  assert.deepEqual(admittedTracks(), []);

  calls.beforeResponse = () => sqlite.prepare("UPDATE extensions SET epoch = 'rotated' WHERE id = 'youtube'").run();
  await assert.rejects(playlist('Stale epoch', [firstId]), { code: 'SOURCE_CHANGED', status: 409 });
  assert.deepEqual(admittedTracks(), []);
  calls.beforeResponse = () => sqlite.prepare("UPDATE member_playlists SET revision = 2 WHERE id = 'fav_listener'").run();
  await assert.rejects(updateAccountPlaylist(db, session(), 'fav_listener', 'add', {
    expectedRevision: 1, trackIds: [firstId],
  }, { sourceContext }), { code: 'REVISION_CONFLICT', status: 409 });
  assert.deepEqual(admittedTracks(), []);

  calls.beforeResponse = () => sqlite.prepare("UPDATE account_sessions SET revoked_at = ? WHERE account_id = 'listener'").run(stamp);
  await assert.rejects(playlist('Revoked', [firstId]), { code: 'UNAUTHORIZED', status: 401 });
  assert.equal(sqlite.prepare("SELECT count(*) count FROM tracks WHERE source='youtube'").get().count, 0);
  assert.deepEqual(admittedTracks(), []);
});

test('playback events count only admitted tracks and never trigger source admission', async t => {
  const { sqlite, calls, admittedTracks, play, received, admit } = fixture(t);
  const events = [
    { eventId: 'valid-yt', trackId: firstId, playedAt: received - 20 },
    { eventId: 'unknown-yt', trackId: hiddenId, playedAt: received - 30 },
    { eventId: 'valid-local', trackId: localId, playedAt: received - 40 },
  ];
  const started = await play(events);
  assert.deepEqual(started, { recorded: 1, historyRevision: 1, acceptedEventIds: ['valid-local'],
    deferredEventIds: ['valid-yt', 'unknown-yt'], rejectedEventIds: [] });
  assert.deepEqual(admittedTracks(), []);
  assert.deepEqual(calls.metadata, []);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM tracks WHERE source = 'youtube'").get().n, 0);

  await admit([firstId]);
  assert.deepEqual(admittedTracks(), [firstId]);
  const recovered = await play([events[0], events[2]], received + 1);
  assert.deepEqual(recovered, { recorded: 1, historyRevision: 2, acceptedEventIds: ['valid-yt', 'valid-local'],
    deferredEventIds: [], rejectedEventIds: [] });
  assert.equal(sqlite.prepare("SELECT play_count FROM member_track_plays WHERE account_id='listener' AND track_id=?")
    .get(firstId).play_count, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS tally FROM tracks WHERE id = ?').get(secondId).tally, 0);
  const edited = await play([events[0], events[2]], received + 2);
  assert.deepEqual(edited, { recorded: 0, historyRevision: 2, acceptedEventIds: ['valid-yt', 'valid-local'],
    deferredEventIds: [], rejectedEventIds: [] });
  assert.equal(sqlite.prepare("SELECT play_count FROM member_track_plays WHERE account_id='listener' AND track_id=?")
    .get(firstId).play_count, 1);
});

test('disconnect keeps the saved position and count, but all stored projections stop offering YouTube for playback', async t => {
  const { db, sourceContext, playlist, received, play, admit } = fixture(t);
  const mixed = (await playlist('Stored selection', [localId, firstId])).playlist;
  await admit([firstId]);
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

test('prepareTrackAdmission plans batches without writing and cold lyric flights share verification', async t => {
  const { db, sqlite, calls, sourceContext } = fixture(t);
  const plan = await prepareTrackAdmission(sourceContext, [firstId, secondId], { requireAll: true });
  assert.equal(plan.snapshots.length, 2);
  assert.equal(plan.proofs.includes(firstId), true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM tracks WHERE source = 'youtube'").get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM tracks').get().n, 1);
  assert.deepEqual(calls.metadata, [firstId, secondId]);
  const before = calls.metadata.length;
  const [one, two] = await Promise.all([
    resolveColdLyricTrack(sourceContext, firstId),
    resolveColdLyricTrack(sourceContext, firstId),
  ]);
  assert.equal(one.snapshot.id, firstId);
  assert.equal(two.snapshot.id, firstId);
  assert.equal(calls.metadata.length, before + 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM tracks WHERE source = 'youtube'").get().n, 0);
  await assert.rejects(prepareTrackAdmission(sourceContext, Array.from({ length: 7 }, (_, index) =>
    `trk_youtube_${String(index).padStart(11, 'A')}`), { requireAll: true }), { code: 'EXTERNAL_TRACK_BATCH_LIMIT', status: 422 });
  assert.ok(db);
});
