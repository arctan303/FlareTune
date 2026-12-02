import { YouTubeError, resolveCtx } from './core.js';
import { DEFAULT_YOUTUBE_CONFIG, parseYouTubeConfig } from './config.js';
import { openExtensionSecrets, validYouTubeCredentials } from './crypto.js';

export const YOUTUBE_EXTENSION_ID = 'youtube';

export const DEFAULT_EXTENSION_RECORD = Object.freeze({
  id: YOUTUBE_EXTENSION_ID,
  kind: 'source',
  enabled: false,
  epoch: null,
  status: 'disabled',
  config: DEFAULT_YOUTUBE_CONFIG,
  secretsEnc: null,
  secretsIv: null,
  revision: 0,
  updatedAt: null,
  updatedBy: null,
  exists: false,
});

function requireDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new YouTubeError('INTERNAL_ERROR', 500, 'D1 database binding is unavailable');
  }
  return db;
}

function mapRow(row) {
  if (!row) {
    return {
      ...DEFAULT_EXTENSION_RECORD,
      config: { ...DEFAULT_YOUTUBE_CONFIG },
    };
  }
  const enabled = Boolean(row.enabled);
  const status = row.status || (enabled ? 'ready' : 'disabled');
  const activeEpoch = enabled && status !== 'disabled' ? (row.epoch ?? null) : null;
  return {
    id: row.id || YOUTUBE_EXTENSION_ID,
    kind: row.kind || 'source',
    enabled,
    epoch: activeEpoch,
    status,
    config: parseYouTubeConfig(row.config_json),
    secretsEnc: row.secrets_enc ?? null,
    secretsIv: row.secrets_iv ?? null,
    revision: Number(row.revision) || 0,
    updatedAt: row.updated_at ?? null,
    updatedBy: row.updated_by ?? null,
    exists: true,
  };
}

export async function readExtensionRow(db) {
  requireDb(db);
  const row = await db.prepare(
    `SELECT id, kind, enabled, epoch, status, config_json, secrets_enc, secrets_iv, revision, updated_at, updated_by
       FROM extensions
      WHERE id = ?`,
  ).bind(YOUTUBE_EXTENSION_ID).first();
  return mapRow(row);
}

export async function readExtensionState(ctx) {
  const { env, db } = resolveCtx(ctx);
  const record = await readExtensionRow(db);
  let secrets = null;
  let needsReconnect = false;
  if (record.secretsEnc || record.secretsIv) {
    try {
      secrets = await openExtensionSecrets(env, record.secretsEnc, record.secretsIv);
    } catch {
      needsReconnect = true;
    }
  }
  const binding = secrets?.binding && validYouTubeCredentials(secrets.binding.credentials)
    ? secrets.binding
    : null;
  const authExpired = record.status === 'auth_expired' || Boolean(secrets?.authExpired);
  return {
    ...record,
    secrets,
    binding,
    hasCredentials: Boolean(binding),
    connectedAt: binding?.connectedAt || null,
    authExpired,
    needsReconnect,
    pending: secrets?.pending || null,
  };
}

export function availabilityOfState(state, upstreamError = null) {
  if (!state || !state.enabled || state.status === 'disabled' || !state.epoch) {
    return { status: 'source_disabled', reason: 'SOURCE_DISABLED' };
  }
  if (state.status === 'auth_expired' || state.authExpired) {
    return { status: 'auth_expired', reason: 'SOURCE_AUTH_EXPIRED' };
  }
  if (state.status === 'error' || state.needsReconnect) {
    return { status: 'temporarily_unavailable', reason: 'SOURCE_UNAVAILABLE' };
  }
  if (upstreamError) {
    return { status: 'temporarily_unavailable', reason: upstreamError.code || 'SOURCE_UNAVAILABLE' };
  }
  if (!state.hasCredentials) {
    return { status: 'temporarily_unavailable', reason: 'YOUTUBE_NOT_CONNECTED' };
  }
  return { status: 'available', reason: null };
}

export async function unavailableYouTubeTrackState(context) {
  const availability = availabilityOfState(await readExtensionState(context));
  return availability.status === 'available' ? undefined : availability;
}

export async function assertExtensionReady(ctx, { requireCredentials = false } = {}) {
  const { env, db } = resolveCtx(ctx);
  const record = await readExtensionRow(db);
  if (!record.enabled || record.status === 'disabled' || !record.epoch) {
    throw new YouTubeError('SOURCE_DISABLED', 503, 'YouTube Music source is disabled');
  }
  if (record.status === 'auth_expired') {
    throw new YouTubeError('SOURCE_AUTH_EXPIRED', 503, 'YouTube Music OAuth authorization expired; admin reconnection required');
  }
  if (record.status === 'error') {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube Music source is in error state');
  }

  let secrets = null;
  let needsReconnect = false;
  if (record.secretsEnc || record.secretsIv) {
    try {
      secrets = await openExtensionSecrets(env, record.secretsEnc, record.secretsIv);
    } catch (error) {
      if (requireCredentials) throw error;
      needsReconnect = true;
    }
  }

  const binding = secrets?.binding && validYouTubeCredentials(secrets.binding.credentials)
    ? secrets.binding
    : null;

  if (secrets?.authExpired) {
    throw new YouTubeError('SOURCE_AUTH_EXPIRED', 503, 'YouTube Music OAuth authorization expired; admin reconnection required');
  }
  if (requireCredentials && !binding) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube Music is not connected');
  }

  return {
    ...record,
    secrets,
    binding,
    hasCredentials: Boolean(binding),
    connectedAt: binding?.connectedAt || null,
    authExpired: false,
    needsReconnect,
    credentials: binding?.credentials || null,
  };
}

export async function assertEpochCurrent(ctx, expectedEpoch) {
  const { db } = resolveCtx(ctx);
  requireDb(db);
  const session = ctx?.session;
  const sessionCheck = session ? `EXISTS (
    SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
    WHERE s.token_hash = ? AND s.account_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
      AND s.mode = 'normal' AND a.status = 'active' AND c.must_change_password = 0
  )` : '1';
  const bindings = session ? [session.tokenHash, session.account.accountId, new Date().toISOString()] : [];
  const row = await db.prepare(`SELECT enabled, status, epoch, ${sessionCheck} AS session_active FROM extensions WHERE id = ?`)
    .bind(...bindings, YOUTUBE_EXTENSION_ID).first();
  if (session && row?.session_active !== 1) {
    throw new YouTubeError('UNAUTHORIZED', 401, 'The session is no longer active');
  }
  if (!row || !row.enabled || row.status === 'disabled' || !row.epoch) {
    throw new YouTubeError('SOURCE_DISABLED', 503, 'YouTube Music source was disabled during request');
  }
  if (row.status === 'auth_expired') {
    throw new YouTubeError('SOURCE_AUTH_EXPIRED', 503, 'YouTube Music OAuth authorization expired');
  }
  if (row.epoch !== expectedEpoch) {
    throw new YouTubeError('CONFLICT', 409, 'YouTube Music extension epoch changed during request');
  }
  return true;
}

export async function markAuthExpired(ctx, expectedEpoch) {
  const { db, actorId } = resolveCtx(ctx);
  requireDb(db);
  const now = new Date().toISOString();
  const res = await db.prepare(
    `UPDATE extensions
        SET status = 'auth_expired',
            revision = revision + 1,
            updated_at = ?,
            updated_by = COALESCE(?, updated_by)
      WHERE id = ?
        AND enabled = 1
        AND status <> 'auth_expired'
        AND epoch = ?`,
  ).bind(now, actorId, YOUTUBE_EXTENSION_ID, expectedEpoch).run();
  return Number(res?.meta?.changes || 0) > 0;
}

export async function saveExtensionRow(ctx, {
  expectedRevision,
  exists,
  enabled,
  epoch,
  status,
  config,
  secretsEnc,
  secretsIv,
}) {
  const { db, actorId } = resolveCtx(ctx);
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
       WHERE NOT EXISTS (SELECT 1 FROM extensions WHERE id = ?) ${authorization}`,
    ).bind(
      YOUTUBE_EXTENSION_ID,
      enabledInt,
      epoch,
      status,
      configJson,
      secretsEnc,
      secretsIv,
      now,
      actorId,
      YOUTUBE_EXTENSION_ID,
      ...actorBindings,
    ).run();
    if (Number(res?.meta?.changes) !== 1) {
      throw new YouTubeError('CONFLICT', 409, 'YouTube extension state changed concurrently');
    }
    return readExtensionRow(db);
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
        AND revision = ? ${authorization}`,
  ).bind(
    enabledInt,
    epoch,
    status,
    configJson,
    secretsEnc,
    secretsIv,
    now,
    actorId,
    YOUTUBE_EXTENSION_ID,
    expectedRevision,
    ...actorBindings,
  ).run();
  if (Number(res?.meta?.changes) !== 1) {
    throw new YouTubeError('CONFLICT', 409, 'YouTube extension state changed concurrently');
  }
  return readExtensionRow(db);
}
