import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { handleFreshAccountAvatar, readFreshAvatarSlot } from './freshAccountAvatar.js';
import { readAccountPlaylist, readAccountPlaylists, updateAccountPlaylist } from './freshLibrary.js';

const stamp = '2026-01-01T00:00:00.000Z';
const webp = Buffer.from('UklGRi4AAABXRUJQVlA4TCIAAAAv/8F/AAdQuKo0tf8BgUCyv/cMRfQ/4z//+c9//vOf//wf', 'base64');
const coverWebp = Buffer.from('UklGRlAAAABXRUJQVlA4TEMAAAAv/8P/AAdQsqoUtv8BgUCyv/kERfQ/4z//+c9//vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//zfAA==', 'base64');

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  for (const [id, role] of [['one', 'member'], ['two', 'admin']]) {
    sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, id, id, role, stamp, stamp);
    sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'fixture', 1, 'salt', 'hash', ?)`).run(id, stamp);
    sqlite.prepare(`INSERT INTO account_sessions (token_hash, account_id, mode, created_at, expires_at)
      VALUES (?, ?, 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(`session-${id}`, id, stamp);
  }
  const objects = new Map();
  const getLog = [];
  const hooks = { beforePut: null, beforeDelete: null };
  const bucket = {
    async put(key, value) {
      hooks.beforePut?.(key);
      objects.set(key, new Uint8Array(value));
      return { etag: 'etag-' + objects.size };
    },
    async get(key) {
      getLog.push(key);
      const data = objects.get(key);
      return data ? { body: data, size: data.byteLength, httpEtag: '"etag-1"' } : null;
    },
    async head(key) {
      getLog.push(key);
      const data = objects.get(key);
      return data ? { size: data.byteLength, httpEtag: '"etag-1"' } : null;
    },
    async delete(key) {
      hooks.beforeDelete?.(key);
      objects.delete(key);
    },
  };
  const db = {
    prepare(sql) {
      const make = args => ({
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        async run() { return { meta: { changes: sqlite.prepare(sql).run(...args).changes } }; },
      });
      return { ...make([]), bind: (...args) => make(args) };
    },
    batch: async statements => Promise.all(statements.map(statement => statement.all())),
  };
  const env = { MEDIA_BUCKET: bucket };
  const call = (path, { method = 'GET', id = 'one', body, mime, session } = {}) => {
    const headers = mime ? { 'Content-Type': mime } : {};
    const request = new Request(`https://instance.test${path}`, {
      method, headers, body: body && !(body instanceof Uint8Array) ? JSON.stringify(body) : body,
    });
    return handleFreshAccountAvatar(request, new URL(request.url), {
      db, env, accountId: id,
      session: { mode: 'normal', tokenHash: `session-${id}`, account: { accountId: id }, ...session },
    }, (data, status = 200) => Response.json({ ok: true, data }, { status }));
  };
  return { call, db, sqlite, objects, getLog, hooks };
}

function addPlaylist(db, id, accountId = 'one', kind = 'regular') {
  db.prepare('INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, accountId, kind, id, stamp, stamp);
}

const data = async response => (await (await response).json()).data;

test('single-step avatar upload writes accounts.avatar_ref directly with versioned immutable caching', async t => {
  const f = fixture(t);
  assert.deepEqual(await readFreshAvatarSlot(f.db, 'one'), { imageId: null, url: null, revision: 0 });
  const first = await data(f.call('/api/account/avatar', { method: 'PUT', mime: 'image/webp', body: webp }));
  assert.ok(first.imageId);
  assert.match(first.url, /^\/api\/account\/images\/[a-f0-9-]{36}\?v=\d+$/u);
  assert.equal(f.sqlite.prepare("SELECT avatar_ref FROM accounts WHERE account_id = 'one'").get().avatar_ref, first.imageId);

  const versioned = await f.call(first.url);
  assert.equal(versioned.headers.get('Content-Type'), 'image/webp');
  assert.equal(versioned.headers.get('Cache-Control'), 'private, max-age=86400, immutable');
  assert.deepEqual(Buffer.from(await versioned.arrayBuffer()), webp);

  const unversioned = await f.call(`/api/account/images/${first.imageId}`);
  assert.equal(unversioned.headers.get('Cache-Control'), 'private, no-cache');

  const head = await f.call(first.url, { method: 'HEAD' });
  assert.equal(head.headers.get('Content-Length'), String(webp.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  // Different account cannot read or hit R2.
  const getsBefore = f.getLog.length;
  await assert.rejects(f.call(first.url, { id: 'two' }), { status: 404 });
  assert.equal(f.getLog.length, getsBefore);

  // Replacing overwrites accounts.avatar_ref and deletes the old R2 object.
  const second = await data(f.call('/api/account/avatar', { method: 'PUT', mime: 'image/webp', body: webp }));
  assert.notEqual(second.imageId, first.imageId);
  assert.equal(f.objects.size, 1);
  await assert.rejects(f.call(first.url), { status: 404 });

  // Clearing removes accounts.avatar_ref and R2 object.
  const cleared = await data(f.call('/api/account/avatar', { method: 'DELETE' }));
  assert.equal(cleared.imageId, null);
  assert.equal(cleared.url, null);
  assert.equal(f.objects.size, 0);
  assert.equal(f.sqlite.prepare("SELECT avatar_ref FROM accounts WHERE account_id = 'one'").get().avatar_ref, null);
});

test('failed avatar upload leaves existing avatar intact and rejects bad sessions', async t => {
  const f = fixture(t);
  const first = await data(f.call('/api/account/avatar', { method: 'PUT', mime: 'image/webp', body: webp }));
  await assert.rejects(f.call('/api/account/avatar', { method: 'PUT', mime: 'image/webp', body: new Uint8Array(30) }), { status: 400 });
  f.hooks.beforePut = () => { throw new Error('R2 failed'); };
  await assert.rejects(f.call('/api/account/avatar', { method: 'PUT', mime: 'image/webp', body: webp }));
  assert.equal((await readFreshAvatarSlot(f.db, 'one')).imageId, first.imageId);
  f.hooks.beforePut = null;
  await assert.rejects(f.call(first.url, { session: { mode: 'must_change_password' } }), { status: 401 });
});

test('single-step playlist cover writes member_playlists.cover_ref directly and isolates accounts', async t => {
  const f = fixture(t);
  addPlaylist(f.sqlite, 'road');
  addPlaylist(f.sqlite, 'favorite', 'one', 'favorite');
  addPlaylist(f.sqlite, 'other', 'two');

  await assert.rejects(f.call('/api/account/playlists/road/cover', { method: 'PUT', mime: 'image/webp', body: webp }), { status: 400 });
  await assert.rejects(f.call('/api/account/playlists/favorite/cover', { method: 'PUT', mime: 'image/webp', body: coverWebp }), { status: 404 });
  await assert.rejects(f.call('/api/account/playlists/other/cover', { method: 'PUT', mime: 'image/webp', body: coverWebp }), { status: 404 });

  const cover = await data(f.call('/api/account/playlists/road/cover', { method: 'PUT', mime: 'image/webp', body: coverWebp }));
  assert.match(cover.url, /^\/api\/account\/images\/[a-f0-9-]{36}\?v=\d+$/u);
  const { playlists } = await readAccountPlaylists(f.db, 'one');
  const indexed = playlists.find(playlist => playlist.id === 'road');
  const { playlist: detail } = await readAccountPlaylist(f.db, 'one', 'road');
  assert.equal(indexed.coverUrl, cover.url);
  assert.equal(indexed.customCoverUrl, cover.url);
  assert.equal(detail.customCoverUrl, cover.url);
  assert.equal(detail.revision, 1, 'updating cover does not bump playlist edit revision');
  assert.deepEqual(Buffer.from(await (await f.call(cover.url)).arrayBuffer()), coverWebp);
  await assert.rejects(f.call(cover.url, { id: 'two' }), { status: 404 });

  const cleared = await data(f.call('/api/account/playlists/road/cover', { method: 'DELETE' }));
  assert.equal(cleared.imageId, null);
  assert.equal(f.objects.size, 0);
  assert.equal((await readAccountPlaylist(f.db, 'one', 'road')).playlist.customCoverUrl, null);
});

test('legacy two-step upload and slot routes return null (404)', async t => {
  const f = fixture(t);
  assert.equal(await f.call('/api/account/images/upload/avatar', { method: 'POST', mime: 'image/webp', body: webp }), null);
  assert.equal(await f.call('/api/account/images/slots/avatar/avatar'), null);
  assert.equal(await f.call('/api/account/images/00000000-0000-4000-8000-000000000001', { method: 'DELETE' }), null);
});
