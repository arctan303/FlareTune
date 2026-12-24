import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { claimFreshInstance, deleteFreshAccount, FRESH_SCHEMA_VERSION } from './freshAuth.js';
import { routeFreshRequest } from './freshRouter.js';

const origin = 'https://music.test';

function makeBucket(initialKeys = []) {
  const objects = new Set(initialKeys);
  const deleted = [];
  return {
    objects, deleted,
    async list({ prefix, cursor }) {
      const keys = [...objects].filter(key => key.startsWith(prefix)).sort();
      const start = cursor ? Math.max(0, keys.findIndex(key => key > cursor)) : 0;
      const page = keys.slice(start, start + 3); // Small pages to exercise cursor pagination.
      const next = start + 3;
      return {
        objects: page.map(key => ({ key })),
        truncated: next < keys.length,
        cursor: next < keys.length ? page[page.length - 1] : undefined,
      };
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      deleted.push(...list);
      for (const key of list) objects.delete(key);
    },
  };
}

async function fixture(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sql.exec(statement);
  const db = {
    prepare(query, args = []) {
      return {
        bind: (...params) => db.prepare(query, params),
        first: async () => sql.prepare(query).get(...args) ?? null,
        all: async () => ({ results: sql.prepare(query).all(...args) }),
        run: async () => {
          if (/^\s*(SELECT|PRAGMA)/i.test(query)) return { results: sql.prepare(query).all(...args) };
          return { meta: { changes: Number(sql.prepare(query).run(...args).changes) } };
        },
        runSync() {
          const statement = sql.prepare(query);
          if (/^\s*(SELECT|PRAGMA)/i.test(query)) return { results: statement.all(...args) };
          const before = Number(sql.prepare('SELECT total_changes() AS n').get().n);
          statement.run(...args);
          const after = Number(sql.prepare('SELECT total_changes() AS n').get().n);
          // Match D1 meta.changes semantics: cascade-deleted child rows are included.
          return { meta: { changes: after - before } };
        },
      };
    },
    async batch(statements) {
      sql.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(statement => statement.runSync());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  await claimFreshInstance(db, { state: 'setup_required', schemaVersion: FRESH_SCHEMA_VERSION },
    { username: 'alice', password: 'admin-password-1' });
  const env = { DB: db, MEDIA_BUCKET: makeBucket() };
  const call = (path, { method = 'GET', cookie, csrf, body, headers = {} } = {}) => routeFreshRequest(new Request(origin + path, {
    method,
    headers: {
      Origin: origin, 'X-Requested-With': 'FlareTune', 'CF-Connecting-IP': '203.0.113.7',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), env);

  async function login(username, password) {
    const response = await call('/api/auth/login', { method: 'POST', body: { username, password } });
    assert.equal(response.status, 200, `login ${username}`);
    const json = await response.json();
    return {
      cookie: response.headers.get('Set-Cookie').split(';')[0],
      csrf: json.data.csrfToken,
      user: json.data.user,
    };
  }

  const admin = await login('alice', 'admin-password-1');
  const createMember = async (username, role = 'member', password = `${username}-temp-password`) => {
    const response = await call('/api/admin/accounts', {
      method: 'POST', cookie: admin.cookie, csrf: admin.csrf,
      body: { username, displayName: username.toUpperCase(), role, temporaryPassword: password },
    });
    assert.equal(response.status, 201);
    return (await response.json()).data.account;
  };

  const listAccounts = async () => {
    const response = await call('/api/admin/accounts', { cookie: admin.cookie });
    assert.equal(response.status, 200);
    return (await response.json()).data.accounts;
  };

  return { sql, db, env, call, login, admin, createMember, listAccounts };
}

function seedMemberData(f, accountId, trackId) {
  const { sql } = f;
  const now = new Date().toISOString();
  const run = (statement, ...params) => sql.prepare(statement).run(...params);
  sql.exec(`INSERT INTO tracks (id, source, source_id, title, created_at, updated_at)
    VALUES ('${trackId}', 'local', '${trackId}', 'Shared Track', '${now}', '${now}')`);
  run(`INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at)
    VALUES ('pl_${accountId}', ?, 'regular', 'My Mix', ?, ?)`, accountId, now, now);
  run("INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at) VALUES (?, ?, 0, ?)",
    `pl_${accountId}`, trackId, now);
  run(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES (?, '"img-1"', 1, ?, ?)`, `account.playlist.slot.pl_${accountId}`, now, accountId);
  run(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES (?, '"avatar-1"', 1, ?, ?)`, `account.avatar.slot.${accountId}`, now, accountId);
  run(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES (?, '"ready"', 1, ?, ?)`, `account.avatar.image.${accountId}.11111111-1111-4111-8111-111111111111`, now, accountId);
  run(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES (?, '"ready"', 1, ?, ?)`, `account.playlist.image.${accountId}.22222222-2222-4222-8222-222222222222`, now, accountId);
  run(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES (?, '"ja"', 1, ?, ?)`, `account.ui_language.${accountId}`, now, accountId);
  run(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES (?, '{"songClickAction":"replace"}', 1, ?, ?)`, `account.listening_preferences.${accountId}`, now, accountId);
  run(`INSERT INTO member_library_refs (account_id, ref_type, ref_id, sort_order, created_at)
    VALUES (?, 'artist', 'ar_keep', 0, ?)`, accountId, now);
  run(`INSERT INTO member_playback_checkpoint (account_id, track_id, position_sec, updated_at)
    VALUES (?, ?, 12, 100)`, accountId, trackId);
  run(`INSERT INTO account_google_links (google_sub, account_id, email, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`, `google-${accountId}`, accountId, `${accountId}@example.test`, now, now);
  run(`INSERT INTO subsonic_credentials (account_id, enabled, password_enc, password_iv, updated_at)
    VALUES (?, 1, 'enc', 'iv', ?)`, accountId, now);
  run(`INSERT INTO google_oauth_states (state_hash, mode, account_id, created_at, expires_at)
    VALUES (?, 'link', ?, ?, ?)`, `state-${accountId}`, accountId, now, now);
  run(`INSERT INTO catalog_upload_receipts (client_request_id, track_id, account_id, request_fingerprint, created_at)
    VALUES (?, ?, ?, 'fp', ?)`, `req-${accountId}`, trackId, accountId, now);
  // Draft/unselected image records must also be cleaned.
  run(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES (?, '"ready"', 1, ?, ?)`, `account.avatar.image.${accountId}.33333333-3333-4333-8333-333333333333`, now, accountId);

  const bucketPrefix = `users/${accountId}/`;
  for (let index = 0; index < 8; index++) f.env.MEDIA_BUCKET.objects.add(`${bucketPrefix}avatars/obj-${index}.webp`);
}

const memberRowCount = (sql, table, accountId) =>
  Number(sql.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE account_id = ?`).get(accountId).c);

test('admin can permanently delete a member; private data, sessions and R2 images are cleaned while offline proofs report deleted', async t => {
  const f = await fixture(t);
  const bob = await f.createMember('bob');
  // Bob activates via temporary-password change and a fresh normal login.
  const limited = await f.login('bob', 'bob-temp-password');
  const changed = await f.call('/api/auth/change-password', {
    method: 'POST', cookie: limited.cookie, csrf: limited.csrf,
    body: { currentPassword: 'bob-temp-password', newPassword: 'bob-final-password-9' },
  });
  assert.equal(changed.status, 200);
  const bobSession = await f.login('bob', 'bob-final-password-9');

  // Issue an offline device proof for Bob, then leave him signed in on another device too.
  const proofIssued = await (await f.call('/api/auth/session', {
    cookie: bobSession.cookie,
    headers: { 'X-FlareTune-Expected-Account': bob.accountId, 'X-FlareTune-Offline-Device': '1' },
  })).json();
  const proofToken = proofIssued.data.offlineDeviceToken;
  assert.match(proofToken, /^[0-9a-f]{64}$/);

  seedMemberData(f, bob.accountId, 'trk_shared_keep');
  const adminSettingsBefore = f.sql.prepare("SELECT key, value_json FROM instance_settings WHERE updated_by = ? AND key = 'instance.name'").all(f.admin.user.accountId).length;
  assert.equal(adminSettingsBefore, 1);
  f.env.MEDIA_BUCKET.objects.add(`users/${f.admin.user.accountId}/avatars/keep.webp`);
  f.env.MEDIA_BUCKET.objects.add('audio/keep.flac');

  const list = await f.listAccounts();
  const bobFresh = list.find(account => account.accountId === bob.accountId);
  const removed = await f.call(`/api/admin/accounts/${bob.accountId}`, {
    method: 'DELETE', cookie: f.admin.cookie, csrf: f.csrf ?? f.admin.csrf,
    body: { expectedUpdatedAt: bobFresh.updatedAt, confirmDelete: true },
  });
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { ok: true, data: { deleted: true, accountId: bob.accountId } });

  assert.deepEqual((await f.listAccounts()).map(account => account.username), ['alice']);
  for (const table of ['accounts', 'account_credentials', 'account_sessions', 'account_google_links',
    'subsonic_credentials', 'member_playlists', 'member_library_refs', 'member_playback_checkpoint',
    'google_oauth_states', 'catalog_upload_receipts']) {
    assert.equal(memberRowCount(f.sql, table, bob.accountId), 0, `${table} rows for deleted member`);
  }
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS c FROM member_playlist_items').get().c, 0);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS c FROM tracks WHERE id = 'trk_shared_keep'").get().c, 1, 'shared catalog track preserved');
  const accountSettingsLeft = f.sql.prepare(`SELECT key FROM instance_settings WHERE key IN (
    'account.avatar.slot.${bob.accountId}', 'account.ui_language.${bob.accountId}',
    'account.listening_preferences.${bob.accountId}', 'account.playlist.slot.pl_${bob.accountId}')
    OR key GLOB 'account.avatar.image.${bob.accountId}.*' OR key GLOB 'account.playlist.image.${bob.accountId}.*'`).all();
  assert.deepEqual(accountSettingsLeft, [], 'no per-account instance_settings rows remain');

  // Deleted account sessions and credentials are unusable immediately.
  assert.equal((await f.call('/api/account/playlists', { cookie: bobSession.cookie })).status, 401);
  const sessionAfter = await (await f.call('/api/auth/session', { cookie: bobSession.cookie })).json();
  assert.equal(sessionAfter.data.authenticated, false);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS c FROM accounts WHERE username = 'bob'").get().c, 0);

  // Offline device proof is retained with deleted=1 so Android reports 'deleted', not sign-out.
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS c FROM offline_device_proofs WHERE account_id = ? AND deleted = 1').get(bob.accountId).c, 1);
  const observed = await (await f.call('/api/auth/session', {
    headers: { 'X-FlareTune-Expected-Account': bob.accountId, 'X-FlareTune-Offline-Device': proofToken },
  })).json();
  assert.equal(observed.data.authenticated, false);
  assert.deepEqual(observed.data.offlineAccountState, { accountId: bob.accountId, state: 'deleted' });

  // R2 objects under the member prefix (multiple list pages) are removed; others stay untouched.
  assert.deepEqual([...f.env.MEDIA_BUCKET.objects].filter(key => key.startsWith(`users/${bob.accountId}/`)), []);
  assert.ok(f.env.MEDIA_BUCKET.deleted.length >= 8);
  assert.ok(f.env.MEDIA_BUCKET.objects.has(`users/${f.admin.user.accountId}/avatars/keep.webp`));
  assert.ok(f.env.MEDIA_BUCKET.objects.has('audio/keep.flac'));

  const audit = f.sql.prepare("SELECT actor_account_id, target_id FROM audit_events WHERE action = 'account.delete'").all();
  assert.deepEqual(audit.map(row => ({ ...row })), [{ actor_account_id: f.admin.user.accountId, target_id: bob.accountId }]);
});

test('delete guards reject self-delete, non-admin, missing CSRF/confirmation and stale revisions without partial side effects', async t => {
  const f = await fixture(t);
  const bob = await f.createMember('bob');
  const carol = await f.createMember('carol', 'admin', 'carol-temp-password');
  const limitedBob = await f.login('bob', 'bob-temp-password');
  const changedBob = await f.call('/api/auth/change-password', {
    method: 'POST', cookie: limitedBob.cookie, csrf: limitedBob.csrf,
    body: { currentPassword: 'bob-temp-password', newPassword: 'bob-final-password-9' },
  });
  assert.equal(changedBob.status, 200);
  const bobSession = await f.login('bob', 'bob-final-password-9');
  seedMemberData(f, bob.accountId, 'trk_keep_guard');
  await f.call('/api/auth/session', {
    cookie: bobSession.cookie,
    headers: { 'X-FlareTune-Expected-Account': bob.accountId, 'X-FlareTune-Offline-Device': '1' },
  });
  f.sql.prepare('UPDATE offline_device_proofs SET deleted = 0').run();

  // Non-admin, missing CSRF, untrusted origin, bad body, self-delete, unknown target.
  assert.equal((await f.call(`/api/admin/accounts/${carol.accountId}`, {
    method: 'DELETE', cookie: bobSession.cookie, csrf: bobSession.csrf,
    body: { expectedUpdatedAt: carol.updatedAt, confirmDelete: true },
  })).status, 403);
  assert.equal((await f.call(`/api/admin/accounts/${bob.accountId}`, {
    method: 'DELETE', cookie: f.admin.cookie, body: { expectedUpdatedAt: bob.updatedAt, confirmDelete: true },
  })).status, 403);
  assert.equal((await f.call(`/api/admin/accounts/${bob.accountId}`, {
    method: 'DELETE', cookie: f.admin.cookie, csrf: f.admin.csrf, headers: { Origin: 'https://evil.test' },
    body: { expectedUpdatedAt: bob.updatedAt, confirmDelete: true },
  })).status, 403);
  assert.equal((await f.call(`/api/admin/accounts/${bob.accountId}`, {
    method: 'DELETE', cookie: f.admin.cookie, csrf: f.admin.csrf, body: { expectedUpdatedAt: bob.updatedAt },
  })).status, 400);
  assert.equal((await f.call(`/api/admin/accounts/${bob.accountId}`, {
    method: 'DELETE', cookie: f.admin.cookie, csrf: f.admin.csrf,
    body: { expectedUpdatedAt: 9_000_000_000_000_000, confirmDelete: true },
  })).status, 400);
  const selfDelete = await f.call(`/api/admin/accounts/${f.admin.user.accountId}`, {
    method: 'DELETE', cookie: f.admin.cookie, csrf: f.admin.csrf,
    body: { expectedUpdatedAt: (await f.listAccounts())[0].updatedAt, confirmDelete: true },
  });
  assert.equal(selfDelete.status, 409);
  assert.equal((await selfDelete.json()).error, 'SELF_DELETE_FORBIDDEN');
  const missingDelete = await f.call('/api/admin/accounts/00000000-0000-4000-8000-000000000000', {
    method: 'DELETE', cookie: f.admin.cookie, csrf: f.admin.csrf,
    body: { expectedUpdatedAt: 1700000000000, confirmDelete: true },
  });
  assert.equal(missingDelete.status, 404);

  // Stale revision fails with 409 and leaves every pre-clean step untouched.
  const beforeAudit = f.sql.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'account.delete'").get().c;
  const stale = await f.call(`/api/admin/accounts/${bob.accountId}`, {
    method: 'DELETE', cookie: f.admin.cookie, csrf: f.admin.csrf,
    body: { expectedUpdatedAt: bob.updatedAt + 5000, confirmDelete: true },
  });
  assert.equal(stale.status, 409);
  assert.equal(memberRowCount(f.sql, 'accounts', bob.accountId), 1);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS c FROM instance_settings WHERE key = ?').get(`account.avatar.slot.${bob.accountId}`).c, 1);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS c FROM google_oauth_states WHERE account_id = ?').get(bob.accountId).c, 1);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS c FROM offline_device_proofs WHERE account_id = ? AND deleted = 0').get(bob.accountId).c, 1);
  assert.equal(f.env.MEDIA_BUCKET.objects.size, 8);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'account.delete'").get().c, beforeAudit);

  // A non-last admin account can also be deleted once its password is no longer temporary.
  const limitedCarol = await f.login('carol', 'carol-temp-password');
  const changedCarol = await f.call('/api/auth/change-password', {
    method: 'POST', cookie: limitedCarol.cookie, csrf: limitedCarol.csrf,
    body: { currentPassword: 'carol-temp-password', newPassword: 'carol-final-password-9' },
  });
  assert.equal(changedCarol.status, 200);
  const carolSession = await f.login('carol', 'carol-final-password-9');
  const carolFresh = (await f.listAccounts()).find(account => account.username === 'carol');
  const deleteAdmin = await f.call(`/api/admin/accounts/${carol.accountId}`, {
    method: 'DELETE', cookie: f.admin.cookie, csrf: f.admin.csrf,
    body: { expectedUpdatedAt: carolFresh.updatedAt, confirmDelete: true },
  });
  assert.equal(deleteAdmin.status, 200);
  assert.equal(memberRowCount(f.sql, 'accounts', carol.accountId), 0);
  assert.equal((await f.call('/api/account/playlists', { cookie: carolSession.cookie })).status, 401);

  // Concurrent session revocation after entry auth must fail closed with 403, not a misleading 409 conflict.
  const adminTokenHash = f.sql.prepare('SELECT token_hash FROM account_sessions WHERE account_id = ? LIMIT 1')
    .get(f.admin.user.accountId).token_hash;
  f.sql.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ?')
    .run(new Date().toISOString(), f.admin.user.accountId);
  await assert.rejects(
    deleteFreshAccount(f.db, f.env, { tokenHash: adminTokenHash, account: { accountId: f.admin.user.accountId } },
      bob.accountId, { expectedUpdatedAt: bobFreshRevision(f), confirmDelete: true }),
    error => error?.status === 403 && error?.code === 'FORBIDDEN',
  );
  assert.equal(memberRowCount(f.sql, 'accounts', bob.accountId), 1);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS c FROM offline_device_proofs WHERE account_id = ? AND deleted = 0').get(bob.accountId).c, 1);
});

function bobFreshRevision(f) {
  return Date.parse(f.sql.prepare('SELECT updated_at FROM accounts WHERE username = ?').get('bob').updated_at);
}
