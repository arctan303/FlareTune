import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import {
  addArtistGroupMember, createArtistGroup, dissolveArtistGroup, findArtistGroupCandidates,
  listArtistGroups, removeArtistGroupMember, updateArtistGroup,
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
    sqlite.prepare(`INSERT INTO account_sessions (account_id, token_hash, mode, created_at, expires_at)
      VALUES (?, ?, 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(id, `token-${id}`, time);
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
  const bucket = {
    objects: new Set(),
    async delete(key) { bucket.objects.delete(key); },
    async put(key) { bucket.objects.add(key); },
  };
  const env = { MEDIA_BUCKET: bucket, MEDIA_PREFIX: 'media' };
  const withEnv = accountId => ({ ...context(accountId), env });
  return { db, sqlite, bucket, context: withEnv };
}

test('matching names stay separate until a member creates a group for the whole instance', async t => {
  const { sqlite, context } = fixture(t);
  const originals = sqlite.prepare('SELECT * FROM artists ORDER BY id').all();
  const query = new URLSearchParams({ q: '凤凰传奇' });
  const before = await findArtistGroupCandidates(context(), query);
  assert.deepEqual(before.candidates.map(a => [a.id, a.groupId]), [[local, null], [youtube, null]]);
  const created = await createArtistGroup(context(), {
    expectedRevision: 0, memberIds: [local, youtube], name: '凤凰传奇',
  });
  const groupId = created.group.id;
  assert.match(groupId, groupPattern);
  assert.equal(created.revision, 1);
  assert.deepEqual(created.group.members.map(item => item.id), [local, youtube]);
  await assert.rejects(createArtistGroup(context(), { expectedRevision: 1, memberIds: [local] }),
    { code: 'INVALID_REQUEST', status: 400 });
  await assert.rejects(createArtistGroup(context(), { expectedRevision: 1, memberIds: [local, otherSource] }),
    { code: 'ARTIST_ALREADY_LINKED', status: 409 });
  const after = await findArtistGroupCandidates(context('two'), query);
  assert.deepEqual(after.candidates.map(a => [a.id, a.groupId]), [[local, groupId], [youtube, groupId]]);
  const listed = await listArtistGroups(context());
  assert.equal(listed.revision, 1);
  assert.deepEqual(listed.groups.map(item => item.id), [groupId]);
  assert.equal(listed.groups[0].photo, undefined);
  assert.equal('coverSourceArtistId' in listed.groups[0], false);
  assert.equal('coverRef' in listed.groups[0], false);
  assert.deepEqual(sqlite.prepare('SELECT * FROM artists ORDER BY id').all(), originals);
});

test('group candidate search finds registered artists by ID, name and pronunciation', async t => {
  const { context } = fixture(t);
  const find = async q => (await findArtistGroupCandidates(context(), new URLSearchParams({ q }))).candidates.map(a => a.id);
  assert.deepEqual(await find(otherYoutube), [otherYoutube]);
  assert.deepEqual(await find('フェニックス'), [otherSource]);
  assert.deepEqual(await find('fenikkusu'), [otherSource]);
  assert.deepEqual(await find('art_youtube_unvisited'), []);
  await assert.rejects(createArtistGroup(context(), {
    expectedRevision: 0, memberIds: ['art_youtube_unvisited', local],
  }), { status: 404 });
  await assert.rejects(findArtistGroupCandidates(context(), new URLSearchParams('q=one&q=two')), { status: 400 });
});

test('competing group edits share the same revision and never overwrite each other', async t => {
  const { context } = fixture(t);
  const outcomes = await Promise.allSettled([
    createArtistGroup(context(), { expectedRevision: 0, memberIds: [youtube, local] }),
    createArtistGroup(context('two'), { expectedRevision: 0, memberIds: [otherSource, otherYoutube] }),
  ]);
  const accepted = outcomes.filter(result => result.status === 'fulfilled');
  const rejected = outcomes.filter(result => result.status === 'rejected');
  assert.equal(accepted.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'REVISION_CONFLICT');
  const state = await readArtistLinksState(context().db);
  assert.equal(state.revision, accepted[0].value.revision);
  assert.equal(state.list.length, 1);
});

test('invalid, revoked and mismatched sessions cannot change groups', async t => {
  const { context, sqlite } = fixture(t);
  const input = { expectedRevision: 0, memberIds: [youtube, local] };
  await assert.rejects(createArtistGroup({ db: context().db }, input), { status: 401 });
  await assert.rejects(createArtistGroup({ ...context(), session: { ...context().session, tokenHash: 'token-two' } }, input), { status: 401 });
  sqlite.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ?').run(time, 'one');
  await assert.rejects(createArtistGroup(context(), input), { status: 401 });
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

test('standalone artist groups support custom names, aliases, members and explicit dissolve', async t => {
  const { context, sqlite, bucket } = fixture(t);
  const created = await createArtistGroup(context(), {
    expectedRevision: 0, memberIds: [local, youtube], name: '凤凰传奇',
  });
  const groupId = created.group.id;
  const renamed = await updateArtistGroup(context(), groupId, {
    expectedRevision: 1, name: '凤凰传奇 Phoenix', aliases: ['凤凰传奇组合'],
  });
  assert.equal(renamed.revision, 2);
  assert.equal(renamed.group.name, '凤凰传奇 Phoenix');
  assert.deepEqual(renamed.group.aliases, ['凤凰传奇组合']);
  const aliases = sqlite.prepare(`SELECT name, normalized FROM catalog_aliases
    WHERE kind = 'artist' AND entity_id = ? ORDER BY name`).all(groupId);
  assert.deepEqual(aliases.map(row => [row.name, row.normalized]), [['凤凰传奇组合', '凤凰传奇组合']]);
  await assert.rejects(updateArtistGroup(context(), groupId, { expectedRevision: 2, coverSourceArtistId: youtube }),
    { status: 400 });
  await assert.rejects(updateArtistGroup(context(), groupId, { expectedRevision: 2, clearCover: true }),
    { status: 400 });

  const added = await addArtistGroupMember(context(), groupId, { expectedRevision: 2, artistId: otherYoutube });
  assert.equal(added.revision, 3);
  assert.deepEqual(added.group.members.map(member => member.id), [local, youtube, otherYoutube]);
  const duplicate = await addArtistGroupMember(context(), groupId, { expectedRevision: 3, artistId: otherYoutube });
  assert.equal(duplicate.revision, 3);
  assert.deepEqual(duplicate.group.members.map(member => member.id), [local, youtube, otherYoutube]);
  const removed = await removeArtistGroupMember(context(), groupId, youtube, { expectedRevision: 3 });
  assert.equal(removed.revision, 4);
  assert.equal(removed.dissolved, false);
  assert.deepEqual(removed.group.members.map(member => member.id), [local, otherYoutube]);

  const meta = JSON.parse(sqlite.prepare('SELECT metadata_json FROM artist_groups WHERE id = ?').get(groupId).metadata_json);
  meta.artistPhotos = { revision: 1, mode: 'manual', photo: { ref: 'current' } };
  sqlite.prepare('UPDATE artist_groups SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), groupId);
  bucket.objects.add(`media/artist-photos/${groupId}`);

  const single = await removeArtistGroupMember(context(), groupId, otherYoutube, { expectedRevision: 4 });
  assert.equal(single.revision, 5);
  assert.equal(single.dissolved, false);
  assert.deepEqual(single.group.members.map(member => member.id), [local]);
  assert.equal(single.group.name, '凤凰传奇 Phoenix');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_groups WHERE id = ?').get(groupId).n, 1);
  const dissolved = await dissolveArtistGroup(context(), groupId, { expectedRevision: 5 });
  assert.equal(dissolved.revision, 6);
  assert.equal(dissolved.dissolved, true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_groups').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_group_members').get().n, 0);
  assert.equal(bucket.objects.has(`media/artist-photos/${groupId}`), false, 'dissolved group fixed photo deleted');
  const state = await readArtistLinksState(context().db);
  assert.deepEqual(state.links, {});
  const candidates = await findArtistGroupCandidates(context(), new URLSearchParams({ q: '凤凰传奇' }));
  assert.equal(candidates.candidates.find(item => item.id === local).groupId, null);
});

test('creating a group from unlinked members and removing the last member dissolves it', async t => {
  const { context, sqlite, bucket } = fixture(t);
  const created = await createArtistGroup(context(), {
    expectedRevision: 0, memberIds: [local, youtube], name: '自定义总歌手', aliases: ['别名一'],
  });
  assert.equal(created.revision, 1);
  assert.match(created.group.id, groupPattern);
  assert.equal(created.group.name, '自定义总歌手');
  assert.deepEqual(created.group.sources.sort(), ['local', 'youtube']);
  assert.match(created.group.coverUrl ?? '', /^$|^\/media\//u);
  await assert.rejects(createArtistGroup(context(), { expectedRevision: 1, memberIds: [local] }),
    { code: 'INVALID_REQUEST', status: 400 });
  await assert.rejects(createArtistGroup(context(), { expectedRevision: 1, memberIds: [local, otherSource] }),
    { code: 'ARTIST_ALREADY_LINKED', status: 409 });
  await assert.rejects(createArtistGroup(context(), { expectedRevision: 1, memberIds: [otherSource, otherYoutube], name: '  ' }),
    { status: 400 });
  const createdMeta = JSON.parse(sqlite.prepare('SELECT metadata_json FROM artist_groups WHERE id = ?').get(created.group.id).metadata_json);
  assert.equal('anchorArtistId' in createdMeta, false);
  const removed = await removeArtistGroupMember(context(), created.group.id, local, { expectedRevision: 1 });
  assert.equal(removed.group.members.length, 1);
  const meta = JSON.parse(sqlite.prepare('SELECT metadata_json FROM artist_groups WHERE id = ?').get(created.group.id).metadata_json);
  assert.equal('anchorArtistId' in meta, false);
  meta.artistPhotos = { revision: 1, mode: 'manual', photo: { ref: 'current' } };
  sqlite.prepare('UPDATE artist_groups SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), created.group.id);
  sqlite.prepare(`INSERT INTO member_history (account_id, kind, item_id, played_at, event_id, play_count, manual_count)
    VALUES ('one', 'artist', ?, ?, 'evt-1', 1, 0)`).run(created.group.id, time);
  bucket.objects.add(`media/artist-photos/${created.group.id}`);
  const gone = await removeArtistGroupMember(context(), created.group.id, youtube, { expectedRevision: 2 });
  assert.equal(gone.dissolved, true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM artist_groups').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM catalog_aliases WHERE entity_id = ?').get(created.group.id).n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM member_history WHERE kind = 'artist' AND item_id = ?").get(created.group.id).n, 0);
  assert.equal(bucket.objects.has(`media/artist-photos/${created.group.id}`), false);
});
