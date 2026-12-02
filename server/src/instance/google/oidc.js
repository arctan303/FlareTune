import { InstanceRequestError } from '../freshAuth.js';
import { readBoundedJson } from '../httpSecurity.js';
import { CALLBACK_PATH, decode, encode } from './config.js';

const authorizeEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const jwksEndpoint = 'https://www.googleapis.com/oauth2/v3/certs';
export const googleIssuers = new Set(['https://accounts.google.com', 'accounts.google.com']);
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const keyCache = new WeakMap();

const oauthFailure = () => new InstanceRequestError('GOOGLE_FAILED', 401, 'Google authentication failed');
export const pkceChallenge = async verifier => encode(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)));

export async function authorizationUrl(config, state, nonce, verifier) {
  const url = new URL(authorizeEndpoint);
  url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.callbackOrigin + CALLBACK_PATH,
    response_type: 'code', scope: 'openid email', state, nonce, access_type: 'online', prompt: 'select_account',
    code_challenge: await pkceChallenge(verifier), code_challenge_method: 'S256' }).toString();
  return url.href;
}

async function fetchJson(url, init, fetcher) {
  try {
    const response = await fetcher(url, { ...init, redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(10_000) });
    if (response.status !== 200 || Number(response.headers.get('Content-Length')) > 64 * 1024) {
      await response.body?.cancel().catch(() => {});
      throw oauthFailure();
    }
    return { data: await readBoundedJson(response, 64 * 1024), cacheControl: response.headers.get('Cache-Control') ?? '' };
  } catch {
    throw oauthFailure();
  }
}

async function readKeys(fetcher) {
  const { data, cacheControl } = await fetchJson(jwksEndpoint, {}, fetcher);
  if (!Array.isArray(data.keys) || data.keys.length > 16) throw oauthFailure();
  const maxAge = Number(/(?:^|,\s*)max-age=(\d+)/iu.exec(cacheControl)?.[1] ?? 300);
  const keys = { values: data.keys, expires: Date.now() + Math.min(maxAge, 3600) * 1000 };
  keyCache.set(fetcher, keys);
  return keys;
}

async function verifyIdToken(raw, clientId, nonce, fetcher) {
  if (typeof raw !== 'string' || raw.length > 16_384) throw oauthFailure();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/u.test(part))) throw oauthFailure();
  let header, claims;
  try {
    header = JSON.parse(decoder.decode(decode(parts[0])));
    claims = JSON.parse(decoder.decode(decode(parts[1])));
  } catch { throw oauthFailure(); }

  const now = Math.floor(Date.now() / 1000);
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || !/^[\x21-\x7e]{1,256}$/u.test(header.kid)
    || !googleIssuers.has(claims?.iss) || claims.aud !== clientId || (claims.azp !== undefined && claims.azp !== clientId)
    || !Number.isSafeInteger(claims.exp) || claims.exp <= now || !Number.isSafeInteger(claims.iat) || claims.iat > now + 60
    || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now + 60))
    || claims.nonce !== nonce || typeof claims.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/u.test(claims.sub)) throw oauthFailure();

  const cache = keyCache.get(fetcher);
  const current = cache && cache.expires > Date.now() ? cache : await readKeys(fetcher);
  let jwk = current.values.find(key => key?.kid === header.kid);
  if (!jwk && current === cache) jwk = (await readKeys(fetcher)).values.find(key => key?.kid === header.kid);
  if (!jwk || jwk.kty !== 'RSA' || (jwk.alg && jwk.alg !== 'RS256') || (jwk.use && jwk.use !== 'sig')) throw oauthFailure();
  try {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`));
    if (!valid) throw oauthFailure();
  } catch { throw oauthFailure(); }

  const verifiedEmail = [true, 'true'].includes(claims.email_verified) && typeof claims.email === 'string'
    && claims.email.length <= 320 && !/[\s\p{Cc}]/u.test(claims.email) ? claims.email : null;
  return { sub: claims.sub, email: verifiedEmail };
}

export async function exchangeGoogleCode(config, clientSecret, code, tx, fetcher = fetch) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId, client_secret: clientSecret,
    redirect_uri: config.callbackOrigin + CALLBACK_PATH, code, code_verifier: tx.verifier });
  const { data } = await fetchJson(tokenEndpoint,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }, fetcher);
  return verifyIdToken(data.id_token, config.clientId, tx.nonce, fetcher);
}
