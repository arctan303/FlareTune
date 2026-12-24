import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import {
  addArtistGroupMember, createArtistGroup, dissolveArtistGroup, findArtistLinkCandidates,
  removeArtistGroupMember, updateArtistGroup, updateArtistLink,
} from './freshArtistLinks.js';
import { readArtistLinksState } from './artistGroups.js';

const time = '2026-01-01T00:00:00.000Z';
const local = 'art_loc_one';
const youtube = 'art_youtube_one';
const otherYoutube = 'art_youtube_two';
const otherSource = 'art_other_three';
const groupPattern = /^art_grp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  for (const [id, role] of [['one', 'member'], ['two', 'member'], ['owner', 'admin']]) {
    sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, id, id, role, time, time);
    sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'fixture', 1, 'salt', 'hash', ?)`).run(id, time);
    sqlite.prepare(`INSERT INTO account_sessions (account_id, token_hash, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(id, `token-${id}`, time);
  }
  const insert = sqlite.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm,
      created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const [id, source, name] of [
    [local, 'local', '凤凰传奇'], [youtube, 'youtube', '凤凰传奇'], [otherYoutube, 'youtube', '周杰倫'],
    [otherSource, 'other', 'フェニックス'],
  ]) insert.run(id, source, id.slice(4), name, normalizeSearchText(name), romanizeKana(name), time, time);
  const db = { prepare: sql => {
    const run = args => ({
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      async run() { const info = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: info.changes } }; },
    });
    return { ...run([]), bind: (...args) => run(args) };
  } };
  const context = (accountId = 'one') => ({ db, session: { account: { accountId }, tokenHash: `token-${accountId}` } });
  const update = (artistId, canonicalArtistId, expectedRevision, accountId) => updateArtistLink(context(accountId), {
    artistId, canonicalArtistId, expectedRevision,
  });
  return { db, sqlite, context, update };
}

test('matching names remain separate until a member links them for the whole instance', async t => {
  const { sqlite, context, update } = fixture(t);
  const originals = sqlite.prepare('SELECT * FROM artists ORDER BY id').all();
  const query = new URLSearchParams({ q: '凤凰传奇' });
  const before = await findArtistLinkCandidates(context(), query);
  assert.deepEqual(before.artists.map(a => [a.id, a.canonicalArtistId]), [[local, local], [youtube, youtube]]);
  const first = await update(youtube, local, 0);
  const groupId = first.links[youtube];
  assert.equal(first.revision, 1);
  assert.match(groupId, groupPattern);
  assert.deepEqual(first.links, { [local]: groupId, [youtube]: groupId });
  const after = await findArtistLinkCandidates(context('two'), query);
  assert.deepEqual(after.artists.map(a => [a.id, a.canonicalArtistId]), [[local, groupId], [youtube, groupId]]);
  assert.deepEqual(await update(youtube, local, 1, 'owner'), first);
  const removed = await update(youtube, null, 1, 'two');
  assert.equal(removed.revision, 2);
  assert.deepEqual(removed.links, { [local]: groupId });
  const groups = sqlite.prepare('SELECT * FROM artist_groups').all();
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, groupId);
  assert.deepEqual(sqlite.prepare('SELECT artist_id FROM artist_group_members WHERE group_id = ? ORDER BY position').all(groupId)
    .map(row => row.artist_id), [local]);
  assert.deepEqual(sqlite.prepare('SELECT * FROM artists ORDER BY id').all(), originals);
});

test('members can find registered artists by ID or name and link multiple distinct sources without chains', async t => {
  const { context, update } = fixture(t);
  const find = async q => (await findArtistLinkCandidates(context(), new URLSearchParams({ q }))).artists.map(a => a.id);
  assert.deepEqual(await find(otherYoutube), [otherYoutube]);
  assert.deepEqual(await find('フェニックス'), [otherSource]);
  assert.deepEqual(await find('fenikkusu'), [otherSource]);
  assert.deepEqual(await find('art_youtube_unvisited'), []);
  await assert.rejects(update('art_youtube_unvisited', local, 0), { status: 404 });
  const first = await update(youtube, local, 0);
  const groupId = first.links[youtube];
  const second = await update(otherSource, youtube, 1);
  assert.equal(second.revision, 2);
  assert.deepEqual(second.links, { [local]: groupId, [youtube]: groupId, [otherSource]: groupId });
  const third = await update(otherYoutube, local, 2);
  assert.deepEqual(third.links, { [local]: groupId, [youtube]: groupId, [otherSource]: groupId, [otherYoutube]: groupId });
  await assert.rejects(update(local, otherSource, 3), { status: 400 });
  await assert.rejects(update(youtube, 'art_loc_else', 3), { code: 'ARTIST_ALREADY_LINKED', status: 409 });
  const removed = await update(youtube, null, 3);
  assert.deepEqual(removed.links, { [local]: groupId, [otherSource]: groupId, [otherYoutube]: groupId });
  const moved = await update(local, youtube, 4);
  const movedGroup = moved.links[youtube];
  assert.match(movedGroup, groupPattern);
  assert.notEqual(movedGroup, groupId);
  assert.deepEqual(moved.links, {
    [youtube]: movedGroup, [local]: movedGroup, [otherSource]: movedGroup, [otherYoutube]: movedGroup,
  });
  await assert.rejects(update(youtube, otherSource, 5), { status: 400 });
});

test('competing link edits share the same revision and never overwrite each other', async t => {
  const { context, update } = fixture(t);
  const outcomes = await Promise.allSettled([update(youtube, local, 0), update(otherSource, local, 0, 'two')]);
  const accepted = outcomes.filter(result => result.status === 'fulfilled');
  const rejected = outcomes.filter(result => result.status === 'rejected');
  assert.equal(accepted.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'REVISION_CONFLICT');
  const state = await readArtistLinksState(context().db);
  assert.equal(state.revision, accepted[0].value.revision);
  assert.deepEqual(state.links, accepted[0].value.links);
});

test('invalid, revoked and mismatched sessions cannot change links or receive mutation success', async t => {
  const { context, sqlite, update } = fixture(t);
  const input = { artistId: youtube, canonicalArtistId: local, expectedRevision: 0 };
  await assert.rejects(updateArtistLink({ db: context().db }, input), { status: 401 });
  await assert.rejects(updateArtistLink({ ...context(), session: { ...context().session, tokenHash: 'token-two' } }, input), { status: 401 });
  sqlite.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ?').run(time, 'one');
  await assert.rejects(update(youtube, local, 0), { status: 401 });
  await assert.rejects(update(youtube, null, 0), { status: 401 });
  await assert.rejects(update(youtube, undefined, 0, 'two'), { status: 400 });
  await assert.rejects(findArtistLinkCandidates(context('two'), new URLSearchParams('q=one&q=two')), { status: 400 });
  assert.deepEqual(await readArtistLinksState(context('two').db), { revision: 0, links: {}, groups: {}, list: [] });
});

test('addArtistGroupMember ignores stale revisions and revoked sessions without inserting rows', async t => {
  const { context, sqlite } = fixture(t);
  const created = await createArtistGroup(context(), {
    expectedRevision: 0, memberIds: [local, youtube], name: '凤凰传奇',
  });
  const groupId = created.group.id;
  const count = () => sqlite.prepare('SELECT COUNT(*) AS n FROM artist_group_members WHERE group_id = ?')
    .get(groupId).n;
  assert.equal(count(), 2);
  await assert.rejects(addArtistGroupMember(context(), groupId, { expectedRevision: 0, artistId: otherYoutube }),
    { code: 'REVISION_CONFLICT', status: 409 });
  assert.equal(count(), 2, 'stale revision must not insert a guarded member row');
  assert.equal(sqlite.prepare('SELECT revision FROM instance_settings WHERE key = ?')
    .get('catalog.artistGroups').revision, 1);
  sqlite.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ?').run(time, 'one');
  await assert.rejects(addArtistGroupMember(context(), groupId, { expectedRevision: 1, artistId: otherYoutube }),
    { code: 'UNAUTHORIZED', status: 401 });
  assert.equal(count(), 2, 'revoked sessions must not insert a guarded member row');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_group_members WHERE artist_id = ?')
    .get(otherYoutube).n, 0);
});

test('standalone artist groups support custom names, aliases, cover selection and explicit dissolve', async t => {
  const { context, sqlite, update } = fixture(t);
  const first = await update(youtube, local, 0);
  const groupId = first.links[youtube];
  const renamed = await updateArtistGroup(context(), groupId, {
    expectedRevision: 1, name: '凤凰传奇 Phoenix', aliases: ['凤凰传奇组合'],
  });
  assert.equal(renamed.revision, 2);
  assert.equal(renamed.group.name, '凤凰传奇 Phoenix');
  assert.deepEqual(renamed.group.aliases, ['凤凰传奇组合']);
  const aliases = sqlite.prepare(`SELECT name, normalized FROM catalog_aliases
    WHERE kind = 'artist' AND entity_id = ? ORDER BY name`).all(groupId);
  assert.deepEqual(aliases.map(row => [row.name, row.normalized]), [['凤凰传奇组合', '凤凰传奇组合']]);
  const candidates = await findArtistLinkCandidates(context(), new URLSearchParams({ q: '凤凰传奇组合' }));
  assert.ok(candidates.groups[groupId]);
  assert.equal(candidates.groups[groupId].name, '凤凰传奇 Phoenix');

  sqlite.prepare(`UPDATE artists SET cover_ref = 'cover/0123456789abcdef.jpg' WHERE id = ?`).run(youtube);
  const covered = await updateArtistGroup(context(), groupId, { expectedRevision: 2, coverSourceArtistId: youtube });
  assert.equal(covered.revision, 3);
  assert.equal(covered.group.coverSourceArtistId, youtube);
  assert.equal(covered.group.coverUrl, '/media/covers/0123456789abcdef.jpg');
  await assert.rejects(updateArtistGroup(context(), groupId, { expectedRevision: 3, coverSourceArtistId: otherSource }),
    { code: 'INVALID_REQUEST', status: 400 });

  const added = await addArtistGroupMember(context(), groupId, { expectedRevision: 3, artistId: otherYoutube });
  assert.equal(added.revision, 4);
  assert.deepEqual(added.group.members.map(member => member.id), [local, youtube, otherYoutube]);
  const duplicate = await addArtistGroupMember(context(), groupId, { expectedRevision: 4, artistId: otherYoutube });
  assert.equal(duplicate.revision, 4);
  assert.deepEqual(duplicate.group.members.map(member => member.id), [local, youtube, otherYoutube]);
  const removed = await removeArtistGroupMember(context(), groupId, youtube, { expectedRevision: 4 });
  assert.equal(removed.revision, 5);
  assert.equal(removed.dissolved, false);
  assert.deepEqual(removed.group.members.map(member => member.id), [local, otherYoutube]);
  assert.equal(removed.group.coverSourceArtistId, null);
  const single = await removeArtistGroupMember(context(), groupId, otherYoutube, { expectedRevision: 5 });
  assert.equal(single.revision, 6);
  assert.equal(single.dissolved, false);
  assert.deepEqual(single.group.members.map(member => member.id), [local]);
  assert.equal(single.group.name, '凤凰传奇 Phoenix');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_groups WHERE id = ?').get(groupId).n, 1);
  const dissolved = await dissolveArtistGroup(context(), groupId, { expectedRevision: 6 });
  assert.equal(dissolved.revision, 7);
  assert.equal(dissolved.dissolved, true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_groups').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_group_members').get().n, 0);
  const state = await readArtistLinksState(context().db);
  assert.deepEqual(state.links, {});
  assert.equal((await findArtistLinkCandidates(context(), new URLSearchParams({ q: '凤凰传奇' }))).artists
    .find(a => a.id === local).canonicalArtistId, local);
});

test('creating a group from unlinked members and removing the last member dissolves it', async t => {
  const { context, sqlite } = fixture(t);
  const created = await createArtistGroup(context(), {
    expectedRevision: 0, memberIds: [local, youtube], name: '自定义总歌手', aliases: ['别名一'],
  });
  assert.equal(created.revision, 1);
  assert.match(created.group.id, groupPattern);
  assert.equal(created.group.name, '自定义总歌手');
  assert.deepEqual(created.group.sources.sort(), ['local', 'youtube']);
  await assert.rejects(createArtistGroup(context(), { expectedRevision: 1, memberIds: [local] }),
    { code: 'ARTIST_ALREADY_LINKED', status: 409 });
  await assert.rejects(createArtistGroup(context(), { expectedRevision: 1, memberIds: [otherSource], name: '  ' }),
    { status: 400 });
  const removed = await removeArtistGroupMember(context(), created.group.id, local, { expectedRevision: 1 });
  assert.equal(removed.group.members.length, 1);
  const gone = await removeArtistGroupMember(context(), created.group.id, youtube, { expectedRevision: 2 });
  assert.equal(gone.dissolved, true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_groups').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM catalog_aliases WHERE entity_id = ?').get(created.group.id).n, 0);
});

test('legacy updateArtistLink group deletion and anchor merge remove group R2 fixed photos', async t => {
  const { db, sqlite, context } = fixture(t);
  const objects = new Set();
  const bucket = {
    async delete(key) { objects.delete(key); },
    async put(key) { objects.add(key); },
  };
  const env = { MEDIA_BUCKET: bucket, MEDIA_PREFIX: 'media' };
  const ctx = accountId => ({ ...context(accountId), env });
  const putGroupPhoto = groupId => {
    objects.add(`media/artist-photos/${groupId}`);
    const meta = JSON.parse(sqlite.prepare('SELECT metadata_json FROM artist_groups WHERE id = ?').get(groupId).metadata_json || '{}');
    meta.artistPhotos = { revision: 1, mode: 'manual', photo: { ref: 'current' } };
    sqlite.prepare('UPDATE artist_groups SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), groupId);
  };

  const first = await updateArtistLink(ctx('one'), { artistId: youtube, canonicalArtistId: local, expectedRevision: 0 });
  const groupA = first.links[local];
  assert.ok(groupA);
  putGroupPhoto(groupA);

  const second = await updateArtistLink(ctx('one'), { artistId: otherSource, canonicalArtistId: otherYoutube, expectedRevision: first.revision });
  const groupB = second.links[otherSource];
  assert.ok(groupB && groupB !== groupA);
  putGroupPhoto(groupB);

  // Merging anchor of group A into group B deletes group A's row and must clean its R2 photo, keeping group B's.
  const merged = await updateArtistLink(ctx('one'), { artistId: local, canonicalArtistId: groupB, expectedRevision: second.revision });
  assert.equal(merged.links[groupA], undefined);
  assert.equal(objects.has(`media/artist-photos/${groupA}`), false, 'absorbed group fixed photo deleted');
  assert.equal(objects.has(`media/artist-photos/${groupB}`), true, 'surviving group fixed photo kept');

  // Unlink every remaining member via legacy canonicalArtistId:null until group B dissolves.
  let revision = merged.revision;
  for (const memberId of [...new Set(Object.keys(merged.links).filter(id => merged.links[id] === groupB))]) {
    if (merged.links[memberId] !== groupB) continue;
    const next = await updateArtistLink(ctx('one'), { artistId: memberId, canonicalArtistId: null, expectedRevision: revision });
    revision = next.revision;
  }
  assert.equal((await readArtistLinksState(db)).groups[groupB], undefined, 'group B dissolved');
  assert.equal(objects.has(`media/artist-photos/${groupB}`), false, 'dissolved group fixed photo deleted via legacy unlink');
});
