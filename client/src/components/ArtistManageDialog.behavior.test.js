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

const descendants = node => {
  if (!node || typeof node !== 'object') return [];
  const expanded = typeof node.type === 'function' ? node.type(node.props || {}) : null;
  return [node, ...(expanded ? descendants(expanded) : []), ...(node.props?.children || []).flat(Infinity).flatMap(descendants)];
};
const text = node => typeof node === 'string' ? node
  : (node?.props?.children || []).flat(Infinity).filter(child => child != null).map(text).join('');

function fixture({ handler, fetchHandler, artist = bestie, initialGroup = null, groupId = null, sessionValue = session } = {}) {
  const calls = [];
  const uploads = [];
  const published = [];
  const updated = [];
  const dissolved = [];
  const closed = [];
  let state = {
    revision: 5,
    groups: initialGroup ? [groupRecord(initialGroup.members)] : [],
  };
  const instanceRequest = async (path, options = {}) => {
    calls.push({ path, options: { ...options, body: options.body ? JSON.parse(JSON.stringify(options.body)) : undefined } });
    if (path === 'artist-groups' && !options.method) return { revision: state.revision, groups: state.groups };
    if (handler) {
      const custom = await handler(path, options, state);
      if (custom !== undefined) return custom;
    }
    throw new Error(`Unexpected request ${options.method || 'GET'} ${path}`);
  };
  const runtimeFetch = async (url, options = {}) => {
    uploads.push({ url, options });
    if (fetchHandler) return fetchHandler(url, options);
    return {
      ok: true,
      json: async () => ({
        ok: true,
        data: { revision: 2, managed: true, photo: { url: '/media/artist-photos/x?v=2', source: 'upload' }, mode: 'manual' },
      }),
    };
  };
  const harness = createBackgroundModuleHarness({
    file: new URL('./ArtistManageDialog.jsx', import.meta.url),
    modules: {
      'lucide-react': {
        Check: 'icon-check',
        Eye: 'icon-eye',
        Loader2: 'loader',
        Image: 'icon-image',
        Info: 'icon-info',
        Minus: 'icon-minus',
        Plus: 'icon-plus',
        Search: 'icon-search',
        Sparkles: 'icon-sparkles',
        Upload: 'icon-upload',
        X: 'icon-x',
      },
      './artist-manage/artist-manage-picker.css': {},
      '../i18n/index.js': { t: value => value },
      '../../i18n/index.js': { t: value => value },
      '../../utils/catalogIdentity.js': { sourceLabel: s => s },
      '../PrivateCoverImage.jsx': 'cover',
      '../ArtistPhotoCredit.jsx': 'credit',
      '../instance/api.js': { instanceRequest, InstanceApiError: class extends Error {} },
      '../services/runtimeFetch.js': { runtimeFetch },
      '../services/apiRequest.js': {
        apiRequest: async (path, options = {}) => {
          const response = await runtimeFetch(`${''}/api/${path}`, options);
          const payload = await response.json().catch(() => null);
          return { response, payload };
        },
      },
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
      '../utils/artistPhotoEvents.js': { publishArtistPhotoUpdate: (id, photo) => published.push({ id, photo }) },
      '../hooks/useCatalogPage.js': { invalidateArtistCatalog() {} },
      '../utils/musicSource.js': { isGroupArtistId: id => String(id || '').startsWith('art_grp_') },
      '../utils/catalogIdentity.js': { sourceLabel: s => s },
      './PrivateCoverImage.jsx': 'cover', './ArtistPhotoCredit.jsx': 'credit', './SettingsEditDialog.jsx': 'dialog',
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'settings-button' },
      '../SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'settings-button' },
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
    harness, calls, uploads, published, updated, dissolved, render,
    closed: () => closed.length,
    find: predicate => descendants(render()).find(predicate),
    all: predicate => descendants(render()).filter(predicate),
    findButton,
    setState: next => { state = { ...state, ...next }; },
  };
}

const emptyWorkspace = { revision: 0, managed: true, photo: null, mode: null };

test('opening the dialog performs no online candidate search and offers only 完成 as a primary button', async () => {
  const fx = fixture({
    handler: path => {
      if (path.startsWith(`artists/${bestie.id}/photos`)) return emptyWorkspace;
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  assert.equal(fx.calls.some(c => c.path.includes('q=') && c.path.includes('online=1')), false, 'no online search on mount');
  assert.ok(fx.calls.some(c => c.path === 'artist-groups'));
  assert.equal(fx.calls.some(c => c.path.includes('artist-photo')), false);
  const primaryButtons = fx.all(node => node.type === 'settings-button' && node.props.variant === 'primary');
  assert.equal(primaryButtons.length, 1);
  assert.equal(text(primaryButtons[0]), '完成');
  assert.equal(fx.findButton('自动获取写真'), undefined);
  assert.equal(fx.findButton('合并所选歌手'), undefined);
  fx.harness.unmount();
});

test('photo picker searches on submit, previews in hero before saving, supports cancel, and commits on apply', async () => {
  const photoWrites = [];
  const fx = fixture({
    handler: (path, options) => {
      if (path === `artists/${bestie.id}/photos` && !options.method) return emptyWorkspace;
      if (path === `artists/${bestie.id}/photos/candidates` && options.method === 'POST') {
        return { candidates: [{ id: 'cand-1', url: 'https://img1/a.jpg' }, { id: 'cand-2', url: 'https://img2/b.jpg' }] };
      }
      if (path === `artists/${bestie.id}/photos` && options.method === 'PUT') {
        photoWrites.push(options.body);
        return { revision: options.body.expectedRevision + 1, managed: true, photo: { url: `/media/artist-photos/${bestie.id}?v=1`, source: 'kugou' }, mode: 'manual' };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  fx.findButton('刮削挑选').props.onClick();
  fx.render();
  assert.equal(fx.calls.some(c => c.path.endsWith('/candidates')), false, 'opening picker does not fetch candidates yet');
  assert.ok(fx.find(node => node.props?.['aria-label'] === '挑选写真'), 'picker panel renders in right column');
  assert.equal(fx.findButton('应用此写真').props.disabled, true, 'apply disabled before selection');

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

  // Clicking a thumbnail only previews it; does NOT save.
  thumbs[1].props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(photoWrites.length, 0, 'thumbnail click must not write to server');
  assert.ok(fx.all(node => node.props?.role === 'status' && text(node) === '预览中').length > 0, 'shows previewing badge');
  assert.ok(fx.find(node => node.type === 'img' && node.props.src === 'https://img2/b.jpg' && node.props.referrerPolicy === 'no-referrer'), 'hero previews selected candidate');
  assert.equal(fx.findButton('应用此写真').props.disabled, false);

  // Cancel discards preview and closes picker without saving.
  fx.findButton('取消').props.onClick();
  fx.render();
  assert.equal(photoWrites.length, 0);
  assert.equal(fx.find(node => node.props?.['aria-label'] === '挑选写真'), undefined, 'cancel closes picker');
  assert.equal(fx.all(node => node.props?.role === 'status' && text(node) === '预览中').length, 0);

  // Re-open, select, and apply commits to server and closes picker.
  fx.findButton('刮削挑选').props.onClick();
  fx.render();
  const thumbs2 = descendants(fx.find(node => node.props['aria-label'] === '候选照片')).filter(node => node.type === 'button');
  thumbs2[1].props.onClick();
  fx.render();
  fx.findButton('应用此写真').props.onClick();
  await flushBackgroundAsync();
  fx.render();

  assert.equal(photoWrites.length, 1);
  assert.equal(photoWrites[0].candidate.id, 'cand-2');
  assert.equal(photoWrites[0].expectedRevision, 0);
  assert.equal(fx.published.at(-1).id, bestie.id);
  assert.equal(fx.published.at(-1).photo.url, `/media/artist-photos/${bestie.id}?v=1`);
  assert.equal(fx.find(node => node.props?.['aria-label'] === '挑选写真'), undefined, 'picker closes after apply');
  assert.equal(fx.closed(), 0);
  fx.harness.unmount();
});

test('unmerged artist merges through POST artist-groups and switches in place to members', async () => {
  const merged = groupRecord([bestie, local], { name: 'BESTie', aliases: [] });
  const fx = fixture({
    artist: bestie,
    handler: (path, options, state) => {
      if (path.startsWith('artist-groups/candidates?') && !options.method) {
        return { revision: state.revision, candidates: [bestie, local] };
      }
      if (path === 'artist-groups' && options.method === 'POST') {
        assert.deepEqual(JSON.parse(JSON.stringify(options.body)), { expectedRevision: 5, memberIds: [bestie.id, local.id] });
        state.revision = 6;
        state.groups = [merged];
        return { revision: 6, group: merged };
      }
      if (path.startsWith(`artists/`) && path.endsWith('/photos') && !options.method) return emptyWorkspace;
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
  const groupAt = state => state.groups.find(group => group.id === GROUP_ID);
  const fx = fixture({
    artist: { id: GROUP_ID, name: '凤凰传奇' },
    initialGroup: groupRecord([local, kugou]),
    groupId: GROUP_ID,
    handler: (path, options, state) => {
      if (path.startsWith(`artists/${GROUP_ID}/photos`) && !options.method) return emptyWorkspace;
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        patches.push(options.body);
        const index = state.groups.findIndex(group => group.id === GROUP_ID);
        const next = groupRecord(groupAt(state).members, { name: options.body.name, aliases: options.body.aliases });
        state.revision += 1; state.groups[index] = next;
        return { revision: state.revision, group: next };
      }
      if (path === `artist-groups/${GROUP_ID}/members/${kugou.id}` && options.method === 'DELETE') {
        const index = state.groups.findIndex(group => group.id === GROUP_ID);
        const next = groupRecord([local], { name: groupAt(state).name });
        state.groups[index] = next; state.revision += 1;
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
      if (path === `artists/${bestie.id}/photos`) return emptyWorkspace;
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
      if (path.includes('artist-groups/candidates?') && !options.method) {
        return { revision: state.revision, candidates: [bestie, local] };
      }
      if (path === 'artist-groups' && options.method === 'POST') {
        state.revision = 6;
        state.groups = [merged];
        return { revision: 6, group: merged };
      }
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        patches.push(options.body);
        if (!allowRename) throw Object.assign(new Error('forbidden'), { status: 403 });
        const index = state.groups.findIndex(group => group.id === GROUP_ID);
        const next = { ...state.groups[index], name: options.body.name };
        state.groups[index] = next; state.revision += 1;
        return { revision: state.revision, group: next };
      }
      if (path.endsWith('/photos') && !options.method) return emptyWorkspace;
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
      if (path.endsWith('/photos') && !options.method) return emptyWorkspace;
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        patches.push(options.body);
        const current = state.groups.find(group => group.id === GROUP_ID);
        const next = groupRecord(current.members, { name: options.body.name, aliases: options.body.aliases });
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

test('photo 409 refreshes only photoWorkspace, CANDIDATE_EXPIRED surfaces clear copy, and unchanged avoids false positive', async () => {
  let groupReads = 0;
  let mode = 'conflict';
  const fx = fixture({
    artist: { id: GROUP_ID, name: '凤凰传奇' },
    initialGroup: groupRecord([local, kugou]),
    groupId: GROUP_ID,
    handler: (path, options) => {
      if (path === 'artist-groups' && !options.method) {
        groupReads += 1;
        return undefined;
      }
      if (path === `artists/${GROUP_ID}/photos` && !options.method) {
        return { revision: 3, managed: true, photo: { url: '/media/artist-photos/g?v=3', source: 'upload' }, mode: 'manual' };
      }
      if (path === `artists/${GROUP_ID}/photos/automatic` && options.method === 'POST') {
        if (mode === 'conflict') throw Object.assign(new Error('changed'), { status: 409, code: 'ARTIST_PHOTO_CHANGED' });
        if (mode === 'expired') throw Object.assign(new Error('expired'), { status: 409, code: 'CANDIDATE_EXPIRED' });
        return { outcome: 'unchanged', revision: 3, managed: true, photo: { url: '/media/artist-photos/g?v=3', source: 'upload' }, mode: 'auto' };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();
  const initialGroupReads = groupReads;

  fx.find(node => node.props['aria-label'] === '名称').props.onChange({ target: { value: '未保存草稿名' } });
  fx.render();

  // 1) photo 409 does not reload groups or wipe unsaved name draft
  fx.findButton('自动匹配').props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(groupReads, initialGroupReads, 'photo 409 must not reload artist groups');
  assert.equal(fx.find(node => node.props['aria-label'] === '名称').props.value, '未保存草稿名');
  assert.equal(fx.find(node => node.type === 'dialog').props.message, '写真已被更新，请重试。');

  // 2) CANDIDATE_EXPIRED is retired in Wave 3; 409 refreshes only photoWorkspace
  mode = 'expired';
  fx.findButton('自动匹配').props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(fx.find(node => node.type === 'dialog').props.message, '写真已被更新，请重试。');

  // 3) unchanged outcome does not publish or claim photo updated
  mode = 'unchanged';
  fx.findButton('自动匹配').props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(fx.published.length, 0, 'unchanged does not publish photo update');
  assert.ok(fx.all(node => node.props?.role === 'status' && text(node) === '当前写真已是最新。').length > 0);
  fx.harness.unmount();
});

test('merge sends custom name in POST, last-member dissolve passes member, and finish flushes aliasDraft', async () => {
  const createdBodies = [];
  const merged = groupRecord([bestie, local], { name: '一次命名组', aliases: [] });
  const fx = fixture({
    artist: bestie,
    handler: (path, options, state) => {
      if (path.includes('artist-groups/candidates?') && !options.method) {
        return { revision: state.revision, candidates: [bestie, local] };
      }
      if (path === 'artist-groups' && options.method === 'POST') {
        createdBodies.push(options.body);
        state.revision = 6;
        state.groups = [merged];
        return { revision: 6, group: merged };
      }
      if (path.startsWith('artists/') && path.endsWith('/photos') && !options.method) return emptyWorkspace;
      if (path === `artist-groups/${GROUP_ID}/members/${local.id}` && options.method === 'DELETE') {
        return { revision: 7, dissolved: true, group: null };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  fx.find(node => node.props['aria-label'] === '名称').props.onChange({ target: { value: '一次命名组' } });
  fx.render();
  fx.all(node => node.type === 'form').at(-1).props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  fx.render();
  await fx.findButton('合并').props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.equal(createdBodies.length, 1);
  assert.equal(createdBodies[0].name, '一次命名组', 'custom name sent in initial POST');

  // Outer route redirects artist.id to GROUP_ID — dialog keeps state and does not abort.
  fx.render({ artist: { id: GROUP_ID, name: '一次命名组' }, groupId: GROUP_ID });
  await flushBackgroundAsync();
  fx.render();
  assert.equal(fx.find(node => node.props['aria-label'] === '名称').props.value, '一次命名组');

  // Dissolving via removing member when server returns dissolved:true passes non-empty fallback list.
  const removeButtons = fx.all(node => node.type === 'button' && text(node) === '移出');
  await removeButtons[1].props.onClick();
  await flushBackgroundAsync();
  assert.equal(fx.dissolved.length, 1);
  assert.equal(fx.dissolved[0].length, 1);
  assert.equal(fx.dissolved[0][0].id, bestie.id);
  fx.harness.unmount();

  // Finish flushes uncommitted aliasDraft and deduplicates aliases.
  const patches = [];
  const fx2 = fixture({
    artist: { id: GROUP_ID, name: '凤凰传奇' },
    initialGroup: groupRecord([local, kugou], { aliases: ['凤凰'] }),
    groupId: GROUP_ID,
    handler: (path, options, state) => {
      if (path.endsWith('/photos') && !options.method) return emptyWorkspace;
      if (path === `artist-groups/${GROUP_ID}` && options.method === 'PATCH') {
        patches.push(options.body);
        const next = groupRecord([local, kugou], { name: options.body.name, aliases: options.body.aliases });
        return { revision: state.revision + 1, group: next };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx2.render();
  fx2.find(node => node.props['aria-label'] === '添加别名').props.onChange({ target: { value: '曾毅' } });
  fx2.render();
  await fx2.findButton('完成').props.onClick();
  await flushBackgroundAsync();
  assert.equal(patches.length, 1);
  assert.deepEqual([...patches[0].aliases], ['凤凰', '曾毅']);
  assert.equal(fx2.closed(), 1);
  fx2.harness.unmount();
});

test('preview cover omits unsafe fallback and removed member reappears in merge candidates even with stale groupId', async () => {
  const fx = fixture({
    artist: { id: GROUP_ID, name: '凤凰传奇' },
    initialGroup: groupRecord([local, kugou]),
    groupId: GROUP_ID,
    handler: (path, options, state) => {
      if (path.endsWith('/photos') && !options.method) {
        return { revision: 1, managed: true, photo: { url: '/media/artist-photos/g?v=1', source: 'upload' }, mode: 'manual' };
      }
      if (path.includes('artist-groups/candidates?') && !options.method) {
        return { revision: state.revision, candidates: [{ ...kugou, groupId: GROUP_ID }] };
      }
      if (path === `artist-groups/${GROUP_ID}/members/${kugou.id}` && options.method === 'DELETE') {
        const next = groupRecord([local], { name: '凤凰传奇' });
        state.revision = 6;
        state.groups = [next];
        return { revision: 6, dissolved: false, group: next };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  const cover = fx.find(node => node.type === 'cover');
  assert.equal(cover.props.fallback, undefined, 'preview PrivateCoverImage must not bypass auth via fallback={previewSrc}');

  fx.all(node => node.type === 'form').at(-1).props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  fx.render();
  assert.equal(fx.findButton('加入'), undefined, 'linked member hidden while in group');

  fx.findAll?.();
  const removeButtons = fx.all(node => node.type === 'button' && text(node) === '移出');
  await removeButtons[1].props.onClick();
  await flushBackgroundAsync();
  fx.render();
  assert.ok(fx.findButton('加入'), 'removed member reappears using latest links state');
  fx.harness.unmount();
});

test('artist manage photo mutations and upload bind expectedAccountId to the captured dialog session', async () => {
  const fx = fixture({
    sessionValue: { user: { accountId: 'captured-owner', role: 'admin' } },
    handler: (path, options) => {
      if (path === `artists/${bestie.id}/photos` && !options.method) return emptyWorkspace;
      if (path === `artists/${bestie.id}/photos/automatic` && options.method === 'POST') {
        return { outcome: 'no_match', revision: 0, managed: true, photo: null, mode: null };
      }
      return undefined;
    },
  });
  await flushBackgroundAsync();
  fx.render();

  fx.findButton('自动匹配').props.onClick();
  await flushBackgroundAsync();
  const autoCall = fx.calls.find(call => call.path === `artists/${bestie.id}/photos/automatic`);
  assert.equal(autoCall.options.expectedAccountId, 'captured-owner');

  const input = fx.find(node => node.type === 'input' && node.props.type === 'file');
  await input.props.onChange({ target: { files: [{ type: 'image/webp', size: 1024 }], value: 'a.webp' } });
  await flushBackgroundAsync();
  assert.equal(fx.uploads.length, 1);
  assert.equal(fx.uploads[0].options.expectedAccountId, 'captured-owner');
  fx.harness.unmount();
});
