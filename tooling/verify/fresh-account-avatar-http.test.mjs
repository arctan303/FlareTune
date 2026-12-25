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
      'X-FlareTune-Expected-Account': session.data.user.accountId }), ...headers });
    if (method !== 'GET' && method !== 'HEAD') {
      if (!metadata.has('Origin')) metadata.set('Origin', origin);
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
  await expectJson(await call('/api/auth/setup', { method: 'POST', body: { setupSecret,
    username: 'avatar-admin', password: administratorPassword } }), 201);
  const admin = await signIn('avatar-admin', administratorPassword);
  await expectJson(await call('/api/admin/accounts', { method: 'POST', session: admin,
    body: { username: 'avatar-member', temporaryPassword } }), 201);
  const limited = await signIn('avatar-member', temporaryPassword);
  await expectJson(await call('/api/account/avatar', { method: 'PUT', session: limited,
    body: webp, headers: { 'Content-Type': 'image/webp' } }), 403);
  await expectJson(await call('/api/auth/change-password', { method: 'POST', session: limited,
    body: { newPassword: memberPassword } }), 200);
  const member = await signIn('avatar-member', memberPassword);
  const upload = (headers = {}) => call('/api/account/avatar', { method: 'PUT', session: member, body: webp,
    headers: { 'Content-Type': 'image/webp', ...headers } });
  await expectJson(await upload({ Origin: 'https://evil.example' }), 403);
  const saved = await expectJson(await upload(), 200);
  assert.ok(saved.imageId);
  assert.match(saved.url, /^\/api\/account\/images\/[a-f0-9-]{36}\?v=\d+$/u);
  await expectJson(await call(saved.url), 401);
  await expectJson(await call(saved.url, { session: admin }), 404);

  const imageResponse = await call(saved.url, { session: member });
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('Cache-Control'), 'private, max-age=86400, immutable');
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), webp);
  assert.deepEqual((await signIn('avatar-member', memberPassword)).data.user.avatar, saved);
  assert.deepEqual((await expectJson(await call('/api/auth/session', { session: member }), 200)).user.avatar, saved);
  const removed = await expectJson(await call('/api/account/avatar', { method: 'DELETE', session: member }), 200);
  assert.equal(removed.imageId, null);
  assert.equal(removed.url, null);
  assert.deepEqual((await expectJson(await call('/api/auth/session', { session: member }), 200)).user.avatar, removed);
  await expectJson(await call(saved.url, { session: member }), 404);

  const playlistsPath = '/api/account/playlists';
  const { playlist } = await expectJson(await call(playlistsPath, { method: 'POST', session: member,
    body: { name: 'Road' } }), 201);
  const coverPath = `/api/account/playlists/${playlist.id}/cover`;
  const uploadCover = (session, headers = {}) => call(coverPath, { method: 'PUT', session, body: coverWebp,
    headers: { 'Content-Type': 'image/webp', ...headers } });
  await expectJson(await uploadCover(undefined), 401);
  await expectJson(await uploadCover(member, { Origin: 'https://evil.example' }), 403);
  await expectJson(await call(coverPath, { method: 'PUT', session: admin, body: coverWebp,
    headers: { 'Content-Type': 'image/webp' } }), 404);
  const applied = await expectJson(await uploadCover(member), 200);
  assert.match(applied.url, /^\/api\/account\/images\/[a-f0-9-]{36}\?v=\d+$/u);
  await expectJson(await call(applied.url, { session: admin }), 404);
  const bound = await expectJson(await call(`${playlistsPath}/${playlist.id}`, { session: member }), 200);
  assert.equal(bound.playlist.customCoverUrl, applied.url);
  assert.equal(bound.playlist.revision, playlist.revision);
  const { items } = await expectJson(await call('/api/account/library', { session: member }), 200);
  assert.equal(items.find(item => item.id === playlist.id).coverUrl, applied.url);
  const bytes = await call(applied.url, { session: member });
  assert.equal(bytes.status, 200);
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), coverWebp);
  const cleared = await expectJson(await call(coverPath, { method: 'DELETE', session: member }), 200);
  assert.equal(cleared.imageId, null);
  await expectJson(await call(applied.url, { session: member }), 404);
});
