import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const GROUP_ID = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
const local = { id: 'art_loc_1', source: 'local', name: '凤凰传奇', coverUrl: null };
const kugou = { id: 'art_kugou_99', source: 'kugou', name: '凤凰传奇', coverUrl: '/kg.png' };
const bestie = { id: 'art_kugou_91411', source: 'kugou', name: 'BESTie', coverUrl: '/b.png' };
const session = { user: { accountId: 'member', role: 'admin' }, csrfToken: 'csrf' };

const groupRecord = (members, extra = {}) => ({
  id: GROUP_ID, name: '凤凰传奇', aliases: ['凤凰'], coverUrl: null,
  sources: [...new Set(members.map(member => member.source))], members, ...extra,
});

const descendants = node => node && typeof node === 'object'
  ? [node, ...(node.props?.children || []).flat(Infinity).flatMap(descendants)] : [];
const text = node => typeof node === 'string' ? node
  : (node?.props?.children || []).flat(Infinity).filter(child => child != null).map(text).join('');

function fixture({ handler, fetchHandler, artist = bestie, initialGroup = null, groupId = null, sessionValue = session } = {}) {
  const calls = [];
  const liveFetches = [];
  const uploads = [];
  const published = [];
  const updated = [];
  const dissolved = [];
  const closed = [];
  let state = {
    revision: 5,
    links: initialGroup ? { [local.id]: GROUP_ID, [kugou.id]: GROUP_ID } : {},
    groups: initialGroup ? { [GROUP_ID]: groupRecord(initialGroup.members) } : {},
  };
  const instanceRequest = async (path, options = {}) => {
    calls.push({ path, options: { ...options, body: options.body ? JSON.parse(JSON.stringify(options.body)) : undefined } });
    if (path === 'artists/links?includeCandidates=0' && !options.method) return state;
    if (handler) {
      const custom = await handler(path, options, state);
      if (custom !== undefined) return custom;
    }
    throw new Error(`Unexpected request ${options.method || 'GET'} ${path}`);
  };
  const authenticatedFetch = async (url, options = {}) => {
    liveFetches.push({ url, options });
    if (fetchHandler) return fetchHandler(url, options);
    return { ok: true, json: async () => ({ data: { photos: [{ url: '/live.png' }] } }) };
  };
  const runtimeFetch = async (url, options = {}) => {
    uploads.push({ url, options });
    return { ok: true, json: async () => ({ ok: true, data: { revision: 2, photos: [{ url: '/media/artist-photos/x?v=2', source: 'upload' }] } }) };
  };
  const harness = createBackgroundModuleHarness({
    file: new URL('./ArtistManageDialog.jsx', import.meta.url),
    modules: {
      'lucide-react': { Loader2: 'loader' },
      '../i18n/index.js': { t: value => value },
      '../instance/api.js': { instanceRequest, InstanceApiError: class extends Error {} },
      '../services/authenticatedFetch.js': { authenticatedFetch },
      '../services/runtimeFetch.js': { runtimeFetch },
      '../services/apiBase.js': { getApiBaseUrl: () => '' },
      '../services/imageProcessing.js': {
        IMAGE_INPUT_LIMIT: 5 * 1024 * 1024,
        decodeUserImage: async file => ({ width: 1600, height: 900, close() {}, file }),
        encodeUserImage: async () => ({ type: 'image/webp', size: 1234 }),
      },
      '../services/catalogAdminApi.js': {
        getCatalogEntity: async (kind, id) => ({ id, kind, name: bestie.name, displayName: '', originalName: bestie.name, aliases: [], updatedAt: 'u1' }),
        updateCatalogEntity: async (kind, item, changes) => { updated.push({ catalogPatch: changes }); return { ...item, ...changes }; },
      },
      '../hooks/useArtistPhotos.js': { publishArtistPhotoUpdate: (name, photos, id) => published.push({ name, photos, id }) },
      '../utils/musicSource.js': { isGroupArtistId: id => String(id || '').startsWith('art_grp_') },
      '../utils/catalogIdentity.js': { sourceLabel: s => s },
      './PrivateCoverImage.jsx': 'cover', './SettingsEditDialog.jsx': 'dialog',
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'settings-button' },
    },
    globals: { AbortController },
  });
  const render = (props = {}) => harness.render({
    artist, group: initialGroup, groupId, session: sessionValue,
    onClose: () => closed.push(true), onUpdated: info => updated.push(info),
    onDissolved: members => dissolved.push(members), ...props,
  });
  render();
  const allButtons = () => descendants(render()).filter(node => node.type === 'button' || node.type === 'settings-button');
  const findButton = label => allButtons().find(node => text(node) === label);
  return {
    harness, calls, liveFetches, uploads, published, updated, dissolved, render,
    closed: () => closed.length,
    find: predicate => descendants(render()).find(predicate),
    all: predicate => descendants(render()).filter(predicate),
    findButton,
    setState: next => { state = { ...state, ...next }; },
  };
}

test('opening the dialog performs no online candidate search and offers only 完成 as a primary button', async () => {
  const fx = fixture({
    handler: path => {
      if (path.startsWith(`artists/${bestie.id}/photos`)) return { revision: 0, photos: [], mode: null };
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  assert.equal(fx.calls.some(c => c.path.includes('q=') && c.path.includes('online=1')), false, 'no online search on mount');
  assert.ok(fx.calls.some(c => c.path === 'artists/links?includeCandidates=0'));
  assert.ok(fx.liveFetches.every(call => !call.url.includes('online=1')));
  const primaryButtons = fx.all(node => node.type === 'settings-button' && node.props.variant === 'primary');
  assert.equal(primaryButtons.length, 1);
  assert.equal(text(primaryButtons[0]), '完成');
  assert.equal(fx.findButton('自动获取写真'), undefined);
  assert.equal(fx.findButton('合并所选歌手'), undefined);
  fx.harness.unmount();
});

test('photo picker searches on submit and clicking a thumbnail immediately writes R2 without confirm step', async () => {
  const photoWrites = [];
  const fx = fixture({
    handler: (path, options) => {
      if (path === `artists/${bestie.id}/photos` && !options.method) {
        return { revision: 0, photos: [], mode: null };
      }
      if (path === `artists/${bestie.id}/photos/candidates` && options.method === 'POST') {
        return { candidates: [{ id: 'cand-1', url: 'https://img1/a.jpg' }, { id: 'cand-2', url: 'https://img2/b.jpg' }] };
      }
      if (path === `artists/${bestie.id}/photos` && options.method === 'PUT') {
        photoWrites.push(options.body);
        return { revision: options.body.expectedRevision + 1, photos: [{ id: 'current', url: `/media/artist-photos/${bestie.id}?v=1`, source: 'kugou' }], mode: 'manual' };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  fx.findButton('挂削挑选').props.onClick();
  fx.render();
  assert.equal(fx.calls.some(c => c.path.endsWith('/candidates')), false, 'opening picker does not fetch candidates yet');

  const photoInput = fx.find(node => node.props['aria-label'] === '写真关键词');
  photoInput.props.onChange({ target: { value: 'BESTie 官方' } });
  fx.render();
  fx.all(node => node.type === 'form').find(form => descendants(form).some(n => n.props['aria-label'] === '写真关键词'))
    .props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  fx.render();

  const thumbGrid = fx.find(node => node.props['aria-label'] === '候选照片');
  const thumbs = descendants(thumbGrid).filter(node => node.type === 'button');
  assert.equal(thumbs.length, 2);
  assert.equal(photoWrites.length, 0);
  await thumbs[1].props.onClick();
  await flushBackgroundAsync();
  fx.render();

  assert.equal(photoWrites.length, 1);
  assert.equal(photoWrites[0].candidateId, 'cand-2');
  assert.equal(photoWrites[0].expectedRevision, 0);
  assert.equal(fx.published.at(-1).id, bestie.id);
  assert.equal(fx.published.at(-1).photos[0].url, `/media/artist-photos/${bestie.id}?v=1`);
  assert.equal(fx.closed(), 0);
  fx.harness.unmount();
});

test('unmerged artist merges on row click with current artist as anchor and switches in place to members', async () => {
  const merged = groupRecord([bestie, local], { name: 'BESTie', aliases: [] });
  const fx = fixture({
    artist: bestie,
    handler: (path, options, state) => {
      if (path.includes('artists/links?q=') && !options.method) {
        return { revision: state.revision, links: state.links, artists: [bestie, local], groups: state.groups };
      }
      if (path === 'artists/links' && options.method === 'PUT') {
        assert.deepEqual({ ...options.body }, { artistId: local.id, canonicalArtistId: bestie.id, expectedRevision: 5 });
        state.revision = 6;
        state.links = { [bestie.id]: GROUP_ID, [local.id]: GROUP_ID };
        state.groups = { [GROUP_ID]: merged };
        return { revision: 6, links: state.links };
      }
      if (path.startsWith(`artists/${GROUP_ID}/photos`)) return { revision: 0, photos: [], mode: null };
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  // Only search after user submits.
  assert.equal(fx.calls.some(c => c.path.includes('online=1')), false);
  fx.all(node => node.type === 'form').at(-1).props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  fx.render();

  assert.ok(fx.calls.some(c => c.path.includes('online=1')));
  const mergeButton = fx.findButton('合并');
  assert.ok(mergeButton);
  await mergeButton.props.onClick();
  await flushBackgroundAsync();
  fx.render();

  assert.equal(fx.closed(), 0);
  assert.equal(fx.updated.some(u => u?.justMerged === true && u?.group?.id === GROUP_ID), true);
  assert.equal(fx.findButton('合并'), undefined, 'switched to member add view');
  assert.ok(fx.findButton('移出'));
  assert.ok(fx.findButton('解散合并'));
  fx.harness.unmount();
});

test('group mode edits name and aliases via 完成, removes members instantly, and requires inline confirm to dissolve', async () => {
  const patches = [];
  const fx = fixture({
    artist: { id: GROUP_ID, name: '凤凰传奇' },
    initialGroup: groupRecord([local, kugou]),
    groupId: GROUP_ID,
    handler: (path, options, state) => {
      if (path.startsWith(`artists/${GROUP_ID}/photos`) && !options.method) return { revision: 0, photos: [], mode: null };
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        patches.push(options.body);
        const next = groupRecord(state.groups[GROUP_ID].members, { name: options.body.name, aliases: options.body.aliases });
        state.revision += 1; state.groups[GROUP_ID] = next;
        return { revision: state.revision, group: next };
      }
      if (path === `artist-groups/${GROUP_ID}/members/${kugou.id}` && options.method === 'DELETE') {
        const next = groupRecord([local], { name: state.groups[GROUP_ID].name });
        state.groups[GROUP_ID] = next; state.revision += 1;
        return { revision: state.revision, dissolved: false, group: next };
      }
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'DELETE') {
        return { revision: state.revision + 1, dissolved: true, group: null };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  const nameInput = fx.find(node => node.props['aria-label'] === '名称');
  nameInput.props.onChange({ target: { value: '凤凰传奇（组合）' } });
  fx.render();
  const aliasInput = fx.find(node => node.props['aria-label'] === '添加别名');
  aliasInput.props.onChange({ target: { value: '传奇' } });
  fx.render();
  fx.find(node => node.props['aria-label'] === '添加别名').props.onKeyDown({ key: 'Enter', preventDefault() {} });
  fx.render();

  // Member removal is instant, dialog stays open.
  fx.findButton('移出').props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(fx.dissolved.length, 0);
  assert.equal(fx.closed(), 0);

  await fx.findButton('完成').props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(patches.length, 1);
  assert.equal(patches[0].name, '凤凰传奇（组合）');
  assert.deepEqual([...patches[0].aliases], ['凤凰', '传奇']);
  assert.equal(fx.closed(), 1);

  // Dissolve needs explicit confirmation.
  fx.findButton('解散合并').props.onClick();
  fx.render();
  assert.ok(fx.findButton('取消'));
  assert.equal(fx.dissolved.length, 0);
  await fx.findButton('确认解散').props.onClick();
  await flushBackgroundAsync();
  assert.equal(fx.dissolved.length, 1);
  fx.harness.unmount();
});

test('admin single-artist rename patches catalog displayName on 完成', async () => {
  const fx = fixture({
    handler: path => {
      if (path === `artists/${bestie.id}/photos`) return { revision: 0, photos: [], mode: null };
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();
  const nameInput = fx.find(node => node.props['aria-label'] === '名称');
  nameInput.props.onChange({ target: { value: 'BESTie 组合' } });
  fx.render();
  await fx.findButton('完成').props.onClick();
  await flushBackgroundAsync();
  assert.ok(fx.updated.some(entry => entry.catalogPatch?.displayName === 'BESTie 组合'));
  assert.equal(fx.closed(), 1);
  fx.harness.unmount();
});

test('rename after merge failure surfaces error and keeps dirty name for 完成 retry', async () => {
  const merged = groupRecord([bestie, local], { name: 'BESTie', aliases: [] });
  let allowRename = false;
  const patches = [];
  const fx = fixture({
    artist: bestie,
    handler: (path, options, state) => {
      if (path.includes('artists/links?q=') && !options.method) return { revision: state.revision, links: state.links, artists: [bestie, local] };
      if (path === 'artists/links' && options.method === 'PUT') {
        state.revision = 6;
        state.links = { [bestie.id]: GROUP_ID, [local.id]: GROUP_ID };
        state.groups = { [GROUP_ID]: merged };
        return { revision: 6, links: state.links };
      }
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        patches.push(options.body);
        if (!allowRename) throw Object.assign(new Error('forbidden'), { status: 403 });
        const next = { ...state.groups[GROUP_ID], name: options.body.name };
        state.groups[GROUP_ID] = next; state.revision += 1;
        return { revision: state.revision, group: next };
      }
      if (path.endsWith('/photos') && !options.method) return { revision: 0, photos: [], mode: null };
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  fx.find(node => node.props['aria-label'] === '名称').props.onChange({ target: { value: '自定义组合名' } });
  fx.render();
  fx.all(node => node.type === 'form').at(-1).props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  fx.render();
  await fx.findButton('合并').props.onClick();
  await flushBackgroundAsync();
  fx.render();

  assert.equal(patches.length, 1);
  assert.equal(patches[0].name, '自定义组合名');
  assert.equal(fx.closed(), 0);
  const dialog = fx.find(node => node.type === 'dialog');
  assert.equal(dialog.props.message, '歌手已合并，但名称尚未保存。点击完成重试保存。');
  assert.equal(fx.find(node => node.props['aria-label'] === '名称').props.value, '自定义组合名', 'dirty name preserved');
  assert.equal(fx.updated.at(-1).renameFailed, true);

  // Retry via 完成 now succeeds and closes.
  allowRename = true;
  await fx.findButton('完成').props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(patches.length, 2);
  assert.equal(patches[1].name, '自定义组合名');
  assert.equal(fx.closed(), 1);
  fx.harness.unmount();
});

test('empty group name with dirty aliases blocks 完成 with explicit error instead of silently dropping edits', async () => {
  const patches = [];
  const fx = fixture({
    artist: { id: GROUP_ID, name: '凤凰传奇' },
    initialGroup: groupRecord([local, kugou]),
    groupId: GROUP_ID,
    handler: (path, options, state) => {
      if (path.endsWith('/photos') && !options.method) return { revision: 0, photos: [], mode: null };
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        patches.push(options.body);
        const next = groupRecord(state.groups[GROUP_ID].members, { name: options.body.name, aliases: options.body.aliases });
        return { revision: state.revision + 1, group: next };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  fx.find(node => node.props['aria-label'] === '名称').props.onChange({ target: { value: '' } });
  fx.render();
  fx.find(node => node.props['aria-label'] === '添加别名').props.onChange({ target: { value: '传奇' } });
  fx.render();
  fx.find(node => node.props['aria-label'] === '添加别名').props.onKeyDown({ key: 'Enter', preventDefault() {} });
  fx.render();

  await fx.findButton('完成').props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(patches.length, 0, 'no PATCH sent for empty name');
  assert.equal(fx.find(node => node.type === 'dialog').props.message, '名称不能为空，请输入名称。');
  assert.equal(fx.closed(), 0);
  fx.harness.unmount();
});
