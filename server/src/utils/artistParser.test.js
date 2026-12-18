import test from 'node:test';
import assert from 'node:assert/strict';
import { isProtectedArtistName, parseArtistNames } from './artistParser.js';

test('parseArtistNames splits CJK, Japanese, Korean, and Western collaborations accurately', () => {
  assert.deepEqual(parseArtistNames('周杰伦 / 费玉清'), ['周杰伦', '费玉清']);
  assert.deepEqual(parseArtistNames('周杰伦, 费玉清'), ['周杰伦', '费玉清']);
  assert.deepEqual(parseArtistNames('周深，毛不易'), ['周深', '毛不易']);
  assert.deepEqual(parseArtistNames('周杰伦&温岚'), ['周杰伦', '温岚']);
  assert.deepEqual(parseArtistNames('米津玄師＆菅田将暉'), ['米津玄師', '菅田将暉']);
  assert.deepEqual(parseArtistNames('米津玄師×菅田将暉'), ['米津玄師', '菅田将暉']);
  assert.deepEqual(parseArtistNames('YOASOBI；Ayase'), ['YOASOBI', 'Ayase']);
  assert.deepEqual(parseArtistNames('아이유 / 슈가'), ['아이유', '슈가']);
  assert.deepEqual(parseArtistNames('Marshmello x Halsey'), ['Marshmello', 'Halsey']);
  assert.deepEqual(parseArtistNames('Coldplay featuring BTS'), ['Coldplay', 'BTS']);
  assert.deepEqual(parseArtistNames('林俊杰 vs. 蔡依林'), ['林俊杰', '蔡依林']);
  assert.deepEqual(parseArtistNames('A+B'), ['A', 'B']);
  assert.deepEqual(parseArtistNames('A｜B／C、D'), ['A', 'B', 'C', 'D']);
});

test('parseArtistNames unwraps paired-bracket collaboration credits', () => {
  assert.deepEqual(parseArtistNames('周杰伦 (feat. 费玉清)'), ['周杰伦', '费玉清']);
  assert.deepEqual(parseArtistNames('周杰伦（feat. 费玉清）'), ['周杰伦', '费玉清']);
  assert.deepEqual(parseArtistNames('Taylor Swift (ft. Ice Spice & Post Malone)'), [
    'Taylor Swift',
    'Ice Spice',
    'Post Malone',
  ]);
  assert.deepEqual(parseArtistNames('Artist A [featuring Artist B, Artist C]'), [
    'Artist A',
    'Artist B',
    'Artist C',
  ]);
  assert.deepEqual(parseArtistNames('Artist A (with Artist B)'), ['Artist A', 'Artist B']);
  assert.deepEqual(parseArtistNames('周杰伦feat.费玉清'), ['周杰伦', '费玉清']);
});

test('parseArtistNames protects middle-dot transliterated names and whitelisted bands', () => {
  // 中点 `·` / `•` 不拆分，保护中文译名
  assert.deepEqual(parseArtistNames('迈克尔·杰克逊'), ['迈克尔·杰克逊']);
  assert.deepEqual(parseArtistNames('泰勒·斯威夫特'), ['泰勒·斯威夫特']);
  assert.deepEqual(parseArtistNames('羽·泉'), ['羽·泉']);
  assert.deepEqual(parseArtistNames('玛丽亚•凯莉'), ['玛丽亚•凯莉']);

  // 著名组合白名单独立出现不误拆
  assert.equal(isProtectedArtistName('AC/DC'), true);
  assert.equal(isProtectedArtistName('Simon & Garfunkel'), true);
  assert.equal(isProtectedArtistName('Tyler, The Creator'), true);
  assert.equal(isProtectedArtistName('Earth, Wind & Fire'), true);
  assert.deepEqual(parseArtistNames('AC/DC'), ['AC/DC']);
  assert.deepEqual(parseArtistNames('Simon & Garfunkel'), ['Simon & Garfunkel']);
  assert.deepEqual(parseArtistNames('Tyler, The Creator'), ['Tyler, The Creator']);
  assert.deepEqual(parseArtistNames('Earth, Wind & Fire'), ['Earth, Wind & Fire']);
  assert.deepEqual(parseArtistNames('Florence + The Machine'), ['Florence + The Machine']);
  assert.deepEqual(parseArtistNames('Selena Gomez & The Scene'), ['Selena Gomez & The Scene']);
  assert.deepEqual(parseArtistNames('Mario & Nasty'), ['Mario & Nasty']);
  assert.deepEqual(parseArtistNames('Mario & Nesty'), ['Mario & Nesty']);
  assert.deepEqual(parseArtistNames('Man With A Mission'), ['Man With A Mission']);
  assert.deepEqual(parseArtistNames('Super Junior-D&E'), ['Super Junior-D&E']);
  assert.deepEqual(parseArtistNames('K/DA'), ['K/DA']);
  assert.deepEqual(parseArtistNames('f(x)'), ['f(x)']);
  assert.deepEqual(parseArtistNames('Lil Nas X'), ['Lil Nas X']);
  assert.deepEqual(parseArtistNames('X Japan'), ['X Japan']);

  // 白名单组合参与合唱时，完整保留白名单实体并拆分合作者
  assert.deepEqual(parseArtistNames('Tyler, The Creator feat. Kali Uchis'), [
    'Tyler, The Creator',
    'Kali Uchis',
  ]);
  assert.deepEqual(parseArtistNames('K/DA (feat. Madison Beer & (G)I-DLE)'), [
    'K/DA',
    'Madison Beer',
    '(G)I-DLE',
  ]);
  assert.deepEqual(parseArtistNames('Florence + The Machine / Taylor Swift'), [
    'Florence + The Machine',
    'Taylor Swift',
  ]);
});

test('parseArtistNames preserves edge-case tokens and deduplicates', () => {
  assert.deepEqual(parseArtistNames('A+'), ['A+']);
  assert.deepEqual(parseArtistNames('EXO'), ['EXO']);
  assert.deepEqual(parseArtistNames('TXT'), ['TXT']);
  assert.deepEqual(parseArtistNames('周杰伦 / 周杰伦 / 费玉清'), ['周杰伦', '费玉清']);
  assert.deepEqual(parseArtistNames('   /  ,  &  '), []);
  assert.deepEqual(parseArtistNames(''), []);
  assert.deepEqual(parseArtistNames(null), []);
});
