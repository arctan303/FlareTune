import { openExtensionSecrets, sealExtensionSecrets } from '../youtube/crypto.js';
import { KUGOU_SOURCE_ID, KugouError } from './client.js';

export const KUGOU_EXTENSION_ID = KUGOU_SOURCE_ID;
// Quality is a per-device preference supplied via `?quality=`; the legacy
// admin `preferredQuality` key is intentionally ignored when present in
// existing config_json rows.
export const DEFAULT_KUGOU_CONFIG = Object.freeze({ lyricsEnabled: false });

export function resolveKugouCtx(ctx) {
  const raw = ctx && typeof ctx === 'object' ? ctx : {};
  const env = raw.env && typeof raw.env === 'object'
    ? raw.env
    : (raw.DB || raw.SETUP_SECRET ? raw : {});
  const db = raw.db || env.DB || null;
  const executionContext = raw.executionContext || raw.ctx || (typeof raw.waitUntil === 'function' ? raw : null);
  const actorId = raw.actorId
    || raw.account?.accountId
    || raw.session?.account?.accountId
    || raw.identity?.accountId
    || null;
  const services = raw.services && typeof raw.services === 'object' ? raw.services : {};
  return { env, db, executionContext, actorId, services };
}

function requireDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new KugouError('INTERNAL_ERROR', 'D1 database binding is unavailable', 500);
  }
  return db;
}

export function parseKugouConfig(rawJson) {
  if (!rawJson) return { ...DEFAULT_KUGOU_CONFIG };
  let parsed = rawJson;
  if (typeof rawJson === 'string') {
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return { ...DEFAULT_KUGOU_CONFIG };
    }
  }
  const obj = parsed && typeof parsed === 'object' ? parsed : {};
  return {
    lyricsEnabled: typeof obj.lyricsEnabled === 'boolean'
      ? obj.lyricsEnabled
      : DEFAULT_KUGOU_CONFIG.lyricsEnabled,
  };
}

export function normalizeKugouConfig(input, base = DEFAULT_KUGOU_CONFIG) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new KugouError('INVALID_REQUEST', 'Invalid KuGou config payload', 400);
  }
  const lyricsEnabled = input.lyricsEnabled !== undefined
    ? input.lyricsEnabled
    : (typeof base?.lyricsEnabled === 'boolean' ? base.lyricsEnabled : DEFAULT_KUGOU_CONFIG.lyricsEnabled);
  if (typeof lyricsEnabled !== 'boolean') {
    throw new KugouError('INVALID_REQUEST', 'lyricsEnabled must be a boolean', 400);
  }
  return { lyricsEnabled };
}

export function validKugouCredentials(creds) {
  return Boolean(
    creds
    && typeof creds === 'object'
    && !Array.isArray(creds)
    && typeof creds.dfid === 'string' && creds.dfid.trim().length > 0
    && typeof creds.mid === 'string' && creds.mid.trim().length > 0
    && typeof creds.guid === 'string' && creds.guid.trim().length > 0
    && typeof creds.userid === 'string' && creds.userid.trim().length > 0
    && typeof creds.token === 'string' && creds.token.trim().length > 0,
  );
}

export function nextEpochValue(currentEpoch) {
  const parsed = Number.parseInt(String(currentEpoch ?? '0'), 10);
  return String((Number.isFinite(parsed) && parsed >= 0 ? parsed : 0) + 1);
}

function mapRow(row) {
  if (!row) {
    return {
      id: KUGOU_EXTENSION_ID,
      kind: 'source',
      enabled: false,
      epoch: '0',
      status: 'disabled',
      config: { ...DEFAULT_KUGOU_CONFIG },
      secretsEnc: null,
      secretsIv: null,
      revision: 0,
      updatedAt: null,
      updatedBy: null,
      exists: false,
    };
  }
  return {
    id: row.id || KUGOU_EXTENSION_ID,
    kind: row.kind || 'source',
    enabled: Boolean(row.enabled),
    epoch: row.epoch ?? '0',
    status: row.status || 'disabled',
    config: parseKugouConfig(row.config_json),
    secretsEnc: row.secrets_enc ?? null,
    secretsIv: row.secrets_iv ?? null,
    revision: Number(row.revision) || 0,
    updatedAt: row.updated_at ?? null,
    updatedBy: row.updated_by ?? null,
    exists: true,
  };
}

export async function readKugouExtensionRow(db) {
  requireDb(db);
  const row = await db.prepare(
    `SELECT id, kind, enabled, epoch, status, config_json, secrets_enc, secrets_iv, revision, updated_at, updated_by
       FROM extensions
      WHERE id = ?`,
  ).bind(KUGOU_EXTENSION_ID).first();
  return mapRow(row);
}

export async function readKugouState(ctx) {
  const { env, db } = resolveKugouCtx(ctx);
  const record = await readKugouExtensionRow(db);
  let secrets = null;
  let needsReconnect = false;
  if (record.secretsEnc || record.secretsIv) {
    try {
      secrets = await openExtensionSecrets(env, record.secretsEnc, record.secretsIv);
    } catch {
      needsReconnect = true;
    }
  }
  const credentials = validKugouCredentials(secrets?.credentials) ? secrets.credentials : null;
  const hasCredentials = Boolean(credentials);
  const authExpired = record.status === 'auth_expired';
  const apiStatus = record.status === 'error' || needsReconnect
    ? 'error'
    : authExpired
      ? 'auth_expired'
      : !hasCredentials
        ? 'unconfigured'
        : record.status;

  return {
    ...record,
    secrets,
    credentials,
    device: secrets?.device || null,
    pendingQr: secrets?.pendingQr || null,
    hasCredentials,
    authExpired,
    needsReconnect,
    apiStatus,
    account: hasCredentials
      ? {
          connected: hasCredentials && !authExpired,
          nickname: String(credentials.nickname || ''),
          vipType: Number(credentials.vipType || 0),
          connectedAt: credentials.connectedAt || null,
        }
      : null,
  };
}

export function availabilityOfKugouState(state) {
  if (!state || !state.enabled || state.status === 'disabled') {
    return { status: 'source_disabled', reason: 'SOURCE_DISABLED' };
  }
  if (state.status === 'auth_expired' || state.authExpired) {
    return { status: 'auth_expired', reason: 'SOURCE_AUTH_EXPIRED' };
  }
  if (state.status === 'error' || state.needsReconnect) {
    return { status: 'temporarily_unavailable', reason: 'SOURCE_UNAVAILABLE' };
  }
  if (!state.hasCredentials) {
    return { status: 'temporarily_unavailable', reason: 'KUGOU_NOT_CONNECTED' };
  }
  return { status: 'available', reason: null };
}

export async function assertKugouReady(ctx, { requireCredentials = true } = {}) {
  const state = await readKugouState(ctx);
  if (!state.enabled || state.status === 'disabled') {
    throw new KugouError('SOURCE_DISABLED', 'KuGou Music source is disabled', 503);
  }
  if (state.status === 'auth_expired' || state.authExpired) {
    throw new KugouError('SOURCE_AUTH_EXPIRED', 'KuGou Music authorization expired', 503);
  }
  if (state.status === 'error' || state.needsReconnect) {
    throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou Music source is in error state', 503);
  }
  if (requireCredentials && !state.hasCredentials) {
    throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou Music account is not connected', 503);
  }
  return state;
}

export async function assertKugouEpochCurrent(ctx, expectedEpoch, { allowAuthExpired = false } = {}) {
  const { db } = resolveKugouCtx(ctx);
  requireDb(db);
  const row = await db.prepare('SELECT enabled, status, epoch FROM extensions WHERE id = ?')
    .bind(KUGOU_EXTENSION_ID)
    .first();
  if (!row || !row.enabled || row.status === 'disabled') {
    throw new KugouError('SOURCE_DISABLED', 'KuGou Music source was disabled during request', 503);
  }
  if (!allowAuthExpired && row.status === 'auth_expired') {
    throw new KugouError('SOURCE_AUTH_EXPIRED', 'KuGou Music authorization expired', 503);
  }
  if (String(row.epoch ?? '') !== String(expectedEpoch ?? '')) {
    throw new KugouError('CONFLICT', 'KuGou Music extension epoch changed during request', 409);
  }
  return true;
}

export async function persistRefreshedKugouCredentials(ctx, state, refreshed) {
  const { env, db } = resolveKugouCtx(ctx);
  if (!db || typeof db.prepare !== 'function' || !state?.credentials || !refreshed?.token) {
    return false;
  }
  const nextCredentials = {
    ...state.credentials,
    userid: String(refreshed.userid || state.credentials.userid),
    token: String(refreshed.token),
    vipType: Number(refreshed.vipType ?? state.credentials.vipType ?? 0) || 0,
    refreshedAt: refreshed.refreshedAt || new Date().toISOString(),
  };
  const nextSecrets = {
    ...(state.secrets || {}),
    credentials: nextCredentials,
  };
  const sealed = await sealKugouSecretsOrNull(env, nextSecrets);
  const now = new Date().toISOString();
  const res = await db.prepare(
    `UPDATE extensions
        SET secrets_enc = ?,
            secrets_iv = ?,
            revision = revision + 1,
            updated_at = ?
      WHERE id = ?
        AND revision = ?
        AND epoch = ?
        AND enabled = 1
        AND status = 'ready'`,
  ).bind(
    sealed.secretsEnc,
    sealed.secretsIv,
    now,
    KUGOU_EXTENSION_ID,
    state.revision,
    String(state.epoch ?? ''),
  ).run();
  return Number(res?.meta?.changes || 0) > 0;
}

export async function markKugouAuthExpired(ctx, expectedEpoch, expectedRevision) {
  const { db, actorId } = resolveKugouCtx(ctx);
  if (!db || typeof db.prepare !== 'function') return false;
  const now = new Date().toISOString();
  const hasRevision = expectedRevision !== undefined && expectedRevision !== null;
  const revisionLock = hasRevision ? ' AND revision = ?' : '';
  const binds = [now, actorId, KUGOU_EXTENSION_ID, String(expectedEpoch ?? '')];
  if (hasRevision) binds.push(Number(expectedRevision));
  const res = await db.prepare(
    `UPDATE extensions
        SET status = 'auth_expired',
            revision = revision + 1,
            updated_at = ?,
            updated_by = COALESCE(?, updated_by)
      WHERE id = ?
        AND enabled = 1
        AND status <> 'auth_expired'
        AND epoch = ?${revisionLock}`,
  ).bind(...binds).run();
  return Number(res?.meta?.changes || 0) > 0;
}

export async function sealKugouSecretsOrNull(env, payload) {
  if (!payload || (!payload.credentials && !payload.pendingQr && !payload.device)) {
    return { secretsEnc: null, secretsIv: null };
  }
  return sealExtensionSecrets(env, payload);
}

export async function saveKugouExtensionRow(ctx, {
  expectedRevision,
  exists,
  enabled,
  epoch,
  status,
  config,
  secretsEnc,
  secretsIv,
}) {
  const { db, actorId } = resolveKugouCtx(ctx);
  requireDb(db);
  const now = new Date().toISOString();
  const configJson = JSON.stringify(config);
  const enabledInt = enabled ? 1 : 0;
  const admin = ctx?.session;
  const authorization = admin ? `AND EXISTS (
    SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
    WHERE s.token_hash = ? AND s.account_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
      AND s.mode = 'normal' AND a.role = 'admin' AND a.status = 'active' AND c.must_change_password = 0
  )` : '';
  const actorBindings = admin ? [admin.tokenHash, admin.account.accountId, now] : [];

  if (!exists) {
    const res = await db.prepare(
      `INSERT INTO extensions (
         id, kind, enabled, epoch, status, config_json, secrets_enc, secrets_iv, revision, updated_at, updated_by
       )
       SELECT ?, 'source', ?, ?, ?, ?, ?, ?, 1, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM extensions WHERE id = ?) ${authorization}
       RETURNING id`,
    ).bind(
      KUGOU_EXTENSION_ID,
      enabledInt,
      epoch,
      status,
      configJson,
      secretsEnc,
      secretsIv,
      now,
      actorId,
      KUGOU_EXTENSION_ID,
      ...actorBindings,
    ).first();
    if (!res) {
      throw new KugouError('CONFLICT', 'KuGou extension state changed concurrently', 409);
    }
    return readKugouExtensionRow(db);
  }

  const res = await db.prepare(
    `UPDATE extensions
        SET enabled = ?,
            epoch = ?,
            status = ?,
            config_json = ?,
            secrets_enc = ?,
            secrets_iv = ?,
            revision = revision + 1,
            updated_at = ?,
            updated_by = ?
      WHERE id = ?
        AND revision = ? ${authorization}
      RETURNING id`,
  ).bind(
    enabledInt,
    epoch,
    status,
    configJson,
    secretsEnc,
    secretsIv,
    now,
    actorId,
    KUGOU_EXTENSION_ID,
    expectedRevision,
    ...actorBindings,
  ).first();
  if (!res) {
    throw new KugouError('CONFLICT', 'KuGou extension state changed concurrently', 409);
  }
  return readKugouExtensionRow(db);
}
