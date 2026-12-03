import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { handleLocalAccountMusicRoute } from './localAccountMusic.js';
import { encodeAlbumId } from './localAlbumRead.js';

class Statement {
  constructor(owner, sql, values = []) { this.owner = owner; this.sql = sql; this.values = values; }
  bind(...values) { return new Statement(this.owner, this.sql, values); }
  async first() { return this.owner.database.prepare(this.sql).get(...this.values) || null; }
  async all() {
    const results = this.owner.database.prepare(this.sql).all(...this.values);
    await this.owner.afterSelect?.(this.sql);
    return { results };
  }
  async run() {
    if (this.owner.failSql?.test(this.sql)) throw new Error('injected write failure');
    if (/^DELETE FROM Member_Playlists\b/.test(this.sql)) this.owner.beforePlaylistDelete?.();
    const cascadeDeletes = this.owner.reportCascadeChanges && /^DELETE FROM Member_Playlists\b/.test(this.sql)
      ? this.owner.database.prepare('SELECT COUNT(*) AS count FROM Member_Playlist_Songs WHERE playlist_id = ?')
        .get(this.values[0]).count : 0;
    const result = this.owner.database.prepare(this.sql).run(...this.values);
    const triggeredSummary = this.owner.reportTriggerChanges && result.changes > 0
      && /^INSERT INTO Member_Play_Events\b/.test(this.sql) ? 1 : 0;
    return { meta: { changes: Number(result.changes) + (result.changes > 0 ? cascadeDeletes : 0)
      + triggeredSummary } };
  }
}

function createDb({ hotpaths = true } = {}) {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  database.exec(readFileSync(new URL('../../db/migrations-flaretune/0001_baseline.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../../db/migrations-flaretune/0002_expand_playlist_count.sql', import.meta.url), 'utf8'));
  if (hotpaths) database.exec(readFileSync(new URL('../../db/migrations-flaretune/0013_hotpath_indexes_and_counts.sql', import.meta.url), 'utf8'));
  database.exec(`
    INSERT INTO accounts(account_id, username, role, created_at, updated_at) VALUES
      ('account-a', 'account-a', 'admin', 1, 1),
      ('account-b', 'account-b', 'member', 1, 1);
    INSERT INTO Songs(id,title,cover_url) VALUES
      ('song-1','One','/cover-1'),('song-2','Two','/cover-2');
    INSERT INTO Playlists(id,name,order_index,created_at) VALUES
      ('system-a','System',1,1);
  `);
  return {
    database,
    failSql: null,
    beforeBatch: null,
    prepare(sql) { return new Statement(this, sql); },
    async batch(statements) {
      this.beforeBatch?.();
      this.database.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        this.database.exec('COMMIT');
        return results;
      } catch (error) {
        this.database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

async function call(db, path, { method = 'GET', body, session = { accountId: 'account-a', mode: 'normal' }, headers = {}, deps } = {}) {
  const request = new Request(`https://flaretune.test${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleLocalAccountMusicRoute(request, new URL(request.url), db, {}, session, deps);
  return { response, body: response ? await response.json() : null };
}

const libraryPath = '/api/account/library';
const ownAlbum = { kind: 'album', source: 'local', id: encodeAlbumId('Taylor, Ensemble', 'Recording') };
const ownArtist = { kind: 'artist', source: 'local', id: 'Taylor' };
const itemRefs = data => data.items.map(({ kind, source, id }) => ({ kind, source, id }));
const otherSession = { accountId: 'account-b', mode: 'normal' };
function setupLibrary(db) {
  db.database.exec(readFileSync(new URL('../../db/migrations-flaretune/0018_mixed_account_library.sql', import.meta.url), 'utf8'));
  db.database.exec(`UPDATE Songs SET artist='Taylor, Ensemble', album='Recording', audio_url='/media/audio/one'
    WHERE id='song-1'`);
}

test('a mixed read cannot repair away a newer saved order after playlist membership changes', async () => {
  const db = createDb();
  setupLibrary(db);
  const create = async name => (await call(db, '/api/account/playlists', {
    method: 'POST', body: { name },
  })).body.data.playlist;
  try {
    const first = await create('First');
    const original = itemRefs((await call(db, libraryPath)).body.data);
    const [favorite] = original;
    let expected;
    db.afterSelect = async sql => {
      if (!sql.startsWith('SELECT id, kind FROM Member_Playlists')) return;
      db.afterSelect = null;
      const second = await create('Second');
      const latest = (await call(db, libraryPath)).body.data;
      const newest = itemRefs(latest).find(item => item.id === second.id);
      expected = [newest, favorite, { kind: 'playlist', source: 'local', id: first.id }];
      const { response } = await call(db, `${libraryPath}/order`, {
        method: 'PUT', body: { expectedRevision: latest.revision, items: expected },
      });
      assert.equal(response.status, 200);
    };
    assert.deepEqual(itemRefs((await call(db, libraryPath)).body.data), expected);
    assert.deepEqual(itemRefs((await call(db, libraryPath)).body.data), expected);
  } finally { db.database.close(); }
});

test('mixed library preserves old order across add, mixed and legacy sorts, playlist create/delete, and account isolation', async () => {
  const db = createDb();
  const get = async opts => (await call(db, libraryPath, opts)).body.data;
  const getOld = async () => (await call(db, '/api/account/playlist-shelf')).body.data.shelf;
  const create = async name => (await call(db, '/api/account/playlists', { method: 'POST', body: { name } })).body.data.playlist;
  const mutate = (method, body, options = {}) => call(db, `${libraryPath}/items`, { method, body, ...options });
  const order = (data, items) => call(db, `${libraryPath}/order`, { method: 'PUT', body: { expectedRevision: data.revision, items } });
  try {
    const first = await create('First');
    const second = await create('Second');
    const original = await getOld();
    assert.equal((await call(db, libraryPath)).body.error, 'LIBRARY_MIGRATION_REQUIRED');
    setupLibrary(db);
    assert.deepEqual((await get()).items.map(item => item.id), original.items.map(item => item.id));
    const albumSaved = await mutate('POST', ownAlbum);
    assert.equal(albumSaved.response.status, 200);
    assert.equal(albumSaved.body.data.items.at(-1).title, 'Recording');
    assert.equal((await mutate('POST', ownArtist)).response.status, 200);
    assert.deepEqual(await getOld(), original);
    const current = await get();
    const [favorite, entry1, entry2] = itemRefs(current);
    assert.deepEqual(itemRefs((await mutate('POST', { ...ownArtist, id: 'taylor' })).body.data), itemRefs(current));
    assert.equal((await mutate('POST', { ...ownAlbum, accountId: 'account-b' })).response.status, 400);
    assert.equal((await mutate('POST', { ...ownArtist, id: 'Unknown' })).response.status, 404);
    assert.equal((await call(db, libraryPath, { session: null })).response.status, 401);
    assert.equal((await call(db, libraryPath, { headers: { 'X-FlareTune-Expected-Account': 'account-b' } })).response.status, 409);
    assert.ok((await get({ session: otherSession })).items.every(item => item.kind === 'playlist'));
    const mixed = [entry2, ownArtist, favorite, ownAlbum, entry1];
    assert.equal((await order(current, mixed)).response.status, 200);
    assert.deepEqual(itemRefs(await get()), mixed);
    const afterMixed = await get();
    assert.equal((await order(afterMixed, mixed.slice(0, -1))).response.status, 400);
    const old = await getOld();
    assert.deepEqual(old.items.map(item => item.id), [second.id, favorite.id, first.id]);
    const legacyOrder = [...old.items].reverse();
    const reordered = await call(db, '/api/account/playlist-shelf', { method: 'PUT', body: { expectedRevision: old.revision, items: legacyOrder } });
    assert.equal(reordered.response.status, 200);
    assert.equal((await order(afterMixed, mixed)).response.status, 409);
    assert.deepEqual(itemRefs(await get()), [entry1, ownArtist, favorite, ownAlbum, entry2]);
    const third = await create('Third');
    assert.equal((await get()).items.at(-1).id, third.id);
    const deleted = await call(db, `/api/account/playlists/${first.id}`, { method: 'DELETE', body: { expectedRevision: first.revision } });
    assert.equal(deleted.response.status, 200);
    assert.deepEqual((await get()).items.map(item => item.id), [ownArtist.id, favorite.id, ownAlbum.id, entry2.id, third.id]);
    assert.equal((await mutate('DELETE', { ...ownArtist, id: 'TAYLOR' })).response.status, 200);
    const last = await get();
    assert.deepEqual(itemRefs((await mutate('DELETE', ownArtist)).body.data), itemRefs(last));
    assert.ok(last.items.some(item => item.id === ownAlbum.id));
    assert.ok(last.items.every(item => item.id !== ownArtist.id));
  } finally { db.database.close(); }
});

test('saves only validated YouTube metadata and can remove a retained reference while the source is unavailable', async () => {
  const db = createDb();
  setupLibrary(db);
  const videoAlbum = { kind: 'album', source: 'youtube', id: 'yt:album:MPREb_abc' };
  const videoArtist = { kind: 'artist', source: 'youtube', id: 'yt:artist:UCabc' };
  const image = '/media/youtube/image?url=' + encodeURIComponent('https://i.ytimg.com/cover');
  const details = { ...videoAlbum, title: 'Publisher album', artist: 'Upstream Artist', coverUrl: image, songs: [{ id: 'secret' }] };
  let current = true;
  const deps = { async resolveExternalLibraryItem(ref) {
    assert.deepEqual(ref, videoAlbum);
    return Response.json({ code: 200, data: details });
  }, async assertExternalCurrent() { if (!current) throw new Error('access revoked'); } };
  const mutate = (method, body, opts = {}) => call(db, `${libraryPath}/items`, { method, body, ...opts });
  try {
    assert.equal((await mutate('POST', videoAlbum)).body.error, 'EXTERNAL_SOURCE_UNAVAILABLE');
    assert.equal((await mutate('POST', { ...videoAlbum, title: 'Forged' }, { deps })).response.status, 400);
    current = false;
    assert.equal((await mutate('POST', videoAlbum, { deps })).body.error, 'EXTERNAL_SOURCE_UNAVAILABLE');
    current = true;
    const result = await mutate('POST', videoAlbum, { deps });
    assert.equal(result.response.status, 200);
    const { addedAt, ...item } = result.body.data.items.at(-1);
    assert.ok(addedAt > 0);
    assert.deepEqual(item, { ...videoAlbum, title: 'Publisher album', subtitle: 'Upstream Artist', coverUrl: image });
    const artist = await mutate('POST', videoArtist, { deps: { ...deps, resolveExternalLibraryItem: async () => Response.json({
      data: { ...videoArtist, name: 'Artist', photoUrl: 'https://outside.test/path?key=sensitive' },
    }) } });
    assert.equal(artist.response.status, 200);
    assert.equal(artist.body.data.items.at(-1).coverUrl, undefined);
    assert.deepEqual((await mutate('POST', videoAlbum)).body.data, artist.body.data);
    assert.equal((await mutate('DELETE', videoAlbum, { session: otherSession })).response.status, 200);
    assert.ok((await call(db, libraryPath)).body.data.items.some(item => item.id === videoAlbum.id));
    assert.ok((await mutate('DELETE', videoAlbum)).body.data.items.every(item => item.id !== videoAlbum.id));
  } finally { db.database.close(); }
});

test('simultaneous library adds merge and a reorder cannot drop a concurrently created playlist', async () => {
  const db = createDb();
  setupLibrary(db);
  try {
    const save = body => call(db, `${libraryPath}/items`, { method: 'POST', body });
    const results = await Promise.all([save(ownAlbum), save(ownArtist)]);
    assert.deepEqual(results.map(result => result.response.status), [200, 200]);
    const current = (await call(db, libraryPath)).body.data;
    assert.deepEqual(new Set(current.items.map(item => item.kind)), new Set(['playlist', 'album', 'artist']));
    const originalPrepare = db.prepare;
    let injected = false;
    db.prepare = function (sql) {
      const statement = originalPrepare.call(this, sql);
      if (!sql.includes('library_items_json = ?')) return statement;
      const bind = statement.bind.bind(statement);
      statement.bind = (...values) => {
        const bound = bind(...values);
        const run = bound.run.bind(bound);
        bound.run = () => {
          if (!injected) {
            injected = true;
            db.database.exec(`INSERT INTO Member_Playlists(id,account_id,kind,name,created_at,updated_at)
              VALUES ('concurrent','account-a','regular','Concurrent',1,1)`);
          }
          return run();
        };
        return bound;
      };
      return statement;
    };
    const order = await call(db, `${libraryPath}/order`, { method: 'PUT',
      body: { expectedRevision: current.revision, items: itemRefs(current).reverse() } });
    assert.equal(order.response.status, 409);
    assert.deepEqual(order.body.data.items.map(item => item.id), [...current.items.map(item => item.id), 'concurrent']);
  } finally { db.database.close(); }
});

test('account music route accepts only router-supplied normal account identity', async () => {
  const db = createDb();
  const anonymous = await call(db, '/api/account/playlists', { session: null, headers: { 'X-Arc-Account-Subject': 'account-a' } });
  assert.equal(anonymous.response.status, 401);
  assert.equal(anonymous.response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(anonymous.body.error, 'AUTH_REQUIRED');
  assert.equal((await call(db, '/api/account/play-stats', { session: { accountId: 'account-a', mode: 'must_change_password' } })).response.status, 401);
  assert.equal((await call(db, '/api/account/playlists', { session: { accountId: 'account-a' } })).response.status, 401);
  assert.equal((await call(db, '/api/account/playlists', { session: { subject: 'account-a', mode: 'normal' } })).response.status, 401);
  assert.equal((await call(db, '/api/account/playlists', {
    session: { mode: 'normal', account: { accountId: 'account-a' } },
  })).response.status, 200);
  const switched = await call(db, '/api/account/playlists', {
    headers: { 'X-FlareTune-Expected-Account': 'account-b' },
  });
  assert.equal(switched.response.status, 409);
  assert.equal(switched.body.error, 'ACCOUNT_CONTEXT_CHANGED');
  assert.equal(await handleLocalAccountMusicRoute(
    new Request('https://flaretune.test/api/other'), new URL('https://flaretune.test/api/other'), db, {}, null,
  ), null);
});

test('creation retries return the original own playlist after an initial song disappears', async () => {
  const db = createDb();
  const body = { name: 'Retry safely', songIds: ['song-1'], idempotencyKey: 'lost-response' };
  const first = await call(db, '/api/account/playlists', { method: 'POST', body });
  assert.equal(first.response.status, 201);
  const id = first.body.data.playlist.id;
  db.database.exec("DELETE FROM Member_Playlist_Songs WHERE song_id='song-1'; DELETE FROM Songs WHERE id='song-1'");
  const repeated = await call(db, '/api/account/playlists', { method: 'POST', body });
  assert.equal(repeated.response.status, 201);
  assert.equal(repeated.body.data.outcome, 'noop');
  assert.equal(repeated.body.data.playlist.id, id);
  assert.equal(repeated.body.data.playlist.songCount, 0);
  assert.equal(db.database.prepare("SELECT COUNT(*) AS count FROM Member_Playlists WHERE account_id='account-a' AND kind='regular'").get().count, 1);
  const other = await call(db, '/api/account/playlists', { method: 'POST', body,
    session: { accountId: 'account-b', mode: 'normal' } });
  assert.equal(other.response.status, 404);
  assert.equal(db.database.prepare("SELECT COUNT(*) AS count FROM Member_Playlists WHERE account_id='account-b' AND kind='regular'").get().count, 0);
});

test('summary statistics read one bounded account ranking without reading the complete ledger', async () => {
  const db = createDb();
  db.database.exec(`INSERT INTO Member_Song_Plays(account_id, song_id, play_count, last_played_at) VALUES
    ('account-a','song-1',4,100),('account-a','song-2',2,200),('account-b','song-2',99,300)`);
  const statements = [];
  const prepare = db.prepare;
  db.prepare = function (sql) { statements.push(sql); return prepare.call(this, sql); };
  const summary = await call(db, '/api/account/play-stats?view=summary&limit=1');
  assert.equal(summary.response.status, 200);
  assert.equal(summary.response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(summary.body.data.songs.map((song) => [song.id, song.play_count]), [['song-1', 4]]);
  assert.equal(summary.body.data.playCounts, undefined);
  assert.equal(summary.body.data.totalPlays, undefined);
  assert.equal(statements.length, 1);
  const plan = db.database.prepare(`EXPLAIN QUERY PLAN ${statements[0]}`).all('account-a', 1);
  assert.ok(plan.some((row) => row.detail.includes('idx_member_song_plays_rank')), JSON.stringify(plan));
  assert.ok(plan.every((row) => !row.detail.includes('USE TEMP B-TREE')), JSON.stringify(plan));
  statements.length = 0;
  const full = await call(db, '/api/account/play-stats?limit=1');
  assert.equal(statements.length, 2);
  assert.deepEqual(full.body.data.playCounts, { 'song-1': 4, 'song-2': 2 });
  assert.equal(full.body.data.totalPlays, 6);
  const other = await call(db, '/api/account/play-stats?view=summary', {
    session: { accountId: 'account-b', mode: 'normal' },
  });
  assert.deepEqual(other.body.data.songs.map((song) => [song.id, song.play_count]), [['song-2', 99]]);
  assert.equal((await call(db, '/api/account/play-stats?view=summary', { session: null })).response.status, 401);
  assert.equal((await call(db, '/api/account/play-stats?view=summary', {
    headers: { 'X-FlareTune-Expected-Account': 'account-b' },
  })).response.status, 409);
});

test('favorite, playlist CRUD and song order stay isolated by account_id', async () => {
  const db = createDb();
  const a = { accountId: 'account-a', mode: 'normal' };
  const b = { account_id: 'account-b', mode: 'normal' };
  const listedA = await call(db, '/api/account/playlists');
  const listedB = await call(db, '/api/account/playlists', { session: b });
  assert.deepEqual(listedA.body.data.playlists.map((playlist) => playlist.kind), ['favorite']);
  assert.deepEqual(listedB.body.data.playlists.map((playlist) => playlist.kind), ['favorite']);
  assert.equal(db.database.prepare("SELECT COUNT(*) AS count FROM Member_Playlists WHERE kind='favorite'").get().count, 2);

  const created = await call(db, '/api/account/playlists', { method: 'POST', body: { name: 'Mine' } });
  assert.equal(created.response.status, 201);
  const id = created.body.data.playlist.id;
  const denied = await call(db, `/api/account/playlists/${id}`, {
    session: b, headers: { 'X-Arc-Account-Subject': 'account-a' },
  });
  assert.equal(denied.response.status, 404);
  assert.equal((await call(db, `/api/account/playlists/${id}`, {
    method: 'PUT', body: { name: 'Stolen', expectedRevision: 0 }, session: b,
  })).response.status, 404);
  assert.equal((await call(db, `/api/account/playlists/${id}`, {
    method: 'DELETE', body: { expectedRevision: 0 }, session: b,
  })).response.status, 404);

  const added = await call(db, '/api/account/playlist-songs', {
    method: 'POST', body: { targets: [{ playlistId: id, expectedRevision: 0 }], songIds: ['song-1', 'song-2'] }, session: a,
  });
  assert.equal(added.body.data.outcome, 'applied');
  const reordered = await call(db, `/api/account/playlists/${id}/songs`, {
    method: 'PUT', body: { songIds: ['song-2', 'song-1'], expectedRevision: 1 },
  });
  assert.deepEqual(reordered.body.data.playlist.songs.map((song) => song.id), ['song-2', 'song-1']);
  const removed = await call(db, `/api/account/playlists/${id}/songs/song-2`, {
    method: 'DELETE', body: { expectedRevision: 2 },
  });
  assert.deepEqual(removed.body.data.playlist.songs.map((song) => song.id), ['song-1']);
  const stale = await call(db, `/api/account/playlists/${id}`, {
    method: 'PUT', body: { name: 'Stale', expectedRevision: 0 },
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.body.data.playlist.revision, 3);
  const favoriteId = listedA.body.data.playlists[0].id;
  const favoriteDeletion = await call(db, `/api/account/playlists/${favoriteId}`, {
    method: 'DELETE', body: { expectedRevision: 0 },
  });
  assert.equal(favoriteDeletion.body.error, 'FAVORITE_DELETE_FORBIDDEN');
  assert.equal(db.database.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('collection has a fixed identity while star and assistant song operations remain available', async () => {
  const db = createDb();
  const listed = await call(db, '/api/account/playlists');
  const favorite = listed.body.data.playlists[0];
  assert.equal(favorite.name, '我的收藏');
  db.database.prepare('UPDATE Member_Playlists SET name = ?, description = ? WHERE id = ?')
    .run('旧名称', '旧简介', favorite.id);
  const detail = await call(db, `/api/account/playlists/${favorite.id}`);
  assert.equal(detail.body.data.playlist.name, '我的收藏');
  assert.equal(detail.body.data.playlist.description, '');
  const update = await call(db, `/api/account/playlists/${favorite.id}`, {
    method: 'PUT', body: { name: '其他名称', expectedRevision: 0 },
  });
  assert.equal(update.response.status, 409);
  assert.equal(update.body.error, 'FAVORITE_METADATA_FORBIDDEN');
  const added = await call(db, '/api/account/playlist-songs', {
    method: 'POST', body: { targets: [{ playlistId: favorite.id, expectedRevision: 0 }], songIds: ['song-1', 'song-2'] },
  });
  assert.equal(added.body.data.outcome, 'applied');
  const reordered = await call(db, `/api/account/playlists/${favorite.id}/songs`, {
    method: 'PUT', body: { songIds: ['song-2', 'song-1'], expectedRevision: 1 },
  });
  assert.deepEqual(reordered.body.data.playlist.songs.map((song) => song.id), ['song-2', 'song-1']);
  const removed = await call(db, `/api/account/playlists/${favorite.id}/songs/song-2`, {
    method: 'DELETE', body: { expectedRevision: 2 },
  });
  assert.deepEqual(removed.body.data.playlist.songs.map((song) => song.id), ['song-1']);
  db.database.exec(readFileSync(new URL('../../db/migrations-flaretune/0005_collection_identity.sql', import.meta.url), 'utf8'));
  assert.deepEqual({ ...db.database.prepare('SELECT name, description FROM Member_Playlists WHERE id = ?').get(favorite.id) },
    { name: '我的收藏', description: '' });
});

test('deleting a populated playlist reports success when D1 counts cascaded song rows', async () => {
  const db = createDb();
  db.reportCascadeChanges = true;
  const created = (await call(db, '/api/account/playlists', {
    method: 'POST', body: { name: 'Temporary' },
  })).body.data.playlist;
  const added = await call(db, '/api/account/playlist-songs', {
    method: 'POST', body: { targets: [{ playlistId: created.id, expectedRevision: 0 }], songIds: ['song-1'] },
  });
  assert.equal(added.body.data.outcome, 'applied');
  const stale = await call(db, `/api/account/playlists/${created.id}`, {
    method: 'DELETE', body: { expectedRevision: 0 },
  });
  assert.equal(stale.response.status, 409);
  const deleted = await call(db, `/api/account/playlists/${created.id}`, {
    method: 'DELETE', body: { expectedRevision: 1 },
  });
  assert.equal(deleted.response.status, 200);
  assert.equal(deleted.body.data.deletedPlaylistId, created.id);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS count FROM Member_Playlists WHERE id = ?').get(created.id).count, 0);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS count FROM Member_Playlist_Songs WHERE playlist_id = ?').get(created.id).count, 0);
});

test('a playlist revision changed after read still rejects delete when cascade counting is enabled', async () => {
  const db = createDb();
  db.reportCascadeChanges = true;
  const created = (await call(db, '/api/account/playlists', {
    method: 'POST', body: { name: 'Concurrent' },
  })).body.data.playlist;
  await call(db, '/api/account/playlist-songs', {
    method: 'POST', body: { targets: [{ playlistId: created.id, expectedRevision: 0 }], songIds: ['song-1'] },
  });
  db.beforePlaylistDelete = () => {
    db.database.prepare('UPDATE Member_Playlists SET revision = revision + 1 WHERE id = ?').run(created.id);
    db.beforePlaylistDelete = null;
  };
  const stale = await call(db, `/api/account/playlists/${created.id}`, {
    method: 'DELETE', body: { expectedRevision: 1 },
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.body.error, 'REVISION_CONFLICT');
  assert.equal(stale.body.data.playlist.revision, 2);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS count FROM Member_Playlists WHERE id = ?').get(created.id).count, 1);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS count FROM Member_Playlist_Songs WHERE playlist_id = ?').get(created.id).count, 1);
});

test('shelf ordering is account-owned and revision checked while visibility is retired', async () => {
  const db = createDb();
  const mine = (await call(db, '/api/account/playlists', { method: 'POST', body: { name: 'Mine' } })).body.data.playlist;
  const aShelf = (await call(db, '/api/account/playlist-shelf')).body.data.shelf;
  const aFavorite = (await call(db, '/api/account/playlists')).body.data.playlists[0];
  assert.deepEqual(aShelf.items, [
    { kind: 'member', id: aFavorite.id },
    { kind: 'member', id: mine.id },
  ]);
  const hidden = await call(db, '/api/account/playlist-shelf/visibility', {
    method: 'PUT', body: { playlistId: mine.id, hidden: true, expectedRevision: aShelf.revision },
  });
  assert.equal(hidden.response.status, 404);
  const sorted = await call(db, '/api/account/playlist-shelf', {
    method: 'PUT', body: { items: [...aShelf.items].reverse(), expectedRevision: aShelf.revision },
  });
  assert.equal(sorted.body.data.shelf.revision, aShelf.revision + 1);
  assert.equal(sorted.body.data.shelf.items[0].id, mine.id);
  assert.equal(Object.hasOwn(sorted.body.data.shelf.items[0], 'hidden'), false);
  const bShelf = (await call(db, '/api/account/playlist-shelf', {
    session: { accountId: 'account-b', mode: 'normal' },
  })).body.data.shelf;
  assert.notEqual(bShelf.items[0].id, aFavorite.id);
  assert.deepEqual(bShelf.items.slice(1), []);
  const stale = await call(db, '/api/account/playlist-shelf', {
    method: 'PUT', body: { items: aShelf.items, expectedRevision: aShelf.revision },
  });
  assert.equal(stale.response.status, 409);
  const invalid = await call(db, '/api/account/playlist-shelf', {
    method: 'PUT', body: { items: [], expectedRevision: aShelf.revision + 1 },
  });
  assert.equal(invalid.body.error, 'INVALID_BODY');
});

test('legacy system shelf entries are discarded while personal playlists remain sortable', async () => {
  const db = createDb();
  const mine = (await call(db, '/api/account/playlists', { method: 'POST', body: { name: 'Mine' } })).body.data.playlist;
  const initial = (await call(db, '/api/account/playlist-shelf')).body.data.shelf;
  db.database.prepare('UPDATE Member_Playlist_Shelf SET items_json = ?, revision = 7 WHERE account_id = ?')
    .run(JSON.stringify([
      { kind: 'system', id: 'system-b', hidden: true },
      { kind: 'system', id: 'system-a', hidden: false },
      { kind: 'member', id: mine.id, hidden: true },
    ]), 'account-a');

  const shelf = (await call(db, '/api/account/playlist-shelf')).body.data.shelf;
  assert.equal(shelf.revision, 8);
  assert.deepEqual(shelf.items, initial.items);
  const persisted = JSON.parse(db.database.prepare('SELECT items_json FROM Member_Playlist_Shelf WHERE account_id = ?').get('account-a').items_json);
  assert.deepEqual(persisted, shelf.items);
  const rejected = await call(db, '/api/account/playlist-shelf', {
    method: 'PUT', body: { items: shelf.items.map((item) => ({ ...item, hidden: true })), expectedRevision: 8 },
  });
  assert.equal(rejected.body.error, 'INVALID_BODY');
});

test('failed playlist batch rolls back compare-and-swap and rows', async () => {
  const db = createDb();
  const created = (await call(db, '/api/account/playlists', {
    method: 'POST', body: { name: 'Rollback' },
  })).body.data.playlist;
  db.failSql = /^INSERT INTO Member_Playlist_Songs/;
  const failed = await call(db, `/api/account/playlists/${created.id}/songs`, {
    method: 'PUT', body: { songIds: ['song-1'], expectedRevision: 0 },
  });
  assert.equal(failed.response.status, 503);
  assert.equal(db.database.prepare('SELECT revision FROM Member_Playlists WHERE id = ?').get(created.id).revision, 0);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS count FROM Member_Playlist_Songs WHERE playlist_id = ?').get(created.id).count, 0);
  db.failSql = null;
  const retry = await call(db, `/api/account/playlists/${created.id}/songs`, {
    method: 'PUT', body: { songIds: ['song-1'], expectedRevision: 0 },
  });
  assert.equal(retry.response.status, 200);
  assert.equal(retry.body.data.playlist.revision, 1);
});

test('concurrent revision change makes a stale reorder inert', async () => {
  const db = createDb();
  const created = (await call(db, '/api/account/playlists', {
    method: 'POST', body: { name: 'Race' },
  })).body.data.playlist;
  db.beforeBatch = () => {
    db.database.prepare('UPDATE Member_Playlists SET revision = 1 WHERE id = ?').run(created.id);
    db.beforeBatch = null;
  };
  const stale = await call(db, `/api/account/playlists/${created.id}/songs`, {
    method: 'PUT', body: { songIds: ['song-1'], expectedRevision: 0 },
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.body.error, 'REVISION_CONFLICT');
  assert.equal(db.database.prepare('SELECT revision FROM Member_Playlists WHERE id = ?').get(created.id).revision, 1);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS count FROM Member_Playlist_Songs WHERE playlist_id = ?').get(created.id).count, 0);
});

test('play event receipts and trigger-backed summaries are idempotent per account', async () => {
  const db = createDb();
  db.reportTriggerChanges = true;
  const event = { event_id: 'event-1', song_id: 'song-1', played_at: 123456 };
  const first = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [event, event] } });
  assert.equal(first.body.data.recorded, 1);
  assert.deepEqual(first.body.data.acceptedEventIds, ['event-1']);
  assert.equal((await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [event] } })).body.data.recorded, 0);
  const other = await call(db, '/api/account/play-stats', {
    method: 'POST', body: { events: [event] }, session: { accountId: 'account-b', mode: 'normal' },
    headers: { 'X-Arc-Account-Subject': 'account-a' },
  });
  assert.equal(other.body.data.recorded, 1);
  const statsA = (await call(db, '/api/account/play-stats')).body.data;
  const statsB = (await call(db, '/api/account/play-stats', {
    session: { accountId: 'account-b', mode: 'normal' },
  })).body.data;
  assert.equal(statsA.totalPlays, 1);
  assert.equal(statsB.totalPlays, 1);
  assert.equal(statsA.totalUniqueSongs, 1);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS count FROM Member_Play_Events').get().count, 2);
  const invalid = await call(db, '/api/account/play-stats', {
    method: 'POST', body: { events: [{ event_id: 'bad!', song_id: 'song-1', played_at: 1 }] },
  });
  assert.equal(invalid.response.status, 400);
});

test('quota taken between preflight and batch cannot acknowledge an unrecorded event', async () => {
  const db = createDb();
  const now = Date.now();
  db.database.prepare(`WITH RECURSIVE sequence(value) AS (
    SELECT 1 UNION ALL SELECT value + 1 FROM sequence WHERE value < ?
  ) INSERT INTO Member_Play_Events(account_id, event_id, song_id, played_at, received_at)
    SELECT 'account-a', 'seed-' || value, 'song-1', ?, ? FROM sequence`).run(9_998, now, now);
  db.beforeBatch = () => {
    db.beforeBatch = null;
    db.database.prepare(`INSERT INTO Member_Play_Events
      (account_id, event_id, song_id, played_at, received_at) VALUES (?, ?, ?, ?, ?)`)
      .run('account-a', 'competing-event', 'song-1', now, now);
  };
  const result = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [
    { event_id: 'new-1', song_id: 'song-1', played_at: now },
    { event_id: 'new-2', song_id: 'song-2', played_at: now },
  ] } });
  assert.equal(result.response.status, 429, 'the client must retain the batch for retry');
  assert.equal(db.database.prepare(`SELECT COUNT(*) AS count FROM Member_Play_Events
    WHERE account_id = 'account-a' AND event_id IN ('new-1', 'new-2')`).get().count, 0,
  'a failed batch must not consume the last quota slot');
});

test('a concurrent duplicate can conservatively reject a batch without false acknowledgment', async () => {
  const db = createDb();
  const now = Date.now();
  db.database.prepare(`WITH RECURSIVE sequence(value) AS (
    SELECT 1 UNION ALL SELECT value + 1 FROM sequence WHERE value < ?
  ) INSERT INTO Member_Play_Events(account_id, event_id, song_id, played_at, received_at)
    SELECT 'account-a', 'seed-' || value, 'song-1', ?, ? FROM sequence`).run(9_998, now, now);
  db.beforeBatch = () => {
    db.beforeBatch = null;
    db.database.prepare(`INSERT INTO Member_Play_Events
      (account_id, event_id, song_id, played_at, received_at) VALUES (?, ?, ?, ?, ?)`)
      .run('account-a', 'new-1', 'song-1', now, now);
  };
  const result = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [
    { event_id: 'new-1', song_id: 'song-1', played_at: now },
    { event_id: 'new-2', song_id: 'song-2', played_at: now },
  ] } });
  assert.equal(result.response.status, 429);
  assert.equal(db.database.prepare(`SELECT COUNT(*) AS count FROM Member_Play_Events
    WHERE account_id = 'account-a' AND event_id = 'new-2'`).get().count, 0);
  assert.equal(db.database.prepare(`SELECT COUNT(*) AS count FROM Member_Play_Events
    WHERE account_id = 'account-a' AND event_id = 'new-1'`).get().count, 1);
});

test('a song deleted after preflight is acknowledged as a no-op', async () => {
  const db = createDb();
  const now = Date.now();
  db.beforeBatch = () => {
    db.beforeBatch = null;
    db.database.prepare('DELETE FROM Songs WHERE id = ?').run('song-2');
  };
  const result = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [
    { event_id: 'deleted-song', song_id: 'song-2', played_at: now },
  ] } });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.recorded, 0);
  assert.deepEqual(result.body.data.acceptedEventIds, ['deleted-song']);
  assert.equal(db.database.prepare(`SELECT COUNT(*) AS count FROM Member_Play_Events
    WHERE account_id = 'account-a'`).get().count, 0);
});

for (const hotpaths of [true, false]) test(`last quota slot, duplicate and overflow stay correct (hotpaths=${hotpaths})`, async () => {
  const db = createDb({ hotpaths });
  const now = Date.now();
  db.database.prepare(`WITH RECURSIVE sequence(value) AS (
    SELECT 1 UNION ALL SELECT value + 1 FROM sequence WHERE value < ?
  ) INSERT INTO Member_Play_Events(account_id, event_id, song_id, played_at, received_at)
    SELECT 'account-a', 'seed-' || value, 'song-1', ?, ? FROM sequence`).run(9_999, now, now);
  const last = { event_id: 'last-slot', song_id: 'song-2', played_at: now };
  const accepted = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [last] } });
  assert.equal(accepted.response.status, 200);
  assert.equal(accepted.body.data.recorded, 1);
  assert.deepEqual(accepted.body.data.acceptedEventIds, ['last-slot']);
  const duplicate = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [last] } });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.body.data.recorded, 0);
  const rejected = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [
    { event_id: 'overflow', song_id: 'song-2', played_at: now },
  ] } });
  assert.equal(rejected.response.status, 429);
  assert.equal(db.database.prepare(`SELECT COUNT(*) AS count FROM Member_Play_Events
    WHERE account_id = 'account-a'`).get().count, 10_000);
  if (hotpaths) assert.equal(db.database.prepare(`SELECT receipt_count FROM Member_Play_Receipt_Counts
    WHERE account_id = 'account-a'`).get().receipt_count, 10_000);
});

test('an absent receipt counter is initialized from existing receipts before quota and cleanup', async () => {
  const db = createDb();
  const now = Date.now();
  db.database.prepare(`INSERT INTO Member_Play_Events VALUES ('account-a', 'old', 'song-1', ?, ?)`)
    .run(now, now - 31 * 86400_000);
  db.database.prepare(`INSERT INTO Member_Play_Events VALUES ('account-a', 'recent', 'song-1', ?, ?)`)
    .run(now, now);
  db.database.exec('DELETE FROM Member_Play_Receipt_Counts');
  const result = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [
    { event_id: 'new', song_id: 'song-2', played_at: now },
  ] } });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.recorded, 1);
  assert.equal(db.database.prepare(`SELECT receipt_count FROM Member_Play_Receipt_Counts
    WHERE account_id = 'account-a'`).get().receipt_count, 2);
  assert.equal(db.database.prepare(`SELECT COUNT(*) AS count FROM Member_Play_Events
    WHERE account_id = 'account-a'`).get().count, 2);
});

test('batch acknowledges existing receipts and absent songs without adding extra plays', async () => {
  const db = createDb();
  const at = Date.now();
  const existing = { event_id: 'existing', song_id: 'song-1', played_at: at };
  await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [existing] } });
  const events = [existing,
    { event_id: 'new-1', song_id: 'song-1', played_at: at },
    { event_id: 'new-2', song_id: 'song-2', played_at: at },
    { event_id: 'missing-song', song_id: 'removed-song', played_at: at }];
  const first = await call(db, '/api/account/play-stats', { method: 'POST', body: { events } });
  assert.equal(first.response.status, 200);
  assert.equal(first.body.data.recorded, 2);
  assert.deepEqual(first.body.data.acceptedEventIds, events.map((event) => event.event_id));
  const repeated = await call(db, '/api/account/play-stats', { method: 'POST', body: { events } });
  assert.equal(repeated.body.data.recorded, 0);
  assert.equal(db.database.prepare(`SELECT COUNT(*) AS count FROM Member_Play_Events
    WHERE account_id = 'account-a'`).get().count, 3);
  assert.equal(db.database.prepare(`SELECT play_count FROM Member_Song_Plays
    WHERE account_id = 'account-a' AND song_id = 'song-1'`).get().play_count, 2);
});

test('an unrelated batch write failure remains a storage error and leaves no plays', async () => {
  const db = createDb();
  db.failSql = /^INSERT INTO Member_Play_Events/;
  const event = { event_id: 'failed-write', song_id: 'song-1', played_at: Date.now() };
  const failed = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [event] } });
  assert.equal(failed.response.status, 503);
  assert.equal(db.database.prepare('SELECT COUNT(*) AS count FROM Member_Play_Events').get().count, 0);
  db.failSql = null;
  const retried = await call(db, '/api/account/play-stats', { method: 'POST', body: { events: [event] } });
  assert.equal(retried.body.data.recorded, 1);
});

test('play statistics retain song counts and return no retired frequent albums', async () => {
  const db = createDb();
  db.database.exec(`UPDATE Songs SET artist = 'Singer', album = 'Record', audio_url = '/media/song-1'
    WHERE id = 'song-1';
    UPDATE Songs SET artist = 'Singer', album = 'Record', audio_url = '/media/song-2'
    WHERE id = 'song-2';
    INSERT INTO Member_Song_Plays(account_id,song_id,play_count,last_played_at) VALUES
      ('account-a','song-1',3,100),('account-a','song-2',2,200),('account-b','song-2',9,300);`);
  const a = (await call(db, '/api/account/play-stats?limit=1')).body.data;
  const b = (await call(db, '/api/account/play-stats?limit=1', {
    session: { accountId: 'account-b', mode: 'normal' },
  })).body.data;
  assert.equal(a.songs.length, 1);
  assert.deepEqual(a.playCounts, { 'song-1': 3, 'song-2': 2 },
    'all account counts remain available when the displayed song list is limited');
  assert.deepEqual(b.playCounts, { 'song-2': 9 }, 'counts stay account-scoped');
  assert.equal(a.totalPlays, 5);
  assert.equal(a.totalUniqueSongs, 2);
  assert.deepEqual(a.topAlbums, []);
  assert.deepEqual(b.topAlbums, []);
});

test('statistics GET never runs retired album aggregation SQL', async () => {
  const db = createDb();
  const queries = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { queries.push(sql); return prepare(sql); };
  const stats = await call(db, '/api/account/play-stats');
  assert.equal(stats.response.status, 200);
  assert.deepEqual(stats.body.data.topAlbums, []);
  assert.equal(queries.length, 2, 'only top songs and per-song counts are queried');
});
