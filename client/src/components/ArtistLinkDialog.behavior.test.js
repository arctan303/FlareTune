import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const local = { id: 'art_loc_jay', source: 'local', name: '周杰伦' };
const youtube = { id: 'art_youtube_UCJay', source: 'youtube', name: 'Jay Chou' };
const session = { user: { accountId: 'member' }, csrfToken: 'csrf' };
const descendants = node => node && typeof node === 'object'
  ? [node, ...(node.props?.children || []).flat(Infinity).flatMap(descendants)] : [];

function fixture(instanceRequest, { artist = local, aliases = [] } = {}) {
  const changes = [];
  const previews = [];
  const harness = createBackgroundModuleHarness({ file: new URL('./ArtistLinkDialog.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: value => value },
      '../instance/api.js': { instanceRequest },
      '../services/catalogRead.js': { async readArtist(id, options) {
        previews.push({ id, options });
        return { tracks: [{ title: '晴天' }, { title: '夜曲' }, { title: '七里香' }, { title: '稻香' }] };
      } },
      './PrivateCoverImage.jsx': 'private-cover', './SettingsEditDialog.jsx': 'dialog',
      './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'settings-button' },
    }, globals: { AbortController, URLSearchParams },
  });
  harness.render({ artist, aliases, session, onSaved: value => changes.push(value) });
  return { harness, changes, previews,
    find: selector => descendants(harness.render()).find(selector),
    primary: () => descendants(harness.render()).find(node => node.props.variant === 'primary'),
  };
}

test('search, see a different-language artist sample, and submit only after confirming the selected ID', async () => {
  const requests = [];
  const { harness, changes, previews, primary, find } = fixture(async (path, options) => {
    requests.push({ path, options });
    return { links: {}, revision: 7, artists: requests.length > 1 ? [youtube] : [local] };
  });
  await flushBackgroundAsync();
  assert.equal(primary().props.disabled, true);
  find(node => node.type === 'input' && node.props.type !== 'radio').props.onChange({ target: { value: 'Jay' } });
  find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  find(node => node.props.type === 'radio').props.onChange();
  harness.render();
  await flushBackgroundAsync();
  assert.equal(find(node => node.props.children.includes('晴天 · 夜曲 · 七里香'))?.type, 'p');
  assert.equal(previews[0].id, youtube.id);
  assert.equal(previews[0].options.limit, 3);
  assert.equal(previews[0].options.visit, undefined);
  assert.equal(requests.length, 2);
  await primary().props.onClick();
  assert.equal(requests[1].path, 'artists/links?q=Jay&online=1');
  assert.equal(requests[2].options.method, 'PUT');
  assert.equal(requests[2].options.expectedAccountId, 'member');
  assert.equal(requests[2].options.csrfToken, 'csrf');
  assert.equal(JSON.stringify(requests[2].options.body), JSON.stringify({ artistId: youtube.id, canonicalArtistId: local.id, expectedRevision: 7 }));
  assert.deepEqual(changes, [false]);
  harness.unmount();
});

test('an alias can unlink explicitly and revision conflicts require a fresh search before retry', async () => {
  const writes = [];
  let revision = 8;
  const { harness, changes, primary, find } = fixture(async (_path, options) => {
    if (options.method !== 'PUT') return { links: { [youtube.id]: local.id }, revision, artists: [youtube] };
    writes.push(options.body);
    if (revision++ === 8) throw Object.assign(new Error('conflict'), { status: 409 });
    return {};
  }, { artist: youtube, aliases: [local, youtube] });
  await flushBackgroundAsync();
  const unlink = () => find(node => node.type === 'settings-button' && node.props.children.includes('移出合并'));
  unlink().props.onClick();
  assert.equal(primary().props.children[0], '确认移出');
  await primary().props.onClick();
  assert.equal(primary().props.disabled, true);
  assert.match(harness.render().props.message, /已变化/u);
  assert.deepEqual(changes, []);
  find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  assert.equal(primary().props.disabled, true);
  unlink().props.onClick();
  await primary().props.onClick();
  assert.equal(JSON.stringify(writes), JSON.stringify([8, 9].map(expectedRevision => ({
    artistId: youtube.id, canonicalArtistId: null, expectedRevision,
  }))));
  assert.deepEqual(changes, [true]);
  harness.unmount();
});

test('members may merge two same-source groups and select the retained primary', async () => {
  const other = { ...local, id: 'art_loc_other' };
  const writes = [];
  const { harness, primary, find } = fixture(async (_path, options) => {
    if (options.method !== 'PUT') return { artists: [local, other, youtube], revision: 4,
      links: { [youtube.id]: other.id, art_loc_existing: local.id } };
    writes.push(options.body);
    return {};
  });
  await flushBackgroundAsync();
  find(node => node.props.name === 'artist-link').props.onChange();
  harness.render();
  find(node => node.props.name === 'primary-artist' && !node.props.checked).props.onChange();
  await primary().props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [{ artistId: local.id, canonicalArtistId: other.id, expectedRevision: 4 }]);
  harness.unmount();
});

test('a group member adds a candidate to the existing group instead of choosing a new primary', async () => {
  const GROUP_ID = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
  const kugou = { id: 'art_kugou_9', source: 'kugou', name: '周杰伦' };
  const writes = [];
  const { harness, primary, find } = fixture(async (_path, options) => {
    if (options.method !== 'PUT') return { revision: 9, artists: [local, kugou, youtube],
      links: { [local.id]: GROUP_ID, [kugou.id]: GROUP_ID },
      groups: { [GROUP_ID]: { id: GROUP_ID, name: '周杰伦（合并）', members: [local, kugou], coverUrl: null } } };
    writes.push(options.body);
    return {};
  });
  await flushBackgroundAsync();
  const radios = () => descendants(harness.render()).filter(node => node.props?.name === 'artist-link');
  assert.deepEqual(radios().map(node => node.props.value), [youtube.id]);
  radios()[0].props.onChange();
  harness.render();
  assert.ok(find(node => node.type === 'p' && node.props.children.includes('选中的歌手将加入当前总歌手。')));
  assert.equal(find(node => node.props?.name === 'primary-artist'), undefined);
  await primary().props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [{ artistId: youtube.id, canonicalArtistId: GROUP_ID, expectedRevision: 9 }]);
  harness.unmount();
});
