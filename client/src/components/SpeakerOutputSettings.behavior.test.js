import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, createBackgroundScheduler } from '../test/fullscreenBackgroundHarness.js';

const noop = () => {};
const owner = { authenticated: true, user: { accountId: 'A' }, csrfToken: 'csrf-A' };
const device = { id: 'd1', name: 'Living room', hardware: 'L05B', supported: true };
const find = (element, matches) => {
  if (!element || typeof element !== 'object') return undefined;
  if (matches(element)) return element;
  return element.props?.children?.flat(Infinity).map(child => find(child, matches)).find(Boolean);
};
test('player menu opens speaker output without a current song and restores focus when it closes', () => {
  const scheduler = createBackgroundScheduler();
  let focused = 0;
  const icons = Object.fromEntries(['FolderPlus', 'Info', 'Languages', 'Monitor', 'MoreVertical', 'Pencil', 'Puzzle', 'Speaker', 'Star', 'Timer'].map(name => [name, name]));
  const speakerHost = { devices: [device] };
  const harness = createBackgroundModuleHarness({
    file: new URL('./PlayerMoreMenu.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: text => text }, 'lucide-react': icons,
      '../store/useUIStore': { useUIStore: Object.assign(selector => selector({ authSession: owner }), { getState: () => ({ openArtistDrawer: noop }) }), showToast: noop },
      '../store/usePlayerStore': { usePlayerStore: selector => selector({ currentSong: null }) },
      '../utils/musicSource.js': { canReferenceAccountSong: () => true, canUseLocalSongLibrary: () => false },
      '../store/useSleepTimerStore.js': { useSleepTimerStore: select => select({ mode: 'off' }) },
      '../hooks/useFavoriteSongAction.js': { useFavoriteSongAction: () => ({ isFavorite: () => false, pendingSongIds: new Set() }) },
      '../hooks/usePlayerAutoHide.js': { usePlayerInteractionLock: noop },
      '../instance/speakerHost.js': { useNativeSpeakerHost: () => speakerHost },
      '../hooks/usePluginMenu.js': { usePluginMenu: () => ({ entries: [] }) },
      '../hooks/useLyricsFetcher.js': { applyPublishedLyricsToPlayback: noop },
      '../instance/lyrics/playerLyricActions.js': { beginPlayerLyricAction: noop, loadPlayerLyricAction: noop },
      '../instance/lyrics/workspaceApi.js': { createNativeLyricsWorkspaceApi: noop },
      './PlayerModeChoices.jsx': 'modes', './PluginActionDialog.jsx': 'output-dialog',
      './catalog/FloatingTrackMenu.jsx': { __esModule: true, default: 'floating-menu', TrackMenuGroup: 'submenu' },
      './catalog/SongInfoMenuItems.jsx': 'song-info',
    }, globals: { ...scheduler }, nodes: { button: { focus: () => focused++ } },
  });
  let view = harness.render({});
  find(view, element => element.type === 'button').props.onClick();
  view = harness.render({});
  const menu = find(view, element => element.type === 'floating-menu');
  assert.ok(menu);
  assert.doesNotMatch(JSON.stringify(menu), /歌词工具/, 'lyrics actions require a current track');
  const outputEntry = menu.props.children.flat(Infinity).find(entry => entry?.props?.children?.includes('音箱输出'));
  assert.ok(outputEntry, 'the output action exists when no track is selected');
  outputEntry.props.onClick();
  view = harness.render({});
  const dialog = find(view, element => element.props?.host === speakerHost);
  assert.ok(dialog);
  assert.equal(find(view, element => element.type === 'floating-menu'), undefined);
  dialog.props.onClose();
  assert.equal(focused, 1);
  harness.unmount();
});
