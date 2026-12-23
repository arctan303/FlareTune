import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const GROUP_ID = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
const local = { id: 'art_loc_1', source: 'local', name: '周杰伦', coverUrl: null };
const kugou = { id: 'art_kugou_9', source: 'kugou', name: '周杰伦', coverUrl: '/kg.png' };
const youtube = { id: 'art_youtube_1', source: 'youtube', name: 'Jay Chou', coverUrl: null };
const session = { user: { accountId: 'member' }, csrfToken: 'csrf' };

const groupState = members => ({
  id: GROUP_ID, name: '周杰伦', metadata: { aliases: ['周董'] },
  coverSourceArtistId: null, coverRef: null, coverUrl: null,
  sources: [...new Set(members.map(member => member.source))], members,
});
const groupRecord = (members, extra = {}) => ({
  id: GROUP_ID, name: '周杰伦', aliases: ['周董'], coverSourceArtistId: null, coverRef: null,
  coverUrl: null, sources: [...new Set(members.map(member => member.source))],
  members: members.map((member, position) => ({ ...member, position })), ...extra,
});

const descendants = node => node && typeof node === 'object'
  ? [node, ...(node.props?.children || []).flat(Infinity).flatMap(descendants)] : [];
const text = node => typeof node === 'string' ? node
  : (node?.props?.children || []).flat(Infinity).filter(child => child != null).map(text).join('');

function fixture({ handler, fetchHandler, group = groupState([local, kugou]) } = {}) {
  const calls = [];
  const fetches = [];
  const saved = [];
  const dissolved = [];
  let closed = 0;
  const instanceRequest = async (path, options = {}) => {
    calls.push({ path, options });
    if (path === 'artists/links?includeCandidates=0' && !options.method) {
      return { revision: 5, links: { [local.id]: GROUP_ID, [kugou.id]: GROUP_ID }, groups: { [GROUP_ID]: group } };
    }
    if (handler) return handler(path, options, calls);
    throw new Error(`Unexpected request ${options.method || 'GET'} ${path}`);
  };
  const runtimeFetch = async (path, options = {}) => {
    fetches.push({ path, options });
    if (fetchHandler) return fetchHandler(path, options);
    throw new Error(`Unexpected fetch ${options.method || 'GET'} ${path}`);
  };
  const harness = createBackgroundModuleHarness({ file: new URL('./ArtistGroupDialog.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: value => value },
      '../instance/api.js': { instanceRequest, InstanceApiError: class extends Error {} },
      '../services/runtimeFetch.js': { runtimeFetch },
      '../utils/catalogIdentity.js': { sourceLabel: source => ({ local: '本地曲库', kugou: '酷狗音乐', youtube: 'YouTube Music' }[source] || source || '') },
      './PrivateCoverImage.jsx': 'cover', './SettingsEditDialog.jsx': 'dialog',
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'settings-button' },
    }, globals: { AbortController, URLSearchParams },
  });
  const render = () => harness.render({ groupId: GROUP_ID, group: null, session,
    onClose: () => { closed += 1; }, onSaved: value => saved.push(value),
    onDissolved: members => dissolved.push(members) });
  return { harness, calls, fetches, saved, dissolved, render,
    closed: () => closed,
    dialog: () => render(),
    find: predicate => descendants(render()).find(predicate),
    buttons: () => descendants(render()).filter(node => node.type === 'settings-button'),
    button: label => descendants(render()).find(node => node.type === 'settings-button' && text(node) === label),
  };
}

test('manages name, aliases, member cover, adding and removing members without dissolving a one-member group', async () => {
  const instance = fixture({
    handler: (path, options) => {
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH' && options.body.coverSourceArtistId) {
        assert.equal(options.body.expectedRevision, 6);
        assert.equal(options.body.coverSourceArtistId, kugou.id);
        return { revision: 7, group: groupRecord([local, kugou], { coverSourceArtistId: kugou.id }) };
      }
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        assert.equal(options.body.expectedRevision, 5);
        assert.equal(options.body.name, '周杰伦（合并）');
        assert.deepEqual([...options.body.aliases], ['周董', 'Jay']);
        return { revision: 6, group: groupRecord([local, kugou], { name: '周杰伦（合并）', aliases: ['周董', 'Jay'] }) };
      }
      if (path.startsWith('artists/links?q=') && !options.method) {
        return { revision: 7, links: {}, groups: {}, artists: [youtube, kugou] };
      }
      if (path === `artist-groups/${GROUP_ID}/members` && options.method === 'POST') {
        assert.equal(options.body.artistId, youtube.id);
        assert.equal(options.body.expectedRevision, 7);
        return { revision: 8, group: groupRecord([local, kugou, youtube]) };
      }
      if (path === `artist-groups/${GROUP_ID}/members/${kugou.id}` && options.method === 'DELETE') {
        assert.equal(options.body.expectedRevision, 8);
        return { revision: 9, dissolved: false, group: groupRecord([local, youtube]) };
      }
      throw new Error(`Unexpected request ${options.method || 'GET'} ${path}`);
    },
  });
  instance.render();
  await flushBackgroundAsync();
  assert.equal(instance.dialog().props.title, '管理总歌手 · 周杰伦');
  assert.equal(instance.calls[0].options.expectedAccountId, 'member');

  // Name + aliases are saved through the group PATCH contract.
  instance.find(node => node.type === 'input' && node.props.value === '周杰伦').props.onChange({ target: { value: '周杰伦（合并）' } });
  instance.find(node => node.type === 'textarea').props.onChange({ target: { value: '周董\nJay\n' } });
  instance.render();
  await instance.button('保存总歌手').props.onClick();
  await flushBackgroundAsync();
  assert.equal(instance.saved.length, 1);
  assert.equal(instance.dialog().props.message, '总歌手信息已更新。');
  assert.equal(instance.dialog().props.title, '管理总歌手 · 周杰伦（合并）');

  // Picking a member cover uses coverSourceArtistId.
  const coverButton = instance.find(node => node.type === 'button' && text(node).includes('设为封面') && text(node).includes('酷狗'));
  assert.ok(coverButton, 'member cover button exists');
  await coverButton.props.onClick();
  await flushBackgroundAsync();
  assert.equal(instance.calls.at(-1).options.body.coverSourceArtistId, kugou.id);
  assert.equal(instance.dialog().props.message, '总歌手头像已更新。');

  // Search offers only candidates not already in the group.
  instance.find(node => node.type === 'input' && node.props.value === '').props.onChange({ target: { value: 'Jay' } });
  instance.render();
  await instance.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  assert.equal(instance.calls.find(call => call.path.startsWith('artists/links?q=')).path,
    'artists/links?q=Jay&online=1');
  const radio = instance.find(node => node.type === 'input' && node.props.name === 'artist-group-member');
  assert.ok(radio, 'a candidate radio is rendered');
  assert.equal(radio.props.checked, false);
  radio.props.onChange();
  instance.render();
  await instance.button('加入当前总歌手').props.onClick();
  await flushBackgroundAsync();
  assert.equal(instance.dialog().props.message, '已加入总歌手。');

  // Removing a member keeps the group alive; no dissolve callback fires.
  const removeButtons = instance.buttons().filter(node => text(node) === '移除');
  assert.equal(removeButtons.length, 3);
  await removeButtons[1].props.onClick();
  await flushBackgroundAsync();
  assert.equal(instance.dialog().props.message, '已移出成员。');
  assert.deepEqual(instance.dissolved, []);
  assert.equal(instance.closed(), 0);
  instance.harness.unmount();
});

test('cover upload sends the raw image with the expected revision and validates input locally', async () => {
  const image = { type: 'image/png', size: 120, name: 'cover.png' };
  const instance = fixture({
    fetchHandler: (path, options) => {
      assert.equal(path, `/api/artist-groups/${GROUP_ID}/cover?expectedRevision=5`);
      assert.equal(options.method, 'PUT');
      assert.equal(options.body, image);
      assert.equal(options.headers['Content-Type'], 'image/png');
      assert.equal(options.headers['X-CSRF-Token'], 'csrf');
      assert.equal(options.headers['X-Requested-With'], 'FlareTune');
      assert.equal(options.headers['X-FlareTune-Expected-Account'], 'member');
      return { ok: true, json: async () => ({ ok: true, data: { revision: 6, group: groupRecord([local, kugou], { coverRef: 'cover/abc.png', coverUrl: '/media/covers/abc.png' }) } }) };
    },
  });
  instance.render();
  await flushBackgroundAsync();
  const fileInput = () => instance.find(node => node.type === 'input' && node.props.type === 'file');
  fileInput().props.onChange({ target: { files: [{ type: 'text/plain', size: 10, name: 'a.txt' }], value: '' } });
  assert.equal(instance.dialog().props.message, '请选择不超过 8 MiB 的 JPEG、PNG 或 WebP 图片。');
  assert.equal(instance.dialog().props.messageTone, 'error');
  fileInput().props.onChange({ target: { files: [image], value: '' } });
  instance.render();
  await instance.button('上传总歌手头像').props.onClick();
  await flushBackgroundAsync();
  assert.equal(instance.fetches.length, 1);
  assert.equal(instance.dialog().props.message, '总歌手头像已更新。');
  assert.equal(instance.dialog().props.messageTone, 'status');
  instance.harness.unmount();
});

test('removing the last member dissolves the group and reports no remaining members', async () => {
  const single = fixture({
    group: groupState([local]),
    handler: (path, options) => {
      if (path === `artist-groups/${GROUP_ID}/members/${local.id}` && options.method === 'DELETE') {
        assert.deepEqual({ ...options.body }, { expectedRevision: 5 });
        return { revision: 6, dissolved: true, groupId: GROUP_ID, group: null };
      }
      throw new Error(`Unexpected request ${options.method || 'GET'} ${path}`);
    },
  });
  single.render();
  await flushBackgroundAsync();
  await single.button('移除').props.onClick();
  await flushBackgroundAsync();
  assert.equal(single.dissolved.length, 1);
  assert.equal(single.dissolved[0].length, 0);
  assert.equal(single.closed(), 1);
  single.harness.unmount();
});

test('dissolving a group requires confirmation and reports the members for redirection', async () => {
  const instance = fixture({
    handler: (path, options) => {
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'DELETE') {
        assert.deepEqual({ ...options.body }, { expectedRevision: 5 });
        return { revision: 6, dissolved: true, groupId: GROUP_ID, group: null };
      }
      throw new Error(`Unexpected request ${options.method || 'GET'} ${path}`);
    },
  });
  instance.render();
  await flushBackgroundAsync();
  await instance.button('解散合并').props.onClick();
  instance.render();
  assert.equal(instance.dissolved.length, 0);
  await instance.button('确认解散').props.onClick();
  await flushBackgroundAsync();
  assert.equal(instance.dissolved.length, 1);
  assert.deepEqual(instance.dissolved[0].map(member => member.id), [local.id, kugou.id]);
  assert.equal(instance.closed(), 1);
  instance.harness.unmount();
});

test('a revision conflict requires reopening the dialog before more edits', async () => {
  const instance = fixture({
    handler: (path, options) => {
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        throw Object.assign(new Error('conflict'), { status: 409 });
      }
      throw new Error(`Unexpected request ${options.method || 'GET'} ${path}`);
    },
  });
  instance.render();
  await flushBackgroundAsync();
  await instance.button('保存总歌手').props.onClick();
  await flushBackgroundAsync();
  assert.equal(instance.dialog().props.message, '总歌手已更新，请关闭后重新打开。');
  assert.equal(instance.button('保存总歌手').props.disabled, true);
  instance.harness.unmount();
});
