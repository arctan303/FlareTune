import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sortLyricsCandidates, projectProviderWarnings } from './LyricsManagementWorkspace.state.js';
import { filterLyricsCandidates, sortLyricsCandidates as sortWorkbenchCandidates } from '../../../shared/extensions/web/lyrics-workbench/client/candidates.js';

const menu = readFileSync(new URL('./PlayerMoreMenu.jsx', import.meta.url), 'utf8');
const entry = readFileSync(new URL('./LyricsWorkspaceEntry.jsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../app.jsx', import.meta.url), 'utf8');

test('both fullscreen entries open the same lyric workspace directly', () => {
  assert.match(menu, /openLyricsWorkspace\(currentSong\)/);
  assert.match(entry, /openLyricsWorkspace\(currentSong\)/);
  assert.doesNotMatch(app, /PlayerToolsDrawer/);
  assert.doesNotMatch(app, /<LyricsManagementWorkspace \/>/);
});

test('candidate quality ordering and safe warnings stay available', () => {
  const candidates = [{ source: 'custom_krc', providerLyricId: 'a', score: 100 },
    { source: 'lrclib', providerLyricId: 'b', score: 100 }];
  assert.equal(sortLyricsCandidates(candidates, {
    'custom_krc:a': { state: 'ready', syncMode: 'line' },
    'lrclib:b': { state: 'ready', syncMode: 'word' },
  })[0].providerLyricId, 'a');
  assert.deepEqual(projectProviderWarnings([{ source: 'custom_krc', code: 'timeout' }])[0], {
    key: 'provider-warning-0', source: 'custom_krc', reason: '请求超时',
  });
});

test('native candidate order prioritizes recording fit, then timing and target translation', () => {
  const candidate = (source, providerLyricId, durationDelta, extra = {}) => ({ source, providerLyricId, durationDelta, ...extra });
  const candidates = [candidate('custom_krc', 'far', 14), candidate('lrclib', 'line', 1),
    candidate('lrclib', 'close', 3), candidate('lrclib', 'target', 4),
    candidate('youtube', 'exact', 0, { versionMatch: 'exact' }), candidate('lrclib', 'wrong', 0, { versionMismatch: true })];
  const inspected = (syncMode, targetTranslationAvailable = false) => ({ state: 'ready', syncMode, targetTranslationAvailable });
  const inspections = { 'custom_krc:far': inspected('word', true), 'lrclib:line': inspected('line', true),
    'lrclib:close': inspected('word'), 'lrclib:target': inspected('word', true), 'youtube:exact': inspected('none'),
    'lrclib:wrong': inspected('word', true) };
  assert.deepEqual(sortWorkbenchCandidates(candidates, inspections, { targetLanguage: 'zh' }).map(item => item.providerLyricId),
    ['exact', 'target', 'close', 'line', 'far', 'wrong']);
});

test('checked candidates use the scoring result and its duration tie-breaker instead of search guesses', () => {
  const candidates = [{ source: 'lrclib', providerLyricId: 'a', durationDelta: 0, score: 100 },
    { source: 'lrclib', providerLyricId: 'b', durationDelta: 7 },
    { source: 'lrclib', providerLyricId: 'c', durationDelta: 5 },
    { source: 'lrclib', providerLyricId: 'd', durationDelta: 3 }];
  const checked = (score, durationDelta) => ({ state: 'ready', ranking: { score, durationDelta } });
  const inspections = { 'lrclib:a': checked(null, 0), 'lrclib:b': checked(34, 2), 'lrclib:c': checked(34, 4) };
  assert.deepEqual(sortWorkbenchCandidates(candidates, inspections, { targetLanguage: 'zh' }).map(item => item.providerLyricId),
    ['b', 'c', 'd', 'a']);
});

test('translation filters distinguish available languages from a complete target translation', () => {
  const ids = ['translated', 'partial', 'other', 'unknown-language', 'no-translation', 'failed', 'unchecked'];
  const candidates = ids.map(providerLyricId => ({ source: 'lrclib', providerLyricId }));
  const translated = (language, targetTranslationAvailable = false) => ({ state: 'ready', syncMode: 'line', translationAvailable: true,
    translation: { language, lines: ['example'] }, targetTranslationAvailable });
  const inspections = { 'lrclib:translated': translated('zh-CN', true), 'lrclib:partial': translated('zh-Hans'),
    'lrclib:other': translated('PL'), 'lrclib:unknown-language': translated('und'),
    'lrclib:no-translation': { state: 'ready', syncMode: 'line', translationAvailable: false },
    'lrclib:failed': { state: 'error' } };
  const filtered = translation => filterLyricsCandidates(candidates, inspections, 'line', translation).map(item => item.providerLyricId);
  assert.deepEqual(filtered('target'), ['translated']);
  assert.deepEqual(filtered('language:zh'), ['translated', 'partial']);
  assert.deepEqual(filtered('language:pl'), ['other']);
  assert.deepEqual(filtered('language:und'), []);
  assert.deepEqual(filtered('yes'), ['translated', 'partial', 'other', 'unknown-language']);
  assert.deepEqual(filtered('no'), ['no-translation']);
});
