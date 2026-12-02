import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { handleFreshProfile, readFreshUiLanguage } from './freshProfile.js';

const originalTimestamp = '2090-01-01T00:00:00.000Z';

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  for (const id of ['first', 'second']) {
    sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?)`).run(id, id, id, originalTimestamp, originalTimestamp);
    sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'fixture', 1, '?', '?', ?)`).run(id, originalTimestamp);
    sqlite.prepare(`INSERT INTO account_sessions (account_id, token_hash, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(id, `session-${id}`, originalTimestamp);
  }
  const db = { prepare: sql => ({ bind: (...args) => ({
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async run() { return { meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }; },
  }) }) };
  const call = (route, body, accountId = 'first', overrides = {}) => {
    const request = new Request(`https://fixture.test/api/account/${route}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const session = { tokenHash: `session-${accountId}`, mode: 'normal', account: { accountId }, ...overrides };
    return handleFreshProfile(request, new URL(request.url), { db, session, accountId }, Response.json);
  };
  return { sqlite, call, db };
}

test('a member changes their own profile and can clear their nickname without changing username', async t => {
  const { sqlite, call } = fixture(t);
  const apply = await call('profile', { displayName: '  第一位听众  ' });
  assert.deepEqual(await apply.json(), { user: { accountId: 'first', username: 'first', displayName: '第一位听众', role: 'member' } });
  assert.equal(sqlite.prepare('SELECT updated_at FROM accounts WHERE account_id = ?').get('first').updated_at,
    '2090-01-01T00:00:00.001Z');
  const clear = await call('profile', { displayName: ' ' });
  assert.equal((await clear.json()).user.displayName, '');
  assert.equal(sqlite.prepare('SELECT display_name FROM accounts WHERE account_id = ?').get('second').display_name, 'second');
  await assert.rejects(call('profile', { displayName: 'Other', accountId: 'second' }), { code: 'INVALID_REQUEST' });
  await assert.rejects(call('profile', { displayName: 'bad\nname' }), { code: 'INVALID_REQUEST' });
  await assert.rejects(call('profile', { displayName: 34 }), { code: 'INVALID_REQUEST' });
});

test('interface preference persists per account, and stale or limited sessions cannot write', async t => {
  const { sqlite, call, db } = fixture(t);
  assert.equal(await readFreshUiLanguage(db, 'first'), 'auto');
  assert.deepEqual(await (await call('ui-language', { uiLanguage: 'zh-Hant' })).json(), { uiLanguage: 'zh-Hant' });
  assert.equal(await readFreshUiLanguage(db, 'first'), 'zh-Hant');
  assert.equal(await readFreshUiLanguage(db, 'second'), 'auto');
  await assert.rejects(call('ui-language', { uiLanguage: 'zh-TW' }), { code: 'INVALID_REQUEST' });
  await assert.rejects(call('ui-language', { uiLanguage: 'en' }, 'first', { tokenHash: 'session-second' }), { code: 'UNAUTHORIZED' });
  await assert.rejects(call('profile', { displayName: 'Forbidden' }, 'first', { mode: 'must_change_password' }), { code: 'UNAUTHORIZED' });
  sqlite.prepare('UPDATE account_credentials SET must_change_password = 1 WHERE account_id = ?').run('first');
  await assert.rejects(call('ui-language', { uiLanguage: 'en' }), { code: 'UNAUTHORIZED' });
  await assert.rejects(call('profile', { displayName: 'Forbidden' }), { code: 'UNAUTHORIZED' });
  assert.equal(await readFreshUiLanguage(db, 'first'), 'zh-Hant');
});
