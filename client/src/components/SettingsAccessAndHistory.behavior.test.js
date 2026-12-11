import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';
import { usePlayHistoryStore } from '../store/usePlayHistoryStore.js';

const flatten = (tree) => (tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children, tree.props?.action].flat(Infinity).flatMap(flatten)]
  : []);

function renderSettingsHarness(role = 'member') {
  const synced = [];
  const authSession = { authenticated: true, user: { accountId: 'acc-1', role, uiLanguage: 'zh' }, csrfToken: 'csrf-1' };
  const wallpaper = {
    enabled: false, imageStatus: 'idle', setImageStatus() {}, toggleEnabled() {},
    activeSource: 'preset', activePresetId: 'p1', customUrl: '', hasLocalImage: false,
    localImageName: '', localImageUrl: '', localImagePersistence: 'durable',
    setPreset() {}, setCustomUrl() {}, setLocalImage: async () => ({ ok: true }),
    removeLocalImage: async () => ({ ok: true }), setActiveSource() {},
    blur: 0, setBlur() {}, opacity: 0, setOpacity() {}, brightness: 100, setBrightness() {},
    resetDefaults() {}, cardBlur: 0, setCardBlur() {}, cardSaturate: 100, setCardSaturate() {},
    cardOpacity: 100, setCardOpacity() {}, setCardGlassPreset() {}, resetCardGlassDefaults() {},
  };
  const icons = new Proxy({}, { get: () => 'icon' });
  const harness = createBackgroundModuleHarness({
    file: new URL('./SettingsView.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { setUiLanguage: async () => true, t: (v) => v, useLocale: () => 'zh' },
      'lucide-react': icons,
      '../utils/navigation.js': {
        formatPath: (route) => `/settings/${route.section}`,
        syncBrowserHistory: (path, options) => synced.push({ path, options }),
      },
      '../store/useUIStore.js': {
        useUIStore: Object.assign(
          (sel) => sel({ playerMode: 'classic', setPlayerMode() {}, authSession, setAuthSession() {} }),
          { getState: () => ({ authSession }) },
        ),
        showToast() {},
      },
      '../instance/api.js': { instanceRequest: async () => ({}), updateOwnUiLanguage: async () => ({}) },
      '../hooks/useSettingsResource.js': { useSettingsResource: () => ({ data: null, loading: false, error: null, refresh: async () => {} }) },
      '../store/useWallpaperStore.js': { useWallpaperStore: (sel) => sel(wallpaper) },
      '../store/usePlayerStore.js': { usePlayerStore: (sel) => sel({ currentSong: null }) },
      '../constants/wallpaperPresets.js': {
        WALLPAPER_PRESETS: [],
        WALLPAPER_LIMITS: { blur: { min: 0, max: 10, step: 1 }, opacity: { min: 0, max: 100, step: 1 }, brightness: { min: 0, max: 100, step: 1, default: 100 } },
        CARD_GLASS_LIMITS: { blur: { min: 0, max: 10, step: 1, default: 0 }, opacity: { min: 0, max: 100, step: 1, default: 100 }, saturate: { min: 0, max: 200, step: 1, default: 100 } },
        CARD_GLASS_PRESETS: [],
      },
      '../constants/playerModes.js': { AVAILABLE_PLAYER_MODES: [], PLAYER_MODE_META: {} },
      '../utils.js': { resolveCoverUrl: (v) => v },
      './AccountSettings.jsx': 'account-settings',
      './ConnectionsSettings.jsx': 'connections-settings',
      './ListeningPreferences.jsx': 'listening-preferences',
      './LanguagePicker.jsx': 'language-picker',
      './PrivateCoverImage.jsx': 'private-cover',
      './SettingsSection.jsx': 'settings-section',
      './SettingsEditDialog.jsx': 'settings-dialog',
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button' },
      './SettingsSkeleton.jsx': 'skeleton',
      './AdminView.jsx': 'admin-view',
      './ExtensionSettings.jsx': 'extension-settings',
      './LyricTranslationLanguageSettings.jsx': 'lyric-lang-settings',
      './LyricWorkbenchSettings.jsx': 'lyric-workbench-settings',
      './NativeAiSettings.jsx': 'native-ai-settings',
    },
    globals: { window: { location: { pathname: '/settings/features/ai' } } },
  });
  return { harness, synced };
}

test('SettingsView blocks non-admin users from admin feature and site sections and normalizes URL', () => {
  const { harness, synced } = renderSettingsHarness('member');
  for (const section of ['admin-ai', 'admin-lyrics', 'admin-extensions', 'admin-system', 'admin-catalog', 'admin-accounts']) {
    const tree = harness.render({ route: { type: 'page', page: 'settings', section }, section });
    const types = flatten(tree).map((n) => n.type);
    assert.equal(types.includes('native-ai-settings'), false);
    assert.equal(types.includes('extension-settings'), false);
    assert.equal(types.includes('lyric-workbench-settings'), false);
    assert.equal(types.includes('admin-view'), false);
    assert.equal(types.includes('language-picker'), true, `member requesting ${section} falls back to appearance`);
  }
  assert.ok(synced.some((entry) => entry.path === '/settings/appearance' && entry.options?.replace === true));
  harness.unmount();
});

test('SettingsView mounts connections for members and dedicated feature views for admins', () => {
  const member = renderSettingsHarness('member');
  const connTree = member.harness.render({ route: { type: 'page', page: 'settings', section: 'connections' }, section: 'connections' });
  assert.equal(flatten(connTree).some((n) => n.type === 'connections-settings'), true);
  member.harness.unmount();

  const admin = renderSettingsHarness('admin');
  const aiTree = admin.harness.render({ route: { type: 'page', page: 'settings', section: 'admin-ai' }, section: 'admin-ai' });
  assert.equal(flatten(aiTree).some((n) => n.type === 'native-ai-settings'), true);
  const extTree = admin.harness.render({ route: { type: 'page', page: 'settings', section: 'admin-extensions' }, section: 'admin-extensions' });
  assert.equal(flatten(extTree).some((n) => n.type === 'extension-settings'), true);
  admin.harness.unmount();
});

test('usePlayHistoryStore records all four categories and clears everything on account switch', () => {
  const store = usePlayHistoryStore.getState();
  store.setSubject('account-a');
  store.addSong({ id: 's1', title: 'Song 1', artist: 'Artist A' });
  store.recordArtistVisit({ id: 'a1', name: 'Artist A' });
  store.recordCollectionPlay({ id: 'pl-1', kind: 'playlist', source: 'system', title: 'System List', songCount: 3 });
  store.recordPastQueue({ songs: [{ id: 's1', title: 'Song 1', artist: 'Artist A' }], currentSong: { id: 's1', title: 'Song 1' } });

  let state = usePlayHistoryStore.getState();
  assert.equal(state.history.length, 1);
  assert.equal(state.artistHistory.length, 1);
  assert.equal(state.collectionHistory.length, 1);
  assert.equal(state.collectionHistory[0].source, 'system');
  assert.equal(state.pastQueues.length, 1);

  state.removeSongs(['s1']);
  assert.equal(usePlayHistoryStore.getState().history.length, 0);

  state.setSubject('account-b');
  state = usePlayHistoryStore.getState();
  assert.equal(state.subject, 'account-b');
  assert.equal(state.history.length, 0);
  assert.equal(state.artistHistory.length, 0);
  assert.equal(state.collectionHistory.length, 0);
  assert.equal(state.pastQueues.length, 0);
});
