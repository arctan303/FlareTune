import { normalizeUsername, verifyPassword } from '../../auth/local/crypto.js';
import { consumeAuthAttempt } from '../../auth/local/rateLimit.js';
import { md5 } from '../../subsonic/md5.js';
import { reject } from '../../subsonic/response.js';
import { InstanceRequestError } from '../freshAuth.js';
import { isUsableCredentialMaterial, PASSWORD_KDF_MIN_ITERATIONS, PASSWORD_KDF_ROUNDS,
  PASSWORD_KDF_VERSION } from '../credentialFormat.js';

const encoder = new TextEncoder();
const domain = encoder.encode('FlareTune native Subsonic credentials v1');
const verifier = JSON.stringify({ iterations: PASSWORD_KDF_MIN_ITERATIONS, rounds: PASSWORD_KDF_ROUNDS });
const authorityByAccount = new WeakMap();
const selectAccount = `SELECT a.account_id, a.username, a.status, c.kdf, c.kdf_iterations, c.salt,
    c.password_hash, c.must_change_password, s.enabled, s.password_enc, s.password_iv, s.updated_at
  FROM accounts a JOIN account_credentials c USING (account_id)
  LEFT JOIN subsonic_credentials s USING (account_id)`;

const revisionOf = row => Date.parse(row?.updated_at) || 0;
const materialOf = row => row?.kdf_iterations === PASSWORD_KDF_MIN_ITERATIONS
  ? { ...row, kdf_version: PASSWORD_KDF_VERSION, kdf_params_json: verifier } : null;
const aad = row => encoder.encode(JSON.stringify([row.account_id, row.salt]));
const base64 = bytes => btoa(String.fromCharCode(...bytes));
const unbase64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));

async function vaultKey(env) {
  if (typeof env.SETUP_SECRET !== 'string' || env.SETUP_SECRET.length < 32) throw new Error('Credential vault unavailable');
  const material = await crypto.subtle.importKey('raw', encoder.encode(env.SETUP_SECRET), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: domain,
    info: encoder.encode('account password copy') }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function readPassword(row, env) {
  if (row?.enabled !== 1 || row.status !== 'active' || row.must_change_password !== 0
    || !isUsableCredentialMaterial(materialOf(row))) return null;
  try {
    const value = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unbase64(row.password_iv), additionalData: aad(row) },
      await vaultKey(env), unbase64(row.password_enc));
    return new TextDecoder('utf-8', { fatal: true }).decode(value);
  } catch { return null; }
}

export async function readFreshSubsonicSettings(db, session, env) {
  const row = await db.prepare(`${selectAccount} WHERE a.account_id = ?`).bind(session.account.accountId).first();
  return { enabled: Boolean(await readPassword(row, env)), revision: revisionOf(row) };
}

export async function writeFreshSubsonicSettings(db, session, input, env, request, now = Date.now()) {
  const { enabled, expectedRevision, currentPassword } = input;
  if (typeof enabled !== 'boolean' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid Subsonic settings');
  }
  const id = session.account.accountId;
  const row = await db.prepare(`${selectAccount} WHERE a.account_id = ?`).bind(id).first();
  if (!row || row.status !== 'active' || row.must_change_password !== 0) {
    throw new InstanceRequestError('UNAUTHORIZED', 401, 'An active account is required');
  }
  const conflict = () => new InstanceRequestError('REVISION_CONFLICT', 409, 'Subsonic settings changed');
  if (revisionOf(row) !== expectedRevision) throw conflict();
  let ciphertext = '';
  let iv = '';
  if (enabled) {
    const limit = await consumeAuthAttempt({ db, request, kind: 'login', username: row.username, now });
    if (!limit.allowed) throw new InstanceRequestError('RATE_LIMITED', 429, 'Too many attempts');
    if (!await verifyPassword(currentPassword, materialOf(row))) {
      throw new InstanceRequestError('INVALID_CREDENTIALS', 401, 'Password verification failed');
    }
    try {
      const nonce = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad(row) },
        await vaultKey(env), encoder.encode(currentPassword));
      ciphertext = base64(new Uint8Array(encrypted));
      iv = base64(nonce);
    } catch {
      throw new InstanceRequestError('SERVICE_UNAVAILABLE', 503, 'Credential vault unavailable');
    }
  }
  const updated = new Date(Math.max(Date.now(), now, expectedRevision + 1)).toISOString();
  const writeTime = new Date(Math.max(now, Date.now())).toISOString();
  const result = await db.prepare(`INSERT INTO subsonic_credentials(account_id, enabled, password_enc, password_iv, updated_at)
    SELECT ?, ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM accounts a
      JOIN account_credentials c USING (account_id) JOIN account_sessions s USING (account_id)
      WHERE a.account_id = ? AND a.status = 'active' AND c.must_change_password = 0
        AND c.kdf = ? AND c.kdf_iterations = ? AND c.salt = ? AND c.password_hash = ?
        AND s.mode = 'normal' AND s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?)
      AND (SELECT updated_at FROM subsonic_credentials WHERE account_id = ?) IS ?
    ON CONFLICT(account_id) DO UPDATE SET enabled = excluded.enabled, password_enc = excluded.password_enc,
      password_iv = excluded.password_iv, updated_at = excluded.updated_at`)
    .bind(id, Number(enabled), ciphertext, iv, updated, id, row.kdf, row.kdf_iterations, row.salt, row.password_hash,
      session.tokenHash, writeTime, id, row.updated_at ?? null).run();
  if (result.meta?.changes !== 1) throw conflict();
  return { enabled, revision: Date.parse(updated) };
}

function tokenMatches(expected, received) {
  let mismatch = 0;
  for (let i = 0; i < 32; i++) mismatch |= expected.charCodeAt(i) ^ received.charCodeAt(i);
  return mismatch === 0;
}

const failures = new Map();
const windowMs = 15 * 60_000;
function reserveAttempt(request, now) {
  const address = request.headers.get('CF-Connecting-IP');
  const ip = address && /^[a-f0-9:.]{3,45}$/iu.test(address) ? address.toLowerCase() : 'unknown';
  let bucket = failures.get(ip);
  if (!bucket || bucket.until <= now) {
    if (failures.size >= 2048) {
      for (const [id, value] of failures) if (value.until <= now) failures.delete(id);
      if (failures.size >= 2048 && !failures.has(ip)) reject(40, 'Too many authentication attempts');
    }
    bucket = { count: 0, until: now + windowMs };
    failures.set(ip, bucket);
  }
  if (bucket.count >= 20) reject(40, 'Too many authentication attempts');
  bucket.count++;
  return bucket;
}

export async function authenticateSubsonic(db, params, env, request, now = Date.now()) {
  if (params.has('p') || params.has('apiKey')) reject(params.has('t') || params.has('s') ? 43 : 42,
    'Use username, token and salt authentication');
  const user = params.get('u');
  const token = params.get('t');
  const salt = params.get('s');
  if (!user || !token || !salt) reject(10, 'Missing u, t or s');
  const bucket = reserveAttempt(request, now);
  const username = normalizeUsername(user);
  if (!username || !/^[a-f0-9]{32}$/iu.test(token) || salt.length < 6 || salt.length > 256) {
    reject(40, 'Wrong username or password');
  }
  let row, password;
  try {
    row = await db.prepare(`${selectAccount} WHERE a.username = ?`).bind(username).first();
    password = await readPassword(row, env);
  } catch (error) { bucket.count--; throw error; }
  const matches = tokenMatches(md5(`${password || 'disabled'}${salt}`), token.toLowerCase());
  if (!password || !matches) reject(40, 'Wrong username or password');
  bucket.count--;
  const account = Object.freeze({ accountId: row.account_id, username: row.username });
  authorityByAccount.set(account, Object.freeze({ kind: 'subsonic', accountId: row.account_id,
    updatedAt: row.updated_at, encryptedPassword: row.password_enc, passwordIv: row.password_iv,
    credentialSalt: row.salt, credentialHash: row.password_hash }));
  return account;
}

export const subsonicAuthority = account => authorityByAccount.get(account);

export function subsonicPlaylistWriteScope(account) {
  const authority = subsonicAuthority(account);
  if (!authority) throw new InstanceRequestError('UNAUTHORIZED', 401, 'Invalid Subsonic session');
  return {
    accountId: authority.accountId,
    predicate: `EXISTS(SELECT 1 FROM accounts a JOIN account_credentials c USING (account_id)
      JOIN subsonic_credentials s USING (account_id) WHERE a.account_id = ? AND a.status = 'active'
      AND c.must_change_password = 0 AND c.salt = ? AND c.password_hash = ? AND s.enabled = 1
      AND s.updated_at = ? AND s.password_enc = ? AND s.password_iv = ?)`,
    bindings: () => [authority.accountId, authority.credentialSalt, authority.credentialHash,
      authority.updatedAt, authority.encryptedPassword, authority.passwordIv],
  };
}
