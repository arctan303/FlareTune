import assert from 'node:assert/strict';
import test from 'node:test';
import { freshApi } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { LocalSourceProvider } from '../sources/local/index.js';
import { convertChinese } from '../services/chineseScript.js';
import { projectCatalog } from './catalogProjection.js';

test('conversion uses phrases and avoids guessing unlabelled Japanese titles', () => {
  assert.equal(convertChinese('皇后剪了头发', 'traditional', 'zh'), '皇后剪了頭髮');
  assert.equal(convertChinese('愛情轉移', 'simplified', 'yue'), '爱情转移');
  for (const [text, language] of [['地球儀', null], ['米津玄師', null], ['東京事変', ''], ['夜に駆ける', 'zh'],
    ['愛情', 'ja'], ['愛情', 'ko'], ['Toxic', 'en']]) {
    for (const mode of ['original', 'simplified', 'traditional']) assert.equal(convertChinese(text, mode, language), text);
  }
});

test('instance display changes refresh shared reads without rewriting catalog, admin drafts or playlist names', async t => {
  const { db, admin, member } = await freshApi(t);
  const { track } = await new LocalSourceProvider().createTrackIdempotent({ db },
    { title: '說好不哭', artist: '周杰倫', album: '後來的我們', language: 'zh' });
  const { playlist } = await member('account/playlists', 'POST', { name: '我的音樂', trackIds: [track.id] }, 201);
  const path = 'admin/lyrics/settings';
  const initial = await admin(path);
  const save = (state, chineseScript, expected = 200) => admin(path, 'PUT', {
    value: { ...state.value, chineseScript }, expectedRevision: state.revision,
  }, expected);
  const rev = async () => (await member('account/sync-state')).catalogRevision;
  const before = await rev();
  const simplified = await save(initial, 'simplified');
  assert.equal(await rev(), before + 1);
  await save(initial, 'traditional', 409);
  assert.equal(await rev(), before + 1);
  const { playlist: mix } = await member('account/playlists/' + playlist.id);
  assert.equal(mix.name, '我的音樂');
  assert.equal(mix.tracks[0].title, '说好不哭');
  assert.equal(mix.tracks[0].artist, '周杰伦');
  assert.equal(mix.tracks[0].album, '后来的我们');
  assert.equal((await admin('admin/catalog/tracks/' + track.id)).title, '說好不哭');
  const artist = { id: 'art_youtube_UCTest', name: '陳奕迅', source: 'youtube' };
  const item = { id: 'trk_youtube_abcdefghijk', source: 'youtube', artist: artist.name, artists: [artist],
    title: '愛情轉移', displayTitle: '愛情轉移' };
  const live = await projectCatalog(db, { ...artist, tracks: [item], sections: [{ items: [{ ...item, title: 'Old title', displayTitle: null }] }] });
  assert.equal(live.name, '陈奕迅');
  assert.equal(live.tracks[0].displayTitle, '爱情转移');
  assert.equal(live.tracks[0].artists[0].name, '陈奕迅');
  assert.equal(live.sections[0].items[0].title, '爱情转移');
  assert.equal(live.sections[0].items[0].displayTitle, '爱情转移');
  const album = await projectCatalog(db, { id: 'alb_youtube_MPREb_1', artist: '周杰倫', title: '葉惠美' });
  assert.equal(album.title, '叶惠美');
  const japanese = await projectCatalog(db, { ...item, language: 'ja', title: '愛情', artist: '陳', artists: [] });
  assert.equal(japanese.title, '愛情');
  assert.equal(japanese.artist, '陳');
  assert.equal(item.title, '愛情轉移');
  assert.equal(artist.name, '陳奕迅');
  await save(simplified, 'original');
  assert.equal((await member('tracks/' + track.id)).title, '說好不哭');
});
