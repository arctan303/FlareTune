import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children, tree.props?.action].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(value => value !== undefined).map(text).join('');
const button = (tree, label) => nodes(tree).find(node =>
  node.type === 'button' && (node.props?.['aria-label'] ?? text(node)) === label);
const form = tree => nodes(tree).find(node => node.type === 'form');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function accountFixture(request) {
  const calls = [], messages = [], saved = [];
  let busy = false;
  const props = { account: { accountId: 'member-a', username: 'alex', displayName: 'Saved name', role: 'member', status: 'active', updatedAt: 49 },
    onSaved: value => saved.push(value), onMessage: value => messages.push(value),
    setBusy: value => { busy = value; } };
  class FixtureFormData { constructor(value) { this.value = value; } get(name) { return this.value[name]; } }
  const view = createBackgroundModuleHarness({ file: new URL('./AdminAccountRow.jsx', import.meta.url), modules: {
    '../i18n/index.js': { t: (key, values = {}) => key.replace(/\{([^}]+)\}/g, (_, name) => values[name] ?? name) },
    'lucide-react': {},
    './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button' }, './SelectControl.jsx': 'select',
    './SettingsEditDialog.jsx': 'dialog',
    './AdminSettingsFields.jsx': { Field: 'field', inputClass: 'input', buttonClass: 'primary' },
    './api.js': { instanceRequest: async (path, options) => { calls.push({ path, options }); return request(path, options); } },
  }, globals: { FormData: FixtureFormData, TextEncoder } });
  return { ...view, calls, messages, saved, renderRow: () => view.render({ ...props, busy }) };
}

test('account editing keeps a failed change and its error in the affected row, then retains the concurrency contract on retry', async () => {
  let writes = 0;
  const f = accountFixture(async (_path, options) => {
    if (++writes === 1) throw Object.assign(new Error('conflict'), { status: 409 });
    return { account: { accountId: 'member-a', ...options.body, updatedAt: 50 } };
  });
  button(f.renderRow(), '编辑').props.onClick(); let tree = f.renderRow();
  nodes(tree).find(node => node.type === 'input').props.onChange({ target: { value: 'Edited name' } });
  await form(f.renderRow()).props.onSubmit({ preventDefault() {} }); tree = f.renderRow();
  assert.ok(nodes(tree).some(node => node.props.role === 'alert' && text(node).includes('内容已被其他会话更改')));
  assert.equal(nodes(tree).find(node => node.type === 'input').props.value, 'Edited name');
  assert.ok(f.messages.every(value => value === ''), 'the actionable error is not only sent to the page header');
  await form(tree).props.onSubmit({ preventDefault() {} }); tree = f.renderRow();
  assert.ok(!nodes(tree).some(node => node.props.role === 'alert'));
  assert.equal(form(tree), undefined); assert.equal(f.saved.length, 1);
  assert.equal(f.calls.length, 2);
  for (const call of f.calls) {
    assert.equal(call.path, 'admin/accounts/member-a'); assert.equal(call.options.method, 'PATCH');
    assert.equal(call.options.body.expectedUpdatedAt, 49);
    assert.equal(call.options.body.displayName, 'Edited name'); assert.equal(call.options.body.role, 'member'); assert.equal(call.options.body.status, 'active');
  }
  f.unmount();
});

test('a failed password reset stays in the same row and does not claim success or clear the form', async () => {
  const f = accountFixture(async () => { throw Object.assign(new Error('bad input'), { status: 400 }); });
  button(f.renderRow(), '重置密码').props.onClick(); let tree = f.renderRow();
  assert.ok(text(tree).includes('重置将退出该账号的所有会话'));
  let cleared = false;
  await form(tree).props.onSubmit({ preventDefault() {}, currentTarget: { temporaryPassword: 'valid-password', reset() { cleared = true; } } });
  tree = f.renderRow();
  assert.ok(nodes(tree).some(node => node.props.role === 'alert' && text(node).includes('输入不符合要求')));
  assert.ok(form(tree)); assert.equal(cleared, false); assert.equal(f.saved.length, 0);
  assert.ok(f.messages.every(value => value === ''));
  assert.equal(f.calls[0].path, 'admin/accounts/member-a/reset-password');
  assert.equal(f.calls[0].options.method, 'POST');
  assert.equal(f.calls[0].options.body.temporaryPassword, 'valid-password'); f.unmount();
});

function catalogFixture(request, remove) {
  const calls = [], events = new EventTarget();
  const view = createBackgroundModuleHarness({ file: new URL('./AdminCatalogSection.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: (key, params) => key.replace('{title}', params?.title) }, 'lucide-react': {},
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button' },
      './QuickSongEditDialog.jsx': 'editor', './SettingsEditDialog.jsx': 'dialog', './SettingsSkeleton.jsx': 'skeleton',
      './PrivateCoverImage.jsx': 'image', '../constants/language.js': { getLanguageLabel: value => value },
      '../utils.js': { resolveCoverUrl: () => null, formatDuration: value => String(value) },
      '../services/catalogAdminApi.js': {
        listCatalogSongs: async options => { calls.push(options); return request(options); },
        deleteCatalogSong: remove,
      },
    }, globals: { window: events, CustomEvent } });
  return { ...view, calls, events, renderCatalog: props => view.render(props) };
}

test('catalog refresh retains usable rows during waiting and failure and retries without losing the query', async () => {
  const refresh = deferred(); let reads = 0;
  const f = catalogFixture(async () => ++reads === 1
    ? { songs: [{ id: 'cached-song', title: 'Cached song', artist: 'Artist' }], total: 1, limit: 30 }
    : reads === 2 ? refresh.promise : { songs: [{ id: 'new-song', title: 'Updated song' }], total: 1, limit: 30 });
  let tree = f.renderCatalog();
  await flushBackgroundAsync(); tree = f.renderCatalog(); assert.ok(text(tree).includes('Cached song'));
  nodes(tree).find(node => node.type === 'input' && node.props.type === 'text').props.onChange({ target: { value: 'title filter' } });
  tree = f.renderCatalog(); form(tree).props.onSubmit({ preventDefault() {} }); tree = f.renderCatalog();
  assert.ok(text(tree).includes('Cached song')); assert.ok(!nodes(tree).some(node => node.type === 'skeleton'));
  assert.ok(nodes(tree).some(node => node.props.role === 'status'));
  refresh.reject(new Error('catalog temporarily unavailable')); await flushBackgroundAsync(); tree = f.renderCatalog();
  assert.ok(text(tree).includes('Cached song'));
  const alert = nodes(tree).find(node => node.props.role === 'alert'); assert.ok(text(alert).includes('catalog temporarily unavailable'));
  assert.ok(!text(tree).includes('暂无符合条件的歌曲'));
  button(alert, '重试').props.onClick(); await flushBackgroundAsync(); tree = f.renderCatalog();
  assert.ok(text(tree).includes('Updated song')); assert.ok(!text(tree).includes('Cached song'));
  assert.ok(!nodes(tree).some(node => node.props.role === 'alert'));
  assert.equal(f.calls.length, 3); assert.equal(f.calls[1].q, 'title filter'); assert.equal(f.calls[2].q, 'title filter'); f.unmount();
});

test('a first catalog read failure offers local recovery without claiming a zero-result search', async () => {
  let reads = 0;
  const f = catalogFixture(async () => { if (++reads === 1) throw new Error('first read failed');
    return { songs: [{ id: 'recovered', title: 'Recovered song' }], total: 1, limit: 30 }; });
  f.renderCatalog(); await flushBackgroundAsync(); let tree = f.renderCatalog();
  assert.ok(!text(tree).includes('暂无符合条件的歌曲'));
  const alert = nodes(tree).find(node => node.props.role === 'alert'); assert.ok(text(alert).includes('first read failed'));
  button(alert, '重试').props.onClick(); await flushBackgroundAsync(); tree = f.renderCatalog();
  assert.ok(text(tree).includes('Recovered song')); assert.equal(f.calls.length, 2); f.unmount();
});

test('the mixed library uses each track’s source for editing and deletion and asks before removal', async () => {
  const local = { id: 'trk_loc_a', source: 'local', title: 'Local', version: 21 };
  const yt = { id: 'trk_youtube_b', source: 'youtube', title: 'YT', version: 65, cataloged: true };
  const writes = [], notifications = [];
  const f = catalogFixture(() => ({ songs: writes.length ? [local] : [local, yt] }),
    async (...args) => writes.push(args));
  f.events.addEventListener('flaretune:catalog-song-updated', event => notifications.push(event.detail));
  f.renderCatalog(); await flushBackgroundAsync();
  assert.equal(f.calls[0].source, 'all');
  const byLabel = name => nodes(f.renderCatalog()).find(node => node.props['aria-label'] === name);
  const byType = type => nodes(f.renderCatalog()).find(node => node.type === type);
  const metaLines = nodes(f.renderCatalog()).filter(node => node.type === 'p').map(text);
  assert.ok(metaLines.some(line => line.includes('YT')));
  assert.ok(!metaLines.some(line => line.includes('YouTube Music')));
  byLabel('编辑歌曲信息 · YT').props.onClick();
  assert.equal(byType('editor').props.songId, yt.id);
  byType('editor').props.onClose();
  byLabel('删除 · Local').props.onClick();
  assert.ok(text(byType('dialog')).includes('媒体文件会保留'));
  byType('dialog').props.onClose();
  byLabel('移出曲库 · YT').props.onClick();
  assert.ok(text(byType('dialog')).includes('手动修改'));
  assert.ok(text(byType('dialog')).includes('来源歌曲、收藏、歌单、历史和歌词都会保留'));
  byType('dialog').props.onClose();
  assert.deepEqual(writes, []);
  byLabel('移出曲库 · YT').props.onClick();
  await button(byType('dialog'), '移出曲库').props.onClick();
  await flushBackgroundAsync();
  assert.deepEqual(writes, [[yt.id, 65]]);
  assert.equal(notifications[0].removedId, yt.id);
  assert.equal(f.calls[1].includeTotal, true);
  assert.equal(byLabel('编辑歌曲信息 · YT'), undefined);
  assert.ok(byLabel('编辑歌曲信息 · Local'));
  const success = nodes(f.renderCatalog()).find(node => node.props.role === 'status' && text(node).includes('《YT》已移出曲库。'));
  assert.ok(success);
  assert.doesNotMatch(success.props.className, /app-inline-notice|danger/u);
  f.unmount();
});

test('catalog pagination reuses the total and backs up after removing the last track on a page', async () => {
  const first = { id: 'trk_youtube_a', source: 'youtube', title: 'First' };
  const last = { ...first, id: 'trk_youtube_b', title: 'Last' };
  let removed = false;
  const f = catalogFixture(({ cursor }) => cursor ? { songs: removed ? [] : [last] }
    : { songs: [first], nextCursor: removed ? null : 'at-first', total: removed ? 1 : 2 },
    async () => { removed = true; });
  f.renderCatalog({ source: 'youtube' }); await flushBackgroundAsync();
  const find = label => nodes(f.renderCatalog()).find(node => node.props['aria-label'] === label);
  find('下一页').props.onClick(); f.renderCatalog(); await flushBackgroundAsync();
  assert.equal(f.calls[1].includeTotal, false);
  assert.equal(f.calls[1].cursor, 'at-first');
  find('移出曲库 · Last').props.onClick();
  await button(f.renderCatalog(), '移出曲库').props.onClick(); await flushBackgroundAsync();
  f.renderCatalog(); await flushBackgroundAsync();
  assert.ok(find('编辑歌曲信息 · First'));
  assert.equal(find('下一页'), undefined);
  assert.ok(f.calls.every(call => call.source === 'youtube'));
  f.unmount();
});
