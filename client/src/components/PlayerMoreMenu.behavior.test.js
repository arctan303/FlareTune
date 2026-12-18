import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, createBackgroundScheduler } from '../test/fullscreenBackgroundHarness.js';

const noop = () => {};
const owner = { authenticated: true, user: { accountId: 'A' }, csrfToken: 'csrf-A' };
const find = (element, matches) => {
  if (!element || typeof element !== 'object') return undefined;
  if (matches(element)) return element;
  return element.props?.children?.flat(Infinity).map(child => find(child, matches)).find(Boolean);
};
test('player menu still offers player modes and restores focus without a current track', () => {
  const scheduler = createBackgroundScheduler();
  let focused = 0;
  const icons = Object.fromEntries(['FolderPlus', 'Info', 'Languages', 'Monitor', 'MoreVertical', 'Pencil', 'Puzzle', 'Star', 'Timer'].map(name => [name, name]));
  const harness = createBackgroundModuleHarness({
    file: new URL('./PlayerMoreMenu.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: text => text }, 'lucide-react': icons,
      '../store/useUIStore': { useUIStore: Object.assign(selector => selector({ authSession: owner }), { getState: () => ({ openArtistDrawer: noop }) }), showToast: noop },
      '../store/usePlayerStore': { usePlayerStore: selector => selector({ currentSong: null }) },
      '../utils/musicSource.js': { canReferenceAccountSong: () => true, canEditCatalogSong: () => false },
      '../store/useSleepTimerStore.js': { useSleepTimerStore: select => select({ mode: 'off' }) },
      '../hooks/useFavoriteSongAction.js': { useFavoriteSongAction: () => ({ isFavorite: () => false, pendingSongIds: new Set() }) },
      '../hooks/usePlayerAutoHide.js': { usePlayerInteractionLock: noop },
      '../hooks/usePluginMenu.js': { usePluginMenu: () => ({ entries: [] }) },
      '../hooks/useLyricsFetcher.js': { applyPublishedLyricsToPlayback: noop },
      '../instance/lyrics/playerLyricActions.js': { beginPlayerLyricAction: noop, loadPlayerLyricAction: noop },
      '../instance/lyrics/workspaceApi.js': { createNativeLyricsWorkspaceApi: noop },
      './PlayerModeChoices.jsx': 'modes', './PluginActionDialog.jsx': 'output-dialog',
      './catalog/FloatingTrackMenu.jsx': { __esModule: true, default: 'floating-menu', TrackMenuGroup: 'submenu' },
      './catalog/SongInfoMenuItems.jsx': 'song-info',
    }, globals: { ...scheduler }, nodes: { button: { focus: () => focused++ } },
  });
  let view = harness.render({ showPlayerModes: true });
  find(view, element => element.type === 'button').props.onClick();
  view = harness.render({ showPlayerModes: true });
  const menu = find(view, element => element.type === 'floating-menu');
  assert.ok(menu);
  assert.doesNotMatch(JSON.stringify(menu), /歌词工具/, 'lyrics actions require a current track');
  assert.doesNotMatch(JSON.stringify(menu), /音箱输出|小爱/);
  assert.ok(find(menu, element => element.props?.label === '播放器形态'));
  menu.props.onDismiss();
  assert.equal(focused, 1);
  harness.unmount();
});
