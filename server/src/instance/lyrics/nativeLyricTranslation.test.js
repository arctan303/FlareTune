import assert from 'node:assert/strict';
import test from 'node:test';
import { readTrackLyrics, saveTrackLyrics, translateTrackLyrics } from '../freshLyrics.js';
import { fixture, newRevision, trackId } from './nativeLyrics.fixture.js';

test('draft AI repairs malformed language detection once, then translates and signs the draft', async t => {
  const { first, current, files } = fixture(t, null);
  const requested = [];
  const complete = async (_context, messages) => {
    requested.push(messages[0].content);
    return ['{}', '{"language":"en"}', '{"lines":["你好"]}'][requested.length - 1];
  };
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines: [{ time: 1, text: 'Hello' }],
    translationLanguage: 'zh' }, { complete });
  assert.deepEqual(draft.lines, [{ time: 1, text: 'Hello', tlyric: '你好' }]);
  assert.equal(requested.length, 3);
  assert.match(requested[0], /Identify/u);
  assert.match(requested[1], /Identify/u);
  assert.match(requested[2], /Translate/u);
  assert.ok(draft.receipt);
  assert.equal(current(), undefined);
  assert.equal(files.size, 0);
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision, lines: draft.lines, translationLanguage: 'zh',
    aiReceipt: draft.receipt }, { workspace: true });
  assert.equal(saved.asset.translationDecision.sourceLanguage, 'en');
  assert.equal(saved.asset.translationDecision.status, 'translated');
  assert.equal(saved.song.language, null);
});

test('AI sees the full song in order and saves only corresponding translations without changing any timing', async t => {
  const { first, second, files } = fixture(t);
  const lines = [
    { time: 0, text: 'Fixture', tlyric: 'Old title translation' },
    { time: 1, text: 'Lyrics by Anna' },
    { time: 3, endTime: 4, text: 'Mmm, yeah (yeah)', tlyric: 'Old vocalization translation' },
    { time: 5, endTime: 7, text: 'Stay, Anna', words: [
      { text: 'Stay, ', startTime: 5, endTime: 6 }, { text: 'Anna', startTime: 6, endTime: 7 },
    ] },
    { time: 8, text: 'This town has no way out' },
    { time: 10, text: 'Stay, Anna' },
    { time: 32, text: 'Fixture' },
  ];
  const expected = ['', '', '', '留下吧，Anna', '这座小镇没有出路', 'Anna，别走', '固定点'];
  let calls = 0;
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, { complete: async (_context, messages) => {
    calls++;
    assert.deepEqual(JSON.parse(messages[1].content), { lines: lines.map(({ text }) => text) });
    assert.match(messages[0].content, /Simplified Chinese.*Read all original lines in order.*preserve original spellings.*empty string/isu);
    return JSON.stringify({ lines: expected });
  } });
  assert.equal(calls, 1);
  assert.deepEqual(draft.lines, lines.map((line, index) => ({ ...line, tlyric: expected[index] })));
  assert.equal(files.size, 0);
  await saveTrackLyrics(first, trackId, { ...newRevision, lines: draft.lines, aiReceipt: draft.receipt });
  const read = await readTrackLyrics(second, trackId);
  assert.deepEqual(read.translation.lines, expected);
  assert.deepEqual(read.lines.map(({ tlyric, ...line }) => line), lines.map(({ tlyric, ...line }) => line));
});

test('language tagging samples the whole song with few short lines and skips metadata and vocalizations', async t => {
  const { first } = fixture(t, null);
  const verses = Array.from({ length: 92 }, (_, index) => ({ text: `第${index}段唱词${'清风'.repeat(100)}` }));
  const lines = [{ text: 'Fixture' }, { text: 'Lyrics by Artist' }, { text: 'Yeah, yeah, yeah' }, ...verses];
  let calls = 0;
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, { complete: async (_context, messages) => {
    calls++;
    const sample = JSON.parse(messages[1].content);
    assert.equal(sample.length, 12);
    assert.ok(sample.every(text => [...text].length <= 160 && text.startsWith('第')));
    assert.ok(sample[0].startsWith('第0段') && sample.at(-1).startsWith('第91段'));
    assert.ok(sample.some(text => /^第4[0-9]段/u.test(text)));
    return '{"language":"zh"}';
  } });
  assert.equal(calls, 1);
  assert.equal(draft.status, 'not_needed');
  assert.deepEqual(draft.lines, lines);
});

test('a lyric consisting only of credits and vocalizations needs no model request', async t => {
  const { first } = fixture(t, null);
  const lines = [{ text: 'Lyrics by Artist' }, { text: 'Yeah, yeah, yeah' }, { text: 'La-la-la' }];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines },
    { complete: () => assert.fail('There is nothing to translate') });
  assert.equal(draft.status, 'not_needed');
  assert.deepEqual(draft.lines, lines);
});

test('an aligned AI draft can keep any row empty or unchanged through workbench save', async t => {
  const { first } = fixture(t);
  const lines = [{ time: 1, text: 'I hear the wind' }, { time: 3, text: 'Until morning' }];
  const translated = ['', 'Until morning'];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines },
    { complete: async () => JSON.stringify({ lines: translated }) });
  assert.deepEqual(draft.lines.map(line => line.tlyric), translated);
  await saveTrackLyrics(first, trackId, { ...newRevision, lines: draft.lines, aiReceipt: draft.receipt });
  const read = await readTrackLyrics(first, trackId);
  assert.deepEqual(read.translation.lines, translated);
});

test('an AI receipt for different translation text does not change manual draft validation', async t => {
  const { first } = fixture(t);
  const lines = [{ time: 1, text: 'I hear the wind' }];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines },
    { complete: async () => '{"lines":["我听见风声"]}' });
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision, lines: [{ ...lines[0], tlyric: 'Another English phrase' }],
    aiReceipt: draft.receipt });
  assert.equal(saved.translationAvailable, false);
});

test('translated text may keep a name in its original writing system', async t => {
  const { first } = fixture(t, 'ja');
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines: [{ text: 'さくら、風の音が聞こえる' }] },
    { complete: async () => '{"lines":["さくら，我听见风声"]}' });
  assert.equal(draft.lines[0].tlyric, 'さくら，我听见风声');
});

test('an opening sung title and a short word in a cross-line phrase keep their translations', async t => {
  const { first, sqlite } = fixture(t, 'es');
  sqlite.prepare("UPDATE tracks SET title = 'Lo'").run();
  const lines = [
    { time: 1, text: 'Written by Anna' },
    { time: 12, endTime: 13, text: 'Lo', words: [{ text: 'Lo', startTime: 12, endTime: 13 }] },
    { time: 13, text: 'necesito' },
    { time: 17, text: 'La-la-la' },
  ];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      assert.deepEqual(JSON.parse(messages[1].content), { lines: ['Written by Anna', 'Lo', 'necesito', 'La-la-la'] });
      return '{"lines":["","我需要的","是它",""]}';
    },
  });
  assert.deepEqual(draft.lines, lines.map((line, index) => ({ ...line, tlyric: ['', '我需要的', '是它', ''][index] })));
});

test('a standalone performer name keeps its original row without failing the other translations', async t => {
  const { first, sqlite } = fixture(t);
  sqlite.prepare("UPDATE tracks SET artist_display = 'Anna Song'").run();
  const lines = [{ time: 42, text: 'Anna Song!' }, { time: 44, text: 'Will we meet again?' }];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      assert.deepEqual(JSON.parse(messages[1].content), { lines: ['Anna Song!', 'Will we meet again?'] });
      return '{"lines":["","我们还会再见吗"]}';
    },
  });
  assert.deepEqual(draft.lines, [{ ...lines[0], tlyric: '' }, { ...lines[1], tlyric: '我们还会再见吗' }]);
});

test('AI can leave the opening credit blank and keep a later line with the same text', async t => {
  const { first, sqlite, files } = fixture(t, 'ko');
  sqlite.prepare("UPDATE tracks SET artist_display = 'Luna' WHERE id = ?").run(trackId);
  const credit = 'Silver Sound and luna';
  const lines = [
    { time: 2, endTime: 3, text: 'Listen closely' },
    { time: 4, endTime: 6, text: 'The show is about to begin' },
    { time: 7.46, endTime: 10.021, text: credit },
    { time: 18.21, endTime: 20, text: '우리 다시 만나자' },
    { time: 37, endTime: 40, text: credit },
  ];
  const expected = ['仔细听', '演出快开始了', '', '我们再见吧', '银声和卢娜'];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      assert.deepEqual(JSON.parse(messages[1].content), { lines: lines.map(line => line.text) });
      return JSON.stringify({ lines: expected });
    },
  });
  assert.deepEqual(draft.lines, lines.map((line, index) => ({ ...line, tlyric: expected[index] })));
  assert.equal(files.size, 0);
});

test('the complete original of a long draft stays within the model request size guard', async t => {
  const { first } = fixture(t);
  const vocalization = 'La '.repeat(9) + 'La';
  const lines = [{ text: 'We hear the music' }, ...Array.from({ length: 1900 }, () => ({ text: vocalization }))];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      assert.ok(Buffer.byteLength(JSON.stringify(messages)) <= 96 * 1024);
      return JSON.stringify({ lines: ['我们听见音乐', ...lines.slice(1).map(() => '')] });
    },
  });
  assert.equal(draft.lines.length, lines.length);
  assert.equal(draft.lines[0].tlyric, '我们听见音乐');
});

test('malformed or empty translations fail once and keep the saved lyrics available for a manual retry', async t => {
  const { first } = fixture(t);
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision,
    lines: [{ time: 1, text: 'I still need you', tlyric: '我仍然需要你' }, { time: 4, text: 'Until morning', tlyric: '直到天亮' }] });
  for (const invalidReply of ['invalid JSON', '{"lines":["你好"]}', '{"lines":[null,"你好"]}',
    '{"lines":["你好\\n再见","你好"]}', '{"lines":[" ",""]}']) {
    let calls = 0;
    await assert.rejects(() => translateTrackLyrics(first, trackId, { resultRef: saved.resultRef },
      { complete: async () => { calls++; return invalidReply; } }), { code: 'INVALID_LYRIC_AI_OUTPUT' });
    assert.equal(calls, 1);
  }
  const read = await readTrackLyrics(first, trackId);
  assert.equal(read.etag, saved.etag);
  assert.deepEqual(read.translation.lines, ['我仍然需要你', '直到天亮']);
  const retried = await translateTrackLyrics(first, trackId, { resultRef: saved.resultRef },
    { complete: async () => '{"lines":["直到清晨","Until morning"]}' });
  assert.deepEqual(retried.translation.lines, ['直到清晨', 'Until morning']);
});

test('completed translation uses the latest authorized CAS and never overwrites a newer manual draft', async t => {
  const { first, second } = fixture(t);
  const firstSave = await saveTrackLyrics(first, trackId, { ...newRevision, lines: [{ time: 1, text: 'Hello' }] });
  const complete = async () => {
    await saveTrackLyrics(second, trackId, { ...newRevision, expectedRevision: firstSave.revision, etag: firstSave.etag,
      lines: [{ time: 1, text: 'The winning edit' }] });
    return '{"lines":["你好"]}';
  };
  await assert.rejects(() => translateTrackLyrics(first, trackId, { resultRef: firstSave.resultRef }, { complete }),
    { code: 'LYRIC_RESULT_CHANGED' });
  const winning = await readTrackLyrics(first, trackId);
  assert.equal(winning.lines[0].text, 'The winning edit');
  assert.equal(winning.translationAvailable, false);
});
