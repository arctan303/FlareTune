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
  assert.equal(loaded.props.meta, '已连接');
  assert.equal(loaded.props.action.props['aria-label'], '配置');
  assert.ok(reads.every(call => call.path === 'admin/extensions/youtube' && call.options.expectedAccountId === 'admin-a'));
  assert.equal(reads.length, 2);
  view.unmount();
});
