import {
  KugouError,
  checkQrLogin,
  registerDev,
  startQrLogin,
} from './client.js';
import { calculateMid, generateGuid, renderQrSvg } from './crypto.js';
import {
  nextEpochValue,
  normalizeKugouConfig,
  readKugouState,
  resolveKugouCtx,
  saveKugouExtensionRow,
  sealKugouSecretsOrNull,
} from './extension-store.js';

function formatKugouAdminStatus(state) {
  return {
    id: state.id,
    enabled: state.enabled,
    status: state.apiStatus,
    revision: state.revision,
    epoch: state.epoch,
    hasCredentials: state.hasCredentials,
    connected: state.hasCredentials && !state.authExpired,
    config: {
      lyricsEnabled: state.config.lyricsEnabled,
    },
    account: state.account,
  };
}

function checkExpectedRevision(state, expectedRevision) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new KugouError('INVALID_REQUEST', 'Invalid expectedRevision', 400);
  }
  if (state.revision !== expectedRevision) {
    throw new KugouError('CONFLICT', 'KuGou extension revision mismatch', 409);
  }
}

function getFetcher(ctx, options) {
  const { services } = resolveKugouCtx(ctx);
  return options?.fetcher || services.kugouFetch || services.fetch || fetch;
}

export async function getKugouExtensionStatus(ctx) {
  const state = await readKugouState(ctx);
  return formatKugouAdminStatus(state);
}

export async function setKugouEnabled(ctx, { enabled, expectedRevision }) {
  if (typeof enabled !== 'boolean') {
    throw new KugouError('INVALID_REQUEST', 'enabled must be a boolean', 400);
  }
  const state = await readKugouState(ctx);
  checkExpectedRevision(state, expectedRevision);

  const nextDbStatus = enabled
    ? (state.needsReconnect ? 'error' : state.authExpired ? 'auth_expired' : 'ready')
    : 'disabled';

  await saveKugouExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled,
    epoch: nextEpochValue(state.epoch),
    status: nextDbStatus,
    config: state.config,
    secretsEnc: state.secretsEnc,
    secretsIv: state.secretsIv,
  });

  return formatKugouAdminStatus(await readKugouState(ctx));
}

export async function updateKugouConfig(ctx, body = {}) {
  const state = await readKugouState(ctx);
  checkExpectedRevision(state, body.expectedRevision);

  const patch = body.config !== undefined ? body.config : body;
  const nextConfig = normalizeKugouConfig(patch, state.config);

  await saveKugouExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled: state.enabled,
    epoch: nextEpochValue(state.epoch),
    status: state.status,
    config: nextConfig,
    secretsEnc: state.secretsEnc,
    secretsIv: state.secretsIv,
  });

  return formatKugouAdminStatus(await readKugouState(ctx));
}

export async function startKugouQrLogin(ctx, options = {}) {
  const { env } = resolveKugouCtx(ctx);
  const fetcher = getFetcher(ctx, options);
  const state = await readKugouState(ctx);

  let device = state.device;
  if (!device?.dfid || !device?.mid || !device?.guid) {
    if (state.credentials?.dfid && state.credentials?.mid && state.credentials?.guid) {
      device = {
        dfid: state.credentials.dfid,
        mid: state.credentials.mid,
        guid: state.credentials.guid,
      };
    } else {
      const guid = generateGuid();
      const mid = calculateMid(guid);
      device = await registerDev(guid, mid, { fetcher, signal: ctx?.signal });
    }
  }

  const qr = await startQrLogin(device.dfid, device.mid, { fetcher, signal: ctx?.signal });
  const qrSvg = renderQrSvg(qr.qrcodeUrl);
  const now = (options.now || Date.now)();
  const pendingQr = {
    key: qr.key,
    dfid: device.dfid,
    mid: device.mid,
    guid: device.guid,
    expiresAt: now + qr.expiresInSec * 1000,
  };

  const nextSecrets = {
    ...(state.secrets || {}),
    device,
    pendingQr,
  };
  const sealed = await sealKugouSecretsOrNull(env, nextSecrets);

  await saveKugouExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled: state.enabled,
    epoch: state.epoch,
    status: state.status,
    config: state.config,
    secretsEnc: sealed.secretsEnc,
    secretsIv: sealed.secretsIv,
  });

  const updatedState = await readKugouState(ctx);
  return {
    key: qr.key,
    qrcodeUrl: qr.qrcodeUrl,
    qrSvg,
    expiresInSec: qr.expiresInSec,
    status: formatKugouAdminStatus(updatedState),
  };
}

export async function pollKugouQrLogin(ctx, body = {}, options = {}) {
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  if (!key) {
    throw new KugouError('INVALID_REQUEST', 'QR login key is required', 400);
  }
  const { env } = resolveKugouCtx(ctx);
  const fetcher = getFetcher(ctx, options);
  const state = await readKugouState(ctx);
  const pending = state.pendingQr;
  const now = (options.now || Date.now)();

  if (!pending || pending.key !== key || pending.expiresAt <= now) {
    return { state: 'expired' };
  }

  const res = await checkQrLogin(key, pending.dfid, pending.mid, { fetcher, signal: ctx?.signal });
  if (res.status === 0) {
    return { state: 'expired' };
  }
  if (res.status === 1) {
    return { state: 'waiting' };
  }
  if (res.status === 2) {
    return { state: 'scanned', nickname: res.nickname || '' };
  }
  if (res.status === 4) {
    if (!res.userid || !res.token) {
      throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou QR login confirmed without credentials', 502);
    }
    const connectedAt = new Date(now).toISOString();
    const credentials = {
      dfid: pending.dfid,
      mid: pending.mid,
      guid: pending.guid,
      userid: res.userid,
      token: res.token,
      nickname: res.nickname || '',
      vipType: Number(res.vipType || 0),
      connectedAt,
      refreshedAt: connectedAt,
    };
    const nextSecrets = {
      device: { dfid: pending.dfid, mid: pending.mid, guid: pending.guid },
      credentials,
    };
    const sealed = await sealKugouSecretsOrNull(env, nextSecrets);

    await saveKugouExtensionRow(ctx, {
      expectedRevision: state.revision,
      exists: state.exists,
      enabled: true,
      epoch: nextEpochValue(state.epoch),
      status: 'ready',
      config: state.config,
      secretsEnc: sealed.secretsEnc,
      secretsIv: sealed.secretsIv,
    });

    const updatedStatus = formatKugouAdminStatus(await readKugouState(ctx));
    return {
      state: 'confirmed',
      nickname: credentials.nickname,
      vipType: credentials.vipType,
      status: updatedStatus,
    };
  }

  return { state: 'waiting' };
}

export async function disconnectKugou(ctx, body = {}) {
  const { env } = resolveKugouCtx(ctx);
  const state = await readKugouState(ctx);
  checkExpectedRevision(state, body.expectedRevision);

  const preservedDevice = state.device
    || (state.credentials?.dfid && state.credentials?.mid && state.credentials?.guid
      ? { dfid: state.credentials.dfid, mid: state.credentials.mid, guid: state.credentials.guid }
      : null);
  const sealed = preservedDevice
    ? await sealKugouSecretsOrNull(env, { device: preservedDevice })
    : { secretsEnc: null, secretsIv: null };

  await saveKugouExtensionRow(ctx, {
    expectedRevision: state.revision,
    exists: state.exists,
    enabled: false,
    epoch: nextEpochValue(state.epoch),
    status: 'disabled',
    config: state.config,
    secretsEnc: sealed.secretsEnc,
    secretsIv: sealed.secretsIv,
  });

  return formatKugouAdminStatus(await readKugouState(ctx));
}

export async function handleKugouAdminRoute(request, actionPath, ctx, helpers = {}) {
  const { success, readBoundedJson } = helpers;
  const action = actionPath || '';

  if ((action === '' || action === '/status') && request.method === 'GET') {
    return success(await getKugouExtensionStatus(ctx));
  }
  if (action === '/enabled' && request.method === 'PUT') {
    const body = await readBoundedJson(request, 8 * 1024);
    return success(await setKugouEnabled(ctx, body));
  }
  if (action === '/config' && request.method === 'PUT') {
    const body = await readBoundedJson(request, 8 * 1024);
    return success(await updateKugouConfig(ctx, body));
  }
  if (action === '/qr/start' && request.method === 'POST') {
    return success(await startKugouQrLogin(ctx));
  }
  if (action === '/qr/poll' && request.method === 'POST') {
    const body = await readBoundedJson(request, 8 * 1024);
    return success(await pollKugouQrLogin(ctx, body));
  }
  if (action === '/disconnect' && request.method === 'POST') {
    const body = await readBoundedJson(request, 8 * 1024);
    return success(await disconnectKugou(ctx, body));
  }
  return null;
}
