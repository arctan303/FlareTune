import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');
const find = (tree, type) => nodes(tree).find(node => node.type === type);
const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node) === label);
const shared = {
  '../i18n/index.js': { t: key => key, useLocale: () => 'zh' },
  'lucide-react': {},
  './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button' },
  './SettingsEditDialog.jsx': 'dialog', './SettingsSkeleton.jsx': 'skeleton',
  './SettingsReadOnly.jsx': { SettingsInput: 'input', SettingsTextarea: 'textarea' },
  './SelectControl.jsx': 'select', './PrivateCoverImage.jsx': 'image',
  '../constants/language.js': {
    ALL_LANGUAGES: [],
    PRIMARY_LANGUAGES: [{ code: 'zh', label: '中文' }],
    EXTENDED_LANGUAGES: [{ code: 'yue', label: '粤语' }, { code: 'other', label: '其他语言' }],
    getLanguageLabel: value => value,
  },
  '../utils.js': { resolveCoverUrl: url => url },
};

test('one source page lists registered providers, including disabled ones, with configuration on demand', async () => {
  const requests = [];
  const session = { user: { role: 'admin', accountId: 'admin' } };
  let uploads = 0;
  const ui = createBackgroundModuleHarness({
    file: new URL('./CatalogSourcesSettings.jsx', import.meta.url),
    modules: { ...shared,
      '../instance/api.js': { instanceRequest: async (path, options) => {
        requests.push([path, options.expectedAccountId]);
        return { extensions: [
          { id: 'local', kind: 'source', enabled: true, status: 'ready' },
          { id: 'lyrics', kind: 'plugin' },
          { id: 'youtube', kind: 'source', enabled: false },
        ] };
      } },
      './CatalogManagement.jsx': 'catalog', './ExtensionSettings.jsx': 'youtube', './KugouExtensionSettings.jsx': 'kugou', './SettingsSection.jsx': 'section',
    }, globals: { AbortController, AbortSignal },
  });
  let configs = 0;
  let tree = ui.render({ session, onUpload: () => uploads++, onOpenConfig: () => configs++ });
  assert.ok(find(tree, 'skeleton'));
  await flushBackgroundAsync();
  tree = ui.render();
  assert.deepEqual(requests, [['admin/extensions', 'admin']]);
  assert.deepEqual(nodes(tree).filter(node => node.props['aria-pressed'] != null).map(text), ['全部', '本地', 'YouTube Music']);
  assert.equal(find(tree, 'catalog').props.source, 'all');
  assert.equal(find(tree, 'youtube'), undefined);
  button(tree, '上传歌曲').props.onClick();
  assert.equal(uploads, 1);
  button(tree, 'YouTube Music').props.onClick();
  tree = ui.render();
  assert.equal(find(tree, 'catalog').props.source, 'youtube');
  assert.equal(button(tree, '上传歌曲'), undefined);
  button(tree, '来源配置').props.onClick();
  assert.equal(configs, 1);
  button(tree, '本地').props.onClick();
  assert.equal(find(ui.render(), 'catalog').props.source, 'local');
  assert.ok(button(ui.render(), '上传歌曲'));
  ui.unmount();
});

test('source settings registry renders custom panel for registered sources and generic fallback card for unregistered external sources', async () => {
  const session = { user: { role: 'admin', accountId: 'admin' } };
  const ui = createBackgroundModuleHarness({
    file: new URL('./CatalogSourcesSettings.jsx', import.meta.url),
    exportName: 'CatalogSourcesConfig',
    modules: { ...shared,
      '../instance/api.js': { instanceRequest: async () => ({ extensions: [
        { id: 'local', kind: 'source', enabled: true, status: 'ready' },
        { id: 'youtube', kind: 'source', enabled: true, status: 'ready' },
        { id: 'kugou', kind: 'source', enabled: true, status: 'ready' },
        { id: 'mocksrc', kind: 'source', displayName: 'Mock Source', enabled: true, status: 'ready' },
        { id: 'mockoff', kind: 'source', enabled: false, status: 'disabled' },
      ] }) },
      './CatalogManagement.jsx': 'catalog', './ExtensionSettings.jsx': 'youtube-panel', './KugouExtensionSettings.jsx': 'kugou-panel', './SettingsSection.jsx': 'section',
    }, globals: { AbortController, AbortSignal },
  });
  ui.render({ session, onOpenCatalog: () => {} });
  await flushBackgroundAsync();
  const tree = ui.render();
  assert.ok(find(tree, 'youtube-panel'));
  assert.ok(find(tree, 'kugou-panel'));
  const sections = nodes(tree).filter(node => node.type === 'section');
  assert.deepEqual(sections.map(s => [s.props.title, s.props.meta]), [
    ['本地曲库（R2）', '已启用'],
    ['Mock Source', '已启用'],
    ['mockoff', '已停用'],
  ]);
  ui.unmount();
});

test('catalog type stays selected while the provider scope changes, and only local identities are created', () => {
  const ui = createBackgroundModuleHarness({ file: new URL('./CatalogManagement.jsx', import.meta.url),
    modules: { ...shared, './AdminCatalogSection.jsx': 'tracks', './CatalogEntityDialog.jsx': { CatalogEntityDialog: 'entity' },
      './CatalogEntityList.jsx': 'list' }, globals: {} });
  assert.equal(find(ui.render({ source: 'all' }), 'tracks').props.source, 'all');
  button(ui.render(), '歌手').props.onClick();
  let list = find(ui.render(), 'list');
  assert.equal(list.props.kind, 'artists');
  assert.equal(list.props.fixedSource, 'all');
  assert.equal(typeof list.props.onCreate, 'function');
  list = find(ui.render({ source: 'youtube' }), 'list');
  assert.equal(list.props.kind, 'artists');
  assert.equal(list.props.fixedSource, 'youtube');
  assert.equal(list.props.onCreate, null);
  button(ui.render(), '专辑').props.onClick();
  list = find(ui.render(), 'list');
  assert.equal(list.props.kind, 'albums');
  list.props.onSelect({ id: 'alb_youtube_release' });
  assert.equal(find(ui.render(), 'entity').props.id, 'alb_youtube_release');
  ui.unmount();
});

test('album management from an artist scopes the album list and creates albums for that artist', () => {
  const ui = createBackgroundModuleHarness({ file: new URL('./CatalogManagement.jsx', import.meta.url),
    modules: { ...shared, './AdminCatalogSection.jsx': 'tracks', './CatalogEntityDialog.jsx': { CatalogEntityDialog: 'entity' },
      './CatalogEntityList.jsx': 'list' }, globals: {} });
  button(ui.render({ source: 'all' }), '歌手').props.onClick();
  let list = find(ui.render(), 'list');
  assert.equal(typeof list.props.onManageAlbums, 'function');
  list.props.onManageAlbums({ id: 'art_loc_1', name: 'Artist One' });
  list = find(ui.render(), 'list');
  assert.equal(list.props.kind, 'albums');
  assert.equal(list.props.artistId, 'art_loc_1');
  assert.equal(list.props.allowAllAlbums, true);
  list.props.onCreate('New Album');
  const entity = find(ui.render(), 'entity');
  assert.equal(entity.props.kind, 'albums');
  assert.equal(entity.props.initialName, 'New Album');
  assert.equal(entity.props.artistId, 'art_loc_1');
  assert.equal(entity.props.artistName, 'Artist One');
  ui.unmount();
});

function editor(song, save, upload) {
  const saved = [];
  const ui = createBackgroundModuleHarness({ file: new URL('./QuickSongEditDialog.jsx', import.meta.url),
    modules: { ...shared,
      './CatalogSongAssignments.jsx': 'assignments',
      './CatalogEntityList.jsx': 'entity-list',
      '../services/catalogAdminApi.js': {
        getCatalogSong: async () => ({ song }), updateCatalogSong: save, uploadCatalogMedia: upload,
      },
    },
    globals: { requestAnimationFrame() {}, URL: { createObjectURL: () => 'blob:preview', revokeObjectURL() {} } },
  });
  ui.render({ songId: song.id, management: true, onClose() {}, onSaved: result => saved.push(result) });
  return { ...ui, saved, submit: () => find(ui.render(), 'form').props.onSubmit({ preventDefault() {} }) };
}

test('the shared editor keeps external track credits read-only and restores only a custom external cover', async () => {
  const yt = { id: 'trk_youtube_song', source: 'youtube', title: 'Song', version: 58, language: 'en',
    cover_url: '/media/covers/1234.jpg', customCover: true, albumId: 'alb_youtube_release', albumSource: 'youtube' };
  const writes = [];
  const ui = editor(yt, async (id, changes) => {
    writes.push([id, JSON.parse(JSON.stringify(changes))]);
    return { song: { id, ...changes } };
  });
  await flushBackgroundAsync();
  let tree = ui.render();
  assert.equal(nodes(tree).find(node => node.props.type === 'number'), undefined);
  find(tree, 'assignments').props.onChange({ creditedArtists: [{ id: 'art_loc_one' }, { id: 'art_youtube_two' }],
    release: { id: 'alb_loc_other', source: 'local' } });
  find(tree, 'select').props.onChange({ target: { value: 'zh' } });
  nodes(tree).find(node => node.type === 'input' && node.props.required).props.onChange({ target: { value: 'Renamed' } });
  button(tree, '恢复来源封面').props.onClick();
  tree = ui.render();
  assert.equal(find(tree, 'image'), undefined);
  await ui.submit();
  assert.deepEqual(writes, [[yt.id, { title: 'Renamed', language: 'zh', cover_url: null, expectedVersion: yt.version }]]);
  assert.equal(ui.saved.length, 1);
  ui.unmount();
});

test('the shared editor scopes cataloged external album picking to the current credited artist', async () => {
  const yt = { id: 'trk_youtube_song', source: 'youtube', cataloged: true, title: 'Song', version: 58, language: 'en',
    creditedArtists: [{ id: 'art_youtube_UCone', name: 'One', source: 'youtube' }],
    albumId: 'alb_youtube_rel', album: 'Release', albumSource: 'youtube', cover_url: null };
  const writes = [];
  const ui = editor(yt, async (id, changes) => {
    writes.push([id, JSON.parse(JSON.stringify(changes))]);
    return { song: { id, ...changes } };
  });
  await flushBackgroundAsync();
  let tree = ui.render();
  find(tree, 'assignments').props.onOpenPicker({ kind: 'albums', q: 'Release' });
  tree = ui.render();
  let list = find(tree, 'entity-list');
  assert.equal(list.props.kind, 'albums');
  assert.equal(list.props.artistId, 'art_youtube_UCone');
  assert.equal(list.props.allowAllAlbums, true);
  assert.equal(list.props.quickCreate, true);
  list.props.onSelect({ id: 'alb_youtube_other', title: 'Other', source: 'youtube' });
  tree = ui.render();
  assert.equal(find(tree, 'entity-list'), undefined);
  find(tree, 'assignments').props.onOpenPicker({ kind: 'artists', index: 0, q: 'One' });
  tree = ui.render();
  list = find(tree, 'entity-list');
  assert.equal(list.props.kind, 'artists');
  assert.equal(list.props.artistId, '');
  assert.equal(list.props.allowAllAlbums, false);
  list.props.onSelect({ id: 'art_youtube_UCtwo', name: 'Two', source: 'youtube' });
  tree = ui.render();
  await ui.submit();
  assert.deepEqual(writes, [[yt.id, {
    artistIds: ['art_youtube_UCtwo'], albumId: 'alb_youtube_other', expectedVersion: yt.version,
  }]]);
  assert.equal(ui.saved.length, 1);
  ui.unmount();
});

test('an external album cover is not mistaken for a custom cover and save retry reuses one uploaded file', async () => {
  const yt = { id: 'trk_youtube_song', source: 'youtube', title: 'Song', version: 81,
    cover_url: '/media/covers/1234.jpg', customCover: false };
  const uploads = [], writes = [];
  const ui = editor(yt, async (id, changes) => {
    writes.push(JSON.parse(JSON.stringify(changes)));
    if (writes.length === 1) throw new Error('try again');
    return { song: { id, ...changes } };
  }, async (kind, file) => { uploads.push([kind, file]); return { path: 'cover/a.jpg' }; });
  await flushBackgroundAsync();
  const tree = ui.render();
  assert.equal(button(tree, '恢复来源封面'), undefined);
  const file = { name: 'cover.jpg' };
  nodes(tree).find(node => node.props.type === 'file').props.onChange({ target: { files: [file] } });
  await ui.submit();
  assert.ok(text(ui.render()).includes('try again'));
  await ui.submit();
  assert.deepEqual(uploads, [['cover', file]]);
  assert.deepEqual(writes, Array(2).fill({ cover_url: 'cover/a.jpg', expectedVersion: 81 }));
  assert.equal(ui.saved.length, 1);
  ui.unmount();
});

test('browser upload is available without an importer and recovers when every queued duplicate is excluded', async () => {
  const account = { authenticated: true, user: { accountId: 'admin', role: 'admin' }, csrfToken: 'admin-session' };
  const reads = [];
  const ui = createBackgroundModuleHarness({ file: new URL('./AdminSongCreatePage.jsx', import.meta.url),
    modules: { ...shared,
      './PageBackButton.jsx': 'back',
      'react-dom': { createPortal: content => content },
      './SettingsReadOnly.jsx': { SettingsInput: 'input', useSettingsReadOnly: () => false },
      '../store/useUIStore.js': { useUIStore: { getState: () => ({ authSession: account }), subscribe: () => () => {} } },
      '../hooks/usePageActivity.js': { usePageActivity: () => true },
      '../hooks/useModalFocus.js': { useModalFocus() {} },
      '../utils/songLanguageSuggestion.js': { suggestSongLanguage: () => ({ code: '' }) },
      '../utils/songDuplicateCheck.js': {
        findCatalogDuplicates: async (draft, listSongs) => (await listSongs({ q: draft.title })).songs,
        findQueueDuplicates: () => [], duplicateReviewSignature: JSON.stringify,
      },
      '../services/catalogAdminApi.js': { listCatalogSongs: async ({ q }) => {
        reads.push(q);
        return { songs: [{ id: 'trk_loc_' + q, source: 'catalog', title: q }] };
      } },
    }, globals: { AbortController, DOMException, crypto },
  });
  let back = false;
  const tree = ui.render({ onBack: () => { back = true; } });
  assert.equal(find(tree, 'back').props.label, '曲库管理');
  assert.ok(button(tree, '选择音频文件'));
  assert.equal(nodes(tree).some(node => node.props['aria-pressed'] != null), false);
  const picker = nodes(tree).find(node => node.type === 'input' && node.props.type === 'file');
  picker.props.onChange({ target: { files: Array.from({ length: 21 }, (_, index) =>
    new File(['audio'], 'file-' + index + '.mp3', { type: 'audio/mpeg' })) } });
  await flushBackgroundAsync();
  let queue = ui.render();
  assert.equal(nodes(queue).filter(node => node.type === 'article').length, 20);
  assert.equal(reads.length, 20);
  assert.ok(text(queue).includes('清单最多放入 20 首歌曲'));
  nodes(queue).find(node => node.props['aria-label'] === '筛选预览歌曲').props.onChange({ target: { value: 'file-19.mp3' } });
  queue = ui.render();
  assert.equal(nodes(queue).filter(node => node.type === 'article').length, 1);
  const exclude = button(queue, '排除重复');
  assert.equal(exclude.props.disabled, false);
  exclude.props.onClick();
  const empty = ui.render();
  assert.equal(nodes(empty).some(node => node.type === 'article'), false);
  assert.equal(nodes(empty).find(node => node.props.hidden != null).props.hidden, false);
  find(empty, 'back').props.onClick();
  assert.equal(back, true);
  ui.unmount();
});

test('SelectControl preserves optgroup headers while keeping flat option indices and disabled inheritance', () => {
  const ui = createBackgroundModuleHarness({
    file: new URL('./SelectControl.jsx', import.meta.url),
    exportName: 'parseSelectItems',
    modules: {
      'react-dom': { createPortal: (node) => node },
      'lucide-react': { Check: 'check', ChevronDown: 'down' },
      './SettingsReadOnly.jsx': { useSettingsReadOnly: () => false },
    },
    globals: {},
  });
  const el = (type, props) => ({ type, props });
  const { items, options } = ui.render([
    el('option', { value: '', children: '未设置' }),
    el('optgroup', { label: '常用语种', children: [el('option', { value: 'zh', children: '中文' })] }),
    el('optgroup', { label: '空分组', children: [] }),
    el('optgroup', { label: '其他语种', disabled: true, children: [el('option', { value: 'yue', children: '粤语' })] }),
  ]);
  assert.deepEqual(
    Array.from(items.filter((item) => item.kind === 'group'), (item) => item.label),
    ['常用语种', '其他语种'],
  );
  assert.deepEqual(
    Array.from(items.filter((item) => item.kind === 'option'), (item) => ({ index: item.index, value: item.option.value, disabled: item.option.disabled })),
    [
      { index: 0, value: '', disabled: false },
      { index: 1, value: 'zh', disabled: false },
      { index: 2, value: 'yue', disabled: true },
    ],
  );
  assert.deepEqual(Array.from(options, (o) => o.value), ['', 'zh', 'yue']);
  ui.unmount();
});
