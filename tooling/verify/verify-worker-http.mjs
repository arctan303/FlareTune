import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PREVIEW_SETUP_SECRET = 'flaretune-local-preview-fixture-only-2026';

export async function verifyWorkerHttp(base = 'http://127.0.0.1:8790', { fetchImpl = globalThis.fetch } = {}) {
  const origin = new URL(base).origin;
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname));
  const account = 'worker-preview-owner';
  const password = 'worker-preview-fixture';
  const headers = {
    'Content-Type': 'application/json', Origin: origin, 'X-Requested-With': 'FlareTune',
    'CF-Connecting-IP': '192.0.2.6',
  };
  const call = (path, options) => fetchImpl(origin + path, options);
  const post = (path, payload) => call(path, { method: 'POST', headers, body: JSON.stringify(payload) });
  const result = async (response, status) => {
    assert.equal(response.status, status);
    const body = await response.json();
    assert.equal(body.ok, status < 400);
    return body.data ?? body;
  };

  const home = await call('/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('Content-Type') || '', /text\/html/iu);
  assert.match(await home.text(), /<html\b/iu);
  assert.deepEqual(await result(await call('/api/instance/status'), 200),
    {
      state: 'setup_required',
      schemaVersion: 0,
      targetVersion: 2,
      serverVersion: '1.1.0',
      requiredDbVersion: '1.1.0',
      minClientVersion: '1.1.0',
    });
  assert.equal((await result(await call('/api/tracks'), 503)).error, 'INTERNAL_ERROR');
  await result(await post('/api/auth/setup', { setupSecret: PREVIEW_SETUP_SECRET, username: account, password }), 201);
  assert.equal((await result(await call('/api/instance/status'), 200)).state, 'ready');
  const response = await post('/api/auth/login', { username: account, password });
  const cookie = response.headers.get('Set-Cookie')?.split(';', 1)[0];
  const session = await result(response, 200);
  assert.ok(cookie && session.authenticated);
  assert.equal((await result(await call('/api/auth/session', { headers: { Cookie: cookie } }), 200)).user.username, account);
  await result(await call('/api/tracks'), 401);
  assert.deepEqual((await result(await call('/api/tracks', { headers: { Cookie: cookie } }), 200)).tracks, []);
  const deniedMedia = await call('/media/tracks/trk_loc_missing');
  assert.equal(deniedMedia.status, 401);
  assert.equal(deniedMedia.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await deniedMedia.json(), { ok: false, error: 'UNAUTHORIZED', message: 'Sign in first' },
    'Denied media must return only an authorization error');
  // workerd on Windows can reset its preview connection after rejecting an unread POST body.
  await result(await post('/api/auth/setup', { setupSecret: PREVIEW_SETUP_SECRET, username: account, password }), 409);
  return { ok: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  verifyWorkerHttp(process.argv[2]).then(() => console.log('fresh worker preview: PASS'));
}
