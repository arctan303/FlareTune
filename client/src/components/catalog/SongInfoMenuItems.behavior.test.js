import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

function fixture({ resolved = null, resolveError = null } = {}) {
  const opened = [];
  const lookups = [];
  let closeCount = 0;
  const uiState = {
    isFullScreen: true,
    isPlaylistOpen: false,
    setIsFullScreen: value => { uiState.isFullScreen = value; },
    setIsPlaylistOpen: value => { uiState.isPlaylistOpen = value; },
    openArtistDrawer: artist => { opened.push(artist); return true; },
  };
  const useUIStore = selector => selector(uiState);
  useUIStore.getState = () => uiState;
  const harness = createBackgroundModuleHarness({
    file: new URL('./SongInfoMenuItems.jsx', import.meta.url),
    modules: {
      'lucide-react': {
        ChevronLeft: 'icon-left', ChevronRight: 'icon-right', Copy: 'icon-copy', Disc3: 'icon-disc',
        Gauge: 'icon-gauge', Globe: 'icon-globe', HardDrive: 'icon-drive', Hash: 'icon-hash',
        Pencil: 'icon-pencil', UserRound: 'icon-user',
      },
      '../../i18n/index.js': {
        t: value => value, localizeUnknownArtist: value => value, localizeUnknownTitle: value => value,
      },
      '../i18n/index.js': { t: value => value },
      '../../store/useUIStore.js': { useUIStore, showToast: () => {} },
      '../../utils/catalogIdentity.js': { sourceLabel: source => source },
      '../../utils/navigation.js': { formatPath: () => '/artist/x', syncBrowserHistory: () => {} },
      '../../services/catalogRead.js': {
        resolveArtistRouteTarget: async artist => {
          lookups.push({ name: artist.name, options: { source: artist.source || undefined } });
          if (resolveError) throw resolveError;
          return resolved ? { ...artist, ...resolved } : artist;
        },
      },
    },
  });
  const findArtistButton = tree => nodes(tree).find(node => node?.type === 'button' && text(node).startsWith('歌手'));
  return {
    harness, opened, lookups, uiState,
    closed: () => closeCount,
    artistButton: () => findArtistButton(harness.render({ song: fixture.song, closeMenu: () => { closeCount += 1; } })),
    renderSong: song => findArtistButton(harness.render({ song, closeMenu: () => { closeCount += 1; } })),
  };
}

test('song menu resolves a missing kugou artist id before opening and lands on a canonical artist target', async () => {
  const ctx = fixture({ resolved: { id: 'art_kugou_91411', name: 'BESTie', source: 'kugou' } });
  // Fallback text-only artist (no artistId / no artists array) as returned for some kugou search tracks.
  const button = ctx.renderSong({ id: 'trk_kugou_32071497', title: 'BESTie - 연애의 조건', artist: 'BESTie', source: 'kugou' });
  button.props.onClick({ stopPropagation() {} });
  assert.equal(ctx.opened.length, 0, 'opens only after resolution so URL goes straight to the unified id');
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  assert.equal(ctx.lookups.length, 1);
  assert.equal(ctx.lookups[0].name, 'BESTie');
  assert.equal(ctx.lookups[0].options.source, 'kugou');
  assert.equal(ctx.opened.length, 1);
  assert.equal(ctx.opened[0].id, 'art_kugou_91411');
  assert.equal(ctx.opened[0].source, 'kugou');
  assert.equal(ctx.uiState.isFullScreen, false);
  ctx.harness.unmount();
});

test('song menu opens immediately when a unified artist id is already present and falls back on lookup failure', async () => {
  const ctx = fixture();
  // Raw source id in artists[0] is never passed through as an artist route id;
  // a unified song.artistId on the same track is used directly, otherwise name lookup runs.
  const withRawOnly = ctx.renderSong({
    id: 'trk_kugou_0', title: 'Song 0', artist: 'BESTie', source: 'kugou',
    artists: [{ id: '91411', name: 'BESTie' }],
  });
  withRawOnly.props.onClick({ stopPropagation() {} });
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  assert.equal(ctx.lookups.length, 1);

  const withSongArtistId = ctx.renderSong({
    id: 'trk_kugou_1', title: 'Song', artist: 'BESTie', artistId: 'art_kugou_91411', source: 'kugou',
    artists: [{ id: '91411', name: 'BESTie' }],
  });
  withSongArtistId.props.onClick({ stopPropagation() {} });
  assert.equal(ctx.opened.at(-1).id, 'art_kugou_91411');
  assert.equal(ctx.lookups.length, 1);

  const unified = ctx.renderSong({
    id: 'trk_kugou_2', title: 'Song 2', artist: 'BESTie', artistId: 'art_kugou_91411', source: 'kugou',
    artists: [{ id: 'art_kugou_91411', source: 'kugou', name: 'BESTie' }],
  });
  unified.props.onClick({ stopPropagation() {} });
  assert.equal(ctx.opened.at(-1).id, 'art_kugou_91411');
  assert.equal(ctx.lookups.length, 1);

  const failing = fixture({ resolveError: new Error('offline') });
  failing.renderSong({ id: 'trk_kugou_3', artist: 'BESTie', source: 'kugou' }).props.onClick({ stopPropagation() {} });
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  assert.equal(failing.opened.length, 1);
  assert.equal(failing.opened[0].id, undefined);
  failing.harness.unmount();
});

test('group artist on a song never inherits the song fallbackSource', async () => {
  const groupId = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
  const ctx = fixture();
  ctx.renderSong({
    id: 'trk_kugou_9', title: 'Song', artist: '周杰伦', source: 'kugou',
    artists: [{ id: groupId, name: '周杰伦', source: null }],
  }).props.onClick({ stopPropagation() {} });
  assert.equal(ctx.opened.length, 1);
  assert.equal(ctx.opened[0].id, groupId);
  assert.equal(ctx.opened[0].source, null);
  ctx.harness.unmount();
});
