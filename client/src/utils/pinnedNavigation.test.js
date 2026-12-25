import assert from 'node:assert/strict';
import test from 'node:test';
import { openPinnedEntry } from './pinnedNavigation.js';

const GROUP_ID = 'art_grp_123e4567-e89b-42d3-a456-426614174000';

function fixture() {
  const opened = [], history = [];
  const context = {
    openArtistDrawer: artist => opened.push(artist),
    syncBrowserHistory: (url, options) => history.push({ url, options }),
  };
  return { opened, history, context };
}

test('a group pin opens the all-source group page without a source filter', () => {
  const { opened, history, context } = fixture();
  openPinnedEntry({
    libraryRef: { kind: 'artist', source: null, id: GROUP_ID },
    title: '周杰伦', coverUrl: '/cover.jpg', canonicalArtistId: GROUP_ID, merged: true,
  }, context);
  assert.deepEqual(opened, [{ id: GROUP_ID, source: null, name: '周杰伦', coverUrl: '/cover.jpg' }]);
  assert.deepEqual(history, []);
});

test('a member pin opens the group pre-filtered to the member source', () => {
  const { opened, context } = fixture();
  openPinnedEntry({
    libraryRef: { kind: 'artist', source: 'kugou', id: 'art_kugou_9' },
    title: '周杰伦', coverUrl: null, canonicalArtistId: GROUP_ID, merged: true,
  }, context);
  assert.deepEqual(opened, [{
    id: GROUP_ID, source: null, name: '周杰伦', coverUrl: null, sourceFilter: 'kugou',
  }]);
});

test('legacy artist and album pins keep their direct routes', () => {
  const { opened, history, context } = fixture();
  openPinnedEntry({
    libraryRef: { kind: 'artist', source: 'local', id: 'art_loc_jay' },
    title: '周杰伦', coverUrl: '/jay.jpg',
  }, context);
  assert.deepEqual(opened, [{ id: 'art_loc_jay', source: 'local', name: '周杰伦', coverUrl: '/jay.jpg' }]);
  openPinnedEntry({
    libraryRef: { kind: 'album', source: 'local', id: 'alb_loc_1' },
    title: '范特西', coverUrl: '/fantasy.jpg',
  }, context);
  assert.equal(opened.length, 1);
  assert.equal(history.length, 1);
  assert.equal(history[0].url, '/album/alb_loc_1');
});
