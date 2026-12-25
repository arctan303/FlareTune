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
  const db = { prepare: sql => {
    const run = args => ({
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      async run() { return sqlite.prepare(sql).run(...args); },
    });
    return { ...run([]), bind: (...args) => run(args) };
  }, batch: statements => Promise.all(statements.map(statement => statement.all())) };
  const link = (members, { name = '凤凰传奇', revision = 1 } = {}) => {
    const id = `art_grp_${crypto.randomUUID()}`;
    sqlite.prepare(`INSERT INTO artist_groups (id, name, name_norm, romanized_norm, search_grams,
      metadata_json, created_at, updated_at)
      VALUES (?, ?, ?, '', '', ?, ?, ?)`)
      .run(id, name, name, JSON.stringify({ aliases: [], anchorArtistId: members[0] }), stamp, stamp);
    const insert = sqlite.prepare(`INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
      VALUES (?, ?, ?, ?)`);
    members.forEach((member, index) => insert.run(id, member, index, stamp));
    sqlite.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
      VALUES ('catalog.artistGroups', '{}', ?, ?, 'fixture')
      ON CONFLICT(key) DO UPDATE SET revision = excluded.revision`).run(revision, stamp);
    return id;
  };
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
  const { context, sqlite, link } = fixture(t);
  const ids = Array.from({ length: 9 }, (_, n) => remote + n);
  const insert = sqlite.prepare("INSERT INTO artists(id,source,source_id,name,created_at,updated_at) VALUES(?,'youtube',?,?,?,?)");
  for (const id of ids) insert.run(id, id.slice(12), 'Alias', stamp, stamp);
  link([local, ...ids], { revision: 2 });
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
  sqlite.exec("UPDATE instance_settings SET revision=3 WHERE key='catalog.artistGroups'");
  await assert.rejects(open(stale), { status: 409 });
});

test('confirmed links collapse all-source cards and combine original works under either detail URL', async t => {
  const { context, link, activate } = fixture(t);
  activate();
  await registerVisitedYouTubeArtist(context, phoenix, 'test');
  const groupId = link([local, remote]);
  const localProfile = { id: local, source: 'local', tracks: [{ id: 'song-local' }], albums: [{ id: 'album-local' }] };
  const remoteProfile = { ...phoenix, tracks: [{ id: 'song-remote' }], albums: [{ id: 'album-remote' }], nextCursor: '20' };
  const data = { artists: [phoenix, localProfile] };
  const merged = await withLinkedArtistCards(context, data);
  assert.deepEqual(merged.artists.map(artist => artist.id), [groupId]);
  assert.equal(merged.artists[0].merged, true);
  assert.equal(merged.artists[0].name, '凤凰传奇');
  assert.deepEqual((await withLinkedArtistCards(context, { artists: [phoenix] }, 'youtube')).artists
    .map(artist => [artist.id, artist.canonicalArtistId, artist.merged]), [[remote, groupId, true]]);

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
  assert.equal(detail.canonicalArtistId, groupId);
  assert.equal(detail.name, '凤凰传奇');
  assert.deepEqual(detail.members.map(artist => artist.id), [local, remote]);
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

test('first page of a pure external group degrades source failures into warnings', async t => {
  const { context, sqlite, link, activate } = fixture(t);
  activate();
  await registerVisitedYouTubeArtist(context, phoenix, 'test');
  const ids = [remote, remote + '1', remote + '2', remote + '3'];
  const insert = sqlite.prepare("INSERT INTO artists(id,source,source_id,name,created_at,updated_at) VALUES(?,'youtube',?,?,?,?)");
  for (const id of ids.slice(1)) insert.run(id, id.slice(12), 'Alias', stamp, stamp);
  const groupId = link(ids, { revision: 1 });
  let failing = true;
  const provider = { async getArtist(_ctx, id, page) {
    if (failing) throw Object.assign(new Error('Temporarily disabled'), { code: 'SOURCE_DISABLED', status: 503 });
    return { id, source: 'youtube', tracks: [{ id: id + ':0' }], nextCursor: null };
  } };
  const open = (options = {}) => readArtistCatalog(context, groupId, options, {
    visit: false, registry: { get: () => provider }, loadRequested: async () => null,
  });
  const degraded = await open();
  assert.equal(degraded.id, groupId);
  assert.deepEqual(degraded.tracks, []);
  assert.deepEqual(degraded.albums, []);
  assert.ok(degraded.nextCursor, 'pending 4th healthy member keeps cursor alive even when first 3 fail');
  assert.equal(degraded.total, 0);
  assert.deepEqual(degraded.sourceWarnings, [{ source: 'youtube', code: 'SOURCE_DISABLED' }]);

  // When only the first 3 fail and the 4th is healthy, advancing cursor recovers the 4th member.
  const partialProvider = { async getArtist(_ctx, id) {
    if (ids.slice(0, 3).includes(id)) throw Object.assign(new Error('Temporarily disabled'), { code: 'SOURCE_DISABLED', status: 503 });
    return { id, source: 'youtube', tracks: [{ id: id + ':0' }], nextCursor: null };
  } };
  const openPartial = (options = {}) => readArtistCatalog(context, groupId, options, {
    visit: false, registry: { get: () => partialProvider }, loadRequested: async () => null,
  });
  const firstPartial = await openPartial();
  assert.equal(firstPartial.tracks.length, 0);
  assert.ok(firstPartial.nextCursor);
  const secondPartial = await openPartial({ cursor: firstPartial.nextCursor });
  assert.deepEqual(secondPartial.tracks.map(item => item.id), [ids[3] + ':0']);
  assert.equal(secondPartial.total, undefined, 'page 2+ omits total so page 1 total never regresses');

  failing = false;
  const first = await open();
  assert.equal(first.tracks.length, 3);
  assert.ok(first.nextCursor);
  failing = true;
  await assert.rejects(open({ cursor: first.nextCursor }), { code: 'SOURCE_DISABLED' });
});

test('group detail filters members by source with independent cursors and revision checks', async t => {
  const { context, sqlite, link } = fixture(t);
  const localTwo = 'art_loc_second';
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, created_at, updated_at)
    VALUES (?, 'local', ?, '凤凰传奇二', ?, ?)`).run(localTwo, localTwo, stamp, stamp);
  const ids = Array.from({ length: 5 }, (_, n) => 'art_youtube_p' + n);
  const kugou = 'art_kugou_k1';
  const insert = sqlite.prepare('INSERT INTO artists (id, source, source_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const id of ids) insert.run(id, 'youtube', id.slice(12), 'YT ' + id, stamp, stamp);
  insert.run(kugou, 'kugou', 'k1', 'KG', stamp, stamp);
  const groupId = link([local, localTwo, ...ids, kugou], { revision: 1 });
  const calls = [];
  const localProvider = { async getArtist(_ctx, id, page) {
    calls.push([id, null, page.localArtistIds?.length ?? 0]);
    return { id, source: 'local', tracks: [{ id: 'local-track' }] };
  } };
  const external = { async getArtist(_ctx, id, page) {
    const source = id.startsWith('art_youtube_') ? 'youtube' : 'kugou';
    calls.push([id, page.cursor || null, page.localArtistIds?.length ?? 0]);
    return { id, source, tracks: [{ id: id + ':' + (page.cursor || '0') }], nextCursor: page.cursor ? null : 'next-' + id };
  } };
  const registry = { get: source => source === 'local' ? localProvider : ['youtube', 'kugou'].includes(source) ? external : undefined };
  const open = options => readArtistCatalog(context, groupId, options, { visit: false, registry, loadRequested: async () => null });

  calls.length = 0;
  const first = await open({ source: 'youtube' });
  assert.deepEqual(first.tracks.map(track => track.id).sort(), ids.slice(0, 3).map(id => id + ':0'));
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([id, , localIds]) => id.startsWith('art_youtube_') && localIds === 0));
  assert.ok(first.nextCursor);

  calls.length = 0;
  const second = await open({ source: 'youtube', cursor: first.nextCursor });
  assert.deepEqual(second.tracks.map(track => track.id).sort(), ids.slice(0, 3).map(id => id + ':next-' + id));
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([id, cursor]) => cursor === 'next-' + id));
  assert.ok(second.nextCursor);

  calls.length = 0;
  const third = await open({ source: 'youtube', cursor: second.nextCursor });
  assert.deepEqual(third.tracks.map(track => track.id).sort(), ids.slice(3).map(id => id + ':0'));
  assert.equal(calls.length, 2);
  const fourth = await open({ source: 'youtube', cursor: third.nextCursor });
  assert.deepEqual(fourth.tracks.map(track => track.id).sort(), ids.slice(3).map(id => id + ':next-' + id));
  assert.equal(fourth.nextCursor, null);

  await assert.rejects(open({ source: 'local', cursor: first.nextCursor }), { status: 400 });
  await assert.rejects(open({ source: 'youtube', cursor: 'group_invalid' }), { status: 400 });

  calls.length = 0;
  const localOnly = await open({ source: 'local' });
  assert.deepEqual(localOnly.tracks.map(track => track.id), ['local-track']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], 2);
  assert.equal(localOnly.nextCursor, null);

  calls.length = 0;
  const kugouOnly = await open({ source: 'kugou' });
  assert.deepEqual(kugouOnly.tracks.map(track => track.id), [kugou + ':0']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], kugou);

  const empty = await open({ source: 'nonexistent' });
  assert.deepEqual(empty.tracks, []);
  assert.equal(empty.nextCursor, null);

  const stale = (await open({ source: 'youtube' })).nextCursor;
  sqlite.exec("UPDATE instance_settings SET revision=2 WHERE key='catalog.artistGroups'");
  await assert.rejects(open({ source: 'youtube', cursor: stale }), { status: 409 });
});

test('group artwork prioritizes group photo, then member photo with attribution, and never mismatches member photo on access', async t => {
  const { context, sqlite, link } = fixture(t);
  const kugouId = 'art_kugou_1';
  sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, cover_ref, metadata_json, created_at, updated_at)
    VALUES (?, 'kugou', '1', 'KG', 'cover/0123456789abcdef.jpg', '{}', ?, ?)`).run(kugouId, stamp, stamp);
  const localPhotoMeta = JSON.stringify({
    artistPhotos: { revision: 2, mode: 'manual', photo: { ref: 'current', source: 'commons', credit: 'Photographer A', license: 'CC BY 4.0', width: 1600, height: 900 } },
  });
  sqlite.prepare('UPDATE artists SET metadata_json = ? WHERE id = ?').run(localPhotoMeta, local);
  const groupId = link([kugouId, local], { revision: 1 });
  const provider = { async getArtist(_ctx, id) { return { id, source: id === local ? 'local' : 'kugou', tracks: [] }; } };
  const detail = await readArtistCatalog(context, kugouId, {}, {
    visit: false, registry: { get: () => provider }, loadRequested: async () => ({ id: kugouId, source: 'kugou', tracks: [] }),
  });
  assert.equal(detail.canonicalArtistId, groupId);
  assert.equal(detail.coverUrl, `/media/artist-photos/${local}?v=2`, 'member fixed photo takes precedence over source avatar');
  assert.equal(detail.photo?.credit, 'Photographer A', 'CC attribution is preserved on fallback');

  // If group itself has a photo, accessing by member ID must NOT leak member photo onto group cover.
  const groupPhotoMeta = JSON.stringify({
    aliases: [],
    artistPhotos: { revision: 1, mode: 'manual', photo: { ref: 'current', source: 'upload', width: 1600, height: 900 } },
  });
  sqlite.prepare('UPDATE artist_groups SET metadata_json = ? WHERE id = ?').run(groupPhotoMeta, groupId);
  const byLocal = await readArtistCatalog(context, local, {}, {
    visit: false, registry: { get: () => provider }, loadRequested: async () => ({ id: local, source: 'local', tracks: [] }),
  });
  assert.equal(byLocal.coverUrl, `/media/artist-photos/${groupId}?v=1`);
  assert.equal(byLocal.photo?.source, 'upload');
  assert.equal(byLocal.photo?.credit, undefined);
});
