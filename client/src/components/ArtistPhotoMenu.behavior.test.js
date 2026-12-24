import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';
import { libraryItemKey } from '../personalLibrary.js';

const artist = { id: 'art_kugou_91411', name: 'BESTie', source: 'kugou' };
const session = { user: { accountId: 'member' }, csrfToken: 'csrf' };
const text = node => typeof node === 'string' ? node
  : (node?.props?.children || []).flat(Infinity).filter(child => child != null).map(text).join('');

function createMenu({ libraryState = {}, libraryRef = null, photo = artist, linkArtist, group = null, groupId = null, sessionValue = session, groupSaved, groupDissolved, linksSaved, extraItems = [] } = {}) {
  const toasts = [];
  const harness = createBackgroundModuleHarness({ file: new URL('./ArtistPhotoMenu.jsx', import.meta.url),
    modules: {
      'lucide-react': { Ellipsis: 'ellipsis-icon', UserCog: 'user-cog-icon' },
      '../i18n/index.js': { t: value => value },
      '../personalLibrary.js': { libraryItemKey, usePersonalLibrary: () => libraryState,
        personalLibraryStore: { getState: () => ({ subject: 'member' }) } },
      '../store/useUIStore.js': { showToast: value => toasts.push(value) },
      '../utils/playerMenuKeyboard.js': { handlePlayerMenuKeyDown() {} },
      '../utils/musicSource.js': { isGroupArtistId: id => String(id || '').startsWith('art_grp_') },
      './ArtistManageDialog.jsx': 'artist-manage-dialog',
      './catalog/FloatingTrackMenu.jsx': 'floating-menu',
    }, globals: { AbortController }, nodes: { button: { focus() {} } },
  });
  const render = () => harness.render({
    artist: photo, libraryRef, session: sessionValue, linkArtist, group, groupId, extraItems,
    onArtistLinksSaved: () => linksSaved?.(),
    ...(groupSaved && { onGroupSaved: () => groupSaved() }),
    ...(groupDissolved && { onGroupDissolved: members => groupDissolved(members) }),
  });
  const open = () => {
    render().props.children[0].props.onClick();
    return render().props.children[1].props.children.flat(Infinity).filter(Boolean);
  };
  return { harness, render, open, toasts };
}

test('artist menu collapses photo, rename and merge actions into one labelled 歌手管理 item with an icon', () => {
  const fixture = createMenu({
    canManagePhotos: false,
    extraItems: [{ key: 'shuffle', label: '随机播放', icon: 'shuffle-icon', onClick() {} }],
  });
  const menu = fixture.open().filter(node => node.type === 'button');
  assert.deepEqual(menu.map(text), ['随机播放', '歌手管理']);
  const manage = menu[1];
  const children = manage.props.children.flat(Infinity).filter(Boolean);
  assert.equal(children[0].type, 'user-cog-icon');
  assert.equal(children[0].props.size, 16);
  manage.props.onClick();
  const dialog = fixture.render().props.children[2];
  assert.equal(dialog.type, 'artist-manage-dialog');
  assert.equal(dialog.props.artist, artist);
  fixture.harness.unmount();
});

test('menu keeps library pinning and legacy extra items while hiding management when signed out', async () => {
  const libraryRef = { kind: 'artist', source: 'kugou', id: 'art_kugou_91411' };
  const writes = [];
  const libraryState = { data: { items: [] }, async save(body, actor) {
    writes.push({ body, actor });
    libraryState.data.items = body.action === 'add' ? [body.item] : [];
  } };
  const fixture = createMenu({ libraryState, libraryRef });
  let menu = fixture.open().filter(node => node.type === 'button');
  assert.deepEqual(menu.map(text), ['加入资料库', '歌手管理']);
  await menu[0].props.onClick();
  menu = fixture.open().filter(node => node.type === 'button');
  assert.deepEqual(menu.map(text), ['从资料库移除', '歌手管理']);
  assert.equal(writes[0].body.action, 'add');
  fixture.harness.unmount();

  const signedOut = createMenu({ sessionValue: { user: {} }, extraItems: [{ key: 'play', label: '播放全部' }] });
  const guestButtons = signedOut.open().filter(node => node.type === 'button');
  assert.deepEqual(guestButtons.map(text), ['播放全部']);
  signedOut.harness.unmount();
});

test('manage dialog stays open on merge update and closes on group dissolve', () => {
  const linkArtist = { id: 'art_kugou_91411', name: 'BESTie' };
  const dissolvedIds = [];
  const saved = [];
  const fixture = createMenu({
    linkArtist,
    linksSaved: () => saved.push(1),
    groupDissolved: members => dissolvedIds.push(members.map(m => m.id)),
  });
  const option = fixture.open().filter(node => node.type === 'button').at(-1);
  option.props.onClick();
  const editor = fixture.render().props.children[2];
  assert.equal(editor.type, 'artist-manage-dialog');
  editor.props.onUpdated({ justMerged: true, group: { id: 'art_grp_1' } });
  assert.deepEqual(saved, [1]);
  assert.deepEqual(fixture.toasts, ['歌手已合并。']);
  assert.equal(fixture.render().props.children[2].type, 'artist-manage-dialog');

  fixture.render().props.children[2].props.onClose();
  assert.equal(fixture.render().props.children[2], false);
  fixture.open().filter(node => node.type === 'button').at(-1).props.onClick();
  fixture.render().props.children[2].props.onDissolved([{ id: 'art_kugou_91411' }]);
  assert.deepEqual(dissolvedIds, [['art_kugou_91411']]);
  assert.equal(fixture.render().props.children[2], false);
  fixture.harness.unmount();
});

test('group artist passes group id and groupId through to the dialog', () => {
  const groupId = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
  const group = { id: groupId, name: '凤凰传奇', members: [{ id: 'art_loc_1' }] };
  const fixture = createMenu({ photo: { id: groupId, name: '凤凰传奇' }, group, groupId });
  fixture.open().filter(node => node.type === 'button').at(-1).props.onClick();
  const dialog = fixture.render().props.children[2];
  assert.equal(dialog.type, 'artist-manage-dialog');
  assert.equal(dialog.props.groupId, groupId);
  assert.equal(dialog.props.group.id, groupId);
  fixture.harness.unmount();
});

test('legacy ArtistPhotoSettings aborts pending saves when unmounted', async () => {
  const saved = [];
  let finishSave, saveSignal;
  const harness = createBackgroundModuleHarness({ file: new URL('./ArtistPhotoSettings.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: value => value },
      '../instance/api.js': { async instanceRequest(path, options) {
        if (path.endsWith('/candidates')) return { candidates: [{ id: 'photo-one' }] };
        if (options.method !== 'PUT') return { revision: 0, photos: [] };
        saveSignal = options.signal;
        return new Promise(resolve => { finishSave = resolve; });
      } },
      '../services/runtimeFetch.js': {}, '../services/imageProcessing.js': {},
      './SettingsEditDialog.jsx': 'dialog', './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button' },
      './ArtistPhotoCredit.jsx': 'credit',
    }, globals: { AbortController },
  });
  const descendants = node => node && typeof node === 'object'
    ? [node, ...(node.props?.children || []).flat(Infinity).flatMap(descendants)] : [];
  harness.render({ artist, session, onSaved: value => saved.push(value) });
  await flushBackgroundAsync();
  descendants(harness.render()).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  descendants(harness.render()).find(node => node.props.type === 'radio').props.onChange();
  descendants(harness.render()).find(node => node.props.variant === 'primary').props.onClick();
  harness.unmount();
  assert.equal(saveSignal.aborted, true);
  finishSave({ revision: 1, photos: [{ url: '/artist-one.png' }] });
  await flushBackgroundAsync();
  assert.deepEqual(saved, []);
});
