import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { LIMITED_SESSION_MS, NORMAL_SESSION_MS } from '../auth/local/sessionCookie.js';
import { isD1ReadQuotaError, isMissingInstanceTable, isTransientD1Error } from './freshD1Errors.js';
import {
  hashPassword, normalizeUsername, randomSessionToken, samePasswordInput,
  tokenDigest, validatePassword, verifyPassword,
} from '../auth/local/crypto.js';
import {
  isUsableCredentialMaterial, PASSWORD_KDF, PASSWORD_KDF_MIN_ITERATIONS,
  PASSWORD_KDF_ROUNDS, PASSWORD_KDF_VERSION,
} from './credentialFormat.js';

export const SERVER_VERSION = '1.1.0';
export const REQUIRED_DB_VERSION = '1.1.0';
export const TARGET_SCHEMA_VERSION = 2;
export const MIN_CLIENT_VERSION = '1.1.0';
export const FRESH_SCHEMA_VERSION = TARGET_SCHEMA_VERSION;

export const liveNormalSession = `EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
  JOIN account_credentials c USING (account_id)
  WHERE s.token_hash = ? AND s.account_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
    AND s.mode = 'normal' AND a.status = 'active' AND c.must_change_password = 0)`;
const RENEW_INTERVAL_MS = 24 * 60 * 60_000;
const KDF_PARAMETERS = JSON.stringify({ iterations: PASSWORD_KDF_MIN_ITERATIONS, rounds: PASSWORD_KDF_ROUNDS });
const iso = timestamp => new Date(timestamp).toISOString();

export class InstanceRequestError extends Error {
  constructor(code, status, message = code) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const invalid = message => new InstanceRequestError('INVALID_REQUEST', 400, message);
const conflict = message => new InstanceRequestError('CONFLICT', 409, message);
const unauthorized = message => new InstanceRequestError('UNAUTHORIZED', 401, message);

function credentialMaterial(row) {
  if (!row || row.kdf_iterations !== PASSWORD_KDF_MIN_ITERATIONS) return null;
  return { ...row, kdf_version: PASSWORD_KDF_VERSION, kdf_params_json: KDF_PARAMETERS };
}

function publicAccount(row) {
  return {
    accountId: row.account_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
  };
}

function createFavorite(db, accountId, time) {
  return db.prepare(`INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at)
    VALUES (?, ?, 'favorite', 'Favorites', ?, ?)`).bind(`fav_${accountId}`, accountId, time, time);
}

async function isUnprovisioned(db) {
  const unrelated = await db.prepare(`SELECT 1 FROM sqlite_schema
    WHERE NOT (type = 'table' AND name IN ('_cf_METADATA', '_cf_KV', 'd1_migrations'))
      AND name NOT GLOB 'sqlite_*' LIMIT 1`).first();
  if (unrelated) return false;
  const ledger = await db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'd1_migrations'").first();
  return !ledger || !await db.prepare('SELECT 1 FROM d1_migrations LIMIT 1').first();
}

const readyInstancesByDb = new WeakMap();

export function invalidateFreshInstanceCache(db) {
  if (db) readyInstancesByDb.delete(db);
}

export async function readFreshInstance(db) {
  const unhealthy = { state: 'recovery_required', schemaVersion: null };
  if (!db?.prepare || !db?.batch) return unhealthy;
  const cached = readyInstancesByDb.get(db);
  if (cached) return cached;
  let row;
  try {
    row = await db.prepare(`SELECT schema_version, initialized_at,
      EXISTS (SELECT 1 FROM accounts) AS has_accounts,
      EXISTS (SELECT 1 FROM accounts a JOIN account_credentials c ON c.account_id = a.account_id
        WHERE a.role = 'admin' AND a.status = 'active' AND c.kdf = ? AND c.kdf_iterations = ?) AS has_admin,
      EXISTS (SELECT 1 FROM pragma_table_info('artist_groups')) AS has_artist_groups,
      EXISTS (SELECT 1 FROM pragma_table_info('account_sessions') WHERE name = 'csrf_token') AS has_csrf_token
      FROM ft_instance WHERE id = 1`).bind(PASSWORD_KDF, PASSWORD_KDF_MIN_ITERATIONS).first();
  } catch (error) {
    if (isD1ReadQuotaError(error) || isTransientD1Error(error)) throw error;
    if (!isMissingInstanceTable(error)) return unhealthy;
    // Only initial provisioning inspects the inventory, to fail closed on foreign data.
    try {
      return await isUnprovisioned(db) ? { state: 'setup_required', schemaVersion: 0 } : unhealthy;
    } catch (error) {
      if (isD1ReadQuotaError(error) || isTransientD1Error(error)) throw error;
      return unhealthy;
    }
  }
  if (!row || !Number.isSafeInteger(row.schema_version) || row.schema_version < 1 || row.schema_version > TARGET_SCHEMA_VERSION) {
    return unhealthy;
  }
  const isUnclaimed = row.initialized_at === null && !row.has_accounts;
  const isInitialized = typeof row.initialized_at === 'string' && Number.isFinite(Date.parse(row.initialized_at)) && Boolean(row.has_admin);
  if (!isUnclaimed && !isInitialized) return unhealthy;

  if (row.schema_version < TARGET_SCHEMA_VERSION || !row.has_artist_groups || row.has_csrf_token) {
    return { state: 'upgrade_required', schemaVersion: row.schema_version };
  }
  if (isUnclaimed) {
    return { state: 'setup_required', schemaVersion: TARGET_SCHEMA_VERSION };
  }
  const ready = Object.freeze({ state: 'ready', schemaVersion: TARGET_SCHEMA_VERSION });
  readyInstancesByDb.set(db, ready);
  return ready;
}

export async function claimFreshInstance(db, state, { username, password }, now = Date.now()) {
  const canonical = normalizeUsername(username);
  if (!canonical || !validatePassword(password)) throw invalid('Invalid administrator credentials');
  if (state.state !== 'setup_required') throw conflict('The instance has already been claimed');
  const credential = await hashPassword(password);
  const accountId = crypto.randomUUID();
  const time = iso(now);
  const statements = state.schemaVersion === 0 ? BASELINE_STATEMENTS.map(sql => db.prepare(sql)) : [];
  try {
    await db.batch([...statements,
      db.prepare(`INSERT INTO audit_events (action, target_type, target_id, created_at)
        VALUES (CASE WHEN EXISTS(SELECT 1 FROM ft_instance
          WHERE id = 1 AND schema_version = ? AND initialized_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM accounts) THEN 'instance.claim' END, 'instance', '1', ?)`)
        .bind(FRESH_SCHEMA_VERSION, time),
      db.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
        VALUES (?, ?, ?, 'admin', ?, ?)`).bind(accountId, canonical, canonical, time, time),
      db.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`).bind(accountId, credential.kdf, PASSWORD_KDF_MIN_ITERATIONS,
          credential.salt, credential.password_hash, time),
      createFavorite(db, accountId, time),
      db.prepare(`INSERT INTO instance_settings (key, value_json, updated_at, updated_by)
        VALUES ('instance.name', '"FlareTune"', ?, ?), ('cors.allowed_origins', '[]', ?, ?)`)
        .bind(time, accountId, time, accountId),
      db.prepare('UPDATE ft_instance SET initialized_at = ?, revision = revision + 1 WHERE id = 1')
        .bind(time),
    ]);
  } catch (error) {
    const current = await readFreshInstance(db);
    if (current.state === 'ready') throw conflict('The instance has already been claimed');
    throw new InstanceRequestError('INTERNAL_ERROR', 503, 'Instance initialization could not be completed');
  }
  return { accountId };
}

export async function authenticatePassword(db, username, password, now = Date.now()) {
  const canonical = normalizeUsername(username);
  const row = canonical ? await db.prepare(`SELECT a.*, c.kdf, c.kdf_iterations, c.salt, c.password_hash, c.must_change_password
    FROM accounts a JOIN account_credentials c USING (account_id) WHERE a.username = ?`).bind(canonical).first() : null;
  if (!await verifyPassword(password, credentialMaterial(row)) || row?.status !== 'active') {
    throw unauthorized('Invalid credentials');
  }
  const mode = row.must_change_password ? 'must_change_password' : 'normal';
  const token = randomSessionToken();
  const hash = await tokenDigest(token);
  const expiresAt = now + (mode === 'normal' ? NORMAL_SESSION_MS : LIMITED_SESSION_MS);
  const result = await db.prepare(`INSERT INTO account_sessions (token_hash, account_id, mode, created_at, expires_at)
    SELECT ?, a.account_id, ?, ?, ? FROM accounts a JOIN account_credentials c USING (account_id)
    WHERE a.account_id = ? AND a.status = 'active' AND c.password_hash = ? AND c.salt = ?
      AND c.must_change_password = ?`).bind(hash, mode, iso(now), iso(expiresAt),
    row.account_id, row.password_hash, row.salt, row.must_change_password).run();
  if (result.meta?.changes !== 1) throw unauthorized('Invalid credentials');
  return { token, mode, expiresAt, account: publicAccount(row) };
}

export async function readFreshSession(db, token, now = Date.now()) {
  const hash = await tokenDigest(token);
  if (!hash) return null;
  const row = await db.prepare(`SELECT a.*, s.token_hash, s.mode, s.expires_at,
    c.kdf, c.kdf_iterations, c.salt, c.password_hash, c.must_change_password
    FROM account_sessions s JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
    WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND a.status = 'active'`)
    .bind(hash, iso(now)).first();
  if (!row || row.mode !== (row.must_change_password ? 'must_change_password' : 'normal')
    || !row.kdf || row.kdf_iterations !== PASSWORD_KDF_MIN_ITERATIONS) return null;
  return { tokenHash: row.token_hash, mode: row.mode,
    expiresAt: Date.parse(row.expires_at), account: publicAccount(row) };
}

// Only the session probe refreshes the cookie. Media, polling and writes stay read-only here.
export async function renewFreshSession(db, session, token, now = Date.now()) {
  const expiresAt = now + NORMAL_SESSION_MS;
  if (session?.mode !== 'normal' || session.expiresAt > expiresAt - RENEW_INTERVAL_MS) return session;
  const result = await db.prepare(`UPDATE account_sessions SET expires_at = ?
    WHERE token_hash = ? AND expires_at = ? AND ${liveNormalSession}`)
    .bind(iso(expiresAt), session.tokenHash, iso(session.expiresAt),
      session.tokenHash, session.account.accountId, iso(now)).run();
  if (result.meta?.changes === 1) return { ...session, expiresAt };
  // A parallel tab renewed first, or the account/session changed while we were reading.
  return readFreshSession(db, token);
}

export async function revokeFreshSession(db, session, now = Date.now()) {
  if (!session) return;
  await db.prepare('UPDATE account_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
    .bind(iso(now), session.tokenHash).run();
}

export async function changeFreshPassword(db, session, { currentPassword, newPassword }, now = Date.now()) {
  if (!session) throw unauthorized('Sign in first');
  if (!validatePassword(newPassword)) throw invalid('Invalid new password');
  const { accountId } = session.account;
  const old = await db.prepare('SELECT * FROM account_credentials WHERE account_id = ?').bind(accountId).first();
  const material = credentialMaterial(old);
  if (!isUsableCredentialMaterial(material)) throw unauthorized('Invalid credentials');
  if (session.mode === 'normal' && !await verifyPassword(currentPassword, material)) {
    throw new InstanceRequestError('CURRENT_PASSWORD_INCORRECT', 401, 'The current password is incorrect');
  }
  // A normal session has just verified the current password. Compare the same
  // UTF-8 bytes used by the KDF instead of repeating the expensive derivation.
  const reused = session.mode === 'normal' ? samePasswordInput(currentPassword, newPassword)
    : await verifyPassword(newPassword, material);
  if (reused) {
    throw new InstanceRequestError('PASSWORD_REUSED', 400, 'The new password must differ from the current password');
  }
  const replacement = await hashPassword(newPassword);
  const time = iso(now);
  try {
    await db.batch([
      db.prepare(`INSERT INTO audit_events (actor_account_id, action, target_type, target_id, created_at)
        VALUES (?, CASE WHEN EXISTS (SELECT 1 FROM account_sessions s
          JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
          WHERE s.token_hash = ? AND a.account_id = ? AND a.status = 'active' AND s.mode = ?
            AND s.revoked_at IS NULL AND s.expires_at > ?
            AND c.password_hash = ? AND c.salt = ? AND c.must_change_password = ?)
          THEN 'account.password.change' END, 'account', ?, ?)`)
        .bind(accountId, session.tokenHash, accountId, session.mode, time, old.password_hash, old.salt,
          old.must_change_password, accountId, time),
      db.prepare(`UPDATE account_credentials SET kdf = ?, kdf_iterations = ?, salt = ?, password_hash = ?,
        must_change_password = 0, updated_at = ? WHERE account_id = ?`)
        .bind(replacement.kdf, PASSWORD_KDF_MIN_ITERATIONS, replacement.salt, replacement.password_hash, time, accountId),
      db.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL')
        .bind(time, accountId),
      db.prepare("UPDATE subsonic_credentials SET enabled = 0, password_enc = '', password_iv = '', updated_at = ? WHERE account_id = ?")
        .bind(time, accountId),
    ]);
  } catch {
    throw conflict('The account or session changed during the password update');
  }
}

function accountDetails(row) {
  return {
    ...publicAccount(row), status: row.status,
    createdAt: Date.parse(row.created_at), updatedAt: Date.parse(row.updated_at),
  };
}

function displayName(value, fallback) {
  const name = value === undefined ? fallback : value;
  if (typeof name !== 'string' || name.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) {
    throw invalid('Invalid display name');
  }
  return name.trim() || fallback;
}

export const liveAdmin = `EXISTS (SELECT 1 FROM account_sessions s
      JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
      WHERE s.token_hash = ? AND a.account_id = ? AND a.role = 'admin' AND a.status = 'active'
        AND s.mode = 'normal' AND s.revoked_at IS NULL AND s.expires_at > ? AND c.must_change_password = 0)`;

function adminWriteGuard(db, session, operation, target, time) {
  return db.prepare(`INSERT INTO audit_events (actor_account_id, action, target_type, target_id, created_at)
    VALUES (?, CASE WHEN ${liveAdmin} THEN ? END, 'account', ?, ?)`)
    .bind(session.account.accountId, session.tokenHash, session.account.accountId, time, operation, target, time);
}

export async function listFreshAccounts(db) {
  const { results } = await db.prepare('SELECT * FROM accounts ORDER BY created_at, account_id').all();
  return { accounts: results.map(accountDetails) };
}

export async function createFreshAccount(db, session, body, now = Date.now()) {
  const username = normalizeUsername(body.username);
  const role = body.role ?? 'member';
  if (!username || !['admin', 'member'].includes(role) || !validatePassword(body.temporaryPassword)) {
    throw invalid('Invalid member credentials or role');
  }
  const name = displayName(body.displayName, username);
  const id = crypto.randomUUID();
  const time = iso(now);
  const credential = await hashPassword(body.temporaryPassword);
  try {
    await db.batch([
      adminWriteGuard(db, session, 'account.create', id, time),
      db.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`).bind(id, username, name, role, time, time),
      db.prepare(`INSERT INTO account_credentials
        (account_id, kdf, kdf_iterations, salt, password_hash, must_change_password, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?)`).bind(id, credential.kdf, PASSWORD_KDF_MIN_ITERATIONS,
        credential.salt, credential.password_hash, time),
      createFavorite(db, id, time),
    ]);
  } catch (error) {
    if (String(error?.message).includes('UNIQUE constraint failed: accounts.username')) {
      throw conflict('The username is already in use');
    }
    if (String(error?.message).includes('NOT NULL constraint failed: audit_events.action')) {
      throw new InstanceRequestError('FORBIDDEN', 403, 'Administrator authority changed');
    }
    throw error;
  }
  return { account: { accountId: id, username, displayName: name, role, status: 'active', createdAt: now, updatedAt: now } };
}

export async function updateFreshAccount(db, session, id, body, now = Date.now()) {
  const target = await db.prepare('SELECT * FROM accounts WHERE account_id = ?').bind(id).first();
  if (!target) throw new InstanceRequestError('NOT_FOUND', 404, 'Account not found');
  const expected = body.expectedUpdatedAt;
  if (!Number.isSafeInteger(expected) || expected <= 0) throw invalid('Invalid account revision');
  if (Date.parse(target.updated_at) !== expected) throw conflict('The account changed');
  const role = body.role ?? target.role;
  const status = body.status ?? target.status;
  if (!['admin', 'member'].includes(role) || !['active', 'disabled'].includes(status)) {
    throw invalid('Invalid account role or status');
  }
  const name = displayName(body.displayName, target.display_name);
  const time = iso(Math.max(now, expected + 1));
  const revoke = role !== target.role || status !== target.status;
  try {
    const result = await db.batch([
      db.prepare(`UPDATE accounts SET display_name = ?, role = ?, status = ?, updated_at = ?
        WHERE account_id = ? AND updated_at = ? AND ${liveAdmin}
        AND (role <> 'admin' OR status <> 'active' OR (? = 'admin' AND ? = 'active')
          OR EXISTS (SELECT 1 FROM accounts a JOIN account_credentials c USING (account_id)
            WHERE a.account_id <> ? AND a.role = 'admin' AND a.status = 'active'
              AND c.kdf = ? AND c.kdf_iterations = ? AND length(c.salt) = 22
              AND c.salt NOT GLOB '*[^A-Za-z0-9_-]*'
              AND length(c.password_hash) = 43 AND c.password_hash NOT GLOB '*[^A-Za-z0-9_-]*'))`)
        .bind(name, role, status, time, id, target.updated_at, session.tokenHash, session.account.accountId, iso(now),
          role, status, id, PASSWORD_KDF, PASSWORD_KDF_MIN_ITERATIONS),
      db.prepare(`INSERT INTO audit_events (actor_account_id, action, target_type, target_id, created_at)
        SELECT ?, 'account.update', 'account', ?, ? WHERE changes() = 1`)
        .bind(session.account.accountId, id, iso(now)),
      db.prepare(`UPDATE account_sessions SET revoked_at = ?
        WHERE ? = 1 AND changes() = 1 AND account_id = ? AND revoked_at IS NULL`)
        .bind(time, Number(revoke), id),
    ]);
    if (result[0].meta?.changes !== 1) throw conflict('The account changed or is the last usable administrator');
  } catch (error) {
    if (String(error?.message).includes('NOT NULL constraint failed: audit_events.action')) {
      throw new InstanceRequestError('FORBIDDEN', 403, 'Administrator authority changed');
    }
    throw error;
  }
  return { account: accountDetails(await db.prepare('SELECT * FROM accounts WHERE account_id = ?').bind(id).first()) };
}

export async function resetFreshAccountPassword(db, session, accountId, { temporaryPassword }, now = Date.now()) {
  if (!validatePassword(temporaryPassword)) throw invalid('Invalid temporary password');
  const credential = await hashPassword(temporaryPassword);
  const time = iso(now);
  const result = await db.batch([
    db.prepare(`UPDATE account_credentials SET kdf = ?, kdf_iterations = ?, salt = ?, password_hash = ?,
      must_change_password = 1, updated_at = ? WHERE account_id = ? AND ${liveAdmin}`)
      .bind(credential.kdf, PASSWORD_KDF_MIN_ITERATIONS, credential.salt, credential.password_hash, time, accountId,
        session.tokenHash, session.account.accountId, time),
    db.prepare(`INSERT INTO audit_events (actor_account_id, action, target_type, target_id, created_at)
      SELECT ?, 'account.password_reset', 'account', ?, ? WHERE changes() = 1`)
      .bind(session.account.accountId, accountId, time),
    db.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL AND changes() = 1')
      .bind(time, accountId),
    db.prepare(`UPDATE subsonic_credentials SET enabled = 0, password_enc = '', password_iv = '', updated_at = ?
      WHERE account_id = ? AND EXISTS (SELECT 1 FROM account_credentials WHERE account_id = ? AND salt = ?)`)
      .bind(time, accountId, accountId, credential.salt),
  ]);
  if (result[0].meta?.changes !== 1) throw new InstanceRequestError('NOT_FOUND', 404, 'Account not found or administrator authority changed');
  return { accountId, mustChangePassword: true };
}

const usableAdminCredentialsSql = `c.kdf = ? AND c.kdf_iterations = ? AND length(c.salt) = 22
  AND c.salt NOT GLOB '*[^A-Za-z0-9_-]*' AND length(c.password_hash) = 43
  AND c.password_hash NOT GLOB '*[^A-Za-z0-9_-]*'`;

function keepLastAdminSql(targetRef) {
  return `(${targetRef}.role <> 'admin' OR ${targetRef}.status <> 'active'
    OR EXISTS (SELECT 1 FROM accounts a JOIN account_credentials c USING (account_id)
      WHERE a.account_id <> ${targetRef}.account_id AND a.role = 'admin' AND a.status = 'active'
        AND ${usableAdminCredentialsSql}))`;
}

async function deleteAccountR2Images(bucket, accountId) {
  if (!bucket?.list || !bucket?.delete) return;
  const prefix = `users/${encodeURIComponent(accountId)}/`;
  let cursor;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    const keys = (page?.objects ?? []).map(object => object.key).filter(Boolean);
    for (let index = 0; index < keys.length; index += 1000) {
      await bucket.delete(keys.slice(index, index + 1000));
    }
    cursor = page?.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function deleteFreshAccount(db, env, session, id, body, now = Date.now()) {
  const expected = body?.expectedUpdatedAt;
  // ECMAScript Date supports up to ±8.64e15 ms; larger safe integers would throw RangeError in iso().
  if (body?.confirmDelete !== true || !Number.isSafeInteger(expected) || expected <= 0 || expected > 8_640_000_000_000_000) {
    throw invalid('A valid account revision and explicit confirmation are required');
  }
  if (id === session.account.accountId) {
    throw new InstanceRequestError('SELF_DELETE_FORBIDDEN', 409, 'Cannot delete the currently signed-in account');
  }
  const time = iso(now);
  const expectedIso = iso(expected);
  const deletableTarget = `EXISTS (SELECT 1 FROM accounts target WHERE target.account_id = ?
    AND target.updated_at = ? AND target.account_id <> ? AND ${keepLastAdminSql('target')}) AND ${liveAdmin}`;
  const guardBindings = [id, expectedIso, session.account.accountId, PASSWORD_KDF, PASSWORD_KDF_MIN_ITERATIONS,
    session.tokenHash, session.account.accountId, time];
  const statements = [
    db.prepare(`INSERT INTO audit_events (actor_account_id, action, target_type, target_id, created_at)
      SELECT ?, 'account.delete', 'account', ?, ? WHERE ${deletableTarget}`)
      .bind(session.account.accountId, id, time, ...guardBindings),
    db.prepare(`DELETE FROM instance_settings WHERE key IN (?, ?) AND ${deletableTarget}`)
      .bind(`account.ui_language.${id}`, `account.listening_preferences.${id}`, ...guardBindings),
    db.prepare(`DELETE FROM google_oauth_states WHERE account_id = ? AND ${deletableTarget}`)
      .bind(id, ...guardBindings),
    db.prepare(`DELETE FROM catalog_upload_receipts WHERE account_id = ? AND ${deletableTarget}`)
      .bind(id, ...guardBindings),
    db.prepare(`DELETE FROM accounts WHERE account_id = ? AND updated_at = ? AND account_id <> ?
      AND ${keepLastAdminSql('accounts')} AND ${liveAdmin}`).bind(...guardBindings),
  ];
  const results = await db.batch(statements);
  // D1 reports cascade-deleted child rows inside meta.changes, so a matching parent delete is >= 1, not === 1.
  if (!(Number(results[statements.length - 1].meta?.changes) >= 1)) {
    const stillAdmin = await db.prepare(`SELECT 1 WHERE ${liveAdmin}`)
      .bind(session.tokenHash, session.account.accountId, time).first();
    if (!stillAdmin) throw new InstanceRequestError('FORBIDDEN', 403, 'Administrator authority changed');
    const target = await db.prepare('SELECT 1 FROM accounts WHERE account_id = ?').bind(id).first();
    if (!target) throw new InstanceRequestError('NOT_FOUND', 404, 'Account not found');
    throw conflict('The account changed');
  }
  try {
    await deleteAccountR2Images(env?.MEDIA_BUCKET, id);
  } catch (error) {
    console.warn('Deleted account R2 image cleanup failed', error?.message ?? error);
  }
  return { deleted: true, accountId: id };
}
