import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as esbuild from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { bundleWorkerModules } from '../dev/bundle-worker-modules.mjs';

const origin = 'https://avatar-fixture.test';
const setupSecret = 'isolated-avatar-workerd-synthetic-proof';
const administratorPassword = 'avatar-admin-fixture';
const temporaryPassword = 'avatar-temporary-fixture';
const memberPassword = 'avatar-member-fixture';
const webp = Buffer.from('UklGRi4AAABXRUJQVlA4TCIAAAAv/8F/AAdQuKo0tf8BgUCyv/cMRfQ/4z//+c9//vOf//wf', 'base64');
const coverWebp = Buffer.from('UklGRlAAAABXRUJQVlA4TEMAAAAv/8P/AAdQsqoUtv8BgUCyv/kERfQ/4z//+c9//vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//zfAA==', 'base64');
const slotPath = '/api/account/images/slots/avatar/avatar';
const uploadPath = '/api/account/images/upload/avatar';

async function expectJson(response, status) {
  const payload = await response.json();
  assert.equal(response.status, status, JSON.stringify(payload));
  assert.equal(payload.ok, status < 400);
  return payload.data ?? payload;
}

test('native Worker keeps avatars and personal playlist covers account-private', { timeout: 45_000 }, async t => {
  const sourceRoot = process.env.FLARETUNE_WORKER_SOURCE_ROOT || fileURLToPath(new URL('../../', import.meta.url));
  const bundle = await bundleWorkerModules({ esbuild, entryPoint: resolve(sourceRoot, 'server/src/flaretune.js'),
    buildOptions: { absWorkingDir: sourceRoot } });
  const worker = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'avatar-fixture', ...bundle,
    compatibilityDate: '2026-09-23', bindings: { SETUP_SECRET: setupSecret }, d1Databases: ['DB'], r2Buckets: ['MEDIA_BUCKET'],
    kvNamespaces: ['YTM_KV'], durableObjects: { YTM_MEDIA_RUNTIME: { className: 'YouTubeMediaRuntime', useSQLite: true } },
    outboundService() { throw new Error('Synthetic avatar test cannot contact external services'); } }] }));
  t.after(() => worker.dispose());

  const call = (path, { method = 'GET', session, body, headers = {} } = {}) => {
    const metadata = new Headers({ 'CF-Connecting-IP': '192.0.2.17', ...(session && { Cookie: session.cookie,
      'X-CSRF-Token': session.data.csrfToken, 'X-FlareTune-Expected-Account': session.data.user.accountId }), ...headers });
    if (method !== 'GET' && method !== 'HEAD') {
      metadata.set('Origin', origin);
      metadata.set('X-Requested-With', 'FlareTune');
      if (body !== undefined && !metadata.has('Content-Type')) {
        metadata.set('Content-Type', 'application/json');
        body = JSON.stringify(body);
      }
    }
    return worker.dispatchFetch(origin + path, { method, body, headers: metadata });
  };
  const signIn = async (username, password) => {
    const response = await call('/api/auth/login', { method: 'POST', body: { username, password } });
    const cookie = response.headers.get('Set-Cookie')?.split(';', 1)[0];
    assert.ok(cookie);
    return { cookie, data: await expectJson(response, 200) };
  };
  const setup = await expectJson(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 200);
  await expectJson(await call('/api/auth/setup', { method: 'POST', body: { proof: setup.proof,
    username: 'avatar-admin', password: administratorPassword } }), 201);
  const admin = await signIn('avatar-admin', administratorPassword);
  await expectJson(await call('/api/admin/accounts', { method: 'POST', session: admin,
    body: { username: 'avatar-member', temporaryPassword } }), 201);
  const limited = await signIn('avatar-member', temporaryPassword);
  await expectJson(await call(uploadPath, { method: 'POST', session: limited,
    body: webp, headers: { 'Content-Type': 'image/webp' } }), 403);
  await expectJson(await call('/api/auth/change-password', { method: 'POST', session: limited,
    body: { newPassword: memberPassword } }), 200);
  const member = await signIn('avatar-member', memberPassword);
  const upload = (headers = {}) => call(uploadPath, { method: 'POST', session: member, body: webp,
    headers: { 'Content-Type': 'image/webp', ...headers } });
  const save = (actor, imageId, revision) => call(slotPath, { method: 'PUT', session: actor, body: { imageId, revision } });
  await expectJson(await upload({ 'X-CSRF-Token': 'bad' }), 403);
  const image = await expectJson(await upload(), 201);
  assert.equal(image.byteSize, webp.length);
  assert.deepEqual([image.width, image.height], [512, 512]);
  await expectJson(await call(image.url), 401);
  await expectJson(await call(image.url, { session: admin }), 404);
  await expectJson(await save(admin, image.id, 0), 404);

  const saved = await expectJson(await save(member, image.id, 0), 200);
  const imageResponse = await call(image.url, { session: member });
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), webp);
  assert.deepEqual((await signIn('avatar-member', memberPassword)).data.user.avatar, saved);
  assert.deepEqual((await expectJson(await call('/api/auth/session', { session: member }), 200)).user.avatar, saved);
  await expectJson(await call(image.url, { method: 'DELETE', session: member, body: {} }), 409);
  const removed = await expectJson(await save(member, null, saved.revision), 200);
  assert.deepEqual(removed, { imageId: null, url: null, revision: saved.revision + 1 });
  assert.deepEqual((await expectJson(await call('/api/auth/session', { session: member }), 200)).user.avatar, removed);
  await expectJson(await call(image.url, { session: member }), 404);

  const playlistsPath = '/api/account/playlists';
  const { playlist } = await expectJson(await call(playlistsPath, { method: 'POST', session: member,
    body: { name: 'Road' } }), 201);
  const coverPath = '/api/account/images/upload/playlist';
  const uploadCover = (session, headers = {}) => call(coverPath, { method: 'POST', session, body: coverWebp,
    headers: { 'Content-Type': 'image/webp', ...headers } });
  const coverSlot = `/api/account/images/slots/playlist/${playlist.id}`;
  const saveCover = (session, imageId, revision) => call(coverSlot, { method: 'PUT', session, body: { imageId, revision } });
  await expectJson(await uploadCover(undefined), 401);
  await expectJson(await uploadCover(member, { 'X-CSRF-Token': 'bad' }), 403);
  const cover = await expectJson(await uploadCover(member), 201);
  assert.deepEqual([cover.width, cover.height, cover.byteSize], [1024, 1024, coverWebp.length]);
  await expectJson(await saveCover(admin, cover.id, 0), 404);
  await expectJson(await call(cover.url, { session: admin }), 404);
  const applied = await expectJson(await saveCover(member, cover.id, 0), 200);
  assert.deepEqual(applied, { imageId: cover.id, url: cover.url, revision: 1 });
  const bound = await expectJson(await call(`${playlistsPath}/${playlist.id}`, { session: member }), 200);
  assert.equal(bound.playlist.customCoverUrl, cover.url);
  assert.equal(bound.playlist.coverRevision, 1);
  assert.equal(bound.playlist.revision, playlist.revision);
  const { items } = await expectJson(await call('/api/account/library', { session: member }), 200);
  assert.equal(items.find(item => item.id === playlist.id).coverUrl, cover.url);
  const bytes = await call(cover.url, { session: member });
  assert.equal(bytes.status, 200);
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), coverWebp);
  await expectJson(await saveCover(member, null, 0), 409);
  assert.deepEqual(await expectJson(await saveCover(member, null, 1), 200), { imageId: null, url: null, revision: 2 });
  await expectJson(await call(cover.url, { session: member }), 404);
});
