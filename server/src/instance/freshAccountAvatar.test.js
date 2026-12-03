import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { handleFreshAccountAvatar, readFreshAvatarSlot } from './freshAccountAvatar.js';
import { readAccountPlaylist, readAccountPlaylists, updateAccountPlaylist } from './freshLibrary.js';

const stamp = '2026-01-01T00:00:00.000Z';
// A complete, lossless 512×512 WebP, kept local to the synthetic fixture.
const webp = Buffer.from('UklGRi4AAABXRUJQVlA4TCIAAAAv/8F/AAdQuKo0tf8BgUCyv/cMRfQ/4z//+c9//vOf//wf', 'base64');
const coverWebp = Buffer.from('UklGRlAAAABXRUJQVlA4TEMAAAAv/8P/AAdQsqoUtv8BgUCyv/kERfQ/4z//+c9//vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//zfAA==', 'base64');
const slotPath = '/api/account/images/slots/avatar/avatar';
const uploadPath = '/api/account/images/upload/avatar';
const coverPath = '/api/account/images/upload/playlist';
const coverSlot = id => `/api/account/images/slots/playlist/${id}`;

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  for (const [id, role] of [['one', 'member'], ['two', 'admin']]) {
    sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, id, id, role, stamp, stamp);
    sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'fixture-kdf',1,'salt','hash',?)`).run(id, stamp);
    sqlite.prepare(`INSERT INTO account_sessions (account_id, token_hash, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(id, `session-${id}`, stamp);
  }
  const db = {
    prepare: sql => ({ bind: (...args) => ({
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async run() { return { meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }; },
      async all() { return { results: sqlite.prepare(sql).all(...args) }; },
    }) }),
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const objects = new Map();
  const hooks = {};
  const getLog = [];
  const env = { MEDIA_BUCKET: {
    async put(key, bytes) {
      await hooks.beforePut?.(key);
      objects.set(key, { size: bytes.length, body: bytes });
      await hooks.afterPut?.(key);
      return { etag: 'fixture-etag' };
    },
    async get(key) { getLog.push(key); return objects.get(key) ?? null; },
    async head(key) { return objects.get(key) ?? null; },
    async delete(key) { await hooks.beforeDelete?.(key); objects.delete(key); },
  } };
  const call = (path, { method = 'GET', body, id = 'one', mime = 'application/json', session = {} } = {}) => {
    const request = new Request(`https://fixture.test${path}`, { method, headers: { 'Content-Type': mime },
      ...(body === undefined ? {} : { body: mime === 'application/json' ? JSON.stringify(body) : body }) });
    return handleFreshAccountAvatar(request, new URL(request.url), { db, env, accountId: id,
      session: { mode: 'normal', tokenHash: `session-${id}`, account: { accountId: id }, ...session } },
    (data, status = 200) => Response.json({ ok: true, data }, { status }));
  };
  const upload = async (id = 'one') => {
    const response = await call(uploadPath, { id, method: 'POST', body: webp, mime: 'image/webp' });
    assert.equal(response.status, 201);
    return (await response.json()).data;
  };
  const save = (imageId, revision, id = 'one') => call(slotPath, { method: 'PUT', id, body: { imageId, revision } });
  return { call, upload, save, db, sqlite, objects, getLog, hooks };
}

function addPlaylist(db, id, accountId = 'one', kind = 'regular') {
  db.prepare('INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, accountId, kind, id, stamp, stamp);
}

const data = async response => (await (await response).json()).data;

test('an owner can upload, display, replace and remove their own private avatar', async t => {
  const f = fixture(t);
  assert.deepEqual(await readFreshAvatarSlot(f.db, 'one'), { imageId: null, url: null, revision: 0 });
  const first = await f.upload();
  assert.deepEqual(first, { id: first.id, url: `/api/account/images/${first.id}`, width: 512, height: 512, byteSize: webp.length });
  assert.deepEqual((await (await f.save(first.id, 0)).json()).data, { imageId: first.id, url: first.url, revision: 1 });
  const response = await f.call(first.url);
  assert.equal(response.headers.get('Content-Type'), 'image/webp');
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), webp);
  const head = await f.call(first.url, { method: 'HEAD' });
  assert.equal(head.headers.get('Content-Length'), String(webp.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  const existingGets = f.getLog.length;
  await assert.rejects(f.call(first.url, { id: 'two' }), { status: 404 });
  await assert.rejects(f.call(first.url, { id: 'two', method: 'DELETE' }), { status: 404 });
  await assert.rejects(f.save(first.id, 0, 'two'), { status: 404 });
  assert.equal(f.getLog.length, existingGets, 'a different account cannot reach R2 even as administrator');
  assert.deepEqual(await readFreshAvatarSlot(f.db, 'two'), { imageId: null, url: null, revision: 0 });
  await assert.rejects(f.call(first.url, { method: 'DELETE' }), { status: 409 });

  const second = await f.upload();
  await assert.rejects(f.save(second.id, 0), { status: 409, code: 'revision_conflict' });
  assert.equal((await readFreshAvatarSlot(f.db, 'one')).imageId, first.id);
  await f.save(second.id, 1);
  assert.equal((await readFreshAvatarSlot(f.db, 'one')).imageId, second.id);
  await assert.rejects(f.call(first.url), { status: 404 });
  assert.equal(f.objects.size, 1);
  assert.deepEqual((await (await f.save(null, 2)).json()).data, { imageId: null, url: null, revision: 3 });
  assert.equal(f.objects.size, 0);
  await assert.rejects(f.call(second.url), { status: 404 });
});

test('failed or retired uploads preserve the selected avatar, and deleting drafts cannot be attached', async t => {
  const f = fixture(t);
  const first = await f.upload();
  await f.save(first.id, 0);
  await assert.rejects(f.call(uploadPath, { method: 'POST', mime: 'image/webp', body: new Uint8Array(30) }), { status: 400 });

  f.hooks.beforePut = () => { throw new Error('R2 failed'); };
  await assert.rejects(f.upload(), { status: 503, code: 'image_upload_failed' });
  assert.equal((await readFreshAvatarSlot(f.db, 'one')).imageId, first.id);
  f.hooks.beforePut = null;

  const draft = await f.upload();
  f.hooks.beforeDelete = () => { throw new Error('R2 delete failed'); };
  await assert.rejects(f.call(draft.url, { method: 'DELETE' }), { status: 503, code: 'image_delete_failed' });
  await assert.rejects(f.call(draft.url), { status: 404 });
  await assert.rejects(f.save(draft.id, 1), { status: 404 });
  f.hooks.beforeDelete = null;
  await f.call(draft.url, { method: 'DELETE' });

  f.hooks.afterPut = () => f.sqlite.prepare('UPDATE account_sessions SET revoked_at = ? WHERE token_hash = ?').run(stamp, 'session-one');
  await assert.rejects(f.upload(), { status: 503 });
  assert.equal(f.objects.size, 1);
  assert.equal((await readFreshAvatarSlot(f.db, 'one')).imageId, first.id);
  await assert.rejects(f.save(null, 1), { status: 409 });
  await assert.rejects(f.call(first.url, { session: { mode: 'must_change_password' } }), { status: 401 });
});

test('personal playlist covers are purpose-bound, account-private, and visible in list and detail', async t => {
  const f = fixture(t);
  addPlaylist(f.sqlite, 'road');
  addPlaylist(f.sqlite, 'favorite', 'one', 'favorite');
  addPlaylist(f.sqlite, 'other', 'two');
  const write = (imageId, revision, target = 'road', id = 'one') =>
    f.call(coverSlot(target), { method: 'PUT', id, body: { imageId, revision } });
  assert.deepEqual(await data(f.call(coverSlot('road'))), { imageId: null, url: null, revision: 0 });
  await assert.rejects(f.call(coverPath, { method: 'POST', body: webp, mime: 'image/webp' }), { status: 400 });
  const avatar = await f.upload();
  await assert.rejects(write(avatar.id, 0), { status: 404, code: 'image_not_found' });
  const response = await f.call(coverPath, { method: 'POST', body: coverWebp, mime: 'image/webp' });
  assert.equal(response.status, 201);
  const cover = await data(response);
  assert.deepEqual(cover, { id: cover.id, url: `/api/account/images/${cover.id}`, width: 1024, height: 1024, byteSize: coverWebp.length });
  assert.ok(f.objects.has(`users/one/playlist-covers/${cover.id}.webp`));
  await assert.rejects(f.save(cover.id, 0), { status: 404, code: 'image_not_found' });
  await assert.rejects(write(cover.id, 0, 'favorite'), { status: 404, code: 'playlist_not_found' });
  await assert.rejects(write(cover.id, 0, 'other'), { status: 404, code: 'playlist_not_found' });
  await assert.rejects(write(cover.id, 0, 'other', 'two'), { status: 404, code: 'image_not_found' });

  assert.deepEqual(await data(write(cover.id, 0)), { imageId: cover.id, url: cover.url, revision: 1 });
  const { playlists } = await readAccountPlaylists(f.db, 'one');
  const indexed = playlists.find(playlist => playlist.id === 'road');
  const { playlist: detail } = await readAccountPlaylist(f.db, 'one', 'road');
  assert.equal(indexed.coverUrl, cover.url);
  assert.equal(indexed.customCoverUrl, cover.url);
  assert.equal(indexed.coverRevision, 1);
  assert.equal(detail.customCoverUrl, cover.url);
  assert.equal(detail.coverRevision, 1);
  assert.equal(detail.revision, 1, 'updating a cover does not change the playlist edit revision');
  assert.deepEqual(Buffer.from(await (await f.call(cover.url)).arrayBuffer()), coverWebp);
  assert.deepEqual(await data(f.call(coverSlot('road'), { id: 'two' })), { imageId: null, url: null, revision: 0 });
  await assert.rejects(f.call(cover.url, { id: 'two' }), { status: 404 });
  await assert.rejects(f.call(cover.url, { id: 'two', method: 'DELETE' }), { status: 404 });
  await assert.rejects(f.call(cover.url, { session: { mode: 'must_change_password' } }), { status: 401 });
  await assert.rejects(f.call(cover.url, { method: 'DELETE' }), { status: 409, code: 'image_in_use' });
  await assert.rejects(write(null, 0), { status: 409, code: 'revision_conflict' });
  assert.deepEqual(await data(write(null, 1)), { imageId: null, url: null, revision: 2 });
  assert.equal((await readAccountPlaylist(f.db, 'one', 'road')).playlist.coverRevision, 2);
  await assert.rejects(f.call(cover.url), { status: 404 });
});

test('shared images remain until their final cover slot is cleared or deleted, and draft quota is shared', async t => {
  const f = fixture(t);
  addPlaylist(f.sqlite, 'road');
  addPlaylist(f.sqlite, 'walk');
  const makeCover = () => data(f.call(coverPath, { method: 'POST', body: coverWebp, mime: 'image/webp' }));
  const cover = await makeCover();
  const write = (target, imageId, revision) => f.call(coverSlot(target), { method: 'PUT', body: { imageId, revision } });
  await write('road', cover.id, 0);
  await write('walk', cover.id, 0);
  await write('road', null, 1);
  assert.equal((await f.call(cover.url)).status, 200);
  const session = { account: { accountId: 'one' }, tokenHash: 'session-one' };
  await updateAccountPlaylist(f.db, session, 'walk', 'delete', { expectedRevision: 1 });
  assert.deepEqual(await data(f.call(coverSlot('walk'))), { imageId: null, url: null, revision: 0 });
  assert.equal(f.sqlite.prepare("SELECT key FROM instance_settings WHERE key = 'account.playlist.slot.walk'").get(), undefined);
  assert.equal((await f.call(cover.url, { method: 'DELETE' })).status, 200);
  for (let i = 0; i < 8; i++) {
    await f.upload();
    await makeCover();
  }
  await assert.rejects(makeCover(), { status: 429, code: 'image_upload_limit' });
  await assert.rejects(f.upload(), { status: 429, code: 'image_upload_limit' });
});
