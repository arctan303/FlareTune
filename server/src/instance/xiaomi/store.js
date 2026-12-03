import { InstanceRequestError } from '../freshAuth.js';
import { PASSWORD_KDF, PASSWORD_KDF_MIN_ITERATIONS } from '../credentialFormat.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const vaultSalt = encoder.encode('FlareTune native Xiaomi v1');
const MAX_RECORD_BYTES = 96 * 1024;
const MAX_TOKEN_LENGTH = 2048;

export const opaqueId = () => crypto.randomUUID();
export const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export const owner = session => session.account.accountId;
export function fail(code, status = 400) {
  throw new InstanceRequestError(code, status);
}

function base64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid encoding');
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

async function vaultKey(env, purpose) {
  if (typeof env?.SETUP_SECRET !== 'string' || env.SETUP_SECRET.length < 32) fail('SERVICE_UNAVAILABLE', 503);
  const secret = await crypto.subtle.importKey('raw', encoder.encode(env.SETUP_SECRET), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: vaultSalt, info: encoder.encode(purpose) },
    secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encrypt(env, purpose, associated, value) {
  const content = encoder.encode(JSON.stringify(value));
  if (content.byteLength > MAX_RECORD_BYTES) fail('SPEAKER_STORAGE_LIMIT', 503);
  const key = await vaultKey(env, purpose);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(associated) }, key, content);
  return { iv: base64Url(iv), encrypted: base64Url(new Uint8Array(ciphertext)) };
}

async function decrypt(env, purpose, associated, iv, encrypted) {
  if (typeof encrypted !== 'string' || encrypted.length > 2 * MAX_RECORD_BYTES) throw new Error('Invalid record');
  const key = await vaultKey(env, purpose);
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(iv),
    additionalData: encoder.encode(associated) }, key, fromBase64Url(encrypted));
  const value = JSON.parse(decoder.decode(clear));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid record');
  return value;
}

export async function sealTicket(env, origin, value) {
  const { iv, encrypted } = await encrypt(env, 'media ticket', origin, value);
  return `${iv}.${encrypted}`;
}

export async function openTicket(env, origin, token) {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/.test(token)) return null;
  const [iv, encrypted] = token.split('.');
  try { return await decrypt(env, 'media ticket', origin, iv, encrypted); }
  catch { return null; }
}

export const LIVE_SESSION_TABLES = `FROM account_sessions s
  JOIN accounts a ON a.account_id = s.account_id
  JOIN account_credentials c ON c.account_id = a.account_id`;

export const LIVE_SESSION_FILTER = `s.account_id = ? AND s.token_hash = ? AND s.mode = 'normal'
  AND s.revoked_at IS NULL AND s.expires_at > ? AND a.status = 'active'
  AND a.role IN ('admin', 'member') AND c.must_change_password = 0
  AND c.kdf = '${PASSWORD_KDF}' AND c.kdf_iterations = ${PASSWORD_KDF_MIN_ITERATIONS}
  AND length(c.salt) = 22 AND c.salt NOT GLOB '*[^A-Za-z0-9_-]*'
  AND length(c.password_hash) = 43 AND c.password_hash NOT GLOB '*[^A-Za-z0-9_-]*'`;

export const liveSessionParams = (accountId, tokenHash) => [accountId, tokenHash, new Date().toISOString()];

export async function readRecordValue(env, accountId, row) {
  if (!row?.updated_at) return {};
  try { return await decrypt(env, 'account record', accountId, row.credentials_iv, row.credentials_enc); }
  catch { return { vaultUnreadable: row.status !== 'disconnected' }; }
}

export async function readRecord({ db, env, session }) {
  if (session?.mode !== 'normal' || typeof session.tokenHash !== 'string'
    || !['admin', 'member'].includes(session.account?.role)) fail('FORBIDDEN', 403);
  const accountId = owner(session);
  const row = await db.prepare(`SELECT s.expires_at, x.updated_at, x.credentials_iv, x.credentials_enc, x.status
      ${LIVE_SESSION_TABLES} LEFT JOIN xiaomi_connections x ON x.account_id = s.account_id
      WHERE ${LIVE_SESSION_FILTER}`).bind(...liveSessionParams(accountId, session.tokenHash)).first();
  if (!row) fail('FORBIDDEN', 403);
  return { revision: row.updated_at ?? null, expiresAt: Date.parse(row.expires_at),
    value: await readRecordValue(env, accountId, row) };
}

export async function saveRecord({ db, env, session }, previous, value) {
  const accountId = owner(session);
  const prior = previous.revision ? Date.parse(previous.revision) : 0;
  if (!Number.isFinite(prior)) fail('SERVICE_UNAVAILABLE', 503);
  const revision = new Date(Math.max(Date.now(), prior + 1)).toISOString();
  const { iv, encrypted } = await encrypt(env, 'account record', accountId, value);
  const status = value.binding?.account ? 'ready'
    : (value.binding?.needsReconnect || value.vaultUnreadable ? 'reconnect' : 'disconnected');
  const row = await db.prepare(`INSERT INTO xiaomi_connections (account_id, credentials_enc, credentials_iv, status, updated_at)
      SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 ${LIVE_SESSION_TABLES} WHERE ${LIVE_SESSION_FILTER})
      AND (SELECT updated_at FROM xiaomi_connections WHERE account_id = ?) IS ?
      ON CONFLICT(account_id) DO UPDATE SET credentials_enc = excluded.credentials_enc,
        credentials_iv = excluded.credentials_iv, status = excluded.status, updated_at = excluded.updated_at
      RETURNING updated_at`).bind(accountId, encrypted, iv, status, revision,
    ...liveSessionParams(accountId, session.tokenHash), accountId, previous.revision).first();
  if (!row) fail('SPEAKER_CHANGED', 409);
  return { revision: row.updated_at, expiresAt: previous.expiresAt, value };
}

export function publicStatus({ value }) {
  const binding = value.binding;
  return {
    connected: Boolean(binding?.account),
    needsReconnect: Boolean(value.vaultUnreadable || binding?.needsReconnect),
    devices: (binding?.devices ?? []).map(({ id, name, hardware, supported }) => ({ id, name, hardware, supported })),
  };
}
