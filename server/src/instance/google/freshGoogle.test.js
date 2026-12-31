import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { hashPassword, tokenDigest } from '../../auth/local/crypto.js';
import { tokenFromCookie } from '../../auth/local/sessionCookie.js';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { authenticatePassword, readFreshSession } from '../freshAuth.js';
import { handleFreshGoogle } from '../freshGoogle.js';
import { encode } from './config.js';
import { pkceChallenge } from './oidc.js';

const origin = 'https://flaretune.example.com';
const clientId = 'flaretune-test.apps.googleusercontent.com';
const clientSecret = 'fixture-google-client-secret';
const password = 'A long local fixture password 42';
const subject = 'test-google-subject';
const time = '2026-01-01T00:00:00.000Z';
const encoder = new TextEncoder();
const keyPair = crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const configuration = { enabled: true, clientId, callbackOrigin: origin, clientSecret, revision: 0 };
const ok = (data, status = 200, headers) => Response.json({ ok: true, data }, { status, headers });

function wrapDb(sqlite) {
  return {
    prepare(sql) {
      return { bind(...params) {
        const statement = sqlite.prepare(sql);
        return {
          async first() { return statement.get(...params) ?? null; },
          async run() { return { meta: { changes: statement.run(...params).changes } }; },
          async all() {
            const before = sqlite.prepare('SELECT total_changes() AS count').get().count;
            const results = statement.all(...params);
            const after = sqlite.prepare('SELECT total_changes() AS count').get().count;
            return { results, meta: { changes: after - before } };
          },
        };
      } };
    },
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
}

async function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  const db = wrapDb(sqlite);
  const env = { SETUP_SECRET: 'fixture-unique-native-google-installation-secret' };
  const kdf = await hashPassword(password);
  for (const role of ['admin', 'member']) {
    sqlite.prepare('INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at) VALUES (?,?,?,?,?,?)')
      .run(role, role, role, role, time, time);
    sqlite.prepare('INSERT INTO account_credentials(account_id,kdf,kdf_iterations,salt,password_hash,updated_at) VALUES(?,?,?,?,?,?)')
      .run(role, kdf.kdf, 100_000, kdf.salt, kdf.password_hash, time);
  }
  const admin = await authenticatePassword(db, 'admin', password);
  const member = await authenticatePassword(db, 'member', password);
  const sessions = new Map([
    ['admin', await readFreshSession(db, admin.token)], ['member', await readFreshSession(db, member.token)],
  ]);
  const exchanges = [];
  const issue = { sub: subject, aud: clientId };
  let totalTokenCalls = 0;
  const fetchGoogle = async (url, init) => {
    assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit');
    const pair = await keyPair;
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [{ ...await crypto.subtle.exportKey('jwk', pair.publicKey), use: 'sig', kid: 'test-key' }] },
        { headers: { 'Cache-Control': 'public, max-age=7200' } });
    }
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    totalTokenCalls++;
    const body = init.body;
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('client_id'), clientId);
    assert.equal(body.get('client_secret'), clientSecret);
    assert.equal(body.get('redirect_uri'), origin + '/auth/google/callback');
    const expected = exchanges.find(item => item.code === body.get('code'));
    assert.ok(expected);
    assert.equal(await pkceChallenge(body.get('code_verifier')), expected.challenge);
    const now = Math.floor(Date.now() / 1000);
    const head = encode(encoder.encode(JSON.stringify({ alg: 'RS256', kid: 'test-key' })));
    const data = encode(encoder.encode(JSON.stringify({ iss: 'https://accounts.google.com', aud: issue.aud, iat: now,
      exp: now + 600, sub: issue.sub, nonce: expected.nonce, email: 'fixture@example.com', email_verified: 'true' })));
    const signature = encode(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, encoder.encode(head + '.' + data)));
    return Response.json({ id_token: `${head}.${data}.${signature}` });
  };
  const call = (path, { role, method = 'GET', body, cookie, requestOrigin = origin, secret = env, securityHeaders = true, fetchMetadata } = {}) => {
    const headers = new Headers({ 'CF-Connecting-IP': '192.0.2.8', ...fetchMetadata });
    if (cookie) headers.set('Cookie', cookie);
    if (method !== 'GET') {
      headers.set('Content-Type', 'application/json');
      if (securityHeaders) {
        headers.set('Origin', requestOrigin);
        headers.set('X-Requested-With', 'FlareTune');
      }
    }
    return handleFreshGoogle(new Request(requestOrigin + path, { method, headers,
      ...(body !== undefined && { body: JSON.stringify(body) }) }),
    { db, env: secret, session: sessions.get(role) ?? null, services: { fetchGoogle } }, ok);
  };
  async function form(response, code) {
    const browser = response.headers.getSetCookie()[0].split(';')[0];
    const url = new URL(response.headers.get('Location') ?? (await response.json()).data.url);
    assert.equal(url.origin, 'https://accounts.google.com');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/google/callback');
    exchanges.push({ code, challenge: url.searchParams.get('code_challenge'), nonce: url.searchParams.get('nonce') });
    return { browser, path: `/auth/google/callback?state=${url.searchParams.get('state')}&code=${code}` };
  }
  const configure = (body = configuration) => call('/api/admin/google', { role: 'admin', method: 'PUT', body });
  const bind = async () => {
    const step = await form(await call('/api/account/google/bind', { role: 'member', method: 'POST', body: {} }), 'bind-code');
    return call(step.path, { cookie: step.browser });
  };
  return { sqlite, db, call, form, bind, configure, issue, tokenCalls: () => totalTokenCalls, originalToken: member.token };
}

test('native Google configuration is administrator-only, masked and bound to the configured origin', async t => {
  const { sqlite, call, configure } = await fixture(t);
  const before = (await (await call('/api/admin/google', { role: 'admin' })).json()).data;
  assert.equal(before.revision, 0);
  assert.equal(before.enabled, false);
  await assert.rejects(() => call('/api/admin/google', { role: 'member' }), { code: 'FORBIDDEN' });
  const masked = (await (await configure()).json()).data;
  assert.equal(masked.callbackUrl, origin + '/auth/google/callback');
  assert.equal(masked.secretReady, true);
  assert.equal(masked.revision, 1);
  assert.equal('clientSecret' in masked, false);
  assert.equal(JSON.stringify(masked).includes(clientSecret), false);
  assert.equal(sqlite.prepare("SELECT value_json FROM instance_settings WHERE key='google.login'").get().value_json.includes(clientSecret), false);
  assert.deepEqual((await (await call('/api/auth/google/status')).json()).data, { enabled: true, nativeEnabled: true, desktopLoopback: true });
  assert.deepEqual((await (await call('/api/auth/google/status?client=desktop')).json()).data, { enabled: true, nativeEnabled: true, desktopLoopback: true });
  assert.deepEqual((await (await call('/api/auth/google/status?client=web')).json()).data, { enabled: true, nativeEnabled: false, desktopLoopback: true });
  assert.deepEqual((await (await call('/api/auth/google/status', { requestOrigin: 'https://another.example.com' })).json()).data,
    { enabled: false, nativeEnabled: false, desktopLoopback: false });
  assert.equal((await (await call('/api/auth/google/status', { secret: { SETUP_SECRET: 'another-fake-instance-secret-long-enough' } })).json()).data.enabled, false);
  await assert.rejects(configure, { code: 'CONFLICT' });
  await assert.rejects(() => call('/api/auth/google/start', { method: 'POST', body: {}, securityHeaders: false }), { code: 'FORBIDDEN' });
});

test('browser binding and login require browser state and signed Google subject without re-entering password', async t => {
  const { call, configure, form, db, issue, tokenCalls, originalToken } = await fixture(t);
  await configure();
  await assert.rejects(() => call('/api/account/google/bind', {
    role: 'member', method: 'POST', body: { currentPassword: 'legacy-unexpected-field' },
  }), { code: 'INVALID_REQUEST' });
  const binding = await form(await call('/api/account/google/bind', {
    role: 'member', method: 'POST', body: {},
  }), 'bind-code');
  assert.equal((await call(binding.path)).headers.get('Location'), '/?google=failed');
  assert.equal(tokenCalls(), 0);
  assert.equal((await call(binding.path, { cookie: binding.browser })).headers.get('Location'), '/settings/personal?google=bound');
  assert.equal((await call(binding.path, { cookie: binding.browser })).headers.get('Location'), '/?google=failed');
  assert.deepEqual((await (await call('/api/account/google', { role: 'member' })).json()).data,
    { ready: true, configured: true, bound: true, email: 'fixture@example.com' });

  const start = () => call('/api/auth/google/start', { method: 'POST', body: {} });
  const missing = await form(await start(), 'different-subject');
  issue.sub = 'different-google-subject-with-same-email';
  assert.equal((await call(missing.path, { cookie: missing.browser })).headers.get('Location'), '/?google=unbound');
  const wrongAud = await form(await start(), 'wrong-audience');
  issue.aud = 'not-this-client';
  assert.equal((await call(wrongAud.path, { cookie: wrongAud.browser })).headers.get('Location'), '/?google=failed');
  const login = await form(await start(), 'login-code');
  issue.sub = subject;
  issue.aud = clientId;
  const loggedIn = await call(login.path, { cookie: login.browser });
  const sessionCookie = loggedIn.headers.getSetCookie().find(item => item.startsWith('__Host-ft_session='));
  assert.equal(loggedIn.headers.get('Location'), '/');
  const token = tokenFromCookie(sessionCookie);
  const issued = await readFreshSession(db, token);
  assert.equal(issued.account.accountId, 'member');
  assert.equal(issued.mode, 'normal');
  assert.equal(tokenCalls(), 4);

  const removed = await call('/api/account/google/unbind', { role: 'member', method: 'POST', body: {} });
  assert.equal(removed.status, 200);
  assert.equal(removed.headers.get('Set-Cookie'), null);
  assert.ok(await readFreshSession(db, originalToken));
  assert.ok(await readFreshSession(db, token));
});

test('browser Google login returns to the settings page stored with its one-time transaction', async t => {
  const { call, configure, form, bind, db } = await fixture(t);
  await configure();
  assert.equal((await bind()).headers.get('Location'), '/settings/personal?google=bound');
  const start = returnPath => call('/api/auth/google/start', { method: 'POST', body: { returnPath } });

  const first = await form(await start('/settings/connections'), 'settings-connections');
  assert.equal((await call(first.path)).headers.get('Location'), '/?google=failed');
  const signedIn = await call(`${first.path}&returnPath=/settings/personal`, { cookie: first.browser });
  assert.equal(signedIn.headers.get('Location'), '/settings/connections');
  const sessionCookie = signedIn.headers.getSetCookie().find(item => item.startsWith('__Host-ft_session='));
  assert.equal((await readFreshSession(db, tokenFromCookie(sessionCookie))).account.role, 'member');
  assert.equal((await call(first.path, { cookie: first.browser })).headers.get('Location'), '/?google=failed');

  const second = await form(await start('/settings/features/sources'), 'settings-cancelled');
  const cancelPath = second.path.replace('&code=settings-cancelled', '&error=access_denied');
  const cancelled = await call(cancelPath, { cookie: second.browser });
  assert.equal(cancelled.headers.get('Location'), '/settings/features/sources?google=cancelled');
  assert.equal(cancelled.headers.getSetCookie().some(item => item.startsWith('__Host-ft_session=')), false);
});

test('browser Google login rejects non-settings or non-canonical return paths before creating state', async t => {
  const { call, configure, sqlite } = await fixture(t);
  await configure();
  const invalidPaths = [
    'https://other.example/settings/connections',
    'https://flaretune.example.com/settings/connections',
    '//other.example/settings/connections',
    '/settings/unknown',
    '/settings/connections?section=extra',
    '/settings/connections#tab',
    '/settings/%63onnections',
    '/home',
    null,
  ];
  for (const returnPath of invalidPaths) {
    await assert.rejects(() => call('/api/auth/google/start', { method: 'POST', body: { returnPath } }), { code: 'INVALID_REQUEST' });
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM google_oauth_states').get().count, 0);
});

test('cross-site Android browser navigation continues on the instance before starting OAuth', async t => {
  const { call, configure, sqlite } = await fixture(t);
  await configure();
  const challenge = await pkceChallenge('a'.repeat(43));
  const path = `/auth/google/native/start?client=android-debug&challenge=${challenge}`;
  const navigation = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
  const response = await call(path, { fetchMetadata: navigation });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^text\/html/);
  assert.equal(response.headers.has('Set-Cookie'), false);
  assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  const html = await response.text();
  const continuation = html.match(/http-equiv="refresh" content="0;url=([^"]+)"/)?.[1].replaceAll('&amp;', '&');
  assert.equal(continuation, `${path}&continue=1`);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM google_oauth_states').get().count, 0);

  const rejected = await call(path, { fetchMetadata: { ...navigation, 'Sec-Fetch-Dest': 'iframe' } });
  assert.equal(rejected.headers.get('Location'), 'flaretune-debug://auth/google/callback?error=google_unavailable');
  const repeated = await call(continuation, { fetchMetadata: navigation });
  assert.notEqual(repeated.status, 200);
  await assert.rejects(() => call('/auth/google/start', { fetchMetadata: navigation }), { code: 'FORBIDDEN' });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM google_oauth_states').get().count, 0);

  const sameOrigin = await call(continuation, { fetchMetadata: { ...navigation, 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(sameOrigin.status, 303);
  assert.equal(new URL(sameOrigin.headers.get('Location')).origin, 'https://accounts.google.com');
  assert.equal(sameOrigin.headers.getSetCookie().length, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM google_oauth_states').get().count, 1);
});

test('Android debug handoff is one-use, independently PKCE-bound and rejects configuration changes', async t => {
  const { call, form, bind, configure, db, sqlite, tokenCalls } = await fixture(t);
  await configure();
  assert.equal((await bind()).headers.get('Location'), '/settings/personal?google=bound');
  const verifier = 'a'.repeat(43);
  const challenge = await pkceChallenge(verifier);
  const start = () => call(`/auth/google/native/start?client=android-debug&challenge=${challenge}`);
  const native = await form(await start(), 'android-code');
  const callback = await call(native.path, { cookie: native.browser });
  const location = new URL(callback.headers.get('Location'));
  assert.equal(location.origin, 'null');
  assert.equal(location.protocol, 'flaretune-debug:');
  assert.equal(location.host, 'auth');
  const code = location.searchParams.get('code');
  assert.match(code, /^[A-Za-z0-9_-]{43}$/u);
  const digest = await tokenDigest(code);
  assert.ok(sqlite.prepare('SELECT state_hash FROM google_oauth_states WHERE state_hash=?').get(digest));
  assert.equal(sqlite.prepare('SELECT state_hash FROM google_oauth_states WHERE state_hash=?').get(code), undefined);
  const exchange = (handoff = code, codeVerifier = verifier) => call('/api/auth/google/exchange', { method: 'POST', body: { code: handoff, codeVerifier } });
  await assert.rejects(() => exchange(code, 'b'.repeat(43)), { code: 'GOOGLE_FAILED' });
  const signedIn = await exchange();
  const session = (await signedIn.json()).data;
  assert.equal(session.user.accountId, 'member');
  const cookie = signedIn.headers.getSetCookie()[0];
  const restored = await readFreshSession(db, tokenFromCookie(cookie));
  assert.equal(restored?.account.accountId, 'member');
  assert.equal(restored?.mode, 'normal');
  assert.ok(restored?.tokenHash);
  await assert.rejects(() => exchange(), { code: 'GOOGLE_FAILED' });

  const next = await form(await start(), 'cancelled-android-code');
  const nextCallback = await call(next.path, { cookie: next.browser });
  const nextCode = new URL(nextCallback.headers.get('Location')).searchParams.get('code');
  await configure({ ...configuration, enabled: false, clientSecret: '', revision: 1 });
  await configure({ ...configuration, enabled: true, clientSecret: '', revision: 2 });
  await assert.rejects(() => exchange(nextCode), { code: 'GOOGLE_FAILED' });

  const stale = await form(await start(), 'stale-android-code');
  // A new secret advances the configuration revision even when the client stays the same.
  await configure({ ...configuration, enabled: true, clientSecret: 'rotated-test-client-secret', revision: 3 });
  const previousCalls = tokenCalls();
  const staleCallback = await call(stale.path, { cookie: stale.browser });
  assert.equal(staleCallback.headers.get('Location'), 'flaretune-debug://auth/google/callback?error=failed');
  assert.equal(tokenCalls(), previousCalls);
});

test('desktop loopback handoff advertises support, validates port, redirects to 127.0.0.1 and exchanges once', async t => {
  const { call, form, bind, configure, db, tokenCalls } = await fixture(t);
  await configure();
  const status = (await (await call('/api/auth/google/status?client=desktop')).json()).data;
  assert.deepEqual(status, { enabled: true, nativeEnabled: true, desktopLoopback: true });
  assert.equal((await bind()).headers.get('Location'), '/settings/personal?google=bound');
  const verifier = 'd'.repeat(43);
  const challenge = await pkceChallenge(verifier);
  for (const invalid of ['', '&port=80', '&port=70000', '&port=abc', '&port=45123&port=45124']) {
    await assert.rejects(() => call(`/auth/google/native/start?client=desktop&challenge=${challenge}${invalid}`), { code: 'INVALID_REQUEST' });
  }
  const native = await form(await call(`/auth/google/native/start?client=desktop&challenge=${challenge}&port=45123`), 'desktop-code');
  const callback = await call(native.path, { cookie: native.browser });
  const location = new URL(callback.headers.get('Location'));
  assert.equal(location.protocol, 'http:');
  assert.equal(location.hostname, '127.0.0.1');
  assert.equal(location.port, '45123');
  assert.equal(location.pathname, '/auth/google/callback');
  const code = location.searchParams.get('code');
  assert.match(code, /^[A-Za-z0-9_-]{43}$/u);
  const exchange = (handoff = code, codeVerifier = verifier) => call('/api/auth/google/exchange', { method: 'POST', body: { code: handoff, codeVerifier } });
  await assert.rejects(() => exchange(code, 'e'.repeat(43)), { code: 'GOOGLE_FAILED' });
  const signedIn = await exchange();
  const session = (await signedIn.json()).data;
  assert.equal(session.user.accountId, 'member');
  const cookie = signedIn.headers.getSetCookie()[0];
  const restored = await readFreshSession(db, tokenFromCookie(cookie));
  assert.equal(restored?.account.accountId, 'member');
  assert.equal(restored?.mode, 'normal');
  assert.ok(restored?.tokenHash);
  await assert.rejects(() => exchange(), { code: 'GOOGLE_FAILED' });
  assert.ok(tokenCalls() >= 2);

  const cancelStart = await form(await call(`/auth/google/native/start?client=desktop&challenge=${challenge}&port=45124`), 'desktop-cancel');
  const cancelCallback = await call(cancelStart.path.replace('&code=desktop-cancel', '&error=access_denied'), { cookie: cancelStart.browser });
  assert.equal(cancelCallback.headers.get('Location'), 'http://127.0.0.1:45124/auth/google/callback?error=cancelled');
});

test('Google cannot sign in a bound account with a pending local password change', async t => {
  const { call, form, bind, configure, sqlite } = await fixture(t);
  await configure();
  assert.equal((await bind()).headers.get('Location'), '/settings/personal?google=bound');
  const attempt = await form(await call('/auth/google/start'), 'reset-password-code');
  sqlite.prepare("UPDATE account_credentials SET must_change_password=1 WHERE account_id='member'").run();
  const callback = await call(attempt.path, { cookie: attempt.browser });
  assert.equal(callback.headers.get('Location'), '/?google=unbound');
  assert.ok(callback.headers.getSetCookie().every(cookie => !cookie.startsWith('__Host-ft_session=')));
});
