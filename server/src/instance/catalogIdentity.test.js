import test from 'node:test';
import assert from 'node:assert/strict';
import { freshApi } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { originalAudioLanguage } from '../sources/youtube/audioLanguage.js';
import { reconcileCatalog } from './catalogArchiveAdmin.js';
import { searchCatalog } from './catalogSearch.js';
import { projectCatalog } from './catalogProjection.js';
import { LocalSourceProvider } from '../sources/local/index.js';

const people = 'admin/catalog/artists';
const albums = 'admin/catalog/albums';
const songs = 'admin/catalog/tracks/';
const pin = (user, entity, action = 'add') => user('account/library', 'PUT', {
  action, item: { kind: entity.id.startsWith('alb_') ? 'album' : 'artist', id: entity.id },
});

test('catalog editing keeps identity, ordered collaborators, explicit edition, covers and manual overrides', async t => {
  const { db, admin, member, limited } = await freshApi(t);
  const local = new LocalSourceProvider();
  const add = async data => (await local.createTrackIdempotent({ db }, data)).track;
  await member(people, 'POST', { name: 'new' }, 403);
  await limited(albums, 'GET', undefined, 403);
  const a = await admin(people, 'POST', { name: '周杰伦' }, 201);
  const b = await admin(people, 'POST', { name: '周杰伦' }, 201);
  const c = await admin(people, 'POST', { name: '合唱者' }, 201);
  const unresolved = await add({ title: '同名待确认', artist: '周杰伦', album: '同名' });
  assert.equal(unresolved.artistId, null);
  assert.equal(unresolved.artist, a.name);
  assert.equal(unresolved.albumId, null);
  const artist = await admin(people + '/' + a.id, 'PATCH', {
    expectedUpdatedAt: a.updatedAt, defaultForName: true, displayName: 'Jay Chou', aliases: ['周董', '周杰倫'],
  });
  assert.equal(artist.name, 'Jay Chou');
  assert.equal(artist.originalName, '周杰伦');
  assert.equal((await admin(people + '?q=周董')).artists[0].id, a.id);
  await admin(people + '/' + a.id, 'PATCH', { expectedUpdatedAt: a.updatedAt, displayName: 'Lost' }, 409);
  const first = await add({ title: '七里香', artist: '周杰伦', album: '七里香', year: 2004, coverRef: 'cover/0011223344556677.jpg' });
  assert.equal(first.artistId, a.id);
  const duet = await add({ title: '合唱', artistIds: [c.id, a.id], albumArtistId: a.id, album: '七里香', year: 2004 });
  const second = await add({ title: '另一版', artist: '周杰伦', album: '七里香', year: 2024 });
  assert.equal(first.albumId, duet.albumId);
  assert.equal(first.albumId, second.albumId);
  assert.equal((await add({ title: '年份不明', artist: '周杰伦', album: '七里香' })).albumId, first.albumId);
  const manual = await admin(albums, 'POST', { title: '七里香 别版', artistId: a.id, year: 2024 }, 201);
  assert.notEqual(manual.id, first.albumId);
  const release = await admin(albums + '/' + first.albumId);
  await pin(member, release);
  await admin(albums + '/' + first.albumId, 'PATCH', { expectedUpdatedAt: release.updatedAt, displayName: '七里香 2004' });
  const before = await admin(songs + duet.id);
  assert.equal(before.artist, '合唱者 / Jay Chou');
  assert.equal(before.album, '七里香 2004');
  assert.equal((await member('account/library')).items.find(i => i.id === release.id).title, before.album);
  assert.equal((await member('artists/' + a.id)).tracks.some(track => track.id === duet.id), true);
  assert.equal((await member('artists/' + c.id)).tracks.some(track => track.id === duet.id), true);
  const after = await admin(songs + duet.id, 'PUT', { expectedUpdatedAt: before.updatedAt, artistIds: [c.id, b.id] });
  assert.deepEqual(after.creditedArtists.map(p => p.id), [c.id, b.id]);
  assert.equal(after.albumId, first.albumId);
  assert.equal((await member('artists/' + a.id)).tracks.some(track => track.id === duet.id), false);
  await admin(songs + duet.id, 'PUT', { expectedUpdatedAt: before.updatedAt, artistIds: [a.id] }, 409);
  await admin(songs + duet.id, 'PUT', { expectedUpdatedAt: after.updatedAt, artistIds: [c.id, c.id] }, 400);
  const edited = await admin(songs + first.id, 'PUT', { expectedUpdatedAt: first.updatedAt, albumId: manual.id });
  assert.equal(edited.coverUrl, first.coverUrl);
  assert.equal(edited.title, '七里香');
  assert.equal(edited.albumId, manual.id);
  const cleared = await admin(songs + first.id, 'PUT', { expectedUpdatedAt: edited.updatedAt, albumId: null });
  assert.equal(cleared.albumId, null);
  assert.equal(cleared.album, '');
  const album = await member('albums/' + release.id);
  assert.equal(album.title, '七里香 2004');
  assert.equal(album.artist, 'Jay Chou');
  assert.equal(album.coverUrl, first.coverUrl);
  assert.equal((await member('tracks/search?q=七里香%202004')).albums[0].id, first.albumId);
  assert.equal((await admin('admin/extensions')).extensions.find(s => s.id === 'local').capabilities.stream, true);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('local albums classify deterministically by title and album artist across years and collaborators', async t => {
  const { db, admin } = await freshApi(t);
  const provider = new LocalSourceProvider();
  const add = async payload => (await provider.createTrackIdempotent({ db }, payload)).track;
  const person = await admin(people, 'POST', { name: 'Person' }, 201);
  const guest = await admin(people, 'POST', { name: 'Guest' }, 201);
  const unknown = await add({ title: 'Old tags', artist: 'Person', album: 'Edition' });
  const first = await add({ title: 'Early', artist: 'Person', album: 'Edition', year: 1999 });
  const later = await add({ title: 'Later', artist: 'Person', album: 'Edition', year: 2024 });
  const duet = await add({ title: 'Duet', artistIds: [guest.id, person.id], albumArtistId: person.id, album: 'Edition' });
  assert.ok(first.albumId);
  assert.equal(unknown.albumId, first.albumId);
  assert.equal(later.albumId, first.albumId);
  assert.equal(duet.albumId, first.albumId);
  assert.equal(new Set([unknown.albumId, first.albumId, later.albumId, duet.albumId]).size, 1);
  const otherArtist = await add({ title: 'Another release', artist: 'Someone Else', album: 'Edition' });
  assert.ok(otherArtist.albumId);
  assert.notEqual(otherArtist.albumId, first.albumId);
  const otherAlbumArtist = await add({ title: 'Split billing', artist: 'Person', albumArtistId: guest.id, album: 'Edition' });
  assert.ok(otherAlbumArtist.albumId);
  assert.notEqual(otherAlbumArtist.albumId, first.albumId);
  const manual = await admin(albums, 'POST', { title: 'Edition', artistId: person.id, year: 1999 }, 201);
  assert.notEqual(manual.id, first.albumId);
  assert.equal((await add({ title: 'After manual entry', artist: 'Person', album: 'Edition' })).albumId, first.albumId);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('partial artist queries carry one canonical hit across pages and do not lose an unrelated hit', async t => {
  const { admin, member } = await freshApi(t);
  const create = name => admin(people, 'POST', { name }, 201);
  const main = await create('Jay Chou');
  const others = [await create('Jay Chen'), await create('Jay Chinese')];
  for (let i = 0; i < 8; i++) others.push(await create('Jay Concert ' + i));
  const unrelated = await create('Jay Wong');
  let joinedGroupId = null;
  const join = async (id, target, revision) => {
    if (target === null) {
      return member(`artist-groups/${joinedGroupId}/members/${id}`, 'DELETE', { expectedRevision: revision });
    }
    if (joinedGroupId) {
      return member(`artist-groups/${joinedGroupId}/members`, 'POST', { expectedRevision: revision, artistId: id }, 201);
    }
    const created = await member('artist-groups', 'POST', {
      expectedRevision: revision, memberIds: [target, id],
    }, 201);
    joinedGroupId = created.group.id;
    return created;
  };
  for (const [i, other] of others.entries()) await join(other.id, main.id, i);
  const get = (cursor, source, status = 200) => member('tracks/search?' + new URLSearchParams({
    q: 'Jay', type: 'artists', limit: 1, ...(source && { source }), ...(cursor && { cursor }),
  }), 'GET', undefined, status);
  for (const source of [null, 'local']) {
    const first = await get(null, source);
    const groupId = first.artists[0].canonicalArtistId;
    assert.match(groupId, /^art_grp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    if (!source) assert.equal(first.artists[0].id, groupId);
    assert.ok(first.nextCursor);
    const next = await get(first.nextCursor, source);
    assert.deepEqual(next.artists.map(a => a.id), [unrelated.id]);
    assert.equal(next.nextCursor, null);
  }
  const old = await get(null);
  await join(others[0].id, null, others.length);
  await get(old.nextCursor, null, 409);
  assert.equal((await get(null)).artists[0].id, others[0].id);
});

test('renamed artist group custom names are searchable by prefix and substring', async t => {
  const { admin, member } = await freshApi(t);
  const a = await admin(people, 'POST', { name: 'Alpha Member' }, 201);
  const b = await admin(people, 'POST', { name: 'Beta Member' }, 201);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id], name: '原始组合名',
  }, 201);
  const groupId = created.group.id;
  const renamed = await member(`artist-groups/${groupId}`, 'PATCH', {
    expectedRevision: 1, name: 'Phoenix 星尘乐队',
  });
  assert.equal(renamed.revision, 2);
  const search = async q => (await member('tracks/search?' + new URLSearchParams({ q, type: 'artists' }))).artists;
  const prefix = await search('Pho');
  assert.ok(prefix.some(artist => artist.id === groupId && artist.name === 'Phoenix 星尘乐队'), JSON.stringify(prefix));
  const substring = await search('乐队');
  assert.ok(substring.some(artist => artist.id === groupId && artist.name === 'Phoenix 星尘乐队'), JSON.stringify(substring));
  const old = await search('原始组合名');
  assert.ok(!old.some(artist => artist.id === groupId), 'renamed group should not match the old name');
});

test('exact matches page by kind without an identity cut-off or duplicates from FTS', async t => {
  const { db, admin, member } = await freshApi(t);
  const local = new LocalSourceProvider();
  const person = await admin(people, 'POST', { name: 'Pine', aliases: ['Evergreen'] }, 201);
  const { track } = await local.createTrackIdempotent({ db }, { title: 'Forest', artistIds: [person.id] });
  const all = async (type, source) => {
    const result = { tracks: [], albums: [], artists: [] };
    let cursor = null;
    let pages = 0;
    do {
      const args = new URLSearchParams({ type, q: 'Evergreen', limit: 23, ...(cursor && { cursor }), ...(source && { source }) });
      const page = await member('tracks/search?' + args);
      for (const key of Object.keys(result)) {
        assert.ok(page[key].length <= 23);
        result[key].push(...page[key].map(x => x.id));
      }
      cursor = page.nextCursor;
      assert.ok(++pages < 20);
    } while (cursor);
    return result;
  };

  db.sqlite.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 128)
    INSERT INTO albums (id, source, source_id, title, title_norm, created_at, updated_at)
    SELECT 'alb_loc_edition' || n, 'local', 'edition' || n, 'Evergreen', 'evergreen', '2026', '2026' FROM seq`);
  assert.deepEqual((await all('artists')).artists, [person.id]);
  assert.deepEqual((await all('tracks', 'local')).tracks, [track.id]);
  db.sqlite.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 128)
    INSERT INTO artists (id, source, source_id, name, name_norm, created_at, updated_at)
    SELECT 'art_loc_person' || n, 'local', 'person' || n, 'Guest' || n, 'guest' || n, '2026', '2026' FROM seq;
    INSERT INTO catalog_aliases (kind, entity_id, name, normalized)
    SELECT 'artist', id, 'Evergreen', 'evergreen' FROM artists WHERE source_id GLOB 'person*'`);
  const check = (ids, size) => {
    assert.equal(ids.length, size);
    assert.equal(new Set(ids).size, size);
  };
  check((await all('artists', 'local')).artists, 129);
  const mixed = await all('all');
  check(mixed.artists, 129);
  check(mixed.albums, 128);
  assert.deepEqual(mixed.tracks, [track.id]);

  await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [person.id, 'art_loc_person1'],
  }, 201);
  const scoped = await all('all', 'local');
  check(scoped.artists, 128);
  assert.ok(scoped.artists.includes(person.id));
  assert.ok(!scoped.artists.includes('art_loc_person1'));
  check(scoped.albums, 128);
});

test('alias search pages are read-only, group pins are reversible per account and explicit unpin survives split', async t => {
  const { db, admin, member } = await freshApi(t);
  const local = new LocalSourceProvider();
  const a = await admin(people, 'POST', { name: '周杰伦', aliases: ['周董'] }, 201);
  const b = await admin(people, 'POST', { name: '周杰倫' }, 201);
  const c = await admin(people, 'POST', { name: 'Jay Chou' }, 201);
  const d = await admin(people, 'POST', { name: '同名不同人' }, 201);
  const expected = [];
  for (let i = 0; i < 9; i++) {
    const { track } = await local.createTrackIdempotent({ db }, { title: 'song ' + i, artistIds: [[a, b, c][i % 3].id] });
    expected.push(track.id);
  }
  for (const p of [b, d, c]) await pin(admin, p);
  for (const p of [c, a]) await pin(member, p);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id],
  }, 201);
  await member(`artist-groups/${created.group.id}/members`, 'POST', { expectedRevision: 1, artistId: c.id }, 201);
  const merge = (id, primary, version) => primary === null
    ? member(`artist-groups/${created.group.id}/members/${id}`, 'DELETE', { expectedRevision: version })
    : Promise.reject(new Error('only unlink is used'));
  const old = await member('artists/' + b.id);
  assert.equal(old.id, b.id);
  const groupId = old.canonicalArtistId;
  assert.match(groupId, /^art_grp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  assert.equal(old.name, a.name);
  assert.equal(old.tracks.length, 9);
  const initialWrites = db.sqlite.prepare('SELECT total_changes() AS n').get().n;
  for (const q of ['周董', '周杰倫', 'Jay Chou', '周杰伦']) {
    let cursor = null;
    const tracks = [];
    const found = [];
    let pages = 0;
    do {
      const args = new URLSearchParams({ q, limit: 4, ...(cursor && { cursor }) });
      const result = await member('tracks/search?' + args);
      assert.ok(result.tracks.length <= 4);
      tracks.push(...result.tracks.map(track => track.id));
      found.push(...result.artists.map(artist => artist.id));
      cursor = result.nextCursor;
      assert.ok(++pages <= 8);
    } while (cursor);
    assert.deepEqual(found, [groupId], q);
    assert.deepEqual(tracks.sort(), [...expected].sort(), q);
  }
  assert.equal(db.sqlite.prepare('SELECT total_changes() AS n').get().n, initialWrites);
  const pins = async user => (await user('account/library')).items.filter(i => i.kind === 'artist').map(i => i.id);
  // Member pins stay distinct from each other and from a group pin.
  assert.deepEqual(await pins(admin), [b.id, d.id, c.id]);
  assert.deepEqual(await pins(member), [c.id, a.id]);
  const current = await admin('account/library');
  const withAnchor = await pin(admin, a);
  assert.equal(withAnchor.revision, current.revision + 1);
  await admin('account/library', 'PUT', { expectedRevision: withAnchor.revision,
    items: [...withAnchor.items].reverse().map(({ kind, id }) => ({ kind, id })) });
  await pin(member, c, 'remove');
  await pin(member, a, 'remove');
  await merge(b.id, null, 2);
  await merge(c.id, null, 3);
  assert.deepEqual(await pins(admin), [a.id, c.id, d.id, b.id]);
  assert.deepEqual(await pins(member), []);
  assert.equal((await member('tracks/' + expected[1])).artistId, b.id);
});

test('per-request search cards agree with a fresh projection for merged duets, editions and stale live names', async t => {
  const { db, admin, member } = await freshApi(t);
  const main = await admin(people, 'POST', { name: 'Jay Chou', displayName: '周杰伦', aliases: ['周董'] }, 201);
  const partner = await admin(people, 'POST', { name: 'Co-singer' }, 201);
  const album = await admin(albums, 'POST', { title: '七里香', displayName: '七里香 2004', year: 2004, artistId: main.id }, 201);
  const other = await admin(albums, 'POST', { title: '七里香', year: 2024, artistId: partner.id }, 201);
  const local = new LocalSourceProvider();
  const { track } = await local.createTrackIdempotent({ db }, {
    title: '合唱', artistIds: [partner.id, main.id], albumId: album.id,
  });
  await local.createTrackIdempotent({ db }, { title: '新版本', artistIds: [main.id], albumId: other.id });
  db.sqlite.exec(`
    INSERT INTO artists(id,source,source_id,name,name_norm,created_at,updated_at)
      VALUES ('art_youtube_UCJay','youtube','UCJay','周杰倫','周杰倫','2026','2026'),
             ('art_youtube_UCTwo','youtube','UCTwo','Saved second','saved second','2026','2026');
    INSERT INTO albums(id,source,source_id,title,title_norm,artist_id,created_at,updated_at)
      VALUES ('alb_youtube_remote','youtube','remote','Saved album','saved album','art_youtube_UCJay','2026','2026')`);
  await member('artist-groups', 'POST', { expectedRevision: 0, memberIds: [main.id, 'art_youtube_UCJay'] }, 201);
  const remote = { searchAll: async () => ({
    artists: [{ id: 'art_youtube_UCTwo', name: 'Stale name', source: 'youtube' }],
    albums: [{ id: 'alb_youtube_remote', title: 'Stale title', source: 'youtube' }],
    tracks: [{ id: 'trk_youtube_aBcdEfghiJK', source: 'youtube', artistId: 'art_youtube_UCJay',
      artist: 'Old name', albumId: 'alb_youtube_remote', album: 'Old title' }],
    nextCursor: null, sourceWarnings: [],
  }) };
  for (const query of ['周董', '七里香', 'Saved second']) {
    const { data, links, cards } = await searchCatalog({ db }, remote, { query, type: 'all' });
    const expected = await projectCatalog(db, data, { links });
    const projected = await projectCatalog(db, data, { links, cards });
    assert.deepEqual(projected, expected);
    assert.equal(projected.artists.find(a => a.id === 'art_youtube_UCTwo').name, 'Saved second');
    const live = projected.tracks.find(t => t.source === 'youtube');
    assert.equal(live.artist, '周杰伦');
    assert.equal(live.album, 'Saved album');
    if (query === 'Saved second') continue;
    const duet = projected.tracks.find(t => t.id === track.id);
    assert.equal(duet.album, '七里香 2004');
    assert.equal(duet.artist, 'Co-singer / 周杰伦');
    if (query === '七里香') assert.equal(projected.albums.find(a => a.id === other.id).artist, 'Co-singer');
  }
});

test('stored exact names exclude the same provider items but keep other live recordings and editions', async t => {
  const { db, env } = await freshApi(t);
  db.sqlite.exec(`
    INSERT INTO artists(id,source,source_id,name,name_norm,created_at,updated_at)
      VALUES ('art_youtube_UCSinger','youtube','UCSinger','Singer','singer','2026','2026');
    INSERT INTO albums(id,source,source_id,title,title_norm,created_at,updated_at)
      VALUES ('alb_youtube_Singer','youtube','Singer','Singer','singer','2026','2026');
    INSERT INTO tracks(id,source,source_id,title,artist_id,created_at,updated_at,source_verified_at,cataloged_at)
      VALUES ('trk_youtube_aBcDefGhijk','youtube','aBcDefGhijk','Concert','art_youtube_UCSinger','2026','2026','2026','2026')`);
  const rows = (...ids) => ids.map(id => ({ id, source: 'youtube' }));
  const registry = { searchAll: async () => ({
    artists: rows('art_youtube_UCSinger', 'art_youtube_UCFriend'),
    tracks: rows('trk_youtube_aBcDefGhijk', 'trk_youtube_QBcDefGhijk'),
    albums: rows('alb_youtube_Singer', 'alb_youtube_Remix'),
    nextCursor: null, sourceWarnings: [],
  }) };
  const { data } = await searchCatalog({ db, env }, registry, { query: 'Singer', type: 'all', source: 'youtube' });
  assert.deepEqual(data.artists.map(a => a.id), ['art_youtube_UCSinger', 'art_youtube_UCFriend']);
  assert.deepEqual(data.tracks.map(t => t.id), ['trk_youtube_aBcDefGhijk', 'trk_youtube_QBcDefGhijk']);
  assert.deepEqual(data.albums.map(a => a.id), ['alb_youtube_Singer', 'alb_youtube_Remix']);
});

test('legacy YouTube catalog advances in small batches, honors manual corrections, and never imports a lyrics-only song', async t => {
  const { db, alice, admin, member, env } = await freshApi(t);
  const { sqlite } = db;
  const stamp = '2026-01-01T00:00:00.000Z';
  sqlite.exec("UPDATE extensions SET enabled=1,status='ready',epoch='valid' WHERE id='youtube'");
  const records = ['aBcDefGhijk', 'QBcDefGhijk', 'zBcDefGhijk'];
  const ids = records.map(value => 'trk_youtube_' + value);
  for (let i = 0; i < 3; i++) {
    sqlite.prepare(`INSERT INTO tracks(id,source,source_id,title,created_at,updated_at,source_verified_at,cataloged_at)
      VALUES (?, 'youtube', ?, 'Saved', ?, ?, ?, ?)`).run(ids[i], records[i], stamp, stamp, stamp, i < 2 ? stamp : null);
  }
  const path = songs + ids[0];
  await member(path, 'PUT', { expectedUpdatedAt: stamp, language: 'ja' }, 403);
  await admin(path, 'PUT', { expectedUpdatedAt: stamp, language: 'zh', mediaRef: 'Injected' }, 400);
  await admin(songs + ids[2], 'GET', undefined, 404);
  assert.equal((await admin(path, 'PUT', { expectedUpdatedAt: stamp, language: 'ja' })).language, 'ja');
  await admin(path, 'PUT', { expectedUpdatedAt: stamp, language: 'zh' }, 409);
  const before = await admin('admin/catalog/tracks?source=youtube&includeTotal=1&limit=1');
  assert.equal(before.total, 2);
  assert.ok(before.nextCursor);
  const ctx = { db, env, accountId: alice.accountId, session: { tokenHash: sqlite.prepare('SELECT token_hash FROM account_sessions WHERE account_id = ?')
    .get(alice.accountId).token_hash }, youtube: {
    async getStatus() { return { enabled: true, status: 'ready', epoch: 'valid' }; },
    async getTrack(_ctx, id) {
      return { id, mediaType: 'audio', availability: { status: 'available' }, source: 'youtube', sourceId: id.slice("trk_youtube_".length),
        title: 'Source title', language: 'en', artist: 'One / Unknown / Two',
        artists: [{ id: 'art_youtube_UCone', name: 'One' }, { name: 'Unknown' }, { id: 'art_youtube_UCtwo', name: 'Two' }] };
    },
  } };
  const first = await reconcileCatalog(ctx, { limit: 1, recoverSource: true });
  assert.ok(first.next);
  assert.equal(first.changed, 1);
  const second = await reconcileCatalog(ctx, { limit: 1, after: first.next, recoverSource: true });
  assert.equal(second.changed, 1);
  assert.equal(second.next, null);
  const all = await admin('admin/catalog/tracks?source=youtube');
  for (const row of all.tracks) {
    assert.equal(row.language, row.id === ids[0] ? 'ja' : 'en');
    assert.equal(row.title, 'Saved');
    assert.equal(row.artistId, 'art_youtube_UCone');
    assert.equal(row.artist, 'One / Unknown / Two');
  }
  assert.equal((await reconcileCatalog(ctx, { recoverSource: true })).changed, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM track_contributors').get().n, 2);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM artists').get().n, 2);
  assert.equal(sqlite.prepare('SELECT artist_id FROM tracks WHERE id = ?').get(ids[2]).artist_id, null);
  sqlite.exec("UPDATE extensions SET enabled=0,status='disabled' WHERE id='youtube'");
  // The compact history query must preserve verified multi-artist rows,
  // unknown contributors, manual labels and disabled-source availability.
  sqlite.prepare('INSERT INTO member_play_events VALUES (?,?,?,?,?)')
    .run(alice.accountId, 'before-disable', ids[0], stamp, stamp);
  const history = await admin('account/history');
  const heard = history.tracks.find(t => t.id === ids[0]);
  assert.equal(heard.artist, 'One / Unknown / Two');
  assert.equal(heard.language, 'ja');
  assert.equal(heard.artistId, 'art_youtube_UCone');
  assert.equal(heard.availability.status, 'source_disabled');
  assert.ok(!Object.hasOwn(heard, 'original_credits'));
  assert.ok(!Object.hasOwn(heard, 'metadata_json'));
  const result = await member('tracks/search?q=Two');
  assert.equal(result.tracks.length, 2);
  assert.equal(result.tracks.every(t => t.availability.status !== 'available'), true);
  await member('admin/catalog/reconcile', 'POST', {}, 403);
  await admin('admin/catalog/reconcile', 'POST', { limit: 7 }, 400);
});

test('only unambiguous original audio languages can label a track', () => {
  const audio = language => ({ has_audio: true, is_original: true, language });
  const parse = (...formats) => originalAudioLanguage({ streaming_data: { adaptive_formats: formats } });
  assert.equal(parse(audio('zh-Hant'), audio('zh-CN'), { ...audio('en'), is_dubbed: true }), 'zh');
  assert.equal(parse(audio('cmn-Hans')), 'zh');
  assert.equal(parse(audio('yue-HK')), 'yue');
  assert.equal(parse(audio('ar-EG'), audio('ar')), 'other');
  assert.equal(parse(audio('hi-IN')), 'other');
  assert.equal(parse(audio('ar'), audio('hi')), null);
  assert.equal(parse(audio('ko'), audio('es')), null);
  assert.equal(parse({ ...audio('fr'), has_text: true }, { ...audio('ja'), is_secondary: true }), null);
  assert.equal(parse(audio('und')), null);
  assert.equal(parse(audio('zxx')), null);
  assert.equal(parse(audio('mul')), null);
  assert.equal(parse(audio('qaa')), null);
});
