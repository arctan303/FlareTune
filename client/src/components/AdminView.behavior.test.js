import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const descendants = node => node && typeof node === 'object'
  ? [node, ...(node.props?.children || []).flat(Infinity).flatMap(descendants)] : [];

test('instance settings show independent cards immediately and can recover a timed-out read on the page', async () => {
  const timeouts = [];
  const requests = [];
  const authSession = { csrfToken: 'csrf', user: { role: 'admin', accountId: 'owner' } };
  const waitForSettings = ({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    requests.push(resolve);
  });
  const harness = createBackgroundModuleHarness({ file: new URL('./AdminView.jsx', import.meta.url),
    globals: { AbortController, AbortSignal: {
      any: signals => AbortSignal.any(signals),
      timeout: () => { const controller = new AbortController(); timeouts.push(controller); return controller.signal; },
    }, __APP_VERSION__: 'test' },
    modules: {
      'lucide-react': {}, '../i18n/index.js': { t: text => text },
      '../store/useUIStore.js': { useUIStore: select => select({ authSession }) },
      '../instance/api.js': { getInstanceStatus: () => new Promise(() => {}) },
      '../instance/state.js': {}, '../instance/adminApi.js': {
        adminErrorMessage: () => 'read failed', getAdminSettings: waitForSettings,
        getManagedAccounts: () => assert.fail('instance settings must not fetch accounts'),
      },
      './AdminSettingsFields.jsx': {}, '../constants/language.js': {},
      './SettingsReadOnly.jsx': {}, './SelectControl.jsx': 'select', './AdminCatalogSection.jsx': 'catalog',
      './PageBackButton.jsx': 'back', './SettingsSection.jsx': 'section', './SettingsEditDialog.jsx': 'dialog',
      './SettingsSkeleton.jsx': 'skeleton', './SettingsControls.jsx': { SettingsButton: 'button' }, './AdminAccountRow.jsx': 'account',
      './GoogleLogin.jsx': { GoogleAdminSettings: 'google' },
      './LyricTranslationLanguageSettings.jsx': 'language', './NativeAiSettings.jsx': 'ai',
    },
  });
  const render = () => descendants(harness.render({ embeddedTab: 'system' }));
  let view = render();
  assert.equal(view.filter(node => node.type === 'language').length, 1);
  assert.deepEqual(['language', 'ai', 'google'].map(type => view.find(node => node.type === type).props.key),
    ['lyrics:owner', 'ai:owner', 'google:owner']);
  assert.equal(view.filter(node => node.type === 'skeleton').length, 1);
  timeouts[0].abort(new Error('fixture deadline'));
  await flushBackgroundAsync();
  view = render();
  assert.equal(view.filter(node => node.type === 'skeleton').length, 0);
  view.find(node => node.props.title === '无法加载').props.action.props.onClick();
  requests[1]({ settings: {
    'instance.name': { value: 'Example', revision: 1 },
    'cors.allowed_origins': { value: [], revision: 1 },
  } });
  await flushBackgroundAsync();
  view = render();
  assert.ok(view.some(node => node.props.title === '实例与网络配置'));
  assert.equal(view.filter(node => node.type === 'skeleton').length, 0);
  assert.equal(view.filter(node => node.type === 'language').length, 1);
  harness.unmount();
});
