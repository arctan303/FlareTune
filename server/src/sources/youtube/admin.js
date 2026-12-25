import { Innertube, Log } from 'youtubei.js/cf-worker';
import { createYouTubeCache } from './cache.js';
import { normalizeYouTubeConfig } from './config.js';
import { YouTubeError, resolveCtx } from './core.js';
import { sealExtensionSecrets, validYouTubeCredentials } from './crypto.js';
import { readExtensionState, saveExtensionRow } from './extension-store.js';
import { createYouTubeService } from './service.js';
import { credentialScope, upstreamFetch } from './upstream.js';

Log.setLevel(Log.Level.NONE);

const ALLOWED_OAUTH_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'google.com',
  'www.google.com',
  'accounts.google.com',
]);

const defaultCreateOAuth = async fetchImpl => (
  await Innertube.create({
    retrieve_player: false,
    retrieve_innertube_config: false,
    generate_session_locally: true,
    enable_session_cache: false,
    fetch: fetchImpl,
  })
).session.oauth;

export function safeDeviceDisplay(pending) {
  let url;
  try {
    url = new URL(pending.verificationUrl);
  } catch {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Invalid OAuth verification URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !ALLOWED_OAUTH_HOSTS.has(url.hostname)) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Disallowed OAuth verification host');
  }
  return {
    pendingId: pending.id,
    verificationUrl: url.href,
    userCode: pending.userCode,
    expiresAt: pending.expiresAt,
    interval: pending.interval,
  };
}

function formatAdminStatus(state, ctx) {
  const { env, actorId } = resolveCtx(ctx);
  const connected = state.hasCredentials && !state.authExpired;
  return {
    id: state.id,
    kind: state.kind,
    enabled: state.enabled,
    status: state.status,
    epoch: state.epoch,
    revision: state.revision,
    config: state.config,
    connected,
    hasCredentials: state.hasCredentials,
    connectedAt: state.connectedAt,
    needsReconnect: state.needsReconnect,
    authExpired: state.authExpired,
    cacheAvailable: Boolean(env?.YTM_KV),
    updatedAt: state.updatedAt,
    pending: state.pending?.owner === (actorId || 'admin') && state.pending.expiresAt > Date.now()
      ? safeDeviceDisplay(state.pending)
      : null,
  };
}

function checkExpectedRevision(state, options) {
  if (options?.expectedRevision === undefined || options?.expectedRevision === null) return;
  if (!Number.isSafeInteger(options.expectedRevision) || options.expectedRevision < 0) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid expectedRevision');
  }
  if (state.revision !== options.expectedRevision) {
    throw new YouTubeError('CONFLICT', 409, 'YouTube extension revision mismatch');
  }
}

async function sealSecretsOrNull(env, payload) {
  if (!payload || (!payload.binding && !payload.pending && !payload.authExpired)) {
    return { secretsEnc: null, secretsIv: null };
  }
  return sealExtensionSecrets(env, payload);
}

export async function getYouTubeExtensionStatus(ctx) {
  const state = await readExtensionState(ctx);
  return formatAdminStatus(state, ctx);
}

export async function setYouTubeEnabled(ctx, enabled, options = {}) {
  if (typeof enabled !== 'boolean') {
    throw new YouTubeError('INVALID_REQUEST', 400, 'enabled must be a boolean');
  }
  const state = await readExtensionState(ctx);
  checkExpectedRevision(state, options);

  const nextEpoch = enabled ? crypto.randomUUID() : null;
  let nextStatus = 'disabled';
  if (enabled) {
    if (state.needsReconnect) nextStatus = 'error';
    else if (state.authExpired) nextStatus = 'auth_expired';
    else nextStatus = 'ready';
  }

  await saveExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled,
    epoch: nextEpoch,
    status: nextStatus,
    config: state.config,
    secretsEnc: state.secretsEnc,
    secretsIv: state.secretsIv,
  });

  const updated = await readExtensionState(ctx);
  return formatAdminStatus(updated, ctx);
}

export async function updateYouTubeConfig(ctx, patch, options = {}) {
  const state = await readExtensionState(ctx);
  checkExpectedRevision(state, options);

  const nextConfig = normalizeYouTubeConfig(patch, state.config);
  await saveExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled: state.enabled,
    epoch: state.enabled ? crypto.randomUUID() : null,
    status: state.status,
    config: nextConfig,
    secretsEnc: state.secretsEnc,
    secretsIv: state.secretsIv,
  });

  const updated = await readExtensionState(ctx);
  return formatAdminStatus(updated, ctx);
}

export async function startDeviceOAuth(ctx, options = {}) {
  const { env, actorId, services } = resolveCtx(ctx);
  const state = await readExtensionState(ctx);
  checkExpectedRevision(state, options);

  const fetchImpl = services.fetch || upstreamFetch;
  let oauth;
  let code;
  try {
    oauth = await (services.createOAuth ? services.createOAuth() : defaultCreateOAuth(fetchImpl));
    oauth.client_id = await oauth.getClientID();
    code = await oauth.getDeviceAndUserCode();
  } catch (error) {
    if (error instanceof YouTubeError) throw error;
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Failed to start YouTube device OAuth');
  }

  if (
    typeof code?.device_code !== 'string'
    || code.device_code.length > 8192
    || typeof code?.user_code !== 'string'
    || code.user_code.length > 128
    || !Number.isFinite(code?.expires_in)
    || code.expires_in < 1
  ) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Invalid YouTube device OAuth response');
  }

  const now = (options?.now || Date.now)();
  const pending = {
    id: crypto.randomUUID(),
    owner: actorId || 'admin',
    deviceCode: code.device_code,
    userCode: code.user_code,
    verificationUrl: code.verification_url,
    clientId: oauth.client_id.client_id,
    clientSecret: oauth.client_id.client_secret,
    interval: Math.max(5, Math.min(60, Number(code.interval) || 5)),
    expiresAt: now + Math.min(600, code.expires_in) * 1000,
    nextPollAt: now + 5000,
  };
  const display = safeDeviceDisplay(pending);

  const nextSecrets = {
    ...(state.secrets || {}),
    pending,
  };
  const { secretsEnc, secretsIv } = await sealSecretsOrNull(env, nextSecrets);

  await saveExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled: state.enabled,
    epoch: state.epoch,
    status: state.status,
    config: state.config,
    secretsEnc,
    secretsIv,
  });

  const updated = await readExtensionState(ctx);
  return {
    ...formatAdminStatus(updated, ctx),
    pending: display,
  };
}

export async function pollDeviceOAuth(ctx, payload = {}, options = {}) {
  const { env, actorId, services } = resolveCtx(ctx);
  const input = typeof payload === 'string' ? { pendingId: payload } : (payload || {});
  const state = await readExtensionState(ctx);
  checkExpectedRevision(state, options?.expectedRevision !== undefined ? options : input);

  const pending = state.pending;
  const now = (options?.now || Date.now)();
  if (!pending || pending.id !== input.pendingId || pending.owner !== (actorId || 'admin') || pending.expiresAt <= now) {
    throw new YouTubeError('SOURCE_AUTH_EXPIRED', 409, 'Device OAuth session has expired');
  }
  if (pending.nextPollAt > now) {
    const retryAfter = Math.ceil((pending.nextPollAt - now) / 1000);
    throw new YouTubeError('RATE_LIMITED', 429, 'Polling too frequently', { retryAfter });
  }

  const nextPollSecrets = {
    ...(state.secrets || {}),
    pending: { ...pending, nextPollAt: now + pending.interval * 1000 },
  };
  const claimedSealed = await sealSecretsOrNull(env, nextPollSecrets);
  const claimedRow = await saveExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled: state.enabled,
    epoch: state.epoch,
    status: state.status,
    config: state.config,
    secretsEnc: claimedSealed.secretsEnc,
    secretsIv: claimedSealed.secretsIv,
  });

  const fetchImpl = services.fetch || upstreamFetch;
  let token;
  try {
    const response = await fetchImpl('https://www.youtube.com/o/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: pending.clientId,
        client_secret: pending.clientSecret,
        code: pending.deviceCode,
        grant_type: 'http://oauth.net/grant_type/device/1.0',
      }),
    });
    const text = await response.text();
    if (text.length > 32768) throw new Error('OAuth token response too large');
    token = JSON.parse(text);
  } catch (error) {
    if (error instanceof YouTubeError) throw error;
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Failed to poll YouTube device OAuth token');
  }

  if (['authorization_pending', 'slow_down'].includes(token?.error)) {
    let latestState = await readExtensionState(ctx);
    if (token.error === 'slow_down') {
      const interval = Math.min(60, pending.interval + 5);
      const slowedSecrets = {
        ...(latestState.secrets || {}),
        pending: { ...pending, interval, nextPollAt: Date.now() + interval * 1000 },
      };
      const sealed = await sealSecretsOrNull(env, slowedSecrets);
      await saveExtensionRow(ctx, {
        expectedRevision: claimedRow.revision,
        exists: true,
        enabled: latestState.enabled,
        epoch: latestState.epoch,
        status: latestState.status,
        config: latestState.config,
        secretsEnc: sealed.secretsEnc,
        secretsIv: sealed.secretsIv,
      });
      latestState = await readExtensionState(ctx);
    }
    return {
      ...formatAdminStatus(latestState, ctx),
      authorized: false,
    };
  }

  const credentials = {
    clientId: pending.clientId,
    clientSecret: pending.clientSecret,
    refreshToken: token?.refresh_token,
  };
  if (token?.error || !validYouTubeCredentials(credentials)) {
    const clearedSecrets = { ...(state.secrets || {}) };
    delete clearedSecrets.pending;
    const sealed = await sealSecretsOrNull(env, clearedSecrets);
    await saveExtensionRow(ctx, {
      expectedRevision: claimedRow.revision,
      exists: true,
      enabled: state.enabled,
      epoch: state.epoch,
      status: state.status,
      config: state.config,
      secretsEnc: sealed.secretsEnc,
      secretsIv: sealed.secretsIv,
    });
    throw new YouTubeError('SOURCE_AUTH_EXPIRED', 502, 'YouTube device OAuth authorization failed');
  }

  const binding = {
    id: crypto.randomUUID(),
    connectedAt: new Date(now).toISOString(),
    credentials,
  };
  const sealed = await sealSecretsOrNull(env, { binding, authExpired: false });
  const nextStatus = state.enabled ? 'ready' : 'disabled';

  await saveExtensionRow(ctx, {
    expectedRevision: claimedRow.revision,
    exists: true,
    enabled: state.enabled,
    epoch: state.enabled ? crypto.randomUUID() : null,
    status: nextStatus,
    config: state.config,
    secretsEnc: sealed.secretsEnc,
    secretsIv: sealed.secretsIv,
  });

  const updated = await readExtensionState(ctx);
  return {
    ...formatAdminStatus(updated, ctx),
    authorized: true,
  };
}

export async function importConnection(ctx, payload = {}, options = {}) {
  const { env, executionContext, services } = resolveCtx(ctx);
  const credentials = payload?.credentials && typeof payload.credentials === 'object'
    ? payload.credentials
    : payload;
  if (!validYouTubeCredentials(credentials)) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid YouTube OAuth credentials');
  }

  const state = await readExtensionState(ctx);
  checkExpectedRevision(state, options?.expectedRevision !== undefined ? options : payload);

  const normalizedCredentials = {
    clientId: credentials.clientId,
    clientSecret: credentials.clientSecret,
    refreshToken: credentials.refreshToken,
  };

  if (!options?.skipValidation) {
    const service = (services.createService || createYouTubeService)({
      env,
      credentials: normalizedCredentials,
      epoch: state.epoch || 'validate-' + crypto.randomUUID(),
      ctx: executionContext,
      services,
      config: state.config,
    });
    await service.validateAuth();
  }

  const now = (options?.now || Date.now)();
  const binding = {
    id: crypto.randomUUID(),
    connectedAt: new Date(now).toISOString(),
    credentials: normalizedCredentials,
  };
  const sealed = await sealSecretsOrNull(env, { binding, authExpired: false });
  const nextStatus = state.enabled ? 'ready' : 'disabled';

  await saveExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled: state.enabled,
    epoch: state.enabled ? crypto.randomUUID() : null,
    status: nextStatus,
    config: state.config,
    secretsEnc: sealed.secretsEnc,
    secretsIv: sealed.secretsIv,
  });

  const updated = await readExtensionState(ctx);
  return formatAdminStatus(updated, ctx);
}

export async function disconnectConnection(ctx, options = {}) {
  const { env } = resolveCtx(ctx);
  const state = await readExtensionState(ctx);
  checkExpectedRevision(state, options);

  if (state.binding?.credentials && state.epoch) {
    const cache = createYouTubeCache(env);
    try {
      const scope = await credentialScope(state.binding.credentials, state.epoch);
      await cache.delete('yt:token:' + scope);
    } catch {
      // Best-effort token cache cleanup.
    }
  }

  const nextStatus = state.enabled ? 'ready' : 'disabled';
  await saveExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled: state.enabled,
    epoch: state.enabled ? crypto.randomUUID() : null,
    status: nextStatus,
    config: state.config,
    secretsEnc: null,
    secretsIv: null,
  });

  const updated = await readExtensionState(ctx);
  return formatAdminStatus(updated, ctx);
}

export async function handleYouTubeAdminRoute(request, actionPath, ctx, helpers = {}) {
  const { success, failure, readBoundedJson } = helpers;
  const action = actionPath || '';
  if (action === '' && request.method === 'GET') {
    return success(await getYouTubeExtensionStatus(ctx));
  }
  const route = {
    '/state': ['PUT', body => setYouTubeEnabled(ctx, body.enabled, body)],
    '/config': ['PUT', body => updateYouTubeConfig(ctx, body.config, body)],
    '/oauth/start': ['POST', body => startDeviceOAuth(ctx, body)],
    '/oauth/poll': ['POST', body => pollDeviceOAuth(ctx, body)],
    '/oauth/import': ['POST', body => importConnection(ctx, body)],
    '/connection': ['DELETE', body => disconnectConnection(ctx, body)],
  }[action];
  if (!route || route[0] !== request.method) return null;
  const body = await readBoundedJson(request, 24 * 1024);
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1) {
    return failure('INVALID_REQUEST', 400, 'Invalid extension revision');
  }
  return success(await route[1](body));
}
