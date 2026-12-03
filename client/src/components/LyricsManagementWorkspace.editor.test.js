import test from 'node:test';
import assert from 'node:assert/strict';
import { insertLyricRow, parseLyricTime, serializeLyricEditorRows, validateLyricRows } from './LyricsManagementWorkspace.editor.js';
import { projectInterludeShift } from '../../../shared/extensions/web/lyrics-workbench/client/timelineShift.js';

const row = (key, time, text = '歌词', originalTime = time) => ({
  key, time, originalTime, text, originalText: text, translation: '',
});

test('imported word timing keeps sub-millisecond precision until the final save', () => {
  const imported = { ...row('word', '00:01.001', 'Hello'), originalTimeValue: 1.0006,
    words: [{ text: 'Hello', startTime: 1.0006, endTime: 2.0006 }], endTime: 2.0006,
    translation: '你好' };
  const [unchanged] = serializeLyricEditorRows([imported]);
  assert.equal(unchanged.time, 1.0006);
  assert.equal(unchanged.words[0].startTime, 1.0006);
  const [shifted] = serializeLyricEditorRows([imported], 50);
  assert.equal(shifted.time, 1.051);
  assert.equal(shifted.words[0].startTime, 1.051);
  assert.equal(shifted.tlyric, '你好');
});

test('imported line timing preserves a valid end time through manual save and offset', () => {
  const imported = { ...row('line', '00:06.590', 'Hello'), originalTimeValue: 6.59, endTime: 11.52,
    translation: '你好' };
  assert.deepEqual(serializeLyricEditorRows([imported]), [{ time: 6.59, endTime: 11.52, text: 'Hello', tlyric: '你好' }]);
  assert.deepEqual(serializeLyricEditorRows([imported], 50), [{ time: 6.64, endTime: 11.57, text: 'Hello', tlyric: '你好' }]);
  assert.equal(serializeLyricEditorRows([{ ...imported, time: '00:12.000' }])[0].endTime, undefined);
});

test('manual time shift clips interludes at zero and removes ones fully before the song', () => {
  assert.deepEqual(projectInterludeShift([{ time: 0, endTime: 2 }, { time: 2.5, endTime: 6 }], -3000),
    [{ time: 0, endTime: 3 }]);
});

test('inline editor inserts an empty row directly after the active lyric', () => {
  const rows = [row('a', '00:20.000'), row('b', '00:25.000')];
  const next = insertLyricRow(rows, 'a', 'new-1');
  assert.deepEqual(next.map((item) => item.key), ['a', 'new-1', 'b']);
  assert.equal(next[1].text, '');
  assert.equal(next[1].time, '');
  assert.equal(rows.length, 2);
});

test('inline editor rejects a time outside adjacent lyric timestamps', () => {
  const rows = [row('a', '00:20.000'), row('new-1', '00:54.000'), row('b', '00:25.000')];
  const errors = validateLyricRows(rows);
  assert.equal(errors['new-1'].time.source, '应不晚于下一行 {p0}');
  assert.equal(errors['new-1'].time.values.p0, '00:25.000');
  assert.equal(errors.b.time.source, '应不早于上一行 {p0}');
  assert.equal(errors.b.time.values.p0, '00:54.000');
  assert.deepEqual(validateLyricRows([row('a', '00:20.000'), row('new-1', '00:22.500'), row('b', '00:25.000')]), {});
});

test('inline editor requires valid times for newly inserted timed rows', () => {
  const rows = [row('a', '00:20.000'), row('new-1', '', '', ''), row('b', '00:25.000')];
  const errors = validateLyricRows(rows);
  assert.equal(errors['new-1'].time.source, '请填写时间');
  assert.equal(errors['new-1'].text.source, '请填写歌词');
  assert.equal(validateLyricRows([row('a', '00:20.000'), row('b', '00:99.000')]).b.time.source, '时间格式应为 mm:ss.mmm');
  assert.equal(parseLyricTime('00:22.500'), 22.5);
  assert.equal(parseLyricTime('00:99.000'), null);
});

test('untimed lyrics can add another untimed row', () => {
  assert.deepEqual(validateLyricRows([row('a', '', '第一行'), row('new-1', '', '第二行', '')]), {});
});
