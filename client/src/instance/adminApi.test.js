import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  adminErrorMessage, createManagedAccount, deleteManagedAccount, getAdminSettings, getManagedAccounts, parseExactHttpsOrigins,
  patchManagedAccount, putAdminSetting, resetManagedPassword,
} from './adminApi.js';

const respond = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('management mutations use local Cookie/CSRF API and never put credentials in URL', async () => {
  const calls = [];
  const fetchImpl = async (...args) => { calls.push(args); return respond({ ok: true, data: {} }); };
  await putAdminSetting('instance.name', 'My Tune', 2, 'csrf', fetchImpl);
  await createManagedAccount({ username: 'member', temporaryPassword: 'secret-password' }, 'csrf', fetchImpl);
  await patchManagedAccount('account_1', { status: 'disabled', expectedUpdatedAt: 123 }, 'csrf', fetchImpl);
  await resetManagedPassword('account_1', 'temporary-password', 'csrf', fetchImpl);
  assert.deepEqual(calls.map(([url]) => url), [
    '/api/admin/settings', '/api/admin/accounts',
    '/api/admin/accounts/account_1', '/api/admin/accounts/account_1/reset-password',
  ]);
  assert.deepEqual(calls.map(([, init]) => init.method), ['PUT', 'POST', 'PATCH', 'POST']);
  for (const [, init] of calls) {
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.headers['X-CSRF-Token'], 'csrf');
    assert.equal(init.headers['X-Requested-With'], 'FlareTune');
  }
  assert.doesNotMatch(JSON.stringify(calls.map(([url]) => url)), /secret-password|temporary-password/);
  assert.deepEqual(JSON.parse(calls[0][1].body), { key: 'instance.name', value: 'My Tune', expectedRevision: 2 });
});

test('instance settings and account management load only their own read endpoint', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const data = url.endsWith('settings')
      ? { settings: { 'instance.name': { value: 'Core site', revision: 1 }, 'cors.allowed_origins': { value: [], revision: 1 } } }
      : { accounts: [] };
    return respond({ ok: true, data });
  };
  const result = await getAdminSettings({ fetchImpl });
  assert.deepEqual(urls, ['/api/admin/settings']);
  assert.equal(result.settings['instance.name'].value, 'Core site');
  assert.equal(result.assistant, undefined);
  const accounts = await getManagedAccounts({ fetchImpl });
  assert.deepEqual(accounts.accounts, []);
  assert.deepEqual(urls, ['/api/admin/settings', '/api/admin/accounts']);
});

test('additional origins accept exact HTTPS only', () => {
  assert.deepEqual(parseExactHttpsOrigins('https://one.example\n\nhttps://two.example:8443'), [
    'https://one.example', 'https://two.example:8443',
  ]);
  for (const value of ['*', 'http://site.example', 'https://site.example/', 'https://site.example/path',
    'https://site.example?q=1', 'https://site.example\nhttps://site.example']) {
    assert.throws(() => parseExactHttpsOrigins(value));
  }
});

test('admin UI removes Admin Key flow and provides conflict feedback', () => {
  const source = readFileSync(new URL('../components/AdminView.jsx', import.meta.url), 'utf8');
  const accountSource = readFileSync(new URL('../components/AdminAccountRow.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /manageApi|AdminAuthPanel|setAdminKey|ADMIN_API_KEY/);
  assert.match(source, /系统管理/);
  assert.doesNotMatch(source, /AiProfilesPanel/);
  assert.match(accountSource, /expectedUpdatedAt/);
  assert.match(adminErrorMessage({ status: 409 }), /刷新/);
});

test('permanent member deletion sends CSRF-authenticated DELETE with revision and confirmation body', async () => {
  const calls = [];
  const fetchImpl = async (...args) => { calls.push(args); return respond({ ok: true, data: { deleted: true, accountId: 'account_1' } }); };
  await deleteManagedAccount('account_1', 123, 'csrf', fetchImpl);
  assert.equal(calls[0][0], '/api/admin/accounts/account_1');
  assert.equal(calls[0][1].method, 'DELETE');
  assert.equal(calls[0][1].credentials, 'same-origin');
  assert.equal(calls[0][1].headers['X-CSRF-Token'], 'csrf');
  assert.equal(calls[0][1].headers['X-Requested-With'], 'FlareTune');
  assert.deepEqual(JSON.parse(calls[0][1].body), { expectedUpdatedAt: 123, confirmDelete: true });
  assert.match(adminErrorMessage({ status: 409, code: 'SELF_DELETE_FORBIDDEN' }), /不能删除当前登录/);
  assert.doesNotMatch(adminErrorMessage({ status: 404 }), /账号已不存在/, 'generic 404 on non-delete admin calls must not claim an account is missing');
});
