import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  getInstanceStatus, getSession, getUpgradeStatus, instanceRequest, InstanceApiError, login,
  messageForError, runUpgradeStepRequest, setupInstance,
} from './api.js';

const respond = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('all instance requests stay on same-origin API and never put secrets into URL', async () => {
  const calls = [];
  const fetchImpl = async (...args) => { calls.push(args); return respond({ ok: true, data: {} }); };
  await setupInstance({ setupSecret: 'private-value', username: 'admin', password: 'long-password' }, fetchImpl);
  await login({ username: 'admin', password: 'long-password' }, fetchImpl);
  assert.equal(calls[0][0], '/api/auth/setup');
  assert.equal(calls[1][0], '/api/auth/login');
  assert.equal(calls[0][1].credentials, 'same-origin');
  assert.equal(calls[0][1].headers['X-Requested-With'], 'FlareTune');
  assert.equal(calls[0][1].headers['X-CSRF-Token'], undefined);
  assert.match(calls[0][1].body, /private-value/);
  assert.doesNotMatch(calls[0][0], /private-value/);
});

test('changing credentials cancels older session probes before the login request', async () => {
  let finish, signal;
  const probe = getSession((url, init) => {
    signal = init.signal;
    return new Promise(resolve => { finish = resolve; });
  });
  let abortedAtLogin;
  await login({}, async () => {
    abortedAtLogin = signal.aborted;
    return respond({ ok: true, data: {} });
  });
  assert.equal(abortedAtLogin, true);
  finish(respond({ ok: true, data: { authenticated: false } }));
  await assert.rejects(probe, { name: 'AbortError' });
});

test('authenticated mutation sends X-Requested-With without CSRF token', async () => {
  const calls = [];
  await instanceRequest('auth/change-password', {
    method: 'POST', body: { currentPassword: 'old', newPassword: 'new' }, expectedAccountId: 'account-a',
    fetchImpl: async (...args) => { calls.push(args); return respond({ ok: true, data: {} }); },
  });
  assert.equal(calls[0][1].headers['X-Requested-With'], 'FlareTune');
  assert.equal(calls[0][1].headers['X-FlareTune-Expected-Account'], 'account-a');
  assert.equal(calls[0][1].headers['X-CSRF-Token'], undefined);
});

test('a heartbeat response preserves the final lyric conflict for the caller', async () => {
  const fetchImpl = async () => new Response(' \n\n{"ok":false,"code":409,"error":"LYRIC_RESULT_CHANGED"}');
  await assert.rejects(() => instanceRequest('tracks/song/lyrics/translate', { method: 'POST', fetchImpl }),
    { status: 409, code: 'LYRIC_RESULT_CHANGED' });
});

test('status and session responses fail closed', async () => {
  assert.deepEqual(await getInstanceStatus(async () => respond({ ok: true, data: { state: 'surprise' } })), { state: 'unavailable' });
  assert.equal((await getSession(async () => respond({ ok: true, data: { authenticated: false } }))).authenticated, false);
  assert.equal((await getSession(async () => respond({ error: 'not_authenticated' }, 401))).authenticated, false);
  await assert.rejects(() => getSession(async () => respond({ error: 'database_unavailable' }, 503)), InstanceApiError);
});

test('instance reports the single current database version through the normal response envelope', async () => {
  const status = await getInstanceStatus(async (url, init) => {
    assert.equal(url, '/api/instance/status');
    assert.equal(init.credentials, 'same-origin');
    return respond({
      ok: true,
      data: {
        schemaVersion: 2,
        targetVersion: 2,
        serverVersion: '1.1.0',
        requiredDbVersion: '1.1.0',
        minClientVersion: '1.1.0',
        state: 'ready',
      },
    });
  });
  assert.equal(status.schemaVersion, 2);
  assert.equal(status.serverVersion, '1.1.0');
  assert.equal(status.state, 'ready');
});

test('upgrade requests pass X-FlareTune-Setup-Secret header and parse nested error codes', async () => {
  const calls = [];
  const fetchImpl = async (...args) => {
    calls.push(args);
    return respond({ ok: true, data: { completed: false, nextStep: 'schema_and_groups', steps: [] } });
  };
  await getUpgradeStatus('secret-123', fetchImpl);
  await runUpgradeStepRequest({ setupSecret: 'secret-123', step: 'schema_and_groups' }, fetchImpl);
  assert.equal(calls[0][0], '/api/instance/upgrade/status');
  assert.equal(calls[0][1].headers['X-FlareTune-Setup-Secret'], 'secret-123');
  assert.equal(calls[1][0], '/api/instance/upgrade/step');
  assert.equal(calls[1][1].headers['X-FlareTune-Setup-Secret'], 'secret-123');
  assert.equal(calls[1][1].body, JSON.stringify({ step: 'schema_and_groups' }));
  await assert.rejects(
    () => instanceRequest('tracks', {
      fetchImpl: async () => respond({ ok: false, error: { code: 'UPGRADE_REQUIRED', message: 'Upgrade required' } }, 503),
    }),
    { status: 503, code: 'UPGRADE_REQUIRED' },
  );
});

test('an account-bound read includes the expected account header without a mutation token', async () => {
  await instanceRequest('admin/extensions/youtube', { expectedAccountId: 'original-account', fetchImpl: async (url, init) => {
    assert.equal(url, '/api/admin/extensions/youtube');
    assert.equal(init.headers['X-FlareTune-Expected-Account'], 'original-account');
    assert.equal(init.headers['X-CSRF-Token'], undefined);
    return respond({ ok: true, data: {} });
  } });
});

test('error copy avoids exposing server details or credential existence', () => {
  assert.equal(messageForError(new InstanceApiError(401, 'secret_wrong'), 'verify_setup'), '初始化密钥无效或已过期，请检查后重试。');
  assert.equal(messageForError(new InstanceApiError(401, 'account_unknown'), 'login'), '用户名或密码不正确。');
  assert.equal(messageForError(new InstanceApiError(429, 'internal_threshold'), 'login'), '尝试次数较多，请稍后再试。');
  assert.equal(messageForError(new InstanceApiError(403, 'invalid_setup'), 'setup'), '初始化验证已失效，请重新验证密钥。');
  assert.equal(messageForError(new InstanceApiError(400, 'invalid_username'), 'setup'), '无法完成初始化。请检查管理员用户名和密码后重试。');
});

test('password change reports the rejected field or expired session', () => {
  assert.equal(messageForError(new InstanceApiError(401, 'CURRENT_PASSWORD_INCORRECT'), 'change'), '当前密码不正确。');
  assert.equal(messageForError(new InstanceApiError(400, 'PASSWORD_REUSED'), 'change'), '新密码不能与当前密码相同。');
  assert.equal(messageForError(new InstanceApiError(401, 'UNAUTHORIZED'), 'change'), '登录状态已失效，请重新登录后再试');
  assert.equal(messageForError(new InstanceApiError(500, 'invalid_response'), 'change'), '请求暂时无法完成，请重试。');
});

test('entry statically loads only gate and lazily imports business app', () => {
  const entry = readFileSync(new URL('../entry.jsx', import.meta.url), 'utf8');
  assert.match(entry, /import InstanceGate from '\.\/instance\/InstanceGate\.jsx'/);
  assert.match(entry, /React\.lazy\(\(\) => import\('\.\/app\.jsx'\)\)/);
  assert.doesNotMatch(entry, /import App from '\.\/app\.jsx'/);
});
