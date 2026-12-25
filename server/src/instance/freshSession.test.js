import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { claimFreshInstance, FRESH_SCHEMA_VERSION } from './freshAuth.js';
import { routeFreshRequest } from './freshRouter.js';

const day = 86400000;
const start = Date.parse('2026-12-14T00:00:00Z');
const iso = ms => new Date(ms).toISOString();
const origin = 'https://music.test';

async function fixture(t, limited = false) {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  for (const statement of BASELINE_STATEMENTS) sql.exec(statement);
  const db = {
    prepare(query, args = []) {
      return {
        bind: (...params) => db.prepare(query, params),
        first: async () => sql.prepare(query).get(...args) ?? null,
        run: async () => {
          if (/^SELECT/i.test(query)) return { results: sql.prepare(query).all(...args) };
          if (/UPDATE account_sessions SET expires_at/i.test(query)) db.beforeRenew?.();
          return { meta: { changes: sql.prepare(query).run(...args).changes } };
        },
      };
    },
    batch: statements => Promise.all(statements.map(statement => statement.run())),
  };
  const credentials = { username: 'alice', password: 'fixture-password' };
  await claimFreshInstance(db, { state: 'setup_required', schemaVersion: FRESH_SCHEMA_VERSION }, credentials);
  if (limited) sql.exec('UPDATE account_credentials SET must_change_password=1');
  const call = (path, headers = {}, body) => routeFreshRequest(new Request(origin + '/api/auth/' + path, {
    headers: { Origin: origin, 'X-Requested-With': 'FlareTune', 'Content-Type': 'application/json', ...headers },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  }), { DB: db });
  const login = await call('login', {}, credentials);
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('Set-Cookie');
  const cookie = setCookie.split(';')[0];
  const { data } = await login.json();
  const session = extra => call('session', { Cookie: cookie, ...extra });
  const logout = () => call('logout', { Cookie: cookie }, {});
  const expires = () => sql.prepare('SELECT expires_at FROM account_sessions').get().expires_at;
  return { db, sql, data, setCookie, cookie, session, logout, expires };
}

test('normal login and returning after a week use a rolling 180-day cookie without daily write amplification', async t => {
  const f = await fixture(t);
  assert.match(f.setCookie, /Max-Age=15552000/);
  assert.equal(f.expires(), iso(start + 180 * day));
  t.mock.timers.tick(8 * day);
  const res = await f.session();
  const body = (await res.json()).data;
  assert.equal(body.authenticated, true);
  assert.equal(body.csrfToken, undefined);
  assert.equal(res.headers.get('Set-Cookie'), f.setCookie);
  assert.equal(f.expires(), iso(start + 188 * day));
  t.mock.timers.tick(day - 1);
  f.db.beforeRenew = () => assert.fail('unnecessary renewal write');
  assert.equal((await f.session()).status, 200);
  f.db.beforeRenew = null;
  t.mock.timers.tick(172 * day);
  assert.equal((await (await f.session()).json()).data.authenticated, true);
  t.mock.timers.tick(180 * day);
  assert.equal((await (await f.session()).json()).data.authenticated, false);
});

test('still-valid legacy session renews once across parallel requests, only for the correct account', async t => {
  const f = await fixture(t);
  f.sql.prepare('UPDATE account_sessions SET expires_at=?').run(iso(start + 7 * day));
  assert.equal((await f.session({ 'X-FlareTune-Expected-Account': 'other' })).status, 409);
  assert.equal(f.expires(), iso(start + 7 * day));
  const before = f.sql.prepare('SELECT total_changes() AS n').get().n;
  const responses = await Promise.all([f.session(), f.session()]);
  for (const res of responses) {
    assert.equal((await res.json()).data.authenticated, true);
    assert.equal(res.headers.get('Set-Cookie'), f.setCookie);
  }
  assert.equal(f.sql.prepare('SELECT total_changes() AS n').get().n - before, 1);
  assert.equal(f.expires(), iso(start + 180 * day));
  assert.equal((await f.logout()).status, 200);
  const after = await f.session();
  assert.equal(after.headers.get('Set-Cookie'), null);
  assert.equal((await after.json()).data.authenticated, false);
});

test('revocation between lookup and renewal cannot extend a session or issue a cookie', async t => {
  const f = await fixture(t);
  const old = f.expires();
  t.mock.timers.tick(2 * day);
  f.db.beforeRenew = () => f.sql.exec("UPDATE account_sessions SET revoked_at='revoked'");
  const res = await f.session();
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal((await res.json()).data.authenticated, false);
  assert.equal(f.expires(), old);
});

test('temporary password session remains limited to 15 minutes', async t => {
  const f = await fixture(t, true);
  assert.match(f.setCookie, /Max-Age=900;/);
  t.mock.timers.tick(14 * 60000);
  const res = await f.session();
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal((await res.json()).data.mustChangePassword, true);
  t.mock.timers.tick(60000);
  assert.equal((await (await f.session()).json()).data.authenticated, false);
});

test('retrying a lost renewal response repairs the old cookie without a second write', async t => {
  const f = await fixture(t);
  f.sql.prepare('UPDATE account_sessions SET expires_at=?').run(iso(start + 7 * day));
  t.mock.timers.tick(7 * day - 60000);
  const foreign = await f.session({ Origin: 'https://foreign.test' });
  assert.equal(foreign.headers.has('Set-Cookie'), false);
  assert.equal(f.expires(), iso(start + 7 * day));
  await f.session(); // The client did not receive the response.
  t.mock.timers.tick(30000);
  const expiresAt = f.expires();
  const retry = await f.session();
  assert.equal(retry.headers.get('Set-Cookie'), f.setCookie.replace('15552000', '15551970'));
  assert.equal(f.expires(), expiresAt);
  assert.equal((await f.session({ Origin: 'https://foreign.test' })).headers.has('Set-Cookie'), false);
});
