import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { findArtistLinkCandidates, readArtistLinks, updateArtistLink } from './freshArtistLinks.js';

const time = '2026-01-01T00:00:00.000Z';
const local = 'art_loc_one';
const youtube = 'art_youtube_one';
const otherYoutube = 'art_youtube_two';
const otherSource = 'art_other_three';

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
  const db = { prepare: sql => ({ bind: (...args) => ({
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; },
  }) }) };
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
  assert.deepEqual(await update(youtube, local, 0), { revision: 1, links: { [youtube]: local } });
  const after = await findArtistLinkCandidates(context('two'), query);
  assert.deepEqual(after.artists.map(a => [a.id, a.canonicalArtistId]), [[local, local], [youtube, local]]);
  assert.deepEqual(await update(youtube, local, 1, 'owner'), { revision: 1, links: { [youtube]: local } });
  assert.deepEqual(await update(youtube, null, 1, 'two'), { revision: 2, links: {} });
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
  await update(youtube, local, 0);
  assert.deepEqual(await update(otherSource, youtube, 1), { revision: 2, links: { [youtube]: local, [otherSource]: local } });
  assert.deepEqual((await update(otherYoutube, local, 2)).links, { [youtube]: local, [otherSource]: local, [otherYoutube]: local });
  await assert.rejects(update(local, otherSource, 3), { status: 400 });
  await assert.rejects(update(youtube, 'art_loc_else', 3), { code: 'ARTIST_ALREADY_LINKED', status: 409 });
  assert.deepEqual((await update(youtube, null, 3)).links, { [otherSource]: local, [otherYoutube]: local });
  assert.deepEqual((await update(local, youtube, 4)).links, { [otherSource]: youtube, [otherYoutube]: youtube, [local]: youtube });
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
  assert.deepEqual(await readArtistLinks(context()), accepted[0].value);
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
  assert.deepEqual(await readArtistLinks(context('two')), { revision: 0, links: {} });
});
