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
  await member('artist-groups', 'POST', { expectedRevision: 1, memberIds: [a.id] }, 409);

  const viaMember = await member('artists/' + b.id);
  assert.equal(viaMember.id, b.id);
  assert.equal(viaMember.canonicalArtistId, groupId);
  assert.equal(viaMember.name, '周杰伦');
  assert.deepEqual(viaMember.artistAliases.map(item => item.id), [a.id, b.id]);

  const detail = await member('artists/' + groupId);
  assert.equal(detail.id, groupId);
  assert.equal(detail.canonicalArtistId, groupId);
  assert.equal(detail.merged, true);
  assert.equal(detail.group.name, '周杰伦');
  assert.deepEqual(detail.group.aliases, ['周董']);
  assert.equal(detail.group.coverUrl, null);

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
  const candidates = await member('artists/links?' + new URLSearchParams({ q: '周董' }));
  assert.equal(candidates.groups[groupId].name, '周杰伦 Jay');
  const state = await member('artists/links?includeCandidates=0');
  assert.equal(state.revision, 3);
  assert.deepEqual(state.links, { [a.id]: groupId, [b.id]: groupId, [c.id]: groupId });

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

test('group cover selection and upload keep revision checks and content validation', async t => {
  const { admin, member, env, alice, db } = await freshApi(t);
  const a = await admin(artists, 'POST', { name: '凤凰传奇' }, 201);
  const b = await admin(artists, 'POST', { name: 'Phoenix' }, 201);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [a.id, b.id], name: '凤凰传奇组合',
  }, 201);
  const groupId = created.group.id;

  const selected = await member(`artist-groups/${groupId}`, 'PATCH', {
    expectedRevision: 1, coverSourceArtistId: b.id,
  });
  assert.equal(selected.revision, 2);
  assert.equal(selected.group.coverSourceArtistId, b.id);
  await member(`artist-groups/${groupId}`, 'PATCH', {
    expectedRevision: 2, coverSourceArtistId: 'art_loc_missing',
  }, 400);

  const stored = new Map();
  env.MEDIA_BUCKET = {
    async put(key, value, options) {
      stored.set(key, { bytes: value, type: options.httpMetadata?.contentType });
      return { etag: 'test' };
    },
  };
  const upload = (body, type, revision) => routeFreshRequest(new Request(
    `${origin}/api/artist-groups/${groupId}/cover?expectedRevision=${revision}`, {
      method: 'PUT',
      headers: { ...headersFor(alice), 'Content-Type': type },
      body,
    }), env);

  const wrongType = await upload(tinyPng(), 'text/plain', 2);
  assert.equal(wrongType.status, 415);
  const wrongBytes = await upload(new Uint8Array([1, 2, 3, 4]), 'image/png', 2);
  assert.equal(wrongBytes.status, 415);
  const stale = await upload(tinyPng(), 'image/png', 1);
  assert.equal(stale.status, 409);
  assert.equal(stored.size, 0, 'stale uploads must not write an orphan cover before the CAS fails');
  const uploaded = await upload(tinyPng(2, 2), 'image/png', 2);
  assert.equal(uploaded.status, 200);
  const payload = (await uploaded.json()).data;
  assert.equal(payload.revision, 3);
  assert.match(payload.group.coverUrl, /^\/media\/covers\/[0-9a-f]{16}\.png$/u);
  assert.equal(payload.group.coverSourceArtistId, null);
  assert.ok([...stored.keys()].some(key => /^media\/cover\/[0-9a-f]{16}\.png$/u.test(key)));
  assert.ok([...stored.values()].every(item => item.type === 'image/png'));
  db.sqlite.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ?')
    .run(new Date().toISOString(), alice.accountId);
  const revoked = await upload(tinyPng(3, 3), 'image/png', 3);
  assert.equal(revoked.status, 401);
  assert.equal(stored.size, 1, 'revoked sessions must not write an orphan cover');
  const cleared = await member(`artist-groups/${groupId}`, 'PATCH', { expectedRevision: 3, clearCover: true });
  assert.equal(cleared.group.coverUrl, null);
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
  assert.equal((await member('artists/links?includeCandidates=0')).revision, 1);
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
