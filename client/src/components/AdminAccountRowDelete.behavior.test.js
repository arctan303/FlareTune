import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(value => value !== undefined).map(text).join('');
const button = (tree, label) => nodes(tree).find(node =>
  node.type === 'button' && (node.props?.['aria-label'] ?? text(node)) === label);

function rowFixture(request) {
  const messages = [], deleted = [], requests = [];
  let busy = false;
  const props = {
    account: { accountId: 'member-a', username: 'alex', displayName: 'Alex', role: 'member', status: 'active', updatedAt: 49 },
    currentAccountId: 'admin-1',
    csrfToken: 'fixture-csrf',
    onDeleted: value => deleted.push(value),
    onMessage: value => messages.push(value),
    busy,
    setBusy: value => { busy = value; },
  };
  const view = createBackgroundModuleHarness({
    file: new URL('./AdminAccountRow.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: (key, values = {}) => key.replace(/\{([^}]+)\}/g, (_, name) => values[name] ?? name) },
      'lucide-react': { Edit3: 'icon', KeyRound: 'icon', Trash2: 'icon' },
      './SettingsReadOnly.jsx': { SettingsInput: 'input', SettingsWriteButton: 'button' },
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button' },
      './SettingsEditDialog.jsx': 'dialog',
      './SelectControl.jsx': 'select',
      './AdminSettingsFields.jsx': { Field: 'field', inputClass: 'input', buttonClass: 'primary' },
      './api.js': { instanceRequest: async (path, options) => { requests.push({ path, options }); return request(path, options); } },
    },
    globals: { FormData: class {}, TextEncoder },
  });
  return {
    ...view, messages, deleted, requests,
    renderRow: overrides => view.render({ ...props, busy, ...overrides }),
  };
}

test('permanent delete hides itself on the signed-in row and keeps failed deletion in the dialog until confirmed', async () => {
  let attempt = 0;
  const f = rowFixture(async () => {
    if (++attempt === 1) throw Object.assign(new Error('conflict'), { status: 409 });
    return { deleted: true, accountId: 'member-a' };
  });

  const selfTree = f.renderRow({ currentAccountId: 'member-a' });
  assert.equal(button(selfTree, '永久删除'), undefined);

  let tree = f.renderRow();
  button(tree, '永久删除').props.onClick();
  tree = f.renderRow();
  let dialog = nodes(tree).find(node => node.type === 'dialog');
  assert.ok(dialog, 'confirmation dialog opens before any request');
  assert.equal(f.requests.length, 0);
  assert.ok(text(dialog).includes('永久删除后无法恢复'));
  assert.ok(text(dialog).includes('共享曲库不受影响'));

  // Cancel closes without deleting.
  const dialogButton = (currentTree, label) => {
    const currentDialog = nodes(currentTree).find(node => node.type === 'dialog');
    return nodes(currentDialog).find(node => node.type === 'button' && text(node) === label);
  };

  dialogButton(tree, '取消').props.onClick();
  assert.equal(nodes(f.renderRow()).find(node => node.type === 'dialog'), undefined);
  assert.equal(f.requests.length, 0);

  // Reopen and fail once: dialog stays open with local error, list row is not removed.
  button(f.renderRow(), '永久删除').props.onClick();
  tree = f.renderRow();
  await dialogButton(tree, '永久删除').props.onClick();
  await flushBackgroundAsync();
  tree = f.renderRow();
  dialog = nodes(tree).find(node => node.type === 'dialog');
  assert.ok(dialog);
  assert.ok(dialog.props.message.includes('内容已被其他会话更改'));
  assert.equal(dialog.props.busy, false);
  assert.equal(f.deleted.length, 0);
  assert.equal(f.messages.length, 0);

  // Retry succeeds: DELETE contract, row removal callback and status message.
  await dialogButton(tree, '永久删除').props.onClick();
  await flushBackgroundAsync();
  tree = f.renderRow();
  assert.equal(nodes(tree).find(node => node.type === 'dialog'), undefined);
  assert.deepEqual(f.deleted, ['member-a']);
  assert.deepEqual(f.messages, ['已永久删除 alex 的账号。']);
  assert.equal(f.requests.length, 2);
  for (const call of f.requests) {
    assert.equal(call.path, 'admin/accounts/member-a');
    assert.equal(call.options.method, 'DELETE');
    assert.equal(call.options.csrfToken, 'fixture-csrf');
    assert.equal(call.options.body.expectedUpdatedAt, 49);
    assert.equal(call.options.body.confirmDelete, true);
  }
  f.unmount();
});

test('delete 404 maps to account-missing message without polluting shared adminErrorMessage', async () => {
  const f = rowFixture(async () => { throw Object.assign(new Error('not found'), { status: 404 }); });
  button(f.renderRow(), '永久删除').props.onClick();
  let tree = f.renderRow();
  const dialogButton = label => nodes(nodes(tree).find(node => node.type === 'dialog'))
    .find(node => node.type === 'button' && text(node) === label);
  await dialogButton('永久删除').props.onClick();
  await flushBackgroundAsync();
  tree = f.renderRow();
  const dialog = nodes(tree).find(node => node.type === 'dialog');
  assert.equal(dialog.props.message, '该账号已不存在，请刷新列表。');
  assert.equal(f.deleted.length, 0);
  f.unmount();
});
