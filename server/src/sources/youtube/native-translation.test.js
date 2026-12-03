import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchNativeLyrics } from './native-translation.js';
import { normalizeTimedLyrics } from './timed-lyrics.js';
import { resolveYouTubeLyrics } from './lyric-source.js';
import { buildEditedLyricArtifact, buildReadyLyricArtifact } from '../../services/lyricAssetWorkflow.js';
import { validateLyricArtifact } from '../../services/lyricArtifactStore.js';
import { inspectLyricCandidates } from '../../services/lyricCandidateInspection.js';

test('YouTube translated rows identify the language independently of the requested locale', async () => {
  const examples = [
    { label: 'ko', lines: ['노래 가사'], expected: 'ko' },
    { lines: ['노래 가사'], expected: 'ko' },
    { lines: ['歌を聞いた'], expected: 'ja' },
    { lines: ['我听见风声'], expected: 'zh-CN' },
    { lines: ['我聽見風聲'], expected: 'zh-TW' },
    { lines: ['我看山'], expected: null },
    { lines: ['学校生活'], expected: null },
    { lines: ['夢想'], expected: null },
    { lines: ['学校生活', '学校文化', '学生生活'], expected: null },
    { lines: ['我听见風聲'], expected: null },
    { lines: ['我爱你', 'Un long refrain sans traduction'], expected: null },
    { lines: ['Un long refrain sans traduction'], expected: null },
    { lines: ['아이유 sings an English refrain tonight', '아이유 keeps the whole crowd singing'], expected: null },
    { lines: ['ユイ sings an English refrain tonight', 'ユイ keeps the whole crowd singing'], expected: null },
    { originals: ['風聲'], lines: ['風聲'], expected: null },
  ];
  for (const { label, lines, expected, originals = lines.map((_, index) => `Fixture lyric ${index + 1}`) } of examples) {
    const lyricsData = { translationContinuationToken: 'fixture-continuation', timedLyricsData: originals.map((lyricLine, index) => ({
      lyricLine, cueRange: { startTimeMilliseconds: String(index * 1000), endTimeMilliseconds: String((index + 1) * 1000) },
    })) };
    const model = { timedLyricsModel: { lyricsData } };
    const page = { contents: { elementRenderer: { newElement: { type: { componentType: { model } } } } } };
    let requests = 0;
    const mobile = { actions: { async execute(endpoint, options) {
      requests++;
      if (endpoint === '/next') return { data: { browseEndpoint: { browseId: 'MPLYtFixture' } } };
      if (!options.continuation) return { data: page };
      return { data: { continuationContents: { musicLyricsContinuation: {
        translationLanguageCode: label, lyricsTranslations: lines.map(translatedLyricText => ({ translatedLyricText })),
      } } } };
    } } };
    const result = await fetchNativeLyrics(mobile, 'dQw4w9WgXcQ', { targetLanguage: 'ja', normalizeTimed: normalizeTimedLyrics });
    assert.equal(result.translation.state, 'ready');
    assert.equal(result.translation.language, expected);
    assert.deepEqual(result.translation.lines, lines);
    assert.equal(requests, 3);
  }
});

test('YouTube whole-note interlude survives selection, inspection and storage with 58 vocal translations', async () => {
  const track = { id: 'trk_youtube_wsHbHR3Os6U', sourceId: 'wsHbHR3Os6U', source: 'youtube', language: 'en' };
  const vocalRows = Array.from({ length: 58 }, (_, index) => {
    const start = index ? 11520 + (index - 1) * 1000 : 0;
    return { lyricLine: index === 1 ? '♪ Inline music stays' : `Sung fixture line ${index}`,
      cueRange: { startTimeMilliseconds: String(start), endTimeMilliseconds: String(index ? start + 750 : 6590) } };
  });
  const note = { lyricLine: '♪', cueRange: { startTimeMilliseconds: '6590', endTimeMilliseconds: '11520' } };
  const timedLyricsData = [vocalRows[0], note, ...vocalRows.slice(1)];
  const model = { timedLyricsModel: { lyricsData: { timedLyricsData, translationContinuationToken: 'fixture' } } };
  const page = { contents: { elementRenderer: { newElement: { type: { componentType: { model } } } } } };
  const expectedTranslations = vocalRows.map((_, index) => `테스트 노랫말 ${index}`);
  const mobile = { actions: { async execute(endpoint, options) {
    if (endpoint === '/next') return { data: { browseEndpoint: { browseId: 'MPLYtFixture' } } };
    if (!options.continuation) return { data: page };
    return { data: { continuationContents: { musicLyricsContinuation: {
      lyricsTranslations: expectedTranslations.map(translatedLyricText => ({ translatedLyricText })),
    } } } };
  } } };
  const { document } = await resolveYouTubeLyrics({ service: { lyrics: (id, options) =>
    fetchNativeLyrics(mobile, id, { ...options, normalizeTimed: normalizeTimedLyrics }) },
    config: { lyricsEnabled: true, metadataLanguage: 'en' }, track, targetLanguage: 'ko', workbench: true });
  const intervals = [{ time: 6.59, endTime: 11.52 }];
  assert.deepEqual(document.interludes, intervals);
  assert.equal(document.lines.length, 58);
  assert.deepEqual(document.lines.slice(0, 2).map(({ time, endTime }) => [time, endTime]), [[0, 6.59], [11.52, 12.27]]);
  assert.equal(document.lines[1].text, '♪ Inline music stays');
  assert.doesNotMatch(document.lrc, /6\.590\]♪(?:\n|$)/u);
  assert.deepEqual(document.lines.map(line => line.tlyric), expectedTranslations);
  const { artifact } = await buildReadyLyricArtifact(track, document, { targetLanguage: 'ko' });
  assert.deepEqual(artifact.original.interludes, intervals);
  assert.deepEqual(artifact.translation.lines, expectedTranslations);
  assert.ok(validateLyricArtifact(artifact).valid);
  const { items: [candidate] } = await inspectLyricCandidates(track, [{ source: 'youtube', providerLyricId: track.id }], {
    isCandidateSource: source => source === 'youtube',
    createProviderSnapshot: async () => ({ providerLyricIds: [track.id], loadDocument: async () => document }),
  });
  assert.deepEqual(candidate.lyrics.interludes, intervals);
  assert.equal(candidate.lineCount, 58);
  assert.deepEqual(candidate.translation.lines, expectedTranslations);
  const edited = await buildEditedLyricArtifact(track, document.lines, { translationLanguage: 'ko', interludes: intervals });
  assert.deepEqual(edited.original.interludes, intervals);
  assert.equal(edited.textHash, artifact.textHash);
  assert.deepEqual(edited.translation.lines, expectedTranslations);
  note.cueRange.endTimeMilliseconds = '?';
  const invalidMarker = normalizeTimedLyrics(page);
  assert.equal(invalidMarker.interludes, undefined);
  assert.equal(invalidMarker.syncMode, 'line');
  assert.equal(invalidMarker.lines[1].endTime, 12.27);
});
