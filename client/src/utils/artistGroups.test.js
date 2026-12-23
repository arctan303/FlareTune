import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isGroupArtistId, parseEntitySource, canonicalArtist, artistFromSong, artistIdentity,
} from './musicSource.js';
import { formatPath, parsePathname, parseAppLocation } from './navigation.js';
import { libraryEntityReference } from '../personalLibrary.js';

const GROUP_ID = 'art_grp_123e4567-e89b-42d3-a456-426614174000';

test('aggregated artist ids are source-less while member ids keep their source', () => {
  assert.equal(isGroupArtistId(GROUP_ID), true);
  assert.equal(isGroupArtistId('art_loc_1'), false);
  assert.equal(parseEntitySource(GROUP_ID), null);
  assert.equal(parseEntitySource({ id: GROUP_ID, source: null }), null);
  assert.equal(parseEntitySource({ id: GROUP_ID }), null);
  assert.equal(parseEntitySource('art_youtube_UC1'), 'youtube');
  assert.equal(parseEntitySource('art_kugou_9'), 'kugou');
});

test('canonicalArtist and artistFromSong resolve group identities without inventing a source', () => {
  const member = { id: 'art_kugou_9', name: '周杰伦', source: 'kugou', canonicalArtistId: GROUP_ID };
  const canonical = canonicalArtist(member);
  assert.equal(canonical.id, GROUP_ID);
  assert.equal(canonical.source, null);

  const song = {
    id: 'trk_kugou_1', source: 'kugou', title: '晴天',
    artists: [{ id: GROUP_ID, name: '周杰伦', source: null }],
  };
  const fromSong = artistFromSong(song);
  assert.equal(fromSong.id, GROUP_ID);
  assert.equal(fromSong.source, undefined);
  assert.equal(artistIdentity({ id: 'art_kugou_9', name: '周杰伦', canonicalArtistId: GROUP_ID }), GROUP_ID);
});

test('group routes round-trip without a source query and keep the source filter', () => {
  assert.equal(formatPath({ type: 'artist', id: GROUP_ID, name: '周杰伦' }), `/artist/${GROUP_ID}`);
  assert.equal(formatPath({ type: 'artist', id: GROUP_ID, name: '周杰伦', sourceFilter: 'kugou' }),
    `/artist/${GROUP_ID}?filter=kugou`);
  assert.deepEqual(parsePathname(`/artist/${GROUP_ID}`), {
    type: 'artist', name: GROUP_ID, view: 'overview', id: GROUP_ID,
  });
  assert.deepEqual(parsePathname(`/artist/${GROUP_ID}/songs`), {
    type: 'artist', name: GROUP_ID, view: 'songs', id: GROUP_ID,
  });
  assert.deepEqual(parseAppLocation({ pathname: `/artist/${GROUP_ID}/songs`, search: '?filter=kugou' }), {
    type: 'artist', name: GROUP_ID, view: 'songs', id: GROUP_ID, sourceFilter: 'kugou',
  });
});

test('personal library pins keep exact group and member references', () => {
  assert.deepEqual(libraryEntityReference('artist', { id: GROUP_ID, name: '周杰伦', source: null }),
    { kind: 'artist', source: null, id: GROUP_ID });
  assert.deepEqual(libraryEntityReference('artist', { id: GROUP_ID }), { kind: 'artist', source: null, id: GROUP_ID });
  assert.deepEqual(libraryEntityReference('artist', {
    id: 'art_kugou_9', source: 'kugou', canonicalArtistId: GROUP_ID,
  }), { kind: 'artist', source: 'kugou', id: 'art_kugou_9' });
});
