import assert from 'node:assert/strict';
import test from 'node:test';
import { client, inspect, runtime, setupSecret, signIn } from './fresh-install-http-support.mjs';

const adminPassword = 'local-admin-fixture';
const memberPassword = 'local-member-fixture';
const temporaryPassword = 'local-temp-fixture';

test('language browse routes expose the same track-language membership in all three lists', { timeout: 30_000 }, async t => {
  const worker = await runtime(t);
  const call = client(worker);
  const setup = await inspect(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 200);
  await inspect(await call('/api/auth/setup', {
    method: 'POST', body: { proof: setup.proof, username: 'owner', password: adminPassword },
  }), 201);
  const admin = await signIn(call, 'owner', adminPassword);
  await inspect(await call('/api/admin/accounts', { method: 'POST', session: admin,
    body: { username: 'listener', temporaryPassword },
  }), 201);
  const limited = await signIn(call, 'listener', temporaryPassword);
  await inspect(await call('/api/auth/change-password', { method: 'POST', session: limited, body: { newPassword: memberPassword } }), 200);
  const member = await signIn(call, 'listener', memberPassword);
  const fixtures = [
    { title: 'English song', artist: 'Abe', album: 'Abe Album', language: 'en' },
    { title: '中文歌曲', artist: 'Mika', album: 'Mixed Album', language: 'zh' },
    { title: '粵語歌曲', artist: 'Mika', album: 'Mixed Album', language: 'yue' },
    { title: '第二首', artist: 'Zeta', album: 'Zeta Album', language: 'zh' },
    { title: 'Untagged song', artist: 'Unclassified' },
  ];
  for (const [index, fixture] of fixtures.entries()) {
    const filename = `${String(index).padStart(16, '0')}.mp3`;
    const audio = Uint8Array.from([73, 68, 51, 4, 5, 6, 7, 8, index]);
    const upload = await inspect(await call(`/api/admin/catalog/media/audio/${filename}`, {
      method: 'PUT', session: admin, body: audio, headers: {
        'Content-Type': 'audio/mpeg', 'X-FlareTune-Media-Size': String(audio.length),
      },
    }), 201);
    await inspect(await call('/api/admin/catalog/tracks', {
      method: 'POST', session: admin, body: { ...fixture, clientRequestId: `language-${index}`, mediaRef: upload.path },
    }), 201);
  }

  const profile = await inspect(await call('/api/account/profile', { method: 'PATCH', session: member,
    body: { displayName: 'Library Listener' } }), 200);
  assert.equal(profile.user.displayName, 'Library Listener');
  await inspect(await call('/api/account/ui-language', { method: 'PATCH', session: member, body: { uiLanguage: 'ja' } }), 200);
  const refreshed = await inspect(await call('/api/auth/session', { session: member }), 200);
  assert.equal(refreshed.user.displayName, 'Library Listener');
  assert.equal(refreshed.user.uiLanguage, 'ja');
  assert.notEqual((await inspect(await call('/api/auth/session', { session: admin }), 200)).user.uiLanguage, 'ja');
  const defaultCounts = await inspect(await call('/api/tracks?counts=language', { session: member }), 200);
  const completeCounts = await inspect(await call('/api/tracks?counts=language&includeUntagged=1', { session: member }), 200);
  assert.deepEqual(defaultCounts, { en: 1, zh: 2, yue: 1 });
  assert.deepEqual(completeCounts, { ...defaultCounts, untagged: 1 });

  const read = async (resource, language, cursor, limit = 1) => {
    const params = new URLSearchParams({ language, limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return inspect(await call(`/api/${resource}?${params}`, { session: member }), 200);
  };
  const expected = [
    { resource: 'tracks', label: 'title', zh: ['中文歌曲', '第二首'], other: ['Untagged song', '粵語歌曲'] },
    { resource: 'artists', label: 'name', zh: ['Mika', 'Zeta'], other: ['Mika', 'Unclassified'] },
    { resource: 'albums', label: 'title', zh: ['Mixed Album', 'Zeta Album'], other: ['Mixed Album'] },
  ];
  for (const { resource, label, zh, other } of expected) {
    const firstPage = await read(resource, 'zh');
    assert.equal(firstPage.total, undefined);
    assert.ok(firstPage.nextCursor);
    const secondPage = await read(resource, 'zh', firstPage.nextCursor);
    assert.deepEqual([...firstPage[resource], ...secondPage[resource]].map(value => value[label]).sort(), zh.sort());
    assert.equal(secondPage.total, undefined);
    assert.equal(secondPage.nextCursor, null);
    const otherPage = await read(resource, 'other', null, 10);
    assert.deepEqual(otherPage[resource].map(value => value[label]).sort(), other);
    assert.equal(otherPage.total, undefined);
    const all = await read(resource, 'all', null, 10);
    assert.ok(all[resource].length > zh.length);
  }
  const exactPath = '/api/admin/catalog/tracks?includeTotal=1&limit=1';
  await inspect(await call(exactPath, { session: member }), 403);
  const exact = await inspect(await call(exactPath, { session: admin }), 200);
  assert.equal(exact.total, fixtures.length);
  const searchExact = await inspect(await call(`${exactPath}&q=Untagged`, { session: admin }), 200);
  assert.equal(searchExact.total, 1);
  const syncPath = '/api/account/sync-state';
  await inspect(await call(syncPath), 401);
  const adminSync = await inspect(await call(syncPath, { session: admin }), 200);
  const memberSync = await inspect(await call(syncPath, { session: member }), 200);
  assert.ok(adminSync.catalogRevision > 0);
  assert.equal(memberSync.catalogRevision, adminSync.catalogRevision);
  const links = await inspect(await call('/api/artists/links?includeCandidates=0', { session: member }), 200);
  assert.deepEqual(links, { revision: 0, links: {} });

  const library = '/api/account/library';
  const shelf = '/api/account/playlist-shelf';
  const artist = (await read('artists', 'zh')).artists[0];
  const album = (await read('albums', 'zh')).albums[0];
  const artistRef = { kind: 'artist', id: artist.id };
  const albumRef = { kind: 'album', id: album.id, source: 'local' };
  const update = (body, path = library) => call(path, { method: 'PUT', session: member, body });
  const ids = data => data.items.map(item => item.id);
  const list = async session => inspect(await call(library, { session }), 200);
  await inspect(await call(library), 401);
  await inspect(await call(library, { session: member,
    headers: { 'X-FlareTune-Expected-Account': admin.data.user.accountId } }), 409);
  await inspect(await call(library, { method: 'PUT',
    session: { ...member, data: { ...member.data, csrfToken: 'incorrect' } },
    body: { action: 'add', item: albumRef } }), 403);
  const initial = await list(member);
  assert.equal(initial.items.length, 1);
  const favorite = initial.items[0];
  assert.equal(favorite.kind, 'playlist');
  const created = (await inspect(await call('/api/account/playlists', {
    method: 'POST', session: member, body: { name: 'Personal playlist' },
  }), 201)).playlist;
  assert.ok((await inspect(await call(syncPath, { session: member }), 200)).libraryRevision > memberSync.libraryRevision);
  assert.deepEqual(await inspect(await call(syncPath, { session: admin }), 200), adminSync);
  await inspect(await update({ action: 'add', item: { ...albumRef, source: 'youtube' } }), 400);
  await inspect(await update({ action: 'add', item: { kind: 'artist', id: 'art_loc_missing' } }), 404);
  const writes = await Promise.all([artistRef, albumRef].map(async item => inspect(await update({ action: 'add', item }), 200)));
  assert.deepEqual(writes.map(data => data.revision).sort(), [1, 2]);
  const saved = await list(member);
  assert.deepEqual(new Set(ids(saved)), new Set([favorite.id, created.id, artist.id, album.id]));
  assert.equal(saved.items.find(item => item.id === artist.id).title, artist.name);
  assert.equal(saved.items.find(item => item.id === album.id).title, album.title);
  assert.deepEqual((await list(admin)).items.map(item => item.kind), ['playlist']);
  const refs = [albumRef, { kind: 'playlist', id: created.id }, artistRef, { kind: 'playlist', id: favorite.id }];
  await inspect(await update({ expectedRevision: 0, items: refs }), 409);
  const ordered = await inspect(await update({ expectedRevision: saved.revision, items: refs }), 200);
  assert.deepEqual(ids(ordered), refs.map(item => item.id));
  const projection = (await inspect(await call(shelf, { session: member }), 200)).shelf;
  assert.deepEqual(ids(projection), [created.id, favorite.id]);
  await inspect(await update({ expectedRevision: projection.revision, items: [...projection.items].reverse() }, shelf), 200);
  const projected = await list(member);
  assert.deepEqual(ids(projected), [album.id, favorite.id, artist.id, created.id]);
  const removed = await inspect(await update({ action: 'remove', item: artistRef }), 200);
  assert.deepEqual(ids(removed), [album.id, favorite.id, created.id]);
  assert.deepEqual(await inspect(await update({ action: 'remove', item: artistRef }), 200), removed);
  assert.deepEqual(await list(member), removed);
});

test('mixed catalog management reads one indexed page and keeps source edits local to the instance', { timeout: 30_000 }, async t => {
  const worker = await runtime(t, undefined, { measureD1: true });
  const call = client(worker);
  const setup = await inspect(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 200);
  await inspect(await call('/api/auth/setup', {
    method: 'POST', body: { proof: setup.proof, username: 'owner', password: adminPassword },
  }), 201);
  const session = await signIn(call, 'owner', adminPassword);
  const db = await worker.getD1Database('DB');
  const id = 'trk_youtube_aBcDefGhijk';
  const admin = '/api/admin/catalog/tracks';
  const getPage = async path => {
    const response = await call(path, { session });
    const value = await inspect(response, 200);
    const metrics = JSON.parse(response.headers.get('X-Test-D1'));
    t.diagnostic(`${path} read ${metrics.read} rows in ${metrics.calls} calls`);
    assert.ok(metrics.read < 500 && metrics.calls < 12, 'avoid a library scan for an ordinary page');
    assert.equal(metrics.written, 0);
    return value.tracks;
  };
  await db.prepare(`INSERT INTO tracks(id, source, source_id, title, created_at, updated_at)
    WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 4096)
    SELECT 'trk_loc_fixture' || n, 'local', 'fixture' || n, 'Saved', '2026', '2026' FROM numbers`).run();
  await db.prepare(`INSERT INTO tracks(id, source, source_id, title, created_at, updated_at, source_verified_at, cataloged_at)
    VALUES (?, 'youtube', 'aBcDefGhijk', 'Original', '2026', '2026', '2026', '2026-01-02')`).bind(id).run();
  const page = await getPage(admin + '?source=all&limit=30');
  assert.equal(page.length, 30);
  assert.equal(page[0].id, id);
  assert.equal(page[0].cataloged, true);
  const song = admin + '/' + id;
  const edited = await inspect(await call(song, { session, method: 'PUT',
    body: { expectedUpdatedAt: page[0].updatedAt, title: 'Different', artist: 'Added', album: 'Edition' },
  }), 200);
  for (const path of [admin + '?source=all&q=Different', admin + '?source=youtube&q=Added',
    '/api/tracks/search?type=tracks&q=Different']) {
    assert.deepEqual((await getPage(path)).map(track => track.id), [id]);
  }
  const result = await inspect(await call(song, { session, method: 'DELETE',
    body: { expectedUpdatedAt: edited.updatedAt, confirmDelete: true },
  }), 200);
  assert.equal(result.removed, true);
  assert.deepEqual(await getPage(admin + '?source=youtube'), []);
  assert.equal((await db.prepare('SELECT title FROM tracks WHERE id = ?').bind(id).first()).title, 'Original');
});
