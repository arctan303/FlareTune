import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { splitSqlStatements } from '../../../tooling/build/generate-migration-bundle.mjs';
import { hashPassword, randomSessionToken, tokenDigest } from '../auth/local/crypto.js';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { handleFreshGoogle } from './freshGoogle.js';
import { readFreshSession } from './freshAuth.js';

const origin = 'https://music.test';
const secret = 'wave4-google-fixture-secret-at-least-32-chars';
const stamp = '2026-01-01T00:00:00.000Z';
const expires = '2099-01-01T00:00:00.000Z';
const migrationsDir = new URL('../../db/migrations-flaretune/', import.meta.url);

async function makeFixture(t, { usablePassword = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);

  const accountId = 'acct-wave4';
  const token = randomSessionToken();
  const tokenHash = await tokenDigest(token);
  const credential = usablePassword
    ? await hashPassword('LocalPassword123!')
    : { kdf: 'broken', kdf_iterations: 100_000, salt: 'bad', password_hash: 'bad' };

  sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
    VALUES (?, 'alice', 'Alice', 'member', ?, ?)`).run(accountId, stamp, stamp);
  sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(
    accountId, credential.kdf, 100_000, credential.salt, credential.password_hash, stamp,
  );
  sqlite.prepare(`INSERT INTO account_sessions (token_hash, account_id, mode, created_at, expires_at)
    VALUES (?, ?, 'normal', ?, ?)`).run(tokenHash, accountId, stamp, expires);
  // Secondary device session to prove unbind does NOT kick all sessions.
  const otherToken = randomSessionToken();
  const otherHash = await tokenDigest(otherToken);
  sqlite.prepare(`INSERT INTO account_sessions (token_hash, account_id, mode, created_at, expires_at)
    VALUES (?, ?, 'normal', ?, ?)`).run(otherHash, accountId, stamp, expires);

  const encoder = new TextEncoder();
  const domain = encoder.encode('FlareTune native Google client secret v1');
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: domain, info: domain },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clientId = '123456.apps.googleusercontent.com';
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(clientId) },
    aesKey, encoder.encode('google-client-secret'));
  const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
  sqlite.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at)
    VALUES ('google.login', ?, 1, ?)`).run(JSON.stringify({
    enabled: true,
    clientId,
    callbackOrigin: origin,
    cipher: b64u(cipher),
    iv: b64u(iv),
  }), stamp);

  const db = {
    prepare(sql) {
      const isWrite = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/iu.test(sql) && !/\bRETURNING\b/iu.test(sql);
      const make = args => ({
        isWrite,
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args), meta: { changes: 0 } }; },
        async run() { return { results: [], meta: { changes: sqlite.prepare(sql).run(...args).changes } }; },
      });
      return { ...make([]), bind: (...args) => make(args) };
    },
    batch: async statements => {
      const out = [];
      for (const statement of statements) {
        out.push(statement.isWrite ? await statement.run() : await statement.all());
      }
      return out;
    },
  };
  const session = await readFreshSession(db, token);
  const env = { SETUP_SECRET: secret, DB: db };
  const call = (path, body) => handleFreshGoogle(new Request(origin + path, {
    method: 'POST',
    headers: { Origin: origin, 'X-Requested-With': 'FlareTune', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), { db, env, session }, (data, status = 200, headers = {}) => Response.json({ ok: true, data }, { status, headers }));
  return { sqlite, db, env, session, token, otherToken, accountId, call };
}

test('Google bind and unbind succeed without currentPassword and keep all sessions active', async t => {
  const f = await makeFixture(t);
  const bindRes = await f.call('/api/account/google/bind', {});
  assert.equal(bindRes.status, 200);
  const bindData = (await bindRes.json()).data;
  assert.match(bindData.url, /^https:\/\/accounts\.google\.com\//u);

  f.sqlite.prepare(`INSERT INTO account_google_links (google_sub, account_id, email, created_at, updated_at)
    VALUES ('sub-1', ?, 'alice@example.com', ?, ?)`).run(f.accountId, stamp, stamp);

  const unbindRes = await f.call('/api/account/google/unbind', {});
  assert.equal(unbindRes.status, 200);
  assert.equal(unbindRes.headers.get('Set-Cookie'), null, 'unbind must not clear the session cookie');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS c FROM account_google_links WHERE account_id = ?').get(f.accountId).c, 0);
  assert.ok(await readFreshSession(f.db, f.token), 'current session stays valid after unlink');
  assert.ok(await readFreshSession(f.db, f.otherToken), 'other device session stays valid after unlink');
});

test('Google unbind refuses accounts without a usable local password', async t => {
  const f = await makeFixture(t, { usablePassword: false });
  f.sqlite.prepare(`INSERT INTO account_google_links (google_sub, account_id, email, created_at, updated_at)
    VALUES ('sub-2', ?, 'alice@example.com', ?, ?)`).run(f.accountId, stamp, stamp);

  await assert.rejects(f.call('/api/account/google/unbind', {}), { code: 'LOCAL_PASSWORD_REQUIRED', status: 409 });
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS c FROM account_google_links WHERE account_id = ?').get(f.accountId).c, 1);
});

test('0015_wave4_auth_slimming upgrades 0001..0014 cleanly and drops csrf_token and offline_device_proofs', t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const files = readdirSync(migrationsDir)
    .filter(name => /^\d{4}_.*\.sql$/u.test(name) && Number(name.slice(0, 4)) <= 14)
    .sort();
  assert.equal(files.length, 14, 'expected 0001..0014 migrations before 0015');
  for (const file of files) {
    const sql = readFileSync(new URL(file, migrationsDir), 'utf8');
    for (const stmt of splitSqlStatements(sql)) sqlite.exec(stmt);
  }
  sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
    VALUES ('u1', 'u1', 'U1', 'member', ?, ?)`).run(stamp, stamp);
  sqlite.prepare(`INSERT INTO account_sessions (token_hash, account_id, csrf_token, mode, created_at, expires_at)
    VALUES ('hash1', 'u1', 'old-csrf', 'normal', ?, ?)`).run(stamp, expires);
  sqlite.prepare(`INSERT INTO offline_device_proofs (proof_hash, account_id, deleted)
    VALUES ('proof1', 'u1', 0)`).run();

  const m15 = readFileSync(new URL('0015_wave4_auth_slimming.sql', migrationsDir), 'utf8');
  for (const stmt of splitSqlStatements(m15)) sqlite.exec(stmt);

  const cols = sqlite.prepare('PRAGMA table_info(account_sessions)').all().map(c => c.name);
  assert.equal(cols.includes('csrf_token'), false);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM sqlite_schema WHERE type = 'table' AND name = 'offline_device_proofs'").get().c, 0);
  assert.equal(sqlite.prepare("SELECT token_hash FROM account_sessions WHERE account_id = 'u1'").get().token_hash, 'hash1');
});
