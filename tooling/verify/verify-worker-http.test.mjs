import test from 'node:test';
import assert from 'node:assert/strict';
import { PREVIEW_SETUP_SECRET, verifyWorkerHttp } from './verify-worker-http.mjs';

const origin = 'http://127.0.0.1:8790';
const sessionCookie = '__Host-ft_session=fixture';
const session = { authenticated: true, csrfToken: 'fixture-csrf', user: { username: 'worker-preview-owner' } };
const deny = { ok: false, error: 'UNAUTHORIZED', message: 'Sign in first' };
const ok = (data, status = 200, headers) => Response.json({ ok: true, data }, { status, headers });

function fixture({ leakMedia = false } = {}) {
  let claimed = false;
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const { pathname: path } = new URL(url);
    const { method = 'GET', body } = options;
    const cookie = new Headers(options.headers).get('Cookie');
    calls.push(method + ' ' + path);
    if (path === '/') {
      return new Response('<html><head></head><body></body></html>', { headers: { 'Content-Type': 'text/html' } });
    }
    if (path === '/api/instance/status') {
      return ok({ state: claimed ? 'ready' : 'setup_required', schemaVersion: claimed ? 1 : 0, targetVersion: 1 });
    }
    if (path === '/api/auth/verify-setup' && method === 'POST') {
      assert.equal(JSON.parse(body).setupSecret, PREVIEW_SETUP_SECRET);
      return ok({ proof: 'fixture-proof' });
    }
    if (path === '/api/auth/setup' && method === 'POST') {
      if (claimed) return Response.json({ ok: false, error: 'CONFLICT' }, { status: 409 });
      assert.equal(JSON.parse(body).proof, 'fixture-proof');
      claimed = true;
      return ok({}, 201);
    }
    if (!claimed) return Response.json({ ok: false, error: 'INTERNAL_ERROR' }, { status: 503 });
    if (path === '/api/auth/login' && method === 'POST') return ok(session, 200, { 'Set-Cookie': sessionCookie });
    if (path === '/api/auth/session' && cookie === sessionCookie) return ok(session);
    if (path === '/api/tracks' && cookie === sessionCookie) return ok({ tracks: [] });
    if (path === '/api/tracks') return Response.json(deny, { status: 401 });
    if (path === '/media/tracks/trk_loc_missing') {
      return Response.json({ ...deny, ...(leakMedia && { audio: 'unexpected private bytes' }) },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
    }
    assert.fail('Unexpected smoke request: ' + method + ' ' + path);
  };
  return { calls, fetchImpl };
}

test('HTTP smoke exercises cold claim, repeat-claim denial, session, and protected catalog and media', async () => {
  const { fetchImpl, calls } = fixture();
  assert.deepEqual(await verifyWorkerHttp(origin, { fetchImpl }), { ok: true });
  assert.equal(calls.filter(call => call === 'POST /api/auth/setup').length, 2);
  assert.equal(calls.filter(call => call === 'GET /api/tracks').length, 3);
  assert.deepEqual(calls.slice(-2), ['GET /media/tracks/trk_loc_missing', 'POST /api/auth/setup']);
});

test('HTTP smoke rejects unexpected media data even inside a non-cacheable authorization error', async () => {
  const { fetchImpl } = fixture({ leakMedia: true });
  await assert.rejects(verifyWorkerHttp(origin, { fetchImpl }), /Denied media must return only an authorization error/);
});
