import test from 'node:test';
import assert from 'node:assert/strict';
import { client, inspect, runtime, setupSecret, signIn } from './fresh-install-http-support.mjs';
import { buildTrackSearchFields } from '../../server/src/sources/normalize.js';

const stamp = '2026-01-01T00:00:00.000Z';
const recording = n => 'trk_loc_cost' + n;
const video = n => String(n).padStart(11, 'b');
const yt = n => 'trk_youtube_' + video(n);
const count = n => Array.from({ length: n }, (_, i) => i + 1);

async function seed(db, first, last, person) {
  // Fixed hit count across three library sizes. The rest of the catalog
  // must not be read when there is no match.
  const statement = db.prepare(`INSERT INTO tracks
    (id, source, source_id, title, artist_id, artist_display, title_norm, artist_norm, romanized_norm, search_grams,
     created_at, updated_at)
    SELECT json_extract(value,'$[0]'), 'local', json_extract(value,'$[0]'), json_extract(value,'$[1]'),
      json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'),
      json_extract(value,'$[6]'), json_extract(value,'$[7]'), ?, ? FROM json_each(?)`);
  for (let start = first; start <= last; start += 500) {
    const payload = [];
    for (let n = start; n < start + 500 && n <= last; n++) {
      const title = n <= 31 ? '流星 こころ ' + n : 'Fixture ' + n;
      const artist = n <= 31 ? '周杰伦' : 'Another';
      const index = buildTrackSearchFields({ title, artist });
      payload.push([recording(n), title, n <= 31 ? person.id : null, artist, index.title_norm, index.artist_norm,
        index.romanized_norm, index.search_grams]);
    }
    await statement.bind(stamp, stamp, JSON.stringify(payload)).run();
  }
}

test('multi-source Worker measures real local D1 costs, mixed lists, history and shared catalog changes', { timeout: 120_000 }, async t => {
  let requests = 0;
  const worker = await runtime(t, () => {
    requests++;
    throw new Error('The synthetic library requires no external lookups');
  }, { measureD1: true });
  const call = client(worker);
  const setup = await inspect(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 200);
  const password = 'synthetic-test-setup';
  await inspect(await call('/api/auth/setup', { method: 'POST', body: { proof: setup.proof, username: 'owner', password } }), 201);
  const session = await signIn(call, 'owner', password);
  const db = await worker.getD1Database('DB');
  const costs = {};
  t.after(() => t.diagnostic('Multisource cost ' + JSON.stringify(costs)));
  const send = async (label, path, method = 'GET', body, status = 200) => {
    const start = performance.now();
    const before = requests;
    const response = await call('/api/' + path, { session, method, body });
    const data = await inspect(response, status);
    const metrics = JSON.parse(response.headers.get('X-Test-D1'));
    assert.ok(metrics.calls <= 50, label);
    if (label) costs[label] = { ...metrics, outbound: requests - before, localMs: Math.round(performance.now() - start) };
    return data;
  };
  const person = await send(null, 'admin/catalog/artists', 'POST', { name: '周杰伦', aliases: ['周董'] }, 201);
  let first = 1;
  for (const size of [1000, 5000, 10000]) {
    await seed(db, first, size, person);
    first = size + 1;
    const search = (name, q, cursor) => send(size + '-' + name, 'tracks/search?' + new URLSearchParams({
      q, type: 'tracks', limit: 20, ...(cursor && { cursor }),
    }));
    for (const [key, q] of [['miss', 'zzzznotfound'], ['cjk', '流星'], ['kana', 'kokoro'], ['alias', '周董']]) {
      const result = await search(key, q);
      assert.equal(result.tracks.length, key === 'miss' ? 0 : key === 'alias' ? 10 : 20, key);
      assert.deepEqual(await search(key + '-warm', q), result);
      if (result.nextCursor) {
        const more = await search(key + '-next', q, result.nextCursor);
        assert.ok(more.tracks.length);
        assert.ok(more.tracks.every(r => !result.tracks.some(t => t.id === r.id)));
      }
    }
  }
  assert.ok(Object.values(costs).every(m => m.outbound === 0 && m.written === 0 && m.read < 1000));
  assert.ok(costs['10000-miss'].read <= costs['1000-miss'].read + 20);
  const scoped = await send('localExact', 'tracks/search?' +
    new URLSearchParams({ q: '周杰伦', source: 'local', limit: 10 }));
  assert.equal(scoped.artists[0].id, person.id);
  assert.equal(scoped.tracks.length, 5);
  assert.equal(scoped.tracks[0].artistId, person.id);
  assert.equal(costs.localExact.written, 0);
  assert.equal(costs.localExact.outbound, 0);
  assert.ok(costs.localExact.calls <= 6, 'reuse search cards and batch credit and release lookups');
  const updated = await send('rename', 'admin/catalog/artists/' + person.id, 'PATCH',
    { expectedUpdatedAt: person.updatedAt, displayName: 'Jay Chou' });
  assert.equal(updated.name, 'Jay Chou');
  assert.ok(costs.rename.written < 25);
  assert.equal((await send('display', 'tracks/' + recording(1))).artist, 'Jay Chou');
  const events = count(25).map(n => ({ eventId: 'heard' + n, trackId: recording(n), playedAt: Date.now() - n * 1000,
    originKind: 'artist', originId: person.id, mode: n === 1 ? 'manual' : 'auto' }));
  assert.equal((await send('report25', 'account/play-events', 'POST', { events })).recorded, 25);
  assert.equal((await send('replay25', 'account/play-events', 'POST', { events })).recorded, 0);
  assert.equal(costs.replay25.written, 0);
  const history = await send('history', 'account/history');
  assert.equal(history.artists[0].manualCount, 1);
  assert.equal(history.artists[0].playCount, 25);
  assert.equal(history.tracks.length, 25);
  assert.equal(history.tracks[0].artist, 'Jay Chou');
  assert.ok(costs.history.calls <= 6);
  const summary = 'account/play-events?view=summary&limit=50';
  const ranking = await send('ranking', summary);
  const home = await send('preview', summary + '&includeHistoryRevision=1');
  assert.equal(home.historyRevision, history.revision);
  assert.deepEqual(home.tracks, ranking.tracks);
  assert.equal(costs.preview.calls, costs.ranking.calls);
  assert.ok(costs.preview.read <= costs.ranking.read + 6);
  assert.equal(costs.preview.written, 0);
  const cleared = await send('clear', 'account/history', 'DELETE',
    { expectedRevision: history.revision, kind: 'artist', ids: [person.id] });
  assert.deepEqual(cleared.artists, []);
  assert.equal(cleared.tracks.length, 25);

  await db.prepare(`INSERT INTO tracks (id, source, source_id, title, source_verified_at, cataloged_at, created_at, updated_at)
    SELECT 'trk_youtube_' || value, 'youtube', value, 'Video ' || value, ?, ?, ?, ? FROM json_each(?)`)
    .bind(stamp, stamp, stamp, stamp, JSON.stringify(count(250).map(video))).run();
  const { playlist } = await send(null, 'account/playlists', 'POST',
    { name: 'Mixed', trackIds: [...count(250).map(recording), ...count(250).map(yt)] }, 201);
  const path = 'account/playlists/' + playlist.id;
  const full = await send('read500', path);
  assert.equal(full.playlist.tracks.length, 500);
  assert.ok(costs.read500.calls <= 6);
  assert.equal(full.playlist.tracks[0].artist, 'Jay Chou');
  const removed = await send('delta500', path + '/items', 'DELETE', { trackIds: [recording(104)], expectedRevision: playlist.revision });
  assert.equal(removed.playlist.tracks.length, 499);
  assert.ok(costs.delta500.written < 20);
  const restored = await send('append', path + '/items', 'POST',
    { trackIds: [recording(104)], expectedRevision: removed.playlist.revision });
  assert.equal(restored.playlist.tracks.length, 500);
  assert.equal(restored.playlist.tracks[0].addedAt, full.playlist.tracks[0].addedAt);
  assert.ok(costs.append.written < 20);

  const list = 'admin/catalog/tracks?source=youtube&includeTotal=1&limit=20';
  const external = await send('externalPage', list);
  assert.equal(external.total, 250);
  assert.equal(external.tracks.length, 20);
  assert.ok(external.tracks.every(t => t.source === 'youtube'));
  assert.equal(costs.externalPage.written, 0);
  const targetId = yt(3);
  const song = 'admin/catalog/tracks/' + targetId;
  const before = await send('readExternal', song);
  const edited = await send('editExternal', song, 'PUT', { expectedUpdatedAt: before.updatedAt,
    title: 'Corrected', language: 'zh', artistIds: [person.id] });
  assert.equal(edited.title, 'Corrected');
  const inPlaylist = async label => {
    const { playlist: current } = await send(label, path);
    assert.equal(current.tracks.length, 500);
    assert.equal(current.revision, restored.playlist.revision);
    return current.tracks.find(t => t.id === targetId);
  };
  assert.equal((await inPlaylist('mixedAfterEdit')).artist, 'Jay Chou');
  const withdrawn = await send('withdrawExternal', song, 'DELETE',
    { expectedUpdatedAt: edited.updatedAt, confirmDelete: true });
  assert.equal(withdrawn.removed, true);
  const kept = await inPlaylist('mixedAfterWithdrawal');
  assert.equal(kept.title, before.title);
  assert.equal(kept.cataloged, false);
  assert.equal((await send('afterWithdrawal', list)).total, 249);
  const heard = { eventId: 'heard-external', trackId: targetId, playedAt: Date.now() };
  assert.equal((await send('readmit', 'account/play-events', 'POST', { events: [heard] })).recorded, 1);
  assert.equal((await send('afterReadmission', list)).total, 250);
  assert.equal((await send('readmitted', song)).id, targetId);
  // A single request must use recording IDs, even with hundreds of other external songs.
  assert.ok(costs.readExternal.read < 50);
  assert.ok(costs.editExternal.read < 80);
  assert.ok(costs.readmit.read < 100);
  assert.equal(requests, 0);

  const filename = '123456789abcdef0.mp3';
  const bytes = Uint8Array.from([73, 68, 51, 4, 5, 6, 7, 8, 9]);
  const upload = await inspect(await call('/api/admin/catalog/media/audio/' + filename, { session, method: 'PUT', body: bytes,
    headers: { 'Content-Type': 'audio/mpeg', 'X-FlareTune-Media-Size': String(bytes.length) } }), 201);
  const { track } = await send(null, 'admin/catalog/tracks', 'POST', { title: 'Range sample', clientRequestId: 'cost-range-1', mediaRef: upload.path }, 201);
  for (const n of [0, 1]) {
    const begin = performance.now();
    const range = await call(track.mediaUrl, { session, headers: { Range: 'bytes=0-3' } });
    assert.equal(range.status, 206);
    const firstBytes = await range.arrayBuffer();
    assert.equal(firstBytes.byteLength, 4);
    const sample = JSON.parse(range.headers.get('X-Test-D1'));
    costs['range' + n] = { ...sample, localMs: Math.round(performance.now() - begin) };
    assert.equal(sample.written, 0);
  }
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
});
