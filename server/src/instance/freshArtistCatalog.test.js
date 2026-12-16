import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { readArtistCatalog, withLinkedArtistCards } from './freshArtistCatalog.js';
import { registerVisitedYouTubeArtist, withStoredYouTubeArtwork } from './freshVisitedArtists.js';

const local = 'art_loc_phoenix';
const remote = 'art_youtube_UCphoenix';
const stamp = '2026-01-01T00:00:00.000Z';
const phoenix = { id: remote, sourceId: 'UCphoenix', source: 'youtube', name: '鳳凰傳奇' };

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, created_at, updated_at)
    VALUES (?, 'local', ?, '凤凰传奇', ?, ?)`).run(local, local, stamp, stamp);
  const db = { prepare: sql => ({ bind: (...args) => ({
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; },
    async run() { return sqlite.prepare(sql).run(...args); },
  }) }), batch: statements => Promise.all(statements.map(statement => statement.all())) };
  const link = () => sqlite.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES ('catalog.artistLinks', ?, 1, ?, 'fixture')`).run(JSON.stringify({ [remote]: local }), stamp);
  const activate = () => sqlite.prepare(`UPDATE extensions SET enabled = 1, status = 'ready', epoch = 'test' WHERE id = 'youtube'`).run();
  return { sqlite, context: { db, env: {} }, link, activate };
}

test('preview and search only read, and a visited artist is registered by verified source identity and epoch', async t => {
  const { sqlite, context, activate } = fixture(t);
  activate();
  const results = { artists: [phoenix, { id: local, source: 'local', name: '凤凰传奇' }] };
  assert.deepEqual(await withStoredYouTubeArtwork(context.db, results), results);
  assert.deepEqual(await withLinkedArtistCards(context, results), results);
  await registerVisitedYouTubeArtist(context, phoenix, 'old');
  await registerVisitedYouTubeArtist(context, { ...phoenix, sourceId: 'UCother' }, 'test');
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM artists WHERE source = 'youtube'`).get().n, 0);
  await registerVisitedYouTubeArtist(context, phoenix, 'test');
  await registerVisitedYouTubeArtist(context, phoenix, 'test');
  const row = sqlite.prepare('SELECT id, source_id, name FROM artists WHERE id = ?').get(remote);
  assert.deepEqual({ ...row }, { id: remote, source_id: 'UCphoenix', name: '鳳凰傳奇' });
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM artists WHERE source = 'youtube'`).get().n, 1);
  sqlite.prepare(`UPDATE artists SET cover_ref = 'cover/0123456789abcdef.jpg' WHERE id = ?`).run(remote);
  const displayed = await withStoredYouTubeArtwork(context.db, results);
  assert.equal(displayed.artists[0].coverUrl, '/media/covers/0123456789abcdef.jpg');
});

test('large artist groups bound external reads and preserve deferred profiles across opaque cursors', async t => {
  const { context, sqlite } = fixture(t);
  const ids = Array.from({ length: 9 }, (_, n) => remote + n);
  const insert = sqlite.prepare("INSERT INTO artists(id,source,source_id,name,created_at,updated_at) VALUES(?,'youtube',?,?,?,?)");
  for (const id of ids) insert.run(id, id.slice(12), 'Alias', stamp, stamp);
  sqlite.prepare("INSERT INTO instance_settings(key,value_json,revision,updated_at) VALUES ('catalog.artistLinks', ?, 2, ?)")
    .run(JSON.stringify(Object.fromEntries(ids.map(id => [id, local]))), stamp);
  const calls = [];
  const provider = { async getArtist(_ctx, id, page) {
    calls.push(id);
    return { id, source: 'youtube', tracks: [{ id: id + (page.cursor || '') }], nextCursor: page.cursor ? null : '1' };
  } };
  const open = cursor => readArtistCatalog(context, local, { cursor }, {
    visit: false, registry: { get: () => provider }, loadRequested: async () => ({ source: 'local', id: local, tracks: [{ id: 'here' }] }),
  });
  const seen = [];
  let cursor = null;
  do {
    calls.length = 0;
    const page = await open(cursor);
    assert.ok(calls.length <= 3);
    seen.push(...page.tracks.map(item => item.id));
    cursor = page.nextCursor;
    assert.ok(seen.length <= 19);
  } while (cursor);
  assert.equal(new Set(seen).size, 19);
  const stale = (await open(null)).nextCursor;
  sqlite.exec("UPDATE instance_settings SET revision=3 WHERE key='catalog.artistLinks'");
  await assert.rejects(open(stale), { status: 409 });
});

test('confirmed links collapse all-source cards and combine original works under either detail URL', async t => {
  const { context, link, activate } = fixture(t);
  activate();
  await registerVisitedYouTubeArtist(context, phoenix, 'test');
  link();
  const localProfile = { id: local, source: 'local', tracks: [{ id: 'song-local' }], albums: [{ id: 'album-local' }] };
  const remoteProfile = { ...phoenix, tracks: [{ id: 'song-remote' }], albums: [{ id: 'album-remote' }], nextCursor: '20' };
  const data = { artists: [phoenix, localProfile] };
  const merged = await withLinkedArtistCards(context, data);
  assert.deepEqual(merged.artists.map(artist => artist.id), [local]);
  assert.equal(merged.artists[0].merged, true);
  assert.deepEqual((await withLinkedArtistCards(context, { artists: [phoenix] }, 'youtube')).artists.map(artist => [artist.id, artist.canonicalArtistId, artist.merged]), [[remote, local, true]]);

  let remoteAvailable = true;
  const provider = { local: { getArtist: async () => localProfile }, youtube: { getArtist: async (_context, _id, { cursor }) => {
    if (!remoteAvailable) throw Object.assign(new Error('Temporarily disabled'), { code: 'SOURCE_DISABLED' });
    return cursor ? { ...remoteProfile, tracks: [{ id: 'song-remote-continued' }], nextCursor: null } : remoteProfile;
  } } };
  const open = (id, options = {}, visit = true) => readArtistCatalog(context, id, options, {
    registry: { get: source => provider[source] }, visit,
    loadRequested: page => provider[id === local ? 'local' : 'youtube'].getArtist(context, id, page),
  });
  const detail = await open(remote);
  assert.equal(detail.id, remote);
  assert.equal(detail.canonicalArtistId, local);
  assert.deepEqual(detail.artistAliases.map(artist => artist.id), [local, remote]);
  assert.deepEqual(detail.tracks.map(song => song.id), ['song-local', 'song-remote']);
  assert.deepEqual(detail.albums.map(album => album.id), ['album-local', 'album-remote']);
  const subsequent = await open(remote, { cursor: detail.nextCursor }, false);
  assert.deepEqual(subsequent.tracks.map(song => song.id), ['song-remote-continued']);
  await assert.rejects(open(remote, { cursor: 'group_invalid' }, false), { status: 400 });
  assert.equal((await open(remote, { limit: '1' }, false)).canonicalArtistId, undefined);

  remoteAvailable = false;
  const degraded = await open(remote);
  assert.deepEqual(degraded.tracks.map(song => song.id), ['song-local']);
  assert.deepEqual(degraded.sourceWarnings, [{ source: 'youtube', code: 'SOURCE_DISABLED' }]);
});
