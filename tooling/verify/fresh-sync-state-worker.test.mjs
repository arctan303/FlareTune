import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { BASELINE_STATEMENTS } from '../../server/src/instance/baseline.generated.js';
import { handleFreshAccountAvatar, playlistCoverSlotPrefix } from '../../server/src/instance/freshAccountAvatar.js';
import { createAccountPlaylist, updateAccountPlaylist } from '../../server/src/instance/freshLibrary.js';
import { handleFreshPersonalLibrary } from '../../server/src/instance/freshPersonalLibrary.js';
import { readFreshSyncState } from '../../server/src/instance/freshSyncState.js';
import { saveExtensionRow } from '../../server/src/sources/youtube/extension-store.js';
import { splitSqlStatements } from '../build/generate-migration-bundle.mjs';

const stamp = '2026-12-04T03:00:00.000Z';
const expires = '9999-12-31T00:00:00.000Z';
const tracks = ['track_one', 'track_two', 'track_three'];
const insertTrack = `INSERT INTO tracks (id, source, source_id, title, created_at, updated_at) VALUES (?, 'local', ?, ?, ?, ?)`;
const owner = { mode: 'normal', account: { accountId: 'owner' }, tokenHash: 'owner_session' };
const member = { mode: 'normal', account: { accountId: 'member' }, tokenHash: 'member_session' };
const readSql = name => readFileSync(new URL(`../../server/db/migrations-flaretune/${name}`, import.meta.url), 'utf8');

function fixture(t) {
  const worker = new Miniflare(convertV4MiniflareOptions({ workers: [{
    name: 'fresh-sync-state',
    modules: true,
    script: 'export default { fetch() { return new Response(null, { status: 404 }); } };',
    compatibilityDate: '2026-09-23',
    d1Databases: ['DB'],
    r2Buckets: ['MEDIA_BUCKET'],
    outboundService: () => { throw new Error('External requests are disabled in this fixture'); },
  }] }));
  t.after(() => worker.dispose());
  return worker.getBindings('fresh-sync-state');
}

test('existing version-one D1 data can add sync revisions without a backfill or reset on reapply',
  { timeout: 45_000 }, async t => {
    const { DB: db } = await fixture(t);
    const apply = name => db.batch(splitSqlStatements(readSql(name)).map(sql => db.prepare(sql)));
    await apply('0001_baseline.sql');
    await db.prepare(insertTrack).bind(tracks[0], tracks[0], 'Existing song', stamp, stamp).run();
    await db.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
      VALUES ('owner', 'owner', 'Owner', 'admin', ?, ?)`).bind(stamp, stamp).run();
    await db.prepare(`INSERT INTO member_playlists (id, account_id, name, created_at, updated_at)
      VALUES ('old_playlist', 'owner', 'Existing playlist', ?, ?)`).bind(stamp, stamp).run();
    await assert.rejects(readFreshSyncState(db, 'owner'), { status: 404, code: 'SYNC_STATE_UNAVAILABLE' });
    await apply('0003_sync_revisions.sql');
    assert.deepEqual(await readFreshSyncState(db, 'owner'), { catalogRevision: 1, libraryRevision: 0 });
    assert.equal(await db.prepare('SELECT title FROM tracks WHERE id = ?').bind(tracks[0]).first('title'), 'Existing song');
    assert.equal(await db.prepare("SELECT name FROM member_playlists WHERE id = 'old_playlist'").first('name'), 'Existing playlist');
    await db.prepare('UPDATE tracks SET title = ? WHERE id = ?').bind('Renamed song', tracks[0]).run();
    await db.prepare("UPDATE member_playlists SET name = ? WHERE id = 'old_playlist'").bind('Renamed playlist').run();
    await apply('0003_sync_revisions.sql');
    assert.deepEqual(await readFreshSyncState(db, 'owner'), { catalogRevision: 2, libraryRevision: 1 });
  });

test('D1 sync revisions describe committed changes and read only shared state and the active account row',
  { timeout: 45_000 }, async t => {
    const { DB: db, MEDIA_BUCKET } = await fixture(t);
    await db.batch(BASELINE_STATEMENTS.map(sql => db.prepare(sql)));
    const state = session => readFreshSyncState(db, session.account.accountId);
    const sql = (statement, ...args) => db.prepare(statement).bind(...args);
    const addTrack = id => sql(insertTrack, id, id, id, stamp, stamp);
    const context = { db, accountId: owner.account.accountId, session: owner, env: { MEDIA_BUCKET } };
    const success = value => value;
    async function put(handler, path, body) {
      const url = new URL(path, 'https://instance.test');
      const request = new Request(url, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
      return handler(request, url, context, success);
    }

    for (const session of [owner, member]) {
      const id = session.account.accountId;
      await db.batch([
        sql(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
          VALUES (?, ?, ?, 'member', ?, ?)`, id, id, id, stamp, stamp),
        sql(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
          VALUES (?, 'test', 1, 'test', 'test', ?)`, id, stamp),
        sql(`INSERT INTO account_sessions (token_hash, account_id, csrf_token, mode, created_at, expires_at)
          VALUES (?, ?, 'test', 'normal', ?, ?)`, session.tokenHash, id, stamp, expires),
      ]);
    }

    assert.deepEqual(await state(owner), { catalogRevision: 1, libraryRevision: 0 });
    await Promise.all(tracks.map(id => addTrack(id).run()));
    assert.deepEqual(await state(owner), { catalogRevision: 4, libraryRevision: 0 });
    await assert.rejects(db.batch([addTrack('rolled_back'), addTrack(tracks[0])]));
    assert.deepEqual(await state(owner), { catalogRevision: 4, libraryRevision: 0 });
    assert.equal(await sql('SELECT id FROM tracks WHERE id = ?', 'rolled_back').first(), null);

    const coldExternal = 'trk_youtube_temp';
    await sql(`INSERT INTO tracks (id, source, source_id, title, source_verified_at, created_at, updated_at)
      VALUES (?, 'youtube', 'temp', 'Temporary', ?, ?, ?)`, coldExternal, stamp, stamp, stamp).run();
    await sql(`INSERT INTO lyric_records (track_id, status, updated_at) VALUES (?, 'not_found', ?)`, coldExternal, stamp).run();
    await sql(`INSERT INTO member_play_events (account_id, event_id, track_id, played_at, received_at)
      VALUES ('owner', 'play_event', ?, ?, ?)`, tracks[0], stamp, stamp).run();
    assert.deepEqual(await state(owner), { catalogRevision: 4, libraryRevision: 0 });
    await sql(`UPDATE tracks SET cataloged_at = ? WHERE id = ?`, stamp, coldExternal).run();
    await sql(`UPDATE tracks SET cataloged_at = ?, updated_at = ? WHERE id = ?`, stamp, expires, coldExternal).run();
    assert.deepEqual(await state(owner), { catalogRevision: 5, libraryRevision: 0 });
    await sql(`UPDATE tracks SET cover_ref = ? WHERE id = ?`, 'cover/track.webp', tracks[1]).run();
    await sql(`DELETE FROM tracks WHERE id = ?`, coldExternal).run();
    assert.deepEqual(await state(member), { catalogRevision: 7, libraryRevision: 0 });

    const [owned, other] = await Promise.all([
      createAccountPlaylist(db, owner, { name: 'Owner list', trackIds: tracks, idempotencyKey: 'create_once' }),
      createAccountPlaylist(db, member, { name: 'Member list', trackIds: tracks.slice(0, 1) }),
    ]);
    const id = owned.playlist.id;
    assert.equal((await state(owner)).libraryRevision, 1);
    assert.equal((await state(member)).libraryRevision, 1);
    const replay = await createAccountPlaylist(db, owner, { name: 'Owner list', trackIds: tracks, idempotencyKey: 'create_once' });
    assert.equal(replay.playlist.id, id);
    const updates = await Promise.allSettled([
      updateAccountPlaylist(db, owner, id, 'replace', { expectedRevision: 1, trackIds: [tracks[1], tracks[0], tracks[2]] }),
      updateAccountPlaylist(db, owner, id, 'metadata', { expectedRevision: 1, name: 'Competing write' }),
    ]);
    assert.equal(updates.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(updates.find(result => result.status === 'rejected').reason.code, 'REVISION_CONFLICT');
    assert.equal((await state(owner)).libraryRevision, 2);
    assert.equal((await state(member)).libraryRevision, 1);
    await assert.rejects(updateAccountPlaylist(db, member, id, 'delete', { expectedRevision: 2 }), { code: 'PLAYLIST_NOT_FOUND' });
    const reordered = await updateAccountPlaylist(db, owner, id, 'replace', { expectedRevision: 2, trackIds: tracks.toReversed() });
    assert.deepEqual(reordered.playlist.tracks.map(track => track.id), tracks.toReversed());
    assert.equal((await state(owner)).libraryRevision, 3);

    const image = '12345678-1234-1234-1234-123456789abc';
    await sql(`INSERT INTO instance_settings (key, value_json, updated_at, updated_by) VALUES (?, '"ready"', ?, 'owner')`,
      `account.playlist.image.owner.${image}`, stamp).run();
    await sql(`INSERT INTO instance_settings (key, value_json, updated_at, updated_by) VALUES (?, 'null', ?, 'member')`,
      playlistCoverSlotPrefix + id, stamp).run();
    assert.equal((await state(owner)).libraryRevision, 3);
    assert.equal((await state(member)).libraryRevision, 1);
    await sql(`DELETE FROM instance_settings WHERE key = ?`, playlistCoverSlotPrefix + id).run();
    const cover = await put(handleFreshAccountAvatar, `/api/account/images/slots/playlist/${id}`, { imageId: image, revision: 0 });
    assert.equal(cover.imageId, image);
    assert.equal((await state(owner)).libraryRevision, 4);
    await put(handleFreshAccountAvatar, `/api/account/images/slots/playlist/${id}`, { imageId: null, revision: 1 });
    assert.equal((await state(owner)).libraryRevision, 5);

    await sql(`INSERT INTO artists (id, source, source_id, name, created_at, updated_at)
      VALUES ('artist', 'local', 'artist', 'Artist', ?, ?)`, stamp, stamp).run();
    const pin = await put((request, url, ctx, respond) => handleFreshPersonalLibrary(request, url, ctx, null, respond),
      '/api/account/library', { action: 'add', item: { kind: 'artist', id: 'artist' } });
    assert.equal(pin.items.some(item => item.id === 'artist'), true);
    assert.deepEqual(await state(owner), { catalogRevision: 8, libraryRevision: 6 });
    await sql(`UPDATE artists SET metadata_json = '{"artistPhotos":{"retryAfter":1000}}' WHERE id = 'artist'`).run();
    assert.equal((await state(owner)).catalogRevision, 8);
    await sql(`UPDATE artists SET metadata_json = '{"artistPhotos":{"photo":{"ref":"portrait.webp"}}}' WHERE id = 'artist'`).run();
    assert.deepEqual(await state(owner), { catalogRevision: 9, libraryRevision: 6 });
    assert.deepEqual(await state(member), { catalogRevision: 9, libraryRevision: 1 });

    const reads = [];
    const measured = {
      prepare(statement) {
        return { bind(accountId) {
          return { async first() {
            const result = await db.prepare(statement).bind(accountId).all();
            reads.push(result.meta.rows_read);
            return result.results[0];
          } };
        } };
      },
    };
    assert.deepEqual(await readFreshSyncState(measured, 'owner'), { catalogRevision: 9, libraryRevision: 6 });
    assert.deepEqual(reads, [2]);
    await updateAccountPlaylist(db, member, other.playlist.id, 'delete', { expectedRevision: 1 });
    assert.equal((await state(member)).libraryRevision, 2);
    await sql(`DELETE FROM accounts WHERE account_id = 'owner'`).run();
    assert.equal(await sql(`SELECT revision FROM member_library_sync WHERE account_id = 'owner'`).first(), null);
    assert.deepEqual(await state(member), { catalogRevision: 9, libraryRevision: 2 });

    const source = { enabled: true, epoch: 'fixture', status: 'ready', config: {}, secretsEnc: null, secretsIv: null };
    const updated = await saveExtensionRow({ db, env: {} }, { ...source, expectedRevision: 1, exists: true });
    assert.equal(updated.enabled, true);
    assert.equal((await state(member)).catalogRevision, 10);
    await assert.rejects(saveExtensionRow({ db, env: {} }, { ...source, expectedRevision: 1, exists: true }), { code: 'CONFLICT' });
    await sql(`DELETE FROM extensions WHERE id = 'youtube'`).run();
    await saveExtensionRow({ db, env: {} }, { ...source, exists: false });
    assert.deepEqual(await state(member), { catalogRevision: 12, libraryRevision: 2 });
  });
