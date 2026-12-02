import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildFtsMatchQuery,
  buildSearchGrams,
  buildTrackSearchFields,
  normalizeSearchText,
  romanizeKana,
} from './normalize.js';

test('normalizeSearchText applies NFKC, lowercase, and whitespace collapsing', () => {
  assert.equal(normalizeSearchText('  Ｈｅｌｌｏ   Ｗｏｒｌｄ\t\nｶﾞｷﾞｸﾞｹﾞｺﾞ  '), 'hello world ガギグゲゴ');
  assert.equal(normalizeSearchText(null), '');
  assert.equal(normalizeSearchText(undefined), '');
});

test('romanizeKana converts hiragana/katakana with gemination, digraphs, and long vowels', () => {
  assert.equal(romanizeKana('さくら'), 'sakura');
  assert.equal(romanizeKana('サクラ'), 'sakura');
  assert.equal(romanizeKana('こころなし'), 'kokoronashi');
  assert.equal(romanizeKana('きゅうり'), 'kyuuri');
  assert.equal(romanizeKana('っち'), 'tchi');
  assert.equal(romanizeKana('コーヒー'), 'koohii');
  assert.equal(romanizeKana('YOASOBI - アイドル'), 'yoasobi aidoru');
});

test('buildSearchGrams extracts Latin words (incl. camelCase & diacritics) and CJK 1/2-grams', () => {
  assert.equal(buildSearchGrams('Café 2024'), 'cafe 2024');
  assert.equal(buildSearchGrams('HelloWorld'), 'hello world helloworld');
  assert.equal(buildSearchGrams('夜に駆ける'), '夜 夜に に に駆 駆 駆け け ける る');
  assert.equal(buildSearchGrams('晴天'), '晴 晴天 天');
  assert.equal(buildSearchGrams(''), '');
});

test('buildFtsMatchQuery handles 1-2 char CJK, multi-char CJK, Latin prefixes, and FTS5 syntax injection', () => {
  assert.equal(buildFtsMatchQuery('夜'), '"夜"');
  assert.equal(buildFtsMatchQuery('晴天'), '"晴天"');
  assert.equal(buildFtsMatchQuery('夜に駆ける'), '"夜に" "に駆" "駆け" "ける"');
  assert.equal(buildFtsMatchQuery('kokoro'), '"kokoro"*');
  assert.equal(buildFtsMatchQuery('sakura 桜'), '"sakura"* "桜"');
  // FTS5 operator words and special syntax are safely quoted
  assert.equal(buildFtsMatchQuery('OR NOT NEAR title:foo "bar"* (baz)'), '"or"* "not"* "near"* "title"* "foo"* "bar"* "baz"*');
  // Punctuation-only queries produce empty string so SQLite FTS5 never throws
  assert.equal(buildFtsMatchQuery('   --- ??? """ *** :::   '), '');
});

test('buildTrackSearchFields produces complete normalized FTS columns', () => {
  const fields = buildTrackSearchFields({
    title: '夜に駆ける',
    artist: 'YOASOBI',
    album: 'THE BOOK',
  });
  assert.equal(fields.title_norm, '夜に駆ける');
  assert.equal(fields.artist_norm, 'yoasobi');
  assert.equal(fields.album_norm, 'the book');
  assert.match(fields.romanized_norm, /\bni keru\b/);
  assert.match(fields.romanized_norm, /\byoasobi\b/);
  assert.match(fields.search_grams, /夜に/);
  assert.match(fields.search_grams, /に駆/);
  assert.match(fields.search_grams, /yoasobi/);
});
