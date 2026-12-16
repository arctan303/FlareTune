import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { BASELINE_STATEMENTS } from '../../server/src/instance/baseline.generated.js';
import { routeFreshRequest } from '../../server/src/instance/freshRouter.js';
import { claimFreshInstance, FRESH_SCHEMA_VERSION } from '../../server/src/instance/freshAuth.js';

const origin = 'https://flaretune.test';

class InstrumentedStatement {
  constructor(sqlite, queries, sql, params = []) {
    this.sqlite = sqlite;
    this.queries = queries;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new InstrumentedStatement(this.sqlite, this.queries, this.sql, params);
  }
  async first(column) {
    this.queries.push(this.sql);
    const row = this.sqlite.prepare(this.sql).get(...this.params) ?? null;
    if (!row) return null;
    return column ? row[column] : row;
  }
  async all() {
    this.queries.push(this.sql);
    return { results: this.sqlite.prepare(this.sql).all(...this.params) };
  }
  async run() { return this.execute(); }
  execute() {
    this.queries.push(this.sql);
    const stmt = this.sqlite.prepare(this.sql);
    if (/^\s*(SELECT|WITH)\b|\bRETURNING\b/iu.test(this.sql)) return { results: stmt.all(...this.params) };
    const info = stmt.run(...this.params);
    return { meta: { changes: Number(info.changes ?? 0) } };
  }
}

function createMemoryD1(t, { applyAll = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  if (applyAll) {
    for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  }
  const queries = [];
  return {
    sqlite,
    queries,
    prepare(sql) {
      return new InstrumentedStatement(sqlite, queries, sql);
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        // Keep a batch atomic, as in D1. Yielding here lets the next client
        // begin another transaction on this connection before COMMIT.
        for (const stmt of statements) results.push(stmt.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

async function login(env, username, password) {
  const res = await routeFreshRequest(new Request(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Requested-With': 'FlareTune' },
    body: JSON.stringify({ username, password }),
  }), env);
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';', 1)[0];
  const { data } = await res.json();
  return {
    cookie,
    csrfToken: data.csrfToken,
    accountId: data.user.accountId,
    mustChangePassword: data.mustChangePassword,
  };
}

function headersFor(session, overrides = {}) {
  return {
    Cookie: session.cookie,
    Origin: origin,
    'X-Requested-With': 'FlareTune',
    'X-CSRF-Token': session.csrfToken,
    'X-FlareTune-Expected-Account': session.accountId,
    'Content-Type': 'application/json',
    ...overrides,
  };
}

async function setupTwoAccounts(t) {
  const db = createMemoryD1(t);
  const env = { DB: db };
  await claimFreshInstance(db, { state: 'setup_required', schemaVersion: FRESH_SCHEMA_VERSION }, {
    username: 'alice',
    displayName: 'Alice',
    password: 'StrongPassword123!',
  });
  const alice = await login(env, 'alice', 'StrongPassword123!');

  // Create second account (bob) via admin HTTP route, then clear must_change_password for normal session.
  const createBobRes = await routeFreshRequest(new Request(`${origin}/api/admin/accounts`, {
    method: 'POST',
    headers: headersFor(alice),
    body: JSON.stringify({
      username: 'bob',
      displayName: 'Bob',
      role: 'member',
      temporaryPassword: 'BobPassword123!',
    }),
  }), env);
  assert.equal(createBobRes.status, 201);
  const createdBob = (await createBobRes.json()).data;
  db.sqlite.prepare('UPDATE account_credentials SET must_change_password = 0 WHERE account_id = ?')
    .run(createdBob.account.accountId);
  const bob = await login(env, 'bob', 'BobPassword123!');

  // Also create a limited account still requiring password change.
  const createCharlieRes = await routeFreshRequest(new Request(`${origin}/api/admin/accounts`, {
    method: 'POST',
    headers: headersFor(alice),
    body: JSON.stringify({
      username: 'charlie',
      displayName: 'Charlie',
      role: 'member',
      temporaryPassword: 'CharliePassword123!',
    }),
  }), env);
  assert.equal(createCharlieRes.status, 201);
  const charlie = await login(env, 'charlie', 'CharliePassword123!');
  assert.equal(charlie.mustChangePassword, true);

  return { db, env, alice, bob, charlie };
}

export { origin, createMemoryD1, headersFor, setupTwoAccounts };

export async function freshApi(t) {
  const scope = await setupTwoAccounts(t);
  const as = session => async (path, method = 'GET', data, status = 200, headers = {}) => {
    const result = await routeFreshRequest(new Request(origin + '/api/' + path, {
      method, headers: headersFor(session, headers), body: data === undefined ? undefined : JSON.stringify(data),
    }), scope.env);
    const json = await result.json();
    assert.equal(result.status, status, method + ' ' + path + ': ' + JSON.stringify(json).slice(0, 600));
    assert.equal(json.ok, result.status < 400);
    return json.ok ? json.data : json;
  };
  return { ...scope, as, admin: as(scope.alice), member: as(scope.bob), limited: as(scope.charlie) };
}
