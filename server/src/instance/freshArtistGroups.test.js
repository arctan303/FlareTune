import assert from 'node:assert/strict';
import test from 'node:test';
import { freshApi, headersFor, origin } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { routeFreshRequest } from './freshRouter.js';

const artists = 'admin/catalog/artists';
const groupPattern = /^art_grp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function tinyPng(width = 1, height = 1) {
  const bytes = new Uint8Array(45);
  const view = new DataView(bytes.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  view.setUint32(33, 0);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 37);
  view.setUint32(41, 0);
  return bytes;
}

test('artist group HTTP lifecycle: create, rename, members, canonical redirect, dissolve', async t => {
  const { admin, member } = await freshApi(t);
  const a = await admin(artists, 'POST', { name: '周杰伦' }, 201);
  const b = await admin(artists, 'POST', { name: '周杰倫' }, 201);
  const c = await admin(artists, 'POST', { name: 'Jay Chou' }, 201);

  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id], name: '周杰伦', aliases: ['周董'],
  }, 201);
  const groupId = created.group.id;
  assert.match(groupId, groupPattern);
  assert.equal(created.revision, 1);
  assert.equal(created.group.name, '周杰伦');
  assert.deepEqual(created.group.members.map(item => item.id), [a.id, b.id]);
  await member('artist-groups', 'POST', { expectedRevision: 1, memberIds: [a.id] }, 400);
  await member('artist-groups', 'POST', { expectedRevision: 1, memberIds: [a.id, c.id] }, 409);

  const viaMember = await member('artists/' + b.id);
  assert.equal(viaMember.id, b.id);
  assert.equal(viaMember.canonicalArtistId, groupId);
  assert.equal(viaMember.name, '周杰伦');
  assert.deepEqual(viaMember.members.map(item => item.id), [a.id, b.id]);

  const detail = await member('artists/' + groupId);
  assert.equal(detail.id, groupId);
  assert.equal(detail.canonicalArtistId, groupId);
  assert.equal(detail.merged, true);
  assert.equal(detail.name, '周杰伦');
  assert.deepEqual(detail.aliases, ['周董']);
  assert.equal(detail.coverUrl, null);

  const added = await member(`artist-groups/${groupId}/members`, 'POST', {
    expectedRevision: 1, artistId: c.id,
  }, 201);
  assert.equal(added.revision, 2);
  assert.deepEqual(added.group.members.map(item => item.id), [a.id, b.id, c.id]);
  const duplicate = await member(`artist-groups/${groupId}/members`, 'POST', {
    expectedRevision: 2, artistId: c.id,
  }, 201);
  assert.equal(duplicate.revision, 2);
  await member(`artist-groups/${groupId}`, 'PATCH', { expectedRevision: 1, name: 'Stale' }, 409);

  const renamed = await member(`artist-groups/${groupId}`, 'PATCH', {
    expectedRevision: 2, name: '周杰伦 Jay', aliases: ['周董'],
  });
  assert.equal(renamed.revision, 3);
  assert.equal(renamed.group.name, '周杰伦 Jay');
  assert.deepEqual(renamed.group.aliases, ['周董']);
  const candidates = await member('artist-groups/candidates?' + new URLSearchParams({ q: '周杰伦' }));
  assert.equal(candidates.candidates.find(item => item.id === a.id).groupId, groupId);
  const state = await member('artist-groups');
  assert.equal(state.revision, 3);
  assert.equal(state.groups.length, 1);
  assert.deepEqual(state.groups[0].members.map(item => item.id), [a.id, b.id, c.id]);
  assert.equal(state.groups[0].name, '周杰伦 Jay');

  const removedOne = await member(`artist-groups/${groupId}/members/${b.id}`, 'DELETE', { expectedRevision: 3 });
  assert.equal(removedOne.revision, 4);
  assert.equal(removedOne.dissolved, false);
  const single = await member(`artist-groups/${groupId}/members/${c.id}`, 'DELETE', { expectedRevision: 4 });
  assert.equal(single.revision, 5);
  assert.equal(single.dissolved, false);
  assert.deepEqual(single.group.members.map(item => item.id), [a.id]);
  assert.equal(single.group.name, '周杰伦 Jay');

  const dissolved = await member(`artist-groups/${groupId}`, 'DELETE', { expectedRevision: 5 });
  assert.equal(dissolved.revision, 6);
  assert.equal(dissolved.dissolved, true);
  await member('artists/' + groupId, 'GET', undefined, 404);
  const restored = await member('artists/' + b.id);
  assert.equal(restored.id, b.id);
  assert.equal(restored.name, '周杰倫');
  await member('artists/' + groupId, 'DELETE', { expectedRevision: 6 }, 404);
  await member('artist-groups/art_grp_00000000-0000-4000-8000-000000000000', 'PATCH', { expectedRevision: 0, name: 'X' }, 404);
});

test('legacy artist link and group cover surfaces are gone', async t => {
  const { admin, member, env, alice } = await freshApi(t);
  const a = await admin(artists, 'POST', { name: '凤凰传奇' }, 201);
  const b = await admin(artists, 'POST', { name: 'Phoenix' }, 201);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id], name: '凤凰传奇组合',
  }, 201);
  const groupId = created.group.id;

  await member(`artist-groups/${groupId}`, 'PATCH', { expectedRevision: 1, coverSourceArtistId: b.id }, 400);
  await member(`artist-groups/${groupId}`, 'PATCH', { expectedRevision: 1, clearCover: true }, 400);
  const coverUpload = await routeFreshRequest(new Request(
    `${origin}/api/artist-groups/${groupId}/cover?expectedRevision=1`, {
      method: 'PUT',
      headers: { ...headersFor(alice), 'Content-Type': 'image/png' },
      body: tinyPng(2, 2),
    }), env);
  assert.equal(coverUpload.status, 404);
  for (const path of ['artist-photo?id=' + a.id, 'artists/links?includeCandidates=0', 'artists/links?q=' + encodeURIComponent(a.name)]) {
    const response = await routeFreshRequest(new Request(`${origin}/api/${path}`, { headers: headersFor(alice) }), env);
    assert.equal(response.status, 404);
  }
  const state = await member('artist-groups');
  const updated = state.groups.find(group => group.id === groupId);
  assert.equal(state.revision, 1);
  assert.equal('coverSourceArtistId' in updated, false);
  assert.equal('coverRef' in updated, false);
});

test('stale revisions and revoked sessions cannot add group members', async t => {
  const { admin, member, db, bob } = await freshApi(t);
  const a = await admin(artists, 'POST', { name: '周杰伦' }, 201);
  const b = await admin(artists, 'POST', { name: '周杰倫' }, 201);
  const c = await admin(artists, 'POST', { name: 'Jay Chou' }, 201);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id], name: '周杰伦',
  }, 201);
  const groupId = created.group.id;
  const count = () => db.sqlite.prepare('SELECT COUNT(*) AS n FROM artist_group_members WHERE group_id = ?')
    .get(groupId).n;
  assert.equal(count(), 2);
  await member(`artist-groups/${groupId}/members`, 'POST', { expectedRevision: 0, artistId: c.id }, 409);
  assert.equal(count(), 2, 'stale revision must not insert a guarded member row');
  assert.equal((await member('artist-groups')).revision, 1);
  db.sqlite.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ?')
    .run(new Date().toISOString(), bob.accountId);
  await member(`artist-groups/${groupId}/members`, 'POST', { expectedRevision: 1, artistId: c.id }, 401);
  assert.equal(count(), 2, 'revoked sessions must not insert a guarded member row');
});

test('personal library distinguishes group pins from member pins and hides orphan group pins', async t => {
  const { admin, member } = await freshApi(t);
  const a = await admin(artists, 'POST', { name: '周杰伦' }, 201);
  const b = await admin(artists, 'POST', { name: '周杰倫' }, 201);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id], name: '周杰伦',
  }, 201);
  const groupId = created.group.id;

  const artistItems = result => result.items.filter(item => item.kind === 'artist');
  const groupPinned = await member('account/library', 'PUT', {
    action: 'add', item: { kind: 'artist', id: groupId },
  });
  assert.equal(artistItems(groupPinned).length, 1);
  assert.equal(artistItems(groupPinned)[0].id, groupId);
  assert.equal(artistItems(groupPinned)[0].title, '周杰伦');
  assert.equal(artistItems(groupPinned)[0].merged, true);

  const both = await member('account/library', 'PUT', {
    action: 'add', item: { kind: 'artist', id: b.id, source: 'local' },
  });
  const items = artistItems(both);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map(item => [item.id, item.canonicalArtistId ?? item.id, item.source]),
    [[groupId, groupId, null], [b.id, groupId, 'local']]);
  assert.equal(items[1].title, '周杰伦');
  await member('account/library', 'PUT', {
    action: 'add', item: { kind: 'artist', id: groupId, source: 'local' },
  }, 400);

  const memberOnly = await member('account/library', 'PUT', {
    action: 'remove', item: { kind: 'artist', id: groupId },
  });
  assert.deepEqual(artistItems(memberOnly).map(item => item.id), [b.id]);
  assert.equal(artistItems(memberOnly)[0].canonicalArtistId, groupId);

  await member(`artist-groups/${groupId}`, 'DELETE', { expectedRevision: 1 });
  const afterDissolve = await member('account/library');
  assert.deepEqual(artistItems(afterDissolve).map(item => [item.id, item.canonicalArtistId ?? null]),
    [[b.id, null]]);

  const orphan = await member('account/library', 'PUT', {
    action: 'add', item: { kind: 'artist', id: groupId },
  }, 404);
  assert.equal(orphan.error, 'LIBRARY_ITEM_NOT_FOUND');
});

test('source-filtered group cards use group identity and group photo', async t => {
  const { admin, member, db } = await freshApi(t);
  const a = await admin(artists, 'POST', { name: '本地歌手' }, 201);
  const b = await admin(artists, 'POST', { name: '另一个名字' }, 201);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id], name: '总歌手',
  }, 201);
  const groupId = created.group.id;
  db.sqlite.prepare(`UPDATE artist_groups SET metadata_json = json_set(metadata_json, '$.artistPhotos', json(?)) WHERE id = ?`)
    .run(JSON.stringify({ revision: 1, mode: 'manual', photo: { ref: 'current', source: 'upload' } }), groupId);

  const scoped = await member('artists?source=local&limit=20');
  const scopedCard = scoped.artists.find(card => card.canonicalArtistId === groupId);
  assert.ok(scopedCard, JSON.stringify(scoped.artists.map(card => card.id)));
  assert.equal(scopedCard.name, '总歌手');
  assert.equal(scopedCard.coverUrl, `/media/artist-photos/${groupId}?v=1`);
  assert.equal(scopedCard.photo.source, 'upload');
  assert.ok([a.id, b.id].includes(scopedCard.id), 'source-filtered card keeps the source-specific member id');

  const all = await member('artists?limit=20');
  const groupCard = all.artists.find(card => card.id === groupId);
  assert.ok(groupCard);
  assert.equal(groupCard.name, '总歌手');
  assert.equal(groupCard.coverUrl, `/media/artist-photos/${groupId}?v=1`);
});

test('group rename and member removal preserve concurrently published photo metadata and bare POST 404s', async t => {
  const { admin, member, db } = await freshApi(t);
  const a = await admin(artists, 'POST', { name: '并发甲' }, 201);
  const b = await admin(artists, 'POST', { name: '并发乙' }, 201);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id], name: '并发总歌手', aliases: ['并发别名'],
  }, 201);
  const groupId = created.group.id;

  const setPhoto = (revision, ref) => {
    db.sqlite.prepare(`UPDATE artist_groups SET metadata_json = json_set(metadata_json, '$.artistPhotos', json(?)) WHERE id = ?`)
      .run(JSON.stringify({ revision, mode: 'manual', photo: { ref, source: 'upload' } }), groupId);
  };

  await member(`artist-groups/${groupId}`, 'POST', { expectedRevision: 1, artistId: a.id }, 404);

  setPhoto(4, 'current');
  const renamed = await member(`artist-groups/${groupId}`, 'PATCH', {
    expectedRevision: 1, name: '并发总歌手改名', aliases: ['新别名'],
  });
  assert.equal(renamed.revision, 2);
  assert.deepEqual(renamed.group.aliases, ['新别名']);
  assert.equal(renamed.group.photo?.url, `/media/artist-photos/${groupId}?v=4`);

  setPhoto(5, 'current');
  const removed = await member(`artist-groups/${groupId}/members/${b.id}`, 'DELETE', { expectedRevision: 2 });
  assert.equal(removed.dissolved, false);
  assert.equal(removed.group.photo?.url, `/media/artist-photos/${groupId}?v=5`);
  const rawMeta = db.sqlite.prepare('SELECT metadata_json FROM artist_groups WHERE id = ?').get(groupId).metadata_json;
  assert.equal(JSON.parse(rawMeta).artistPhotos.revision, 5);
});
