import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readSource = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('homepage overview renders the four hero cards and preserves playback and navigation actions', () => {
  const main = readSource('./MainContent.jsx');
  const overview = readSource('./HomeOverview.jsx');

  assert.match(main, /import HomeOverview from '\.\/HomeOverview\.jsx'/);
  assert.match(main, /<HomeOverview/);
  assert.match(overview, /我的收藏/);
  assert.match(overview, /播放队列/);
  assert.match(overview, /播放历史/);
  assert.match(overview, /收听统计/);
  assert.match(overview, /继续收听/);
  assert.match(overview, /随机推荐/);
  assert.match(overview, /来自你的曲库/);
  assert.doesNotMatch(overview, /quick-roam-banner/);
  assert.doesNotMatch(overview, /\bfetch\s*\(/);
});

test('homepage shelf sections render properly while MainContent retains navigation orchestration', () => {
  const main = readSource('./MainContent.jsx');
  const overview = readSource('./HomeOverview.jsx');
  const sections = readSource('./HomeCollectionSections.jsx');

  assert.match(main, /<HomeOverview/);
  assert.match(overview, /continue-listening-grid/);
  assert.match(sections, /items\.map/);
  assert.match(sections, /HorizontalScrollButtons/);
  assert.match(sections, /ChevronRight/);
  assert.doesNotMatch(`${overview}\n${sections}`, /\bfetch\s*\(/);
});
