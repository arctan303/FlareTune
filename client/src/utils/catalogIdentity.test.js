import test from 'node:test';
import assert from 'node:assert/strict';
import { identityChanges, identityDraft, identitySummary } from './catalogIdentity.js';

test('reopening an album shows the chosen artist’s own source, regardless of the album provider', () => {
  for (const [source, artistSource, artistId] of [
    ['local', 'youtube', 'art_youtube_UCJay'], ['youtube', 'local', 'art_loc_jay'],
  ]) {
    const album = { source, artistSource, artistId, artist: 'Jay' };
    const draft = identityDraft(album);
    assert.equal(draft.artist.source, artistSource);
    assert.deepEqual(identityChanges('albums', album, draft), {});
  }
});

test('album editing leaves original tags and the independent album artist intact', () => {
  const item = { originalName: '七里香', displayName: '七里香 2004', aliases: ['七里香'], year: 2004, artistId: 'art_loc_1' };
  const draft = identityDraft(item);
  assert.deepEqual(identityChanges('albums', item, draft), {});
  assert.deepEqual(identityChanges('albums', item, { ...draft, displayName: '' }), { displayName: '' });
  assert.deepEqual(identityChanges('albums', item, { ...draft, artist: null, year: '' }), { artistId: null, year: null });
  assert.deepEqual(identityChanges('albums', null, identityDraft(null, ' 新合辑 ')), { title: '新合辑' });
});

test('artist aliases preserve names containing commas and the default can only be set locally', () => {
  const item = { originalName: '周杰伦', defaultForName: false, aliases: [] };
  const draft = { ...identityDraft(item), defaultForName: true, aliases: 'Jay Chou\n  周董 \nJay Chou\nJay, Chou' };
  const aliases = ['Jay Chou', '周董', 'Jay, Chou'];
  assert.deepEqual(identityChanges('artists', { ...item, source: 'local' }, draft), { aliases, defaultForName: true });
  assert.deepEqual(identityChanges('artists', { ...item, source: 'youtube' }, draft), { aliases });
});

test('identitySummary omits internal hashes by default and includes them only when disambiguating collisions', () => {
  const localArtist = { id: 'art_loc_0d8255d4', source: 'local', name: '周杰伦', originalName: '周杰伦' };
  const ytArtist = { id: 'art_youtube_UCJay', source: 'youtube', sourceId: 'UCJay', name: 'Jay Chou' };
  assert.doesNotMatch(identitySummary(localArtist), /#0d8255d4/);
  assert.doesNotMatch(identitySummary(ytArtist), /UCJay/);
  assert.match(identitySummary(localArtist, { disambiguate: true }), /#0d8255d4/);
  assert.match(identitySummary(ytArtist, { disambiguate: true }), /UCJay/);
  assert.match(identitySummary(ytArtist), /YouTube Music/);
  assert.match(identitySummary(ytArtist, { shortSource: true }), /^YT$/);
  assert.match(identitySummary({ id: 'art_kugou_1', source: 'kugou', name: 'A' }, { shortSource: true }), /^KG$/);
});
