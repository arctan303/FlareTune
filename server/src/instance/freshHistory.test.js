import test from 'node:test';
import assert from 'node:assert/strict';
import { freshApi } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { LocalSourceProvider } from '../sources/local/index.js';

const history = 'account/history';
const receipts = 'account/play-events';
const report = (session, ...events) => session(receipts, 'POST', { events });
const drop = (session, revision, kind, ids) => session(history, 'DELETE', { expectedRevision: revision, kind, ids });
const legacyHistoryImportSql = `INSERT INTO member_history(account_id,kind,item_id,played_at,event_id,play_count,manual_count)
SELECT p.account_id, 'track', p.track_id, p.last_played_at, 'legacy:' || p.track_id, p.play_count, 0
FROM member_track_plays p WHERE p.play_count > 0 AND NOT EXISTS (
  SELECT 1 FROM member_history_clears c WHERE c.account_id = p.account_id AND c.kind = 'track'
    AND c.item_id IN ('', p.track_id))
ON CONFLICT DO NOTHING;`;

test('an opt-in home summary observes both plays and clears within the browsing check interval', async t => {
  const { db, admin, member } = await freshApi(t);
  const { track } = await new LocalSourceProvider().createTrackIdempotent({ db }, { title: 'Short song' });
  const path = receipts + '?view=summary&includeHistoryRevision=1';
  assert.deepEqual(await member(receipts + '?view=summary'), { tracks: [] });
  assert.deepEqual(await member(path), { tracks: [], historyRevision: 0 });
  await report(member, { eventId: 'once', trackId: track.id, playedAt: Date.now() - 1000 });
  const first = await member(path);
  assert.equal(first.historyRevision, 1);
  assert.equal(first.tracks[0].playCount, 1);
  const cleared = await drop(member, first.historyRevision, 'track');
  const next = await member(path);
  assert.equal(next.historyRevision, cleared.revision);
  assert.deepEqual(next.tracks, first.tracks);
  assert.deepEqual(await admin(path), { tracks: [], historyRevision: 0 });
});

test('actual origin only, time order, repeats, account isolation and clearing fences late receipts without changing statistics', async t => {
  const { db, admin, member, limited } = await freshApi(t);
  const local = new LocalSourceProvider();
  const { track } = await local.createTrackIdempotent({ db }, { title: '晴天', artist: '周杰伦', album: '叶惠美' });
  const { track: b } = await local.createTrackIdempotent({ db }, { title: '七里香', artist: '周杰伦', album: '七里香' });
  const { playlist } = await member('account/playlists', 'POST', { name: 'One', trackIds: [track.id] }, 201);
  const now = Date.now() - 60000;
  const song = { eventId: 'one', trackId: track.id, playedAt: now, mode: 'manual' };
  await member('artists/' + track.artistId);
  await member('albums/' + track.albumId);
  await limited(history, 'GET', undefined, 403);
  assert.deepEqual(await member(history), { revision: 0, tracks: [], artists: [], collections: [] });
  await report(member, song);
  const first = await member(history);
  assert.equal(first.tracks.length, 1);
  assert.equal(first.tracks[0].manualCount, 1);
  assert.deepEqual(first.collections, []);
  assert.deepEqual(first.artists, []);
  const origin = { ...song, originKind: 'playlist', originId: playlist.id };
  await report(member, origin); // The retry cannot rewrite an accepted event.
  assert.deepEqual(await member(history), first);
  const batch = [
    { ...origin, eventId: 'list', playedAt: now + 2000 },
    { ...origin, eventId: 'loop', playedAt: now + 4000, mode: 'repeat' },
    { ...song, eventId: 'artist', playedAt: now + 3000, originKind: 'artist', originId: track.artistId },
    { ...song, trackId: b.id, eventId: 'album', playedAt: now + 1000, originKind: 'album', originId: b.albumId },
  ];
  const ack = await report(member, ...batch);
  assert.equal(ack.historyRevision, 5);
  assert.equal((await report(member, ...batch)).recorded, 0);
  assert.equal((await member('account/sync-state')).historyRevision, 5);
  const after = await member(history);
  assert.deepEqual(after.tracks.map(t => t.id), [track.id, b.id]);
  assert.equal(after.tracks[0].playCount, 4);
  assert.equal(after.tracks[0].playedAt, now + 4000);
  assert.equal(after.tracks[0].lastManualAt, now + 3000);
  assert.deepEqual(after.artists.map(a => a.id), [track.artistId]);
  assert.deepEqual(after.collections.map(c => [c.title, c.playCount, c.manualCount]), [['One', 2, 1], ['七里香', 1, 1]]);
  await report(admin, origin);
  assert.deepEqual((await admin(history)).collections, []);
  await member(history, 'DELETE', { expectedRevision: 1, kind: 'all' }, 409);
  assert.deepEqual(await member(history), after);
  let next = await drop(member, 5, 'track', [track.id]);
  assert.deepEqual(next.tracks.map(t => t.id), [b.id]);
  next = await drop(member, next.revision, 'collection');
  assert.deepEqual(next.collections, []);
  assert.equal(next.artists.length, 1);
  await report(member, { ...origin, eventId: 'late' });
  next = await member(history);
  assert.deepEqual(next.tracks.map(t => t.id), [b.id]);
  assert.deepEqual(next.collections, []);
  assert.equal((await member(receipts)).totalPlays, 6);
  const cleared = await drop(member, next.revision, 'all');
  // A device with a fast clock must not bring cleared legacy rows back on a migration retry.
  db.sqlite.prepare("UPDATE member_track_plays SET last_played_at = '2099-01-01T00:00:00.000Z' WHERE track_id = ?").run(b.id);
  db.sqlite.exec(legacyHistoryImportSql);
  assert.deepEqual(await member(history), cleared);
  await report(member, song);
  assert.deepEqual(await member(history), cleared);
  assert.equal((await admin(history)).tracks.length, 1);
  await report(member, { ...origin, eventId: 'again', playedAt: Date.now() + 1 });
  const replayed = await member(history);
  assert.equal(replayed.tracks[0].playCount, 1);
  assert.equal(replayed.collections[0].id, playlist.id);
  assert.equal((await member(receipts)).totalPlays, 7);
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM member_play_events').get().n, 8);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('legacy plays do not imply manual choice, merged history resolves aliases and clear removes the hidden identities', async t => {
  const { db, admin, member } = await freshApi(t);
  const local = new LocalSourceProvider();
  const { track } = await local.createTrackIdempotent({ db }, { title: '晴天', artist: '周杰伦' });
  const { track: other } = await local.createTrackIdempotent({ db }, { title: 'Another', artist: 'Jay Chou' });
  const heard = { eventId: 'old', trackId: track.id, playedAt: Date.now() - 6000 };
  await report(member, heard);
  assert.equal((await member(history)).tracks[0].manualCount, 0);
  const entering = (song, eventId, offset) => ({ ...heard, eventId, trackId: song.id,
    playedAt: heard.playedAt + offset, originKind: 'artist', originId: song.artistId, mode: 'manual' });
  await report(member, entering(track, 'a', 2000), entering(other, 'b', 3000));
  const staleView = await member(history);
  let linkedGroupId = null;
  const link = async (canonicalArtistId, expectedRevision) => {
    if (canonicalArtistId === null) {
      return admin(`artist-groups/${linkedGroupId}/members/${other.artistId}`, 'DELETE', { expectedRevision });
    }
    if (linkedGroupId) {
      return admin(`artist-groups/${linkedGroupId}/members`, 'POST', { expectedRevision, artistId: other.artistId }, 201);
    }
    const created = await admin('artist-groups', 'POST', {
      expectedRevision, memberIds: [canonicalArtistId, other.artistId],
    }, 201);
    linkedGroupId = created.group.id;
    return created;
  };
  const removeOld = view => member(history, 'DELETE',
    { expectedRevision: view.revision, kind: 'artist', ids: [track.artistId] }, 409);
  await link(track.artistId, 0);
  await removeOld(staleView);
  const merged = await member(history);
  assert.equal(merged.revision, staleView.revision + 1);
  const groupId = merged.artists[0].id;
  assert.match(groupId, /^art_grp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  assert.equal((await member('account/sync-state')).historyRevision, merged.revision);
  await link(null, 1);
  await removeOld(merged);
  assert.equal((await member(history)).artists.length, 2);
  await link(track.artistId, 2);
  const combined = await member(history);
  assert.deepEqual(combined.artists.map(a => [a.id, a.manualCount, a.lastEventId]), [[groupId, 2, 'b']]);
  await drop(member, combined.revision, 'artist', [track.artistId]);
  await link(null, 3);
  await report(member, entering(other, 'stale', 1500));
  assert.deepEqual((await member(history)).artists, []);
  assert.equal((await member(history)).tracks.length, 2);
  await member(receipts, 'POST', { events: [{ ...heard, mode: 'manual', originKind: 'playlist' }] }, 400);
  await member(history, 'DELETE', { kind: 'track', expectedRevision: 5, ids: [] }, 400);
});
