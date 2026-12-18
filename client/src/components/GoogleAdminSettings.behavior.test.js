import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const find = (node, match) => {
  if (!node || typeof node !== 'object') return undefined;
  if (match(node)) return node.props;
  return [node.props?.action, ...(node.props?.children ?? []).flat(Infinity)]
    .map(child => find(child, match)).find(Boolean);
};

function fixture({ first = false } = {}) {
  let config = { ready: true, revision: first ? 0 : 8, clientId: first ? '' : 'fixture',
    callbackOrigin: 'https://example.test', enabled: !first, secretReady: !first, secretConfigured: !first };
  const owner = { user: { accountId: 'owner', role: 'admin' }, csrfToken: 'csrf' };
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
      './SettingsReadOnly.jsx': { SettingsInput: 'input' },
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
