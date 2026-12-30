import { randomSessionToken, tokenDigest } from '../auth/local/crypto.js';
import { consumeAuthAttempt } from '../auth/local/rateLimit.js';
import { NORMAL_SESSION_MS, sessionCookie, tokenFromCookie } from '../auth/local/sessionCookie.js';
import { isUsableCredentialMaterial, PASSWORD_KDF_MIN_ITERATIONS, PASSWORD_KDF_ROUNDS, PASSWORD_KDF_VERSION } from './credentialFormat.js';
import { InstanceRequestError } from './freshAuth.js';
import { readFreshAvatarSlot } from './freshAccountAvatar.js';
import { readFreshUiLanguage } from './freshProfile.js';
import { isTrustedMutationRequest, readBoundedJson } from './httpSecurity.js';
import {
  badRequest, CALLBACK_PATH, configurationCurrent, conflict, forbidden, getGoogleAdminConfig, googleConfigReady, googleSecret,
  GOOGLE_SETTING, iso, liveSession, readGoogleConfig, saveGoogleAdminConfig, sessionArgs, unavailable,
} from './google/config.js';
import { authorizationUrl, exchangeGoogleCode, googleIssuers, pkceChallenge } from './google/oidc.js';
import { googleWebReturnPath } from '../../../shared/googleWebReturn.js';

const transactionMs = 10 * 60_000;
const handoffMs = 2 * 60_000;
const nativeModes = new Set(['android', 'android-debug', 'desktop']);
const transactionModes = new Set(['web', 'bind', ...nativeModes]);
const randomPattern = /^[A-Za-z0-9_-]{43}$/u;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/u;
const sessionMaterial = JSON.stringify({ iterations: PASSWORD_KDF_MIN_ITERATIONS, rounds: PASSWORD_KDF_ROUNDS });
const accountFields = 'a.account_id, a.username, a.display_name, a.role, c.kdf, c.kdf_iterations, c.password_hash, c.salt, c.updated_at AS credential_at';
const accountJoins = 'accounts a JOIN account_credentials c USING (account_id)';
const googleAccountJoins = `${accountJoins} JOIN account_google_links g USING (account_id)`;
const googleAccountGuard = `g.google_sub = ? AND g.created_at = ? AND g.updated_at = ?
  AND a.account_id = ? AND a.role = ? AND a.status = 'active' AND c.must_change_password = 0
  AND c.password_hash = ? AND c.salt = ? AND c.updated_at = ?`;
const secure = request => new URL(request.url).protocol === 'https:';
const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
const failed = () => new InstanceRequestError('GOOGLE_FAILED', 401, 'Google authentication failed');
const trustedNavigation = request => [null, 'none', 'same-origin'].includes(request.headers.get('Sec-Fetch-Site'));

export const isPublicFreshGoogleRoute = (path, method) => method === 'GET'
  ? ['/api/auth/google/status', '/auth/google/start', '/auth/google/native/start', CALLBACK_PATH].includes(path)
  : method === 'POST' && ['/api/auth/google/start', '/api/auth/google/exchange'].includes(path);

const account = row => ({ accountId: row.account_id, username: row.username, displayName: row.display_name, role: row.role });
const masterArgs = row => [row.google_sub, row.binding_created_at, row.binding_updated_at, row.account_id, row.role,
  row.password_hash, row.salt, row.credential_at];

function passwordMaterial(row) {
  if (!row || row.kdf_iterations !== PASSWORD_KDF_MIN_ITERATIONS) return null;
  return { ...row, kdf_version: PASSWORD_KDF_VERSION, kdf_params_json: sessionMaterial };
}

function cookieName(request, mode) {
  return `${secure(request) ? '__Host-ft_google' : 'ft_google_local'}_${mode}`;
}

function transactionCookie(request, mode, value = '') {
  return `${cookieName(request, mode)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${value ? transactionMs / 1000 : 0}${secure(request) ? '; Secure' : ''}`;
}

function browserToken(request, mode) {
  const prefix = `${cookieName(request, mode)}=`;
  const matches = (request.headers.get('Cookie') || '').split(';').map(part => part.trim()).filter(part => part.startsWith(prefix));
  const token = matches.length === 1 ? matches[0].slice(prefix.length) : '';
  return randomPattern.test(token) ? token : '';
}

function redirect(location, ...cookies) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
  for (const cookie of cookies) if (cookie) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 303, headers });
}

const nativeTarget = (mode, parameters, port) => mode === 'desktop'
  ? `http://127.0.0.1:${port}/auth/google/callback?${new URLSearchParams(parameters)}`
  : `${mode === 'android-debug' ? 'flaretune-debug' : 'flaretune'}://auth/google/callback?${new URLSearchParams(parameters)}`;

function parseDesktopPort(values) {
  if (values.length !== 1 || !/^\d{4,5}$/u.test(values[0])) return null;
  const port = Number(values[0]);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
}

function nativeNavigationRelay(mode, challenge, port) {
  const query = new URLSearchParams({ client: mode, challenge, continue: '1', ...(port && { port: String(port) }) })
    .toString()
    .replaceAll('&', '&amp;');
  return new Response(`<!doctype html><meta charset="utf-8"><title>FlareTune</title>`
    + `<meta http-equiv="refresh" content="0;url=/auth/google/native/start?${query}">`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

function finish(request, mode, result, cookie = '') {
  const clear = transactionModes.has(mode) ? transactionCookie(request, mode) : '';
  if (nativeModes.has(mode)) {
    const { port, ...params } = result;
    if (mode === 'desktop' && !port) return redirect('/?google=failed', clear);
    return redirect(nativeTarget(mode, params, port), clear);
  }
  const path = mode === 'bind' ? '/settings/personal' : (googleWebReturnPath(result.returnPath) ?? '/');
  return redirect(path + (result.tag ? `?google=${result.tag}` : ''), clear, cookie);
}

async function limit(request, ctx) {
  const result = await consumeAuthAttempt({ db: ctx.db, request, kind: 'login', username: ctx.session?.account?.username });
  if (!result.allowed) throw new InstanceRequestError('RATE_LIMITED', 429, 'Too many attempts');
}

async function loadCurrentCredential(ctx, body) {
  if (body && typeof body === 'object' && Object.keys(body).length > 0) throw badRequest();
  const row = await stmt(ctx.db, `SELECT c.* FROM account_credentials c WHERE c.account_id = ? AND ${liveSession}`,
    ctx.session?.account?.accountId ?? '', ...sessionArgs(ctx.session)).first();
  if (!row) throw new InstanceRequestError('UNAUTHORIZED', 401, 'Invalid session');
  return row;
}

async function createAuthorization(request, ctx, config, mode, { body, challenge, port, returnPath } = {}) {
  const requestOrigin = new URL(request.url).origin;
  if ((!config.enabled && mode !== 'bind') || !await googleConfigReady(config, ctx.env, requestOrigin)) throw unavailable();
  if (request.method === 'GET' && !trustedNavigation(request)) throw forbidden();
  await limit(request, { ...ctx, session: mode === 'bind' ? ctx.session : null });
  const owner = mode === 'bind' ? await loadCurrentCredential(ctx, body) : null;
  const now = Date.now();
  const state = randomSessionToken(), browser = randomSessionToken(), verifier = randomSessionToken(), nonce = randomSessionToken();
  const [stateHash, browserHash, url] = await Promise.all([tokenDigest(state), tokenDigest(browser), authorizationUrl(config, state, nonce, verifier)]);
  const tx = JSON.stringify({ version: 1, browserHash, verifier, nonce, revision: config.revision,
    returnPath, ...(challenge && { challenge }), ...(port && { port }), ...(owner && { sessionHash: ctx.session.tokenHash, credentialAt: owner.updated_at }) });
  const [, inserted] = await ctx.db.batch([
    stmt(ctx.db, 'DELETE FROM google_oauth_states WHERE expires_at <= ?', iso(now)),
    stmt(ctx.db, `INSERT INTO google_oauth_states(state_hash, code_verifier, redirect_uri, mode, account_id, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${configurationCurrent}${owner ? ` AND ${liveSession}
        AND EXISTS (SELECT 1 FROM account_credentials WHERE account_id = ? AND password_hash = ? AND salt = ?)` : ''}`,
    stateHash, tx, config.callbackOrigin + CALLBACK_PATH, mode, owner?.account_id ?? null, iso(now), iso(now + transactionMs),
    GOOGLE_SETTING, config.revision, ...(owner ? [...sessionArgs(ctx.session), owner.account_id, owner.password_hash, owner.salt] : [])),
  ]);
  if (inserted?.meta?.changes !== 1) throw conflict();
  return { url, cookie: transactionCookie(request, mode, browser) };
}

function readTransaction(row) {
  let tx;
  try { tx = JSON.parse(row.code_verifier); } catch { throw failed(); }
  if (tx?.version !== 1) throw failed();
  return tx;
}

function verifyConfiguration(row, tx, config) {
  if (tx.revision !== config.revision || row.redirect_uri !== config.callbackOrigin + CALLBACK_PATH) throw failed();
}

async function completeBinding(request, ctx, config, row, tx, subject) {
  const currentSession = tokenFromCookie(request.headers.get('Cookie'));
  if (currentSession && await tokenDigest(currentSession) !== tx.sessionHash) throw failed();
  const time = iso();
  const bound = await stmt(ctx.db, `INSERT INTO account_google_links(google_sub, account_id, email, created_at, updated_at)
    SELECT ?, ?, ?, ?, ? WHERE ${liveSession} AND ${configurationCurrent}
    AND EXISTS (SELECT 1 FROM account_credentials WHERE account_id = ? AND updated_at = ?)
    AND NOT EXISTS (SELECT 1 FROM account_google_links WHERE account_id = ? AND google_sub <> ?)
    ON CONFLICT(google_sub) DO UPDATE SET email = excluded.email,
      updated_at = CASE WHEN account_google_links.updated_at >= excluded.updated_at
        THEN strftime('%Y-%m-%dT%H:%M:%fZ', account_google_links.updated_at, '+0.001 seconds') ELSE excluded.updated_at END
      WHERE account_google_links.account_id = excluded.account_id RETURNING google_sub`,
    subject.sub, row.account_id, subject.email, time, time, tx.sessionHash, row.account_id, time,
    GOOGLE_SETTING, config.revision, row.account_id, tx.credentialAt, row.account_id, subject.sub).first();
  if (!bound) throw failed();
  return finish(request, row.mode, { tag: 'bound' });
}

async function activeGoogleAccount(db, sub) {
  const row = await stmt(db, `SELECT ${accountFields}, g.google_sub, g.created_at AS binding_created_at, g.updated_at AS binding_updated_at
    FROM ${googleAccountJoins} WHERE g.google_sub = ? AND a.status = 'active' AND c.must_change_password = 0`, sub).first();
  return isUsableCredentialMaterial(passwordMaterial(row)) ? row : null;
}

async function issueSession(ctx, row, config) {
  const token = randomSessionToken();
  const hash = await tokenDigest(token);
  const now = Date.now(), expiresAt = now + NORMAL_SESSION_MS;
  const inserted = await stmt(ctx.db, `INSERT INTO account_sessions(token_hash, account_id, mode, created_at, expires_at)
    SELECT ?, a.account_id, 'normal', ?, ? FROM ${googleAccountJoins}
    WHERE ${googleAccountGuard} AND ${configurationCurrent} RETURNING account_id`,
    hash, iso(now), iso(expiresAt), ...masterArgs(row), GOOGLE_SETTING, config.revision).first();
  if (!inserted) throw failed();
  return { token, expiresAt, authenticated: true, mustChangePassword: false, user: account(row) };
}

async function issueHandoff(request, ctx, config, row, tx, signedIn, port) {
  const code = randomSessionToken(), hash = await tokenDigest(code);
  const now = Date.now();
  const transfer = JSON.stringify({ version: 1, revision: config.revision, challenge: tx.challenge, sub: signedIn.google_sub,
    bindingCreatedAt: signedIn.binding_created_at, bindingUpdatedAt: signedIn.binding_updated_at, credentialAt: signedIn.credential_at });
  const inserted = await stmt(ctx.db, `INSERT INTO google_oauth_states(state_hash, code_verifier, redirect_uri, mode, account_id, created_at, expires_at)
    SELECT ?, ?, ?, 'handoff', a.account_id, ?, ? FROM ${googleAccountJoins}
    WHERE ${googleAccountGuard} AND ${configurationCurrent} RETURNING state_hash`,
    hash, transfer, row.redirect_uri, iso(now), iso(now + handoffMs), ...masterArgs(signedIn), GOOGLE_SETTING, config.revision).first();
  if (!inserted) throw failed();
  // Use the validated local port from callback(), never the raw transaction value.
  return finish(request, row.mode, { code, port });
}

async function callback(request, ctx, config) {
  let mode;
  let port;
  let returnPath;
  try {
    const url = new URL(request.url);
    const states = url.searchParams.getAll('state');
    if (states.length !== 1 || !randomPattern.test(states[0])) throw failed();
    const digest = await tokenDigest(states[0]);
    const row = await stmt(ctx.db, 'SELECT * FROM google_oauth_states WHERE state_hash = ?', digest).first();
    if (!row || !transactionModes.has(row.mode)) throw failed();
    const browser = browserToken(request, row.mode);
    const tx = readTransaction(row);
    if (!browser || await tokenDigest(browser) !== tx.browserHash) throw failed();
    mode = row.mode;
    if (mode === 'desktop') {
      port = Number.isInteger(tx.port) && tx.port >= 1024 && tx.port <= 65535 ? tx.port : undefined;
      if (!port) throw failed();
    }
    verifyConfiguration(row, tx, config);
    if (url.origin !== config.callbackOrigin) throw failed();
    if ((mode !== 'bind' && !config.enabled) || (nativeModes.has(mode) && !randomPattern.test(tx.challenge))) throw failed();
    const consumed = await stmt(ctx.db, `DELETE FROM google_oauth_states WHERE state_hash = ? AND expires_at > ?
      AND ${configurationCurrent} RETURNING state_hash`, digest, iso(), GOOGLE_SETTING, config.revision).first();
    if (!consumed) throw failed();
    if (mode === 'web') returnPath = tx.returnPath;
    const codes = url.searchParams.getAll('code'), errors = url.searchParams.getAll('error'), issuers = url.searchParams.getAll('iss');
    if (issuers.length > 1 || (issuers.length === 1 && !googleIssuers.has(issuers[0]))) throw failed();
    if (!codes.length && errors.length === 1) return finish(request, mode,
      nativeModes.has(mode) ? { error: 'cancelled', port } : { tag: 'cancelled', returnPath });
    if (errors.length || codes.length !== 1 || !/^[\x21-\x7e]{1,4096}$/u.test(codes[0])) throw failed();
    const subject = await exchangeGoogleCode(config, await googleSecret(config, ctx.env), codes[0], tx, ctx.services?.fetchGoogle);
    if (mode === 'bind') return await completeBinding(request, ctx, config, row, tx, subject);
    const signedIn = await activeGoogleAccount(ctx.db, subject.sub);
    if (!signedIn) return finish(request, mode, nativeModes.has(mode) ? { error: 'unbound', port } : { tag: 'unbound', returnPath });
    if (nativeModes.has(mode)) return await issueHandoff(request, ctx, config, row, tx, signedIn, port);
    const credentials = await issueSession(ctx, signedIn, config);
    return finish(request, mode, { returnPath }, sessionCookie(credentials.token, { ...credentials, secure: secure(request) }));
  } catch {
    return finish(request, mode, nativeModes.has(mode) ? { error: 'failed', port } : { tag: mode === 'bind' ? 'binding_failed' : 'failed', returnPath });
  }
}

async function exchangeNative(request, ctx, config, success) {
  if (!config.enabled || !await googleConfigReady(config, ctx.env, new URL(request.url).origin)) throw unavailable();
  const { code, codeVerifier, ...rest } = await readBoundedJson(request);
  if (Object.keys(rest).length || typeof code !== 'string' || !randomPattern.test(code)
    || typeof codeVerifier !== 'string' || !verifierPattern.test(codeVerifier)) throw badRequest();
  await limit(request, { ...ctx, session: null });
  const [digest, challenge] = await Promise.all([tokenDigest(code), pkceChallenge(codeVerifier)]);
  const row = await stmt(ctx.db, `SELECT * FROM google_oauth_states
    WHERE state_hash = ? AND mode = 'handoff' AND expires_at > ?`, digest, iso()).first();
  if (!row) throw failed();
  const tx = readTransaction(row);
  verifyConfiguration(row, tx, config);
  if (tx.challenge !== challenge || typeof tx.sub !== 'string') throw failed();
  const signedIn = await activeGoogleAccount(ctx.db, tx.sub);
  if (!signedIn || signedIn.account_id !== row.account_id || signedIn.binding_created_at !== tx.bindingCreatedAt
    || signedIn.binding_updated_at !== tx.bindingUpdatedAt || signedIn.credential_at !== tx.credentialAt) throw failed();
  const consumed = await stmt(ctx.db, `DELETE FROM google_oauth_states WHERE state_hash = ? AND mode = 'handoff' AND expires_at > ?
    AND ${configurationCurrent} RETURNING state_hash`, digest, iso(), GOOGLE_SETTING, config.revision).first();
  if (!consumed) throw failed();
  const { token, expiresAt, ...payload } = await issueSession(ctx, signedIn, config);
  const [uiLanguage, avatar] = await Promise.all([readFreshUiLanguage(ctx.db, payload.user.accountId),
    readFreshAvatarSlot(ctx.db, payload.user.accountId)]);
  return success({ ...payload, user: { ...payload.user, uiLanguage, avatar, avatarUrl: avatar.url } },
    200, { 'Set-Cookie': sessionCookie(token, { expiresAt, secure: secure(request) }) });
}

async function accountGoogleStatus(request, ctx, config) {
  const row = await stmt(ctx.db, `SELECT auth.allowed, g.google_sub, g.email FROM (SELECT ${liveSession} AS allowed) auth
    LEFT JOIN account_google_links g ON g.account_id = ? AND auth.allowed = 1`,
  ...sessionArgs(ctx.session), ctx.session.account.accountId).first();
  if (row?.allowed !== 1) throw forbidden();
  return { ready: true, configured: await googleConfigReady(config, ctx.env, new URL(request.url).origin),
    bound: Boolean(row.google_sub), email: row.email || '' };
}

async function unlinkGoogle(request, ctx, success) {
  await limit(request, ctx);
  const credential = await loadCurrentCredential(ctx, await readBoundedJson(request));
  if (!isUsableCredentialMaterial(passwordMaterial(credential))) {
    throw new InstanceRequestError('LOCAL_PASSWORD_REQUIRED', 409, 'A local password is required before unlinking Google');
  }
  const { accountId } = ctx.session.account;
  const [removed] = await ctx.db.batch([
    stmt(ctx.db, `DELETE FROM account_google_links WHERE account_id = ? AND ${liveSession}
      AND EXISTS (SELECT 1 FROM account_credentials WHERE account_id = ? AND password_hash = ? AND salt = ?)
      RETURNING account_id`, accountId, ...sessionArgs(ctx.session), accountId, credential.password_hash, credential.salt),
    stmt(ctx.db, 'DELETE FROM google_oauth_states WHERE account_id = ? AND changes() > 0', accountId),
  ]);
  if (!removed?.results?.length) throw conflict();
  return success({});
}

export async function handleFreshGoogle(request, ctx, success) {
  const { pathname: path, searchParams, origin } = new URL(request.url);
  const { method } = request;
  if (path === '/api/admin/google') {
    if (method === 'GET') return success(await getGoogleAdminConfig(ctx));
    if (method === 'PUT') return success(await saveGoogleAdminConfig(ctx, await readBoundedJson(request)));
    return null;
  }
  const publicRoute = isPublicFreshGoogleRoute(path, method);
  if (!publicRoute && !((path === '/api/account/google' && method === 'GET')
    || (['/api/account/google/bind', '/api/account/google/unbind'].includes(path) && method === 'POST'))) return null;
  if (method === 'POST' && publicRoute && !isTrustedMutationRequest(request)) throw forbidden();
  if (path === '/api/account/google/unbind') return unlinkGoogle(request, ctx, success);
  if (path === '/api/auth/google/status') {
    const config = await readGoogleConfig(ctx.db).catch(error => {
      if (error?.code === 'GOOGLE_UNAVAILABLE') return { enabled: false };
      throw error;
    });
    const enabled = config.enabled && await googleConfigReady(config, ctx.env, origin);
    const client = searchParams.get('client');
    const nativeEnabled = enabled && (client === null || nativeModes.has(client));
    return success({ enabled, nativeEnabled, desktopLoopback: enabled });
  }
  const config = await readGoogleConfig(ctx.db);
  if (path === CALLBACK_PATH) return callback(request, ctx, config);
  if (path === '/api/auth/google/exchange') return exchangeNative(request, ctx, config, success);
  if (path === '/api/account/google') return success(await accountGoogleStatus(request, ctx, config));
  if (path === '/auth/google/native/start') {
    const modes = searchParams.getAll('client');
    const mode = modes[0] ?? 'android';
    if (!nativeModes.has(mode) || modes.length > 1) throw badRequest();
    const port = mode === 'desktop' ? parseDesktopPort(searchParams.getAll('port')) : undefined;
    if (mode === 'desktop' && !port) throw badRequest();
    const challenges = searchParams.getAll('challenge');
    if (challenges.length !== 1 || !randomPattern.test(challenges[0])) return finish(request, mode, { error: 'failed', port });
    // Some Custom Tabs navigate from another site. Commit an instance-owned document before starting OAuth.
    if (['cross-site', 'same-site'].includes(request.headers.get('Sec-Fetch-Site'))
      && request.headers.get('Sec-Fetch-Mode') === 'navigate' && request.headers.get('Sec-Fetch-Dest') === 'document'
      && !searchParams.has('continue')) return nativeNavigationRelay(mode, challenges[0], port);
    try {
      const { url, cookie } = await createAuthorization(request, ctx, config, mode, { challenge: challenges[0], port });
      return redirect(url, cookie);
    } catch (error) {
      return finish(request, mode, { error: error?.code === 'RATE_LIMITED' ? 'rate_limited' : 'google_unavailable', port });
    }
  }
  const mode = path === '/api/account/google/bind' ? 'bind' : 'web';
  const body = method === 'POST' ? await readBoundedJson(request) : null;
  const returnPath = mode === 'web' ? googleWebReturnPath(body?.returnPath) : undefined;
  if (mode === 'web' && body && (Object.keys(body).some(key => key !== 'returnPath')
    || (Object.hasOwn(body, 'returnPath') && !returnPath))) throw badRequest();
  const { url, cookie } = await createAuthorization(request, ctx, config, mode, { body, returnPath });
  return method === 'GET' ? redirect(url, cookie) : success({ url }, 200, { 'Set-Cookie': cookie });
}
