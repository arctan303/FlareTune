import test from 'node:test';
import assert from 'node:assert/strict';
import { readLyricWorkspace, readTrackLyrics, saveTrackLyrics } from '../freshLyrics.js';
import { fixture, newRevision, trackId } from './nativeLyrics.fixture.js';

function setMode(sqlite, chineseScript) {
  sqlite.prepare("UPDATE instance_settings SET value_json = ?, revision = revision + 1 WHERE key = 'lyrics.ai'")
    .run(JSON.stringify({ chineseScript, onlineEnabled: true, completionEnabled: false }));
}

test('switching scripts preserves published karaoke word times and editable content', async t => {
  const { first, second, sqlite, files } = fixture(t, 'zh');
  const line = { time: 1, endTime: 3, text: '愛音樂', words: [
    { text: '愛', startTime: 1, endTime: 2 },
    { text: '音樂', startTime: 2, endTime: 3 },
  ] };
  setMode(sqlite, 'simplified');
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision, lines: [line] });
  assert.equal(saved.lines[0].text, '爱音乐');
  const before = structuredClone(files);
  const view = await readTrackLyrics(second, trackId);
  assert.equal(view.lrc, '[00:01.000]爱音乐');
  assert.equal(view.syncMode, 'word');
  assert.deepEqual(view.lines[0].words, [{ ...line.words[0], text: '爱' }, { ...line.words[1], text: '音乐' }]);
  const editor = await readLyricWorkspace(first, trackId);
  assert.deepEqual(editor.lyrics.lines[0], line);
  assert.deepEqual(editor.asset.original.lines[0], line);
  for (const mode of ['original', 'unknown']) {
    setMode(sqlite, mode);
    const original = await readTrackLyrics(second, trackId);
    assert.equal(original.resultRef, view.resultRef);
    assert.deepEqual(original.lines[0], line);
  }
  sqlite.exec("DELETE FROM instance_settings WHERE key = 'lyrics.ai'");
  assert.deepEqual((await readTrackLyrics(second, trackId)).lines[0], line);
  assert.deepEqual(files, before);
});

test('unknown-language tracks use the whole layer for script evidence', async t => {
  const { first, sqlite } = fixture(t, null);
  setMode(sqlite, 'simplified');
  const lines = [{ text: '愛情' }, { text: '君の歌' }];
  const view = await saveTrackLyrics(first, trackId, { ...newRevision, lines });
  assert.equal(view.lines[0].text, '愛情');
  sqlite.prepare("UPDATE tracks SET language = 'zh' WHERE id = ?").run(trackId);
  const tagged = await readTrackLyrics(first, trackId);
  assert.deepEqual(tagged.lines.map(line => line.text), ['爱情', '君の歌']);
});

test('automatic lyrics keep Japanese kanji and re-display Chinese translations without another lookup', async t => {
  const { first, sqlite, files } = fixture(t, 'ja');
  let lookups = 0;
  const ctx = { ...first, services: { async lookupLyrics() {
    lookups++;
    return { source: 'youtube', format: 'lrc', providerMeta: { translationLanguage: 'zh-CN' },
      lines: [{ time: 2, text: '音楽', tlyric: '我爱音乐' }, { time: 4, text: '君の歌', tlyric: '你的歌' }] };
  } } };
  setMode(sqlite, 'traditional');
  const displayed = await readTrackLyrics(ctx, trackId);
  assert.deepEqual(displayed.lines.map(line => line.text), ['音楽', '君の歌']);
  assert.deepEqual(displayed.translation.lines, ['我愛音樂', '你的歌']);
  const before = structuredClone(files);
  const editor = await readLyricWorkspace(ctx, trackId);
  assert.equal(editor.lyrics.lines[0].tlyric, '我爱音乐');
  setMode(sqlite, 'original');
  const original = await readTrackLyrics(ctx, trackId);
  assert.equal(original.translation.lines[0], '我爱音乐');
  assert.equal(original.resultRef, displayed.resultRef);
  assert.equal(lookups, 1);
  assert.deepEqual(files, before);
});
