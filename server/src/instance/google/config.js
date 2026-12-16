import { InstanceRequestError } from '../freshAuth.js';

export const GOOGLE_SETTING = 'google.login';
export const CALLBACK_PATH = '/auth/google/callback';
const domain = new TextEncoder().encode('FlareTune native Google client secret v1');
const encoder = new TextEncoder();
export const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
export const decode = text => Uint8Array.from(atob(text.replace(/-/gu, '+').replace(/_/gu, '/')), char => char.charCodeAt(0));
export const iso = (now = Date.now()) => new Date(now).toISOString();
export const badRequest = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid Google login request');
export const unavailable = () => new InstanceRequestError('GOOGLE_UNAVAILABLE', 409, 'Google login is unavailable on this origin');
export const conflict = () => new InstanceRequestError('CONFLICT', 409, 'Google configuration or account authority changed');
export const forbidden = () => new InstanceRequestError('FORBIDDEN', 403, 'An active account session is required');
const missingSecret = () => new InstanceRequestError('GOOGLE_UNAVAILABLE', 503, 'Google client secret is unavailable');

const clientIdPattern = /^[A-Za-z0-9_.-]+\.apps\.googleusercontent\.com$/u;
const liveGuard = role => `EXISTS (SELECT 1 FROM account_sessions s
  JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
  WHERE s.token_hash = ? AND a.account_id = ? AND s.mode = 'normal' AND s.revoked_at IS NULL AND s.expires_at > ?
    AND a.status = 'active' AND c.must_change_password = 0${role === 'admin' ? " AND a.role = 'admin'" : ''})`;
export const liveSession = liveGuard();
export const liveAdmin = liveGuard('admin');
export const configurationCurrent = 'EXISTS (SELECT 1 FROM instance_settings WHERE key = ? AND revision = ?)';

export function sessionArgs(session, admin = false) {
  if (session?.mode !== 'normal' || !session.account?.accountId || !session.tokenHash || (admin && session.account.role !== 'admin')) {
    throw forbidden();
  }
  return [session.tokenHash, session.account.accountId, iso()];
}

export function verifiedOrigin(input) {
  if (typeof input !== 'string' || input.length > 255) throw badRequest();
  let url;
  try { url = new URL(input); } catch { throw badRequest(); }
  if (url.origin !== input || url.username || url.password || (url.protocol !== 'https:'
    && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw badRequest();
  return url.origin;
}

function decodeConfig(row) {
  if (!row?.value_json) return { enabled: false, clientId: '', callbackOrigin: '', cipher: '', iv: '', revision: 0 };
  let saved;
  try { saved = JSON.parse(row.value_json); } catch { throw unavailable(); }
  if (!saved || typeof saved.enabled !== 'boolean' || typeof saved.clientId !== 'string'
    || (saved.clientId && !clientIdPattern.test(saved.clientId)) || !Number.isSafeInteger(row.revision) || row.revision < 1) throw unavailable();
  return { ...saved, revision: row.revision };
}

export async function readGoogleConfig(db) {
  return decodeConfig(await db.prepare('SELECT value_json, revision FROM instance_settings WHERE key = ?').bind(GOOGLE_SETTING).first());
}

async function encryptionKey(env) {
  if (typeof env?.SETUP_SECRET !== 'string' || env.SETUP_SECRET.length < 32) throw missingSecret();
  const material = await crypto.subtle.importKey('raw', encoder.encode(env.SETUP_SECRET), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: domain, info: domain },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const cipherConfig = (iv, clientId) => ({ name: 'AES-GCM', iv, additionalData: encoder.encode(clientId) });

async function seal(env, clientId, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(env);
  return { cipher: encode(await crypto.subtle.encrypt(cipherConfig(iv, clientId), key, encoder.encode(secret))), iv: encode(iv) };
}

export async function googleSecret(config, env) {
  if (!config.clientId || typeof config.iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/u.test(config.iv)
    || typeof config.cipher !== 'string' || !/^[A-Za-z0-9_-]{1,768}$/u.test(config.cipher)) throw missingSecret();
  try {
    const key = await encryptionKey(env);
    return new TextDecoder('utf-8', { fatal: true }).decode(await crypto.subtle.decrypt(
      cipherConfig(decode(config.iv), config.clientId), key, decode(config.cipher)));
  } catch {
    throw missingSecret();
  }
}

export async function googleConfigReady(config, env, origin) {
  if (!config.clientId || config.callbackOrigin !== origin) return false;
  try { return Boolean(await googleSecret(config, env)); } catch { return false; }
}

const mask = async (config, env) => ({ ready: true, enabled: config.enabled, clientId: config.clientId,
  callbackOrigin: config.callbackOrigin, secretConfigured: Boolean(config.cipher),
  secretReady: await googleConfigReady(config, env, config.callbackOrigin), revision: config.revision,
  callbackUrl: config.callbackOrigin ? config.callbackOrigin + CALLBACK_PATH : '' });

async function readAdminConfig({ db, session }) {
  const row = await db.prepare(`SELECT config.value_json, config.revision, auth.allowed FROM (SELECT ${liveAdmin} AS allowed) auth
    LEFT JOIN instance_settings config ON config.key = ? AND auth.allowed = 1`)
    .bind(...sessionArgs(session, true), GOOGLE_SETTING).first();
  if (row?.allowed !== 1) throw forbidden();
  return decodeConfig(row);
}

export async function getGoogleAdminConfig(ctx) {
  return mask(await readAdminConfig(ctx), ctx.env);
}

export async function saveGoogleAdminConfig(ctx, body) {
  const previous = await readAdminConfig(ctx);
  const { db, env, session } = ctx;
  if (!body || Object.keys(body).some(key => !['enabled', 'clientId', 'clientSecret', 'callbackOrigin', 'revision'].includes(key))
    || typeof body.enabled !== 'boolean' || !Number.isSafeInteger(body.revision) || body.revision < 0
    || typeof body.clientId !== 'string' || body.clientId.length > 255
    || (body.clientId !== '' && !clientIdPattern.test(body.clientId))
    || typeof body.clientSecret !== 'string' || !/^[\x21-\x7e]{0,512}$/u.test(body.clientSecret)) throw badRequest();
  const { clientId, clientSecret, enabled, revision } = body;
  const callbackOrigin = verifiedOrigin(body.callbackOrigin);
  if (previous.revision !== revision) throw conflict();
  if ((clientSecret && !clientId) || (!clientSecret && clientId !== previous.clientId)) throw badRequest();
  // A no-op save must not invalidate a sign-in that is already in progress.
  if (revision > 0 && previous.clientId === clientId && previous.callbackOrigin === callbackOrigin
    && previous.enabled === enabled && (!clientSecret || await googleSecret(previous, env).catch(() => null) === clientSecret)) {
    const current = await getGoogleAdminConfig(ctx);
    if (current.revision !== revision) throw conflict();
    if (enabled && !current.secretReady) throw unavailable();
    return current;
  }
  const credentials = clientSecret ? await seal(env, clientId, clientSecret) : { cipher: previous.cipher, iv: previous.iv };
  const config = { enabled, clientId, callbackOrigin, ...credentials };
  if (enabled && !await googleConfigReady(config, env, callbackOrigin)) throw unavailable();
  const value = JSON.stringify(config);
  const write = revision === 0 ? db.prepare(`INSERT INTO instance_settings(key, value_json, revision, updated_at, updated_by)
      SELECT ?, ?, 1, ?, ? WHERE ${liveAdmin} ON CONFLICT(key) DO NOTHING RETURNING value_json, revision`)
    .bind(GOOGLE_SETTING, value, iso(), session.account.accountId, ...sessionArgs(session, true))
    : db.prepare(`UPDATE instance_settings SET value_json = ?, revision = revision + 1, updated_at = ?, updated_by = ?
      WHERE key = ? AND revision = ? AND ${liveAdmin} RETURNING value_json, revision`)
      .bind(value, iso(), session.account.accountId, GOOGLE_SETTING, revision, ...sessionArgs(session, true));
  const row = await write.first();
  if (!row) throw conflict();
  return mask(decodeConfig(row), env);
}
