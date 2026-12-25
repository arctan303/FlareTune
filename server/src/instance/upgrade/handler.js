import { setupSecretMatches } from '../../auth/local/crypto.js';
import { AUTH_REQUEST_HEADER, AUTH_REQUEST_VALUE, readBoundedJson } from '../httpSecurity.js';
import { getUpgradeStatusPayload, runUpgradeStep, UPGRADE_STEPS } from './v110Upgrade.js';

const SETUP_SECRET_HEADER = 'X-FlareTune-Setup-Secret';
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const failedUpgradeAttempts = new Map();

function clientIpKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  return ip.length <= 45 && !ip.includes(',') ? ip : 'unknown';
}

function maxFailuresFor(key) {
  return key === 'unknown' ? 3 : 5;
}

function checkUpgradeRateLimit(request, now = Date.now()) {
  if (failedUpgradeAttempts.size > 4096) {
    for (const [key, value] of failedUpgradeAttempts) {
      if (value.until <= now) failedUpgradeAttempts.delete(key);
    }
    if (failedUpgradeAttempts.size > 4096) failedUpgradeAttempts.clear();
  }
  const key = clientIpKey(request);
  const entry = failedUpgradeAttempts.get(key);
  if (!entry || entry.until <= now) {
    if (entry) failedUpgradeAttempts.delete(key);
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= maxFailuresFor(key)) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.until - now) / 1000)) };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

function recordUpgradeAuthFailure(request, now = Date.now()) {
  const key = clientIpKey(request);
  const entry = failedUpgradeAttempts.get(key);
  const next = entry && entry.until > now ? entry : { count: 0, until: now + RATE_LIMIT_WINDOW_MS };
  next.count += 1;
  failedUpgradeAttempts.set(key, next);
}

function clearUpgradeAuthFailures(request) {
  failedUpgradeAttempts.delete(clientIpKey(request));
}

function isOriginAllowed(request, url, cors, isMutation) {
  const origin = request.headers.get('Origin');
  // Non-browser callers (FlareTune Manager / CLI) authenticate with X-FlareTune-Setup-Secret and omit Origin.
  if (!origin) return true;
  const trustedOrigin = origin === url.origin || (cors && origin === cors);
  if (!trustedOrigin) return false;
  if (isMutation) {
    return request.headers.get(AUTH_REQUEST_HEADER) === AUTH_REQUEST_VALUE
      || Boolean(request.headers.get(SETUP_SECRET_HEADER));
  }
  return true;
}

export async function handleInstanceUpgradeRoute(request, url, { db, env, cors, instance }, { success, failure }) {
  const path = url.pathname;
  const method = request.method;
  const isStatus = path === '/api/instance/upgrade/status' && method === 'GET';
  const isStep = path === '/api/instance/upgrade/step' && method === 'POST';
  if (!isStatus && !isStep) return null;

  if (!isOriginAllowed(request, url, cors, isStep)) {
    return failure('FORBIDDEN', 403, 'Untrusted request origin');
  }
  const limit = checkUpgradeRateLimit(request);
  if (!limit.allowed) {
    return failure('RATE_LIMITED', 429, 'Too many attempts', { 'Retry-After': String(limit.retryAfterSeconds) });
  }

  let body = null;
  if (isStep) {
    const contentType = request.headers.get('Content-Type') || '';
    if (contentType) {
      body = await readBoundedJson(request, 8192);
    } else {
      body = {};
    }
  }

  const headerSecret = request.headers.get(SETUP_SECRET_HEADER);
  const submittedSecret = headerSecret !== null ? headerSecret : (typeof body?.setupSecret === 'string' ? body.setupSecret : '');
  if (!await setupSecretMatches(env.SETUP_SECRET, submittedSecret)) {
    recordUpgradeAuthFailure(request);
    return failure('FORBIDDEN', 403, 'Invalid setup secret');
  }
  clearUpgradeAuthFailures(request);

  if (instance.state === 'setup_required') {
    return failure('UPGRADE_NOT_APPLICABLE', 409, 'Instance has not been initialized yet');
  }
  if (instance.state !== 'upgrade_required' && instance.state !== 'ready') {
    return failure('INTERNAL_ERROR', 503, 'Instance requires recovery before upgrading');
  }

  if (isStatus) {
    return success(await getUpgradeStatusPayload(db, instance.state));
  }

  const requestedStep = body?.step;
  if (requestedStep !== undefined && requestedStep !== 'next'
    && (typeof requestedStep !== 'string' || !UPGRADE_STEPS.includes(requestedStep))) {
    return failure('INVALID_REQUEST', 400, 'Invalid upgrade step');
  }
  return success(await runUpgradeStep(db, instance.state, requestedStep));
}
