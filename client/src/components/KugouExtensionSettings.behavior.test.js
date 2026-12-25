import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');
const find = (tree, type) => nodes(tree).find(node => node.type === type);
const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node).includes(label));

test('KugouExtensionSettings supports QR login polling, safe SVG img rendering, timer cleanup, and lyrics-only config save', async () => {
  const calls = [];
  const intervals = [];
  const timeouts = [];
  let cleared = 0;
  let clearedTimeouts = 0;
  let pollStep = 0;

  const initialStatus = {
    id: 'kugou',
    enabled: true,
    status: 'unconfigured',
    revision: 2,
    epoch: 1,
    config: { preferredQuality: 'flac', lyricsEnabled: false },
    account: null,
  };
  const confirmedStatus = {
    ...initialStatus,
    status: 'ready',
    revision: 3,
    epoch: 2,
    account: { connected: true, nickname: 'KuGouTester', vipType: 1, connectedAt: '2026-12-22T00:00:00Z' },
  };
  const savedStatus = {
    ...confirmedStatus,
    revision: 4,
    config: { preferredQuality: 'high', lyricsEnabled: true },
  };

  let notified = 0;
  const view = createBackgroundModuleHarness({
    file: new URL('./KugouExtensionSettings.jsx', import.meta.url),
    globals: {
      AbortController,
      AbortSignal,
      setInterval(fn, ms) {
        const id = intervals.length + 1;
        intervals.push({ id, fn, ms, active: true });
        return id;
      },
      clearInterval(id) {
        const entry = intervals.find(item => item.id === id);
        if (entry && entry.active) {
          entry.active = false;
          cleared += 1;
        }
      },
      setTimeout(fn, ms) {
        const id = timeouts.length + 1;
        timeouts.push({ id, fn, ms, active: true });
        return id;
      },
      clearTimeout(id) {
        const entry = timeouts.find(item => item.id === id);
        if (entry && entry.active) {
          entry.active = false;
          clearedTimeouts += 1;
        }
      },
    },
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../services/musicSources.js': { notifyMusicSourcesChanged() { notified += 1; } },
      '../services/sourceAvailability.js': { applySourceStatus() {} },
      './SettingsSection.jsx': 'section',
      './SettingsEditDialog.jsx': 'dialog',
      './SettingsSkeleton.jsx': 'skeleton',
      './SelectControl.jsx': 'select',
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button', SettingsToggle: 'toggle' },
      '../instance/api.js': {
        async instanceRequest(path, options) {
          calls.push({ path, method: options?.method || 'GET', body: options?.body, account: options?.expectedAccountId });
          if (path === 'admin/extensions/kugou/status') return initialStatus;
          if (path === 'admin/extensions/kugou/qr/start') {
            return {
              key: 'qr-key-1',
              qrcodeUrl: 'https://kugou.example/qr/1',
              qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
              expiresInSec: 120,
            };
          }
          if (path === 'admin/extensions/kugou/qr/poll') {
            pollStep += 1;
            if (pollStep === 1) return { state: 'scanned' };
            return { state: 'confirmed', nickname: 'KuGouTester', vipType: 1, status: confirmedStatus };
          }
          if (path === 'admin/extensions/kugou/config') return savedStatus;
          throw new Error(`Unexpected path: ${path}`);
        },
      },
    },
  });

  const first = view.render({ session: { user: { accountId: 'admin-1' }, csrfToken: 'csrf-1' } });
  assert.equal(first.type, 'skeleton');
  await flushBackgroundAsync();

  let tree = view.render();
  assert.equal(tree.type, 'section');
  assert.equal(tree.props.title, '酷狗音乐');
  assert.equal(tree.props.meta, '未连接');

  // Open config dialog
  tree.props.action.props.onClick();
  tree = view.render();
  assert.ok(find(tree, 'dialog'));

  // Click QR login
  button(tree, '扫码登录').props.onClick();
  await flushBackgroundAsync();
  tree = view.render();

  const img = find(tree, 'img');
  assert.ok(img, 'renders QR as safe <img> data URL');
  assert.ok(img.props.src.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.equal(img.props.dangerouslySetInnerHTML, undefined);
  assert.ok(text(tree).includes('等待扫码'));
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, 2000);

  // First poll -> scanned (renders overlay on QR)
  await intervals[0].fn();
  await flushBackgroundAsync();
  tree = view.render();
  assert.ok(find(tree, 'img'), 'QR image stays visible under scanned overlay');
  assert.ok(text(tree).includes('已扫码，请在酷狗 App 确认'));

  // Second poll -> confirmed: shows green checkmark + 登录成功 for ~1.4s before clearing QR
  await intervals[0].fn();
  await flushBackgroundAsync();
  tree = view.render();
  assert.equal(find(tree, 'img'), undefined, 'QR SVG replaced by success state after confirmation');
  assert.ok(text(tree).includes('登录成功'), 'shows 登录成功 feedback');
  assert.ok(text(tree).includes('KuGouTester'));
  assert.ok(text(tree).includes('VIP'));
  assert.equal(intervals[0].active, false);
  assert.ok(cleared >= 1);
  assert.equal(notified, 1);
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 1400);

  // After 1.4s timer expires, QR slot clears.
  timeouts[0].fn();
  tree = view.render();
  assert.equal(text(tree).includes('登录成功'), false);

  // Admin UI no longer offers a preferred quality selector.
  assert.equal(find(tree, 'select'), undefined);
  assert.equal(text(tree).includes('默认播放音质'), false);
  const lyricsToggle = nodes(tree).find(n => n.type === 'toggle' && n.props.label === '获取酷狗歌词');
  assert.ok(lyricsToggle, 'renders 获取酷狗歌词 toggle');
  assert.equal(lyricsToggle.props.checked, false);
  lyricsToggle.props.onChange({ target: { checked: true } });
  tree = view.render();
  find(tree, 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  tree = view.render();

  assert.equal(find(tree, 'dialog'), undefined);
  const configCall = calls.find(c => c.path === 'admin/extensions/kugou/config');
  assert.deepEqual(JSON.parse(JSON.stringify(configCall)), {
    path: 'admin/extensions/kugou/config',
    method: 'PUT',
    body: { config: { lyricsEnabled: true }, expectedRevision: 3 },
  });

  view.unmount();
});

test('KugouExtensionSettings renders amber dot and renewal label for auth_expired status', async () => {
  const expiredStatus = {
    id: 'kugou',
    enabled: true,
    status: 'auth_expired',
    revision: 5,
    epoch: 3,
    config: { preferredQuality: 'flac', lyricsEnabled: false },
    account: { connected: false, nickname: 'KuGouTester', vipType: 0, connectedAt: '2026-12-22T00:00:00Z' },
  };
  const view = createBackgroundModuleHarness({
    file: new URL('./KugouExtensionSettings.jsx', import.meta.url),
    globals: { AbortController, AbortSignal },
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../services/musicSources.js': { notifyMusicSourcesChanged() {} },
      './SettingsSection.jsx': 'section',
      './SettingsEditDialog.jsx': 'dialog',
      './SettingsSkeleton.jsx': 'skeleton',
      './SelectControl.jsx': 'select',
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button', SettingsToggle: 'toggle' },
      '../instance/api.js': {
        async instanceRequest(path) {
          if (path === 'admin/extensions/kugou/status') return expiredStatus;
          throw new Error(`Unexpected path: ${path}`);
        },
      },
    },
  });

  view.render({ session: { user: { accountId: 'admin-1' }, csrfToken: 'csrf-1' } });
  await flushBackgroundAsync();
  let tree = view.render();
  assert.equal(tree.props.meta, '授权需要更新');

  tree.props.action.props.onClick();
  tree = view.render();
  assert.ok(text(tree).includes('授权需要更新'));
  const amberDot = nodes(tree).find(n => typeof n.props?.className === 'string' && n.props.className.includes('bg-amber-500'));
  assert.ok(amberDot, 'auth_expired should render amber status dot');
  const disconnectBtn = button(tree, '断开连接');
  assert.ok(disconnectBtn, 'auth_expired with stored credentials must still expose disconnect button');
  disconnectBtn.props.onClick();
  tree = view.render();
  assert.ok(button(tree, '断开酷狗音乐'), 'clicking disconnect shows confirmation action');
  view.unmount();
});
