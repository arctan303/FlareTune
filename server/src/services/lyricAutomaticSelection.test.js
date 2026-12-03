import test from 'node:test';
import assert from 'node:assert/strict';
import { createLyricDocument } from '../utils/lyricDocument.js';
import {
  compareAutomaticDocuments, nativeLyricCandidateScore, preferredAutomaticDocument, reliableAutomaticMatch,
} from './lyricAutomaticSelection.js';

const document = (syncMode, delta, translated = false) => createLyricDocument({
  source: 'custom_krc', format: syncMode === 'word' ? 'krc' : 'lrc',
  providerMeta: { durationDelta: delta },
  lines: [{ text: 'Sing together', ...(syncMode !== 'none' ? { time: 1 } : {}),
    ...(syncMode === 'word' ? { endTime: 2, words: [{ text: 'Sing together', startTime: 1, endTime: 2 }] } : {}),
    ...(translated ? { tlyric: '一起唱歌' } : {}) }],
});

test('close recordings prefer precision before translation and duration without the former three-second cliff', () => {
  assert.equal(preferredAutomaticDocument(document('word', 3.01), document('line', 3, true)), true);
  assert.equal(preferredAutomaticDocument(document('word', 5), document('line', 0, true)), true);
  assert.equal(preferredAutomaticDocument(document('line', 5), document('none', 0, true)), true);
  assert.equal(preferredAutomaticDocument(document('word', 5, true), document('word', 0)), true);
  assert.equal(preferredAutomaticDocument(document('word', 1), document('word', 2)), true);
});

test('confidence decays continuously outside five seconds while large discrepancies and wrong versions are excluded', () => {
  assert.equal(preferredAutomaticDocument(document('word', 5.01), document('line', 5)), true);
  assert.equal(preferredAutomaticDocument(document('word', 14), document('line', 1)), false);
  assert.equal(preferredAutomaticDocument(document('word', 14, true), document('line', 1)), false);
  assert.equal(reliableAutomaticMatch(document('word', 15)), true);
  assert.equal(reliableAutomaticMatch(document('word', 15.01)), false);
  const mismatched = document('word', 0, true);
  mismatched.providerMeta.versionMismatch = true;
  assert.equal(preferredAutomaticDocument(mismatched, document('line', 1)), false);
});

test('unknown durations remain usable with a conservative penalty and ties keep the current document', () => {
  assert.equal(reliableAutomaticMatch(document('word', null)), true);
  assert.equal(preferredAutomaticDocument(document('word', null), document('line', 1)), true);
  assert.equal(preferredAutomaticDocument(document('word', null), document('word', 1)), false);
  assert.equal(preferredAutomaticDocument(document('word', 0), document('word', 0)), false);
  assert.equal(compareAutomaticDocuments(null, null), 0);
  assert.equal(preferredAutomaticDocument(null, document('line', 0)), false);
});

test('workbench weighs comparable recordings by sync precision, then small translation bonus and duration', () => {
  const song = { id: 'trk_youtube_test', source: 'youtube' };
  const options = { song, targetLanguage: 'zh' };
  const native = (syncMode, delta, translated, meta = {}, source = 'custom_krc') => {
    const lyric = document(syncMode, delta, translated);
    return { ...lyric, source, providerMeta: { ...lyric.providerMeta, ...meta } };
  };
  const exact = { providerLyricId: song.id };
  const mandarin = { translationLanguage: 'zh' };
  const ranked = [
    [native('word', null, true, { ...exact, ...mandarin }, 'youtube'), 25],
    [native('word', 5, true, mandarin), 23],
    [native('word', 0, false), 22],
    [native('line', null, false, exact, 'youtube'), 17],
    [native('word', null, true, mandarin), 16],
    [native('line', 3, true, { translationLanguage: 'ja' }), 15],
    [native('line', 4, false), 15],
    [native('word', 25, true, mandarin), 15],
    [native('none', null, false, exact, 'youtube'), 12],
  ];
  const excluded = [native('word', 25.01, true, mandarin),
    native('word', 1, true, { ...mandarin, versionMismatch: true }),
    native('word', 0, false, { providerLyricId: 'different' }, 'youtube'), null];
  for (const [index, [lyric, score]] of ranked.entries()) {
    assert.equal(nativeLyricCandidateScore(lyric, options).score, score);
    for (const other of [...ranked.slice(index + 1).map(([item]) => item), ...excluded]) {
      assert.equal(compareAutomaticDocuments(lyric, other, options), 1);
      assert.equal(compareAutomaticDocuments(other, lyric, options), -1);
    }
  }
  for (const lyric of excluded) {
    assert.equal(nativeLyricCandidateScore(lyric, options).score, null);
    assert.equal(compareAutomaticDocuments(lyric, null, options), 0);
  }
  assert.deepEqual(nativeLyricCandidateScore(ranked[5][0], options), {
    score: 15, version: 10, sync: 5, translation: 0, eligible: true, durationDelta: 3, versionEvidence: 'close',
  });
});

test('matching lyric anchors recover a wider duration difference and reject accumulating timing drift', () => {
  const song = { id: 'trk_youtube_test', source: 'youtube' };
  const timedLyrics = (source, times, delta) => ({
    source, syncMode: source === 'youtube' ? 'line' : 'word',
    providerMeta: source === 'youtube' ? { providerLyricId: song.id } : { durationDelta: delta },
    lines: ['First different line', 'Second different line', 'Third different line', 'Fourth different line']
      .map((text, index) => ({ text, time: times[index] })),
  });
  const reference = timedLyrics('youtube', [7, 17, 37, 57]);
  const comparable = timedLyrics('custom_krc', [10, 20, 40, 60], 22);
  const drifting = timedLyrics('custom_krc', [8, 18, 46, 67], 2);
  const options = { song, targetLanguage: 'zh', reference };
  assert.equal(nativeLyricCandidateScore(comparable, options).versionEvidence, 'aligned');
  assert.ok(preferredAutomaticDocument(comparable, reference, options));
  assert.equal(nativeLyricCandidateScore(drifting, options).versionEvidence, 'drift');
  assert.ok(!preferredAutomaticDocument(drifting, null, options));
  assert.ok(preferredAutomaticDocument(reference, comparable, { song, targetLanguage: 'zh' }));
});
