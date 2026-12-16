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
  const icons = new Proxy({}, { get: () => 'icon' });
  const harness = createBackgroundModuleHarness({
    file: new URL('./SettingsView.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { setUiLanguage: async () => true, t: (v) => v, useLocale: () => 'zh' },
      'lucide-react': icons,
      '../utils/navigation.js': {
        formatPath: (route) => route.page === 'catalog' ? '/catalog' : `/settings/${route.section}`,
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
      '../store/usePlayerStore.js': { usePlayerStore: (sel) => sel({ currentSong: null }) },
      '../constants/playerModes.js': { AVAILABLE_PLAYER_MODES: [], PLAYER_MODE_META: {} },
      '../utils.js': { resolveCoverUrl: (v) => v },
      './AccountSettings.jsx': 'account-settings',
      './ListeningPreferences.jsx': { default: 'listening-preferences', ListeningPreferenceRows: 'listening-preference-rows' },
      './LanguagePicker.jsx': 'language-picker',
      './SelectControl.jsx': 'select-control',
      './PrivateCoverImage.jsx': 'private-cover',
      './SettingsSection.jsx': { default: 'settings-section', SettingsGroup: 'settings-group' },
      './SettingsEditDialog.jsx': 'settings-dialog',
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button' },
      './SettingsSkeleton.jsx': 'skeleton',
      './AdminView.jsx': 'admin-view',
      './CatalogSourcesSettings.jsx': { default: 'extension-settings', CatalogSourcesConfig: 'extension-settings' },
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
  for (const section of ['admin-catalog', 'admin-lyric-sources', 'admin-ai-plans', 'admin-ai', 'admin-lyrics', 'admin-extensions', 'admin-system', 'admin-add-song', 'admin-accounts']) {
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

test('SettingsView redirects legacy connections to personal and mounts unified services for admins', () => {
  const member = renderSettingsHarness('member');
  const connTree = member.harness.render({ route: { type: 'page', page: 'settings', section: 'connections' }, section: 'connections' });
  assert.equal(flatten(connTree).some((n) => n.type === 'account-settings'), true);
  member.harness.unmount();

  const admin = renderSettingsHarness('admin');
  const servicesTree = admin.harness.render({ route: { type: 'page', page: 'settings', section: 'admin-services' }, section: 'admin-services' });
  assert.equal(flatten(servicesTree).some((n) => n.type === 'native-ai-settings'), true);
  assert.equal(flatten(servicesTree).some((n) => n.type === 'extension-settings'), true);
  flatten(servicesTree).find(n => n.type === 'native-ai-settings').props.onManage();
  assert.equal(admin.synced.at(-1).path, '/settings/admin-ai-plans');
  const sources = flatten(servicesTree).find(n => n.type === 'extension-settings');
  sources.props.onOpenCatalog();
  assert.equal(admin.synced.at(-1).path, '/settings/admin-catalog');
  admin.harness.unmount();
});

test('usePlayHistoryStore records all four categories and clears everything on account switch', () => {
  const store = usePlayHistoryStore.getState();
  store.setSubject('account-a');
  const song = { id: 's1', title: 'Song 1', artist: 'Artist A' };
  const play = (eventId, origin) => store.recordQualifiedPlay('account-a', {
    event_id: eventId, song_id: song.id, played_at: Date.now(), mode: 'manual', originKind: origin.kind, originId: origin.id,
  }, song, origin);
  play('artist-play', { id: 'a1', kind: 'artist', name: 'Artist A' });
  play('playlist-play', { id: 'pl-1', kind: 'playlist', source: 'member', title: 'Small list' });
  store.recordPastQueue({ songs: [{ id: 's1', title: 'Song 1', artist: 'Artist A' }], currentSong: { id: 's1', title: 'Song 1' } });

  let state = usePlayHistoryStore.getState();
  assert.equal(state.history.length, 1);
  assert.equal(state.artistHistory.length, 1);
  assert.equal(state.collectionHistory.length, 1);
  assert.equal(state.collectionHistory[0].source, 'member');
  assert.equal(state.pastQueues.length, 1);

  assert.equal(state.history[0].playCount, 2);

  state.setSubject('account-b');
  state = usePlayHistoryStore.getState();
  assert.equal(state.subject, 'account-b');
  assert.equal(state.history.length, 0);
  assert.equal(state.artistHistory.length, 0);
  assert.equal(state.collectionHistory.length, 0);
  assert.equal(state.pastQueues.length, 0);
});
