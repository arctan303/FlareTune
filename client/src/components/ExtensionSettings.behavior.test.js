import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

test('a stalled first YouTube status read times out and the administrator can retry in place', async () => {
  const timeouts = [], reads = [];
  const status = { enabled: true, connected: true, revision: 3, config: { contentLocale: 'auto', lyricsEnabled: true } };
  const view = createBackgroundModuleHarness({ file: new URL('./ExtensionSettings.jsx', import.meta.url),
    globals: { AbortController, AbortSignal: { any: AbortSignal.any, timeout(delay) {
      const controller = new AbortController();
      timeouts.push({ controller, delay });
      return controller.signal;
    } } },
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../i18n/index.js': { t: value => value, useLocale: () => 'en' },
      '../instance/api.js': { instanceRequest(path, options) {
        reads.push({ path, options });
        if (reads.length === 1) return new Promise((_resolve, reject) => options.signal.addEventListener('abort',
          () => reject(options.signal.reason), { once: true }));
        return Promise.resolve(status);
      } },
      '../services/musicSources.js': { notifyMusicSourcesChanged() {} },
      './SettingsSection.jsx': 'section', './SettingsEditDialog.jsx': 'dialog', './SettingsSkeleton.jsx': 'skeleton',
      './SelectControl.jsx': 'select', './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button', SettingsToggle: 'toggle' },
    } });
  const first = view.render({ session: { user: { accountId: 'admin-a' }, csrfToken: 'csrf' } });
  assert.equal(first.type, 'skeleton');
  assert.equal(timeouts[0].delay, 12_000);
  timeouts[0].controller.abort(new DOMException('Timed out', 'TimeoutError'));
  await flushBackgroundAsync();
  const failed = view.render();
  assert.equal(failed.type, 'section');
  assert.ok(failed.props.children.some(node => node?.props?.role === 'alert'));
  const retry = failed.props.children.find(node => node?.type === 'button');
  assert.equal(retry.props.children[0], '重试');
  retry.props.onClick();
  assert.equal(view.render().type, 'skeleton');
  await flushBackgroundAsync();
  const loaded = view.render();
  assert.equal(loaded.props.meta, '已启用');
  assert.equal(loaded.props.action.props['aria-label'], '配置');
  assert.ok(reads.every(call => call.path === 'admin/extensions/youtube' && call.options.expectedAccountId === 'admin-a'));
  assert.equal(reads.length, 2);
  view.unmount();
});

test('YouTube ExtensionSettings omits fake connection dot, exposes disconnect when credentials exist, and copies device code and URL', async () => {
  const nodes = tree => tree && typeof tree === 'object'
    ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
  const text = tree => typeof tree === 'string' ? tree
    : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');
  const copied = [];
  const timeouts = [];
  const pendingStatus = {
    enabled: true,
    connected: true,
    hasCredentials: true,
    authExpired: false,
    needsReconnect: false,
    status: 'ready',
    revision: 4,
    config: { contentLocale: 'auto', lyricsEnabled: true },
    pending: {
      pendingId: 'p-1',
      userCode: 'ABCD-EFGH',
      verificationUrl: 'https://www.google.com/device',
    },
  };
  let current = { ...pendingStatus, pending: null };
  const view = createBackgroundModuleHarness({
    file: new URL('./ExtensionSettings.jsx', import.meta.url),
    globals: {
      AbortController,
      AbortSignal,
      navigator: { clipboard: { async writeText(value) { copied.push(value); } } },
      setTimeout(fn, ms) { timeouts.push({ fn, ms }); return timeouts.length; },
      clearTimeout() {},
    },
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../instance/api.js': { instanceRequest: async () => current },
      '../services/musicSources.js': { notifyMusicSourcesChanged() {} },
      './SettingsSection.jsx': 'section', './SettingsEditDialog.jsx': 'dialog', './SettingsSkeleton.jsx': 'skeleton',
      './SelectControl.jsx': 'select', './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button', SettingsToggle: 'toggle' },
    },
  });

  view.render({ session: { user: { accountId: 'admin-a' }, csrfToken: 'csrf' } });
  await flushBackgroundAsync();
  let tree = view.render();
  assert.equal(tree.props.meta, '已启用');

  // Open dialog: no green emerald dot; shows 重新授权 & 断开连接 since hasCredentials is true.
  tree.props.action.props.onClick();
  tree = view.render();
  assert.equal(nodes(tree).some(n => typeof n.props?.className === 'string' && n.props.className.includes('bg-emerald-500')), false);
  assert.ok(nodes(tree).some(n => n.type === 'button' && text(n).includes('断开连接')));
  assert.ok(nodes(tree).some(n => n.type === 'button' && text(n).includes('重新授权')));
  view.unmount();

  // Pending device auth: both code and URL are one-click copy buttons with 已复制 feedback.
  current = pendingStatus;
  const view2 = createBackgroundModuleHarness({
    file: new URL('./ExtensionSettings.jsx', import.meta.url),
    globals: {
      AbortController,
      AbortSignal,
      navigator: { clipboard: { async writeText(value) { copied.push(value); } } },
      setTimeout(fn, ms) { timeouts.push({ fn, ms }); return timeouts.length; },
      clearTimeout() {},
    },
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../instance/api.js': { instanceRequest: async () => current },
      '../services/musicSources.js': { notifyMusicSourcesChanged() {} },
      './SettingsSection.jsx': 'section', './SettingsEditDialog.jsx': 'dialog', './SettingsSkeleton.jsx': 'skeleton',
      './SelectControl.jsx': 'select', './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button', SettingsToggle: 'toggle' },
    },
  });
  view2.render({ session: { user: { accountId: 'admin-a' }, csrfToken: 'csrf' } });
  await flushBackgroundAsync();
  let tree2 = view2.render();
  tree2.props.action.props.onClick();
  tree2 = view2.render();

  const copyCodeBtn = nodes(tree2).find(n => n.type === 'button' && n.props?.['aria-label'] === '复制设备授权码');
  const copyUrlBtn = nodes(tree2).find(n => n.type === 'button' && n.props?.['aria-label'] === '复制授权链接');
  assert.ok(copyCodeBtn);
  assert.ok(copyUrlBtn);

  copyCodeBtn.props.onClick();
  await flushBackgroundAsync();
  tree2 = view2.render();
  assert.deepEqual(copied, ['ABCD-EFGH']);
  assert.ok(text(nodes(tree2).find(n => n.props?.['aria-label'] === '复制设备授权码')).includes('已复制'));

  copyUrlBtn.props.onClick();
  await flushBackgroundAsync();
  tree2 = view2.render();
  assert.deepEqual(copied, ['ABCD-EFGH', 'https://www.google.com/device']);
  assert.ok(text(nodes(tree2).find(n => n.props?.['aria-label'] === '复制授权链接')).includes('已复制'));
  view2.unmount();
});
