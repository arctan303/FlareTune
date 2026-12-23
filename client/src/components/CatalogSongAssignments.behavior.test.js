import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');
const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node) === label);

function load() {
  const changes = [];
  const ui = createBackgroundModuleHarness({
    file: new URL('./CatalogSongAssignments.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: value => value },
      'lucide-react': { ArrowUp: 'icon-up', X: 'icon-x' },
      './CatalogEntityDialog.jsx': { CatalogPicker: 'picker' },
      './CatalogEntityList.jsx': { CatalogIdentity: 'identity' },
      './SettingsControls.jsx': { SettingsButton: 'button' },
      '../utils/musicSource.js': { isLocalCatalogSong: song => song?.source === 'local' },
      '../utils/catalogIdentity.js': { entityName: item => item?.name || item?.title || '' },
    },
    globals: {},
  });
  return { ...ui, changes };
}

const draftOf = () => ({
  creditedArtists: [{ id: 'art_youtube_UCone', name: 'One', source: 'youtube' }],
  release: { id: 'alb_youtube_rel', title: 'Release', source: 'youtube' },
});

test('cataloged external tracks open the shared picker with artist-scoped albums and all-albums toggle', () => {
  const ui = load();
  const song = { id: 'trk_youtube_aBcDefGhijk', source: 'youtube', cataloged: true, artist: 'One', album: 'Release' };
  let tree = ui.render({ song, draft: draftOf(), onChange: patch => ui.changes.push(patch) });
  assert.ok(button(tree, '添加歌手'));
  button(tree, '选择专辑').props.onClick();
  tree = ui.render();
  const picker = nodes(tree).find(node => node.type === 'picker');
  assert.equal(picker.props.kind, 'albums');
  assert.equal(picker.props.artistId, 'art_youtube_UCone');
  assert.equal(picker.props.artistName, 'One');
  assert.equal(picker.props.allowAllAlbums, true);
  assert.equal(picker.props.source, '');
  const album = { id: 'alb_loc_new', title: 'New album', source: 'local' };
  picker.props.onSelect(album);
  assert.deepEqual(JSON.parse(JSON.stringify(ui.changes[0])), { release: { id: 'alb_loc_new', title: 'New album', source: 'local' } });
  assert.equal(nodes(ui.render()).some(node => node.type === 'picker'), false);
  ui.unmount();
});

test('unadmitted external tracks keep credits read-only without opening the entity picker', () => {
  const ui = load();
  const song = { id: 'trk_youtube_aBcDefGhijk', source: 'youtube', artist: 'One', album: 'Release' };
  const tree = ui.render({ song, draft: draftOf(), onChange: patch => ui.changes.push(patch) });
  assert.equal(button(tree, '添加歌手'), undefined);
  assert.equal(button(tree, '选择专辑'), undefined);
  assert.equal(nodes(tree).some(node => node.type === 'picker'), false);
  ui.unmount();
});

test('local tracks replace unlinked guest credits in place and clear the album link', () => {
  const ui = load();
  const song = { id: 'trk_loc_1', source: 'local', artist: 'One / Guest', album: 'Release' };
  const draft = { creditedArtists: [{ id: 'art_youtube_UCone', name: 'One' }, { keepIndex: 1, name: 'Guest' }],
    release: { id: 'alb_youtube_rel', title: 'Release', source: 'youtube' } };
  let tree = ui.render({ song, draft, onChange: patch => ui.changes.push(patch) });
  button(tree, '添加歌手').props.onClick();
  tree = ui.render();
  const picker = nodes(tree).find(node => node.type === 'picker');
  assert.equal(picker.props.kind, 'artists');
  assert.deepEqual(JSON.parse(JSON.stringify(picker.props.excluded.filter(Boolean))), ['art_youtube_UCone']);
  const replacement = { id: 'art_loc_two', name: 'Two', source: 'local' };
  picker.props.onSelect(replacement);
  assert.deepEqual(JSON.parse(JSON.stringify(ui.changes[0].creditedArtists.map(item => item.id ?? item.name))),
    ['art_youtube_UCone', 'Guest', 'art_loc_two']);
  tree = ui.render();
  const clear = nodes(tree).find(node => node.type === 'button' && node.props['aria-label'] === '移除专辑关联');
  clear.props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.changes[1])), { release: null });
  ui.unmount();
});
