import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' ? tree
  : [tree?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');
const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node) === label);

function loadList({ data = { albums: [], artists: [] } } = {}) {
  const listCalls = [];
  const created = [];
  const ui = createBackgroundModuleHarness({
    file: new URL('./CatalogEntityList.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: value => value },
      'lucide-react': { ChevronLeft: 'icon-left', ChevronRight: 'icon-right', Disc3: 'icon-disc',
        Plus: 'icon-plus', Search: 'icon-search', UserRound: 'icon-user' },
      '../services/catalogAdminApi.js': {
        listCatalogEntities: async (kind, query) => {
          listCalls.push({ kind, q: query.q, source: query.source, artistId: query.artistId, limit: query.limit, offset: query.offset });
          return data;
        },
        createCatalogEntity: async (kind, payload) => {
          created.push({ kind, payload: JSON.parse(JSON.stringify(payload)) });
          return { id: 'created-id', ...payload };
        },
      },
      '../hooks/useSettingsResource.js': { useSettingsResource: load => {
        void load();
        return { data, loading: false, error: null, refresh: async () => {} };
      } },
      '../utils.js': { resolveCoverUrl: value => value },
      '../utils/catalogIdentity.js': {
        entityName: item => item.displayName || item.name || item.title || '',
        identitySummary: () => '', sourceLabel: id => id,
      },
      './PrivateCoverImage.jsx': 'image',
      './SettingsControls.jsx': { SettingsActions: 'div', SettingsButton: 'button' },
      './SettingsReadOnly.jsx': { SettingsInput: 'input' },
      './SelectControl.jsx': 'select',
      './SettingsSkeleton.jsx': 'skeleton',
    },
    globals: {},
  });
  return { ...ui, listCalls, created };
}

test('album lists scope to an artist, support creating in place and toggle all albums', async () => {
  const ui = loadList();
  let tree = ui.render({ kind: 'albums', artistId: 'art_loc_1', allowAllAlbums: true, quickCreate: true });
  assert.deepEqual(ui.listCalls.at(-1), { kind: 'albums', q: '', source: '', artistId: 'art_loc_1', limit: 40, offset: 0 });
  button(tree, '在此歌手下新建专辑').props.onClick();
  tree = ui.render();
  const createForm = nodes(tree).filter(node => node.type === 'form')
    .find(form => nodes(form).some(node => node.type === 'button' && text(node) === '保存'));
  assert.ok(createForm);
  const input = nodes(createForm).find(node => node.type === 'input');
  input.props.onChange({ target: { value: 'New LP' } });
  tree = ui.render();
  const submitted = nodes(tree).filter(node => node.type === 'form')
    .find(form => nodes(form).some(node => node.type === 'button' && text(node) === '保存'));
  await submitted.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  await flushBackgroundAsync();
  assert.deepEqual(ui.created, [{ kind: 'albums', payload: { title: 'New LP', artistId: 'art_loc_1' } }]);
  tree = ui.render();
  const toggle = button(tree, '切换全部专辑');
  assert.equal(toggle.props['aria-pressed'], false);
  toggle.props.onClick();
  tree = ui.render();
  assert.equal(ui.listCalls.at(-1).artistId, '');
  assert.equal(button(tree, '切换全部专辑').props['aria-pressed'], true);
  ui.unmount();
});

test('without allowAllAlbums an artist-scoped album list stays scoped and offers no toggle', () => {
  const ui = loadList({ data: { albums: [{ id: 'alb_loc_1', title: 'Artist Album', source: 'local' }] } });
  const tree = ui.render({ kind: 'albums', artistId: 'art_loc_1', quickCreate: true });
  assert.equal(button(tree, '切换全部专辑'), undefined);
  assert.deepEqual(ui.listCalls.at(-1).artistId, 'art_loc_1');
  assert.ok(nodes(tree).some(node => node.type === 'button' && node.props.title === 'alb_loc_1'));
  ui.unmount();
});
