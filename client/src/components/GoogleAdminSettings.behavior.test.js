import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const find = (node, match) => {
  if (!node || typeof node !== 'object') return undefined;
  if (match(node)) return node.props;
  return [node.props?.action, node.props?.children].flat(Infinity)
    .map(child => find(child, match)).find(Boolean);
};

function fixture({ first = false } = {}) {
  let config = { ready: true, revision: first ? 0 : 8, clientId: first ? '' : 'fixture',
    callbackOrigin: 'https://example.test', enabled: !first, secretReady: !first, secretConfigured: !first };
  const owner = { user: { accountId: 'owner', role: 'admin' } };
  const requests = [];
  const harness = createBackgroundModuleHarness({
    file: new URL('./GoogleLogin.jsx', import.meta.url),
    exportName: 'GoogleAdminSettings',
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../i18n/index.js': { t: text => text, useLocale() {} },
      '../instance/api.js': { instanceRequest: async (path, options) => {
        requests.push({ path, ...options });
        return { ...config, ...options.body, revision: config.revision + 1 };
      } },
      '../store/useUIStore.js': { useUIStore: { getState: () => ({ authSession: owner }) } },
      '../authNavigation.js': {}, '../../../shared/googleWebReturn.js': {},
      '../hooks/useSettingsResource.js': { useSettingsResource: () => ({ data: config, setData: next => { config = next; } }) },
      './SettingsSection.jsx': 'section', './SettingsSkeleton.jsx': 'loading', './SettingsEditDialog.jsx': 'dialog',
      './SettingsControls.jsx': { SettingsButton: 'button', SettingsActions: 'actions' },
    },
  });
  const get = match => find(harness.render({ session: owner }), match);
  const button = label => get(node => node.type === 'button' && (node.props.children[0] === label || node.props['aria-label'] === label));
  const toggle = () => get(node => node.props?.role === 'switch').onChange({ target: { checked: !config.enabled } });
  const submit = () => get(node => node.type === 'form').onSubmit({ preventDefault() {} });
  return { get, button, toggle, submit, requests, unmount: harness.unmount };
}

test('setting the sign-in switch saves only the local Google login settings', async t => {
  const view = fixture();
  t.after(view.unmount);
  view.toggle();
  await flushBackgroundAsync();
  assert.equal(view.requests.length, 1);
  const request = view.requests[0];
  assert.equal(request.path, 'admin/google');
  assert.equal(request.expectedAccountId, 'owner');
  assert.deepEqual({ ...request.body }, { enabled: false, clientId: 'fixture', callbackOrigin: 'https://example.test',
    clientSecret: '', revision: 8 });
  assert.equal(view.get(node => node.type === 'dialog'), undefined);
});

test('editing a self-hosted callback is explicit and cancelling discards the previous draft', async t => {
  const view = fixture();
  t.after(view.unmount);
  view.button('修改配置').onClick();
  const origin = () => view.get(node => node.props?.type === 'url');
  origin().onChange({ target: { value: 'https://discard.test' } });
  view.get(node => node.type === 'dialog').onClose();
  assert.equal(view.requests.length, 0);
  view.button('修改配置').onClick();
  assert.equal(origin().value, 'https://example.test');
  origin().onChange({ target: { value: 'https://new.test' } });
  view.submit();
  await flushBackgroundAsync();
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].body.callbackOrigin, 'https://new.test');
  assert.equal(view.requests[0].body.clientSecret, '');
});

test('Google account unbind submits empty body without password, refreshes in place, and surfaces LOCAL_PASSWORD_REQUIRED', async t => {
  const owner = { user: { accountId: 'member-1', role: 'member' } };
  let status = { ready: true, configured: true, bound: true, email: 'user@example.test' };
  const requests = [];
  let refreshes = 0;
  let nextError = null;
  const harness = createBackgroundModuleHarness({
    file: new URL('./GoogleLogin.jsx', import.meta.url),
    exportName: 'GoogleAccountSettings',
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../i18n/index.js': { t: text => text, useLocale() {} },
      '../instance/api.js': {
        messageForError: cause => cause?.message || 'error',
        instanceRequest: async (path, options) => {
          requests.push({ path, ...options });
          if (nextError) { const err = nextError; nextError = null; throw err; }
          status = { ...status, bound: false, email: '' };
          return {};
        },
      },
      '../store/useUIStore.js': { useUIStore: { getState: () => ({ authSession: owner }) } },
      '../../../shared/googleWebReturn.js': {},
      '../hooks/useSettingsResource.js': { useSettingsResource: () => ({
        data: status, loading: false, error: null, refresh: async () => { refreshes += 1; return status; },
      }) },
      './SettingsSection.jsx': 'section', './SettingsSkeleton.jsx': 'loading', './SettingsEditDialog.jsx': 'dialog',
      './SettingsControls.jsx': { SettingsButton: 'button', SettingsActions: 'actions' },
    },
    globals: { URLSearchParams, window: { location: { search: '', pathname: '/', assign: () => assert.fail('unbind must not navigate') } } },
  });
  t.after(harness.unmount);
  const get = match => find(harness.render({ session: owner }), match);
  const textOf = value => [value].flat(Infinity).filter(part => typeof part === 'string').join('');
  const openUnbind = () => get(node => node.type === 'button' && textOf(node.props?.children) === '解绑 Google').onClick();

  openUnbind();
  assert.equal(get(node => node.props?.type === 'password'), undefined);
  nextError = Object.assign(new Error('required'), { code: 'LOCAL_PASSWORD_REQUIRED' });
  await get(node => node.type === 'form').onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  assert.equal(textOf(get(node => node.props?.role === 'alert').children), '请先设置本地密码后再解绑 Google 账号。');
  assert.equal(refreshes, 0);

  await get(node => node.type === 'form').onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].path, 'account/google/unbind');
  assert.equal(requests[1].method, 'POST');
  assert.equal(requests[1].expectedAccountId, 'member-1');
  assert.deepEqual({ ...requests[1].body }, {});
  assert.equal(refreshes, 1);
  assert.equal(get(node => node.type === 'dialog'), undefined);
  assert.equal(textOf(get(node => node.props?.role === 'status').children), '已解绑 Google 账号');
});
