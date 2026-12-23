import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';
import { libraryItemKey } from '../personalLibrary.js';

const artist = { id: 'local-14', name: 'Artist' };
const session = { user: { accountId: 'member' }, csrfToken: 'csrf' };

function createMenu(instanceRequest, { libraryState = {}, libraryRef = null, photo = artist, linkArtist, canManagePhotos } = {}) {
  const toasts = [];
  const saved = [];
  const linksSaved = [];
  const harness = createBackgroundModuleHarness({ file: new URL('./ArtistPhotoMenu.jsx', import.meta.url),
    modules: {
      'lucide-react': { Ellipsis: 'ellipsis', Loader2: 'loader' },
      '../i18n/index.js': { t: value => value },
      '../instance/api.js': { instanceRequest },
      '../personalLibrary.js': { libraryItemKey, usePersonalLibrary: () => libraryState,
        personalLibraryStore: { getState: () => ({ subject: 'member' }) } },
      '../store/useUIStore.js': { showToast: value => toasts.push(value) },
      '../utils/playerMenuKeyboard.js': { handlePlayerMenuKeyDown() {} },
      './ArtistPhotoSettings.jsx': 'manual-editor', './ArtistLinkDialog.jsx': 'artist-link-dialog',
      './ArtistGroupDialog.jsx': 'artist-group-dialog',
      './CatalogEntityDialog.jsx': { CatalogEntityDialog: 'catalog-entity-dialog' },
      './catalog/FloatingTrackMenu.jsx': 'floating-menu',
    }, globals: { AbortController }, nodes: { button: { focus() {} } },
  });
  const render = () => harness.render({ artist: photo, libraryRef, session, canManagePhotos, linkArtist,
    onSaved: value => saved.push(value), ...(linkArtist && { onArtistLinksSaved: () => linksSaved.push(true) }) });
  const open = () => {
    render().props.children[0].props.onClick();
    return Array.from(render().props.children[1].props.children).filter(Boolean);
  };
  return { harness, render, open, toasts, saved, linksSaved };
}

test('artist photo menu offers automatic and manual replacement, and closing the manual draft writes nothing', () => {
  const fixture = createMenu(() => assert.fail('closing a draft must not call an automatic mutation'));
  const menu = fixture.open();
  assert.deepEqual(menu.map(option => option.props.children.join('')), ['自动', '手动替换']);
  menu[1].props.onClick();
  const editor = fixture.render().props.children[2];
  assert.equal(editor.type, 'manual-editor');
  assert.equal(editor.props.artist.id, artist.id);
  editor.props.onClose();
  assert.equal(fixture.render().props.children[2], false);
  assert.deepEqual(fixture.saved, []);
  fixture.harness.unmount();
});

test('a normal member can request automatic selection without replacing the current photo on a miss', async () => {
  const calls = [];
  const fixture = createMenu(async (path, options) => {
    calls.push({ path, options });
    return calls.length === 1 ? { revision: 7 } : { revision: 7, outcome: 'no_match' };
  });
  await fixture.open()[0].props.onClick();
  assert.deepEqual(calls.map(({ path }) => path), ['artists/local-14/photos', 'artists/local-14/photos/automatic']);
  assert.equal(calls[1].options.expectedAccountId, 'member');
  assert.equal(calls[1].options.method, 'POST');
  assert.equal(calls[1].options.body.expectedRevision, 7);
  assert.deepEqual(fixture.saved, []);
  assert.deepEqual(fixture.toasts, ['没有找到合适的高清横图。']);
  fixture.harness.unmount();
});

test('a saved entity toggles its own library reference in the same menu without using artist photo actions', async () => {
  const writes = [];
  const libraryRef = { kind: 'artist', source: 'youtube', id: 'art_youtube_UCfixture' };
  const libraryState = { data: { items: [] }, async save(body, actor) {
    writes.push({ body, actor });
    libraryState.data.items = body.action === 'add' ? [body.item] : [];
  } };
  const fixture = createMenu(() => assert.fail('pinning is not a photo action'), { libraryState, libraryRef, photo: null });
  let menu = fixture.open();
  assert.deepEqual(menu.map(option => option.props.children.join('')), ['加入资料库']);
  await menu[0].props.onClick();
  menu = fixture.open();
  assert.deepEqual(menu.map(option => option.props.children.join('')), ['从资料库移除']);
  await menu[0].props.onClick();
  assert.deepEqual(writes.map(({ body }) => body.action), ['add', 'remove']);
  assert.ok(writes.every(({ body, actor }) => body.item === libraryRef && actor === session));
  assert.deepEqual(fixture.toasts, ['已加入资料库', '已从资料库移除']);
  fixture.harness.unmount();
});

test('a signed-in member can use the artist merge dialog even when there is no photo editor', () => {
  const linkArtist = { id: 'art_youtube_UCfixture', name: 'Artist', source: 'youtube' };
  const fixture = createMenu(() => assert.fail('opening the menu must not write'), { linkArtist, canManagePhotos: false });
  const [option] = fixture.open();
  assert.deepEqual(option.props.children, ['合并同一歌手']);
  option.props.onClick();
  const editor = fixture.render().props.children[3];
  assert.equal(editor.type, 'artist-link-dialog');
  assert.equal(editor.props.artist, linkArtist);
  editor.props.onSaved(false);
  assert.deepEqual(fixture.linksSaved, [true]);
  assert.deepEqual(fixture.toasts, ['歌手已合并。']);
  assert.equal(fixture.render().props.children[3], false);
  fixture.harness.unmount();
});

test('a pending manual save cannot update the next artist after leaving the editor', async () => {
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
