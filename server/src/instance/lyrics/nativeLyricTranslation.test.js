import assert from 'node:assert/strict';
import test from 'node:test';
import { readLyricWorkspace, readTrackLyrics, saveTrackLyrics, translateTrackLyrics } from '../freshLyrics.js';
import { fixture, newRevision, trackId } from './nativeLyrics.fixture.js';

test('draft AI repairs malformed language detection once, then translates and signs the draft', async t => {
  const { first, current, files, sqlite } = fixture(t, null);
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
  assert.equal(saved.song.language, 'en');
  const row = sqlite.prepare('SELECT language, metadata_json FROM tracks WHERE id = ?').get(trackId);
  assert.equal(row.language, 'en');
  assert.equal(JSON.parse(row.metadata_json).languageSource, 'lyrics');
  assert.equal(requested.length, 3);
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
    assert.deepEqual(JSON.parse(messages[1].content), { lines: Object.fromEntries(lines.map(({ text }, i) => [String(i), text])) });
    assert.match(messages[0].content, /Simplified Chinese.*Read all original lines in order.*preserve original spellings/isu);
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

test('an aligned AI draft keeps empty rows and gently blanks echoed lines without rejecting the song', async t => {
  const { first } = fixture(t);
  const lines = [{ time: 1, text: 'I hear the wind' }, { time: 3, text: 'Until morning' }, { time: 5, text: 'Oh oh oh' }];
  let calls = 0;
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async () => {
      calls++;
      if (calls === 1) return JSON.stringify({ lines: ['我听见风声', 'Until morning', ''] });
      // Repair still echoes the line; gentle post-processing blanks only that row instead of failing the song.
      return JSON.stringify({ lines: ['Until morning.'] });
    },
  });
  assert.equal(calls, 2);
  assert.deepEqual(draft.lines.map(line => line.tlyric), ['我听见风声', '', '']);
  await saveTrackLyrics(first, trackId, { ...newRevision, lines: draft.lines, aiReceipt: draft.receipt });
  const read = await readTrackLyrics(first, trackId);
  assert.deepEqual(read.translation.lines, ['我听见风声', '', '']);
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
      assert.deepEqual(JSON.parse(messages[1].content), { lines: { 0: 'Written by Anna', 1: 'Lo', 2: 'necesito', 3: 'La-la-la' } });
      return '{"lines":{"1":"我需要的","2":"是它"}}';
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
      assert.deepEqual(JSON.parse(messages[1].content), { lines: { 0: 'Anna Song!', 1: 'Will we meet again?' } });
      return '{"lines":{"1":"我们还会再见吗"}}';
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
      assert.deepEqual(JSON.parse(messages[1].content), { lines: Object.fromEntries(lines.map((line, i) => [String(i), line.text])) });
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
      return JSON.stringify({ lines: { 0: '我们听见音乐' } });
    },
  });
  assert.equal(draft.lines.length, lines.length);
  assert.equal(draft.lines[0].tlyric, '我们听见音乐');
});

test('malformed or empty translations retry once then keep the saved lyrics available for a manual retry', async t => {
  const { first } = fixture(t);
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision,
    lines: [{ time: 1, text: 'I still need you', tlyric: '我仍然需要你' }, { time: 4, text: 'Until morning', tlyric: '直到天亮' }] });
  for (const invalidReply of ['invalid JSON', '{"lines":["你好"]}', '{"lines":{"0":123}}', '{"lines":[" ",""]}']) {
    let calls = 0;
    await assert.rejects(() => translateTrackLyrics(first, trackId, { resultRef: saved.resultRef },
      { complete: async () => { calls++; return invalidReply; } }), { code: 'INVALID_LYRIC_AI_OUTPUT' });
    assert.equal(calls, 2);
  }
  const read = await readTrackLyrics(first, trackId);
  assert.equal(read.etag, saved.etag);
  assert.deepEqual(read.translation.lines, ['我仍然需要你', '直到天亮']);
  // Retrying once recovers from a malformed first reply, and normalizes embedded newlines / null values.
  let recoveryCalls = 0;
  const retried = await translateTrackLyrics(first, trackId, { resultRef: saved.resultRef }, {
    complete: async () => {
      recoveryCalls++;
      return recoveryCalls === 1 ? 'not json' : '{"lines":{"0":"我仍然\\n需要你","1":null}}';
    },
  });
  assert.equal(recoveryCalls, 2);
  assert.deepEqual(retried.translation.lines, ['我仍然 需要你', '']);
});

test('indexed replies omit repeated trailing vocalizations cleanly and chunk long songs with global indices', async t => {
  const { first } = fixture(t, 'ja');
  const lines = [
    ...Array.from({ length: 105 }, (_, i) => ({ time: i, text: `歌詞行${i}` })),
    ...Array.from({ length: 14 }, (_, i) => ({ time: 105 + i, text: 'La-la-la, la-la-la-la' })),
  ];
  const seenChunks = [];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      const payload = JSON.parse(messages[1].content).lines;
      const keys = Object.keys(payload);
      seenChunks.push([Number(keys[0]), Number(keys.at(-1))]);
      // Omit all La-la-la lines instead of counting empty strings.
      const out = {};
      for (const [k, v] of Object.entries(payload)) {
        if (!v.startsWith('La-la-la')) out[k] = `译文${k}`;
      }
      return JSON.stringify({ lines: out });
    },
  });
  assert.deepEqual(seenChunks, [[0, 99], [100, 118]]);
  assert.equal(draft.lines[0].tlyric, '译文0');
  assert.equal(draft.lines[104].tlyric, '译文104');
  assert.equal(draft.lines[105].tlyric, '');
  assert.equal(draft.lines[118].tlyric, '');
});

test('mixed-language song prompts for foreign inserts and repairs echoed English lines once while leaving vocalizations blank', async t => {
  const { first } = fixture(t, 'ko');
  const lines = [
    { time: 1, text: 'Oh oh oh' },
    { time: 3, text: '내 곁에 있어줘' },
    { time: 6, text: "Don't you let me go" },
    { time: 9, text: "Baby don't you let me down" },
    { time: 12, text: '제발 가지 마' },
    { time: 15, text: 'You never say goodbye' },
  ];
  const requests = [];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      requests.push(messages);
      if (requests.length === 1) {
        assert.match(messages[0].content, /English or other foreign-language lines/iu);
        assert.match(messages[0].content, /Never copy or echo an original line unchanged/iu);
        return JSON.stringify({ lines: ['', '留在我身边吧', "Don't you let me go.", "baby don't you let me down!", '请不要离开', 'You never say goodbye'] });
      }
      const payload = JSON.parse(messages[1].content);
      assert.deepEqual(payload.items.map(item => item.index), [2, 3, 5]);
      assert.equal(payload.items[0].before, '내 곁에 있어줘');
      assert.equal(payload.items[0].after, "Baby don't you let me down");
      return JSON.stringify({ lines: ['别让我走', '宝贝别让我失望', '你从不说再见'] });
    },
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(draft.lines.map(line => line.tlyric), [
    '', '留在我身边吧', '别让我走', '宝贝别让我失望', '请不要离开', '你从不说再见',
  ]);
});

test('targeted echo repair failure falls back gently to blanking echoed lines and skips already-target-script lines', async t => {
  const { first } = fixture(t, 'ko');
  const lines = [
    { time: 1, text: '우리 다시 만나자' },
    { time: 4, text: '永远在一起' },
    { time: 7, text: "Don't you let me go" },
  ];
  const requests = [];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      requests.push(messages);
      if (requests.length === 1) {
        return JSON.stringify({ lines: ['我们再见吧', '永远在一起', "Don't you let me go"] });
      }
      throw new Error('upstream hiccup');
    },
  });
  assert.equal(requests.length, 2);
  // Only the English line is sent to repair; the Han-script line is skipped and stripped directly.
  assert.deepEqual(JSON.parse(requests[1][1].content).items.map(item => item.index), [2]);
  assert.deepEqual(draft.lines.map(line => line.tlyric), ['我们再见吧', '', '']);
});

test('whole-song echoed translation is rejected after repair fails to produce any non-echoed line', async t => {
  const { first } = fixture(t, 'ko');
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision,
    lines: [{ time: 1, text: "Don't you let me go", tlyric: '别让我走' }, { time: 4, text: 'You never say goodbye', tlyric: '你从不说再见' }] });
  let calls = 0;
  await assert.rejects(() => translateTrackLyrics(first, trackId, { resultRef: saved.resultRef }, {
    complete: async () => {
      calls++;
      return JSON.stringify({ lines: ["Don't you let me go", 'You never say goodbye'] });
    },
  }), { code: 'INVALID_LYRIC_AI_OUTPUT' });
  assert.equal(calls, 2);
  const read = await readTrackLyrics(first, trackId);
  assert.deepEqual(read.translation.lines, ['别让我走', '你从不说再见']);
});

test('reading a stored dirty artifact strips echoed translation lines without breaking valid rows', async t => {
  const { first, files, current } = fixture(t, 'ko');
  await saveTrackLyrics(first, trackId, { ...newRevision, lines: [
    { time: 1, text: '내 곁에 있어줘', tlyric: '留在我身边吧' },
    { time: 4, text: "Don't you let me go", tlyric: '别让我走' },
  ] });
  const record = current();
  const stored = JSON.parse(files.get(record.r2_key).text);
  stored.translation.lines = ['留在我身边吧', "Don't you let me go."];
  files.set(record.r2_key, { text: JSON.stringify(stored), etag: record.r2_etag });

  const playback = await readTrackLyrics(first, trackId);
  assert.equal(playback.translationAvailable, true);
  assert.deepEqual(playback.translation.lines, ['留在我身边吧', '']);

  const workspace = await readLyricWorkspace(first, trackId);
  assert.deepEqual(workspace.lyrics.lines.map(line => line.tlyric ?? ''), ['留在我身边吧', '']);
  assert.equal(workspace.lyrics.tlyric, '留在我身边吧\n');

  // If every stored translation line was an echo, playback hides the fake ready layer.
  stored.translation.lines = ['내 곁에 있어줘', "Don't you let me go"];
  files.set(record.r2_key, { text: JSON.stringify(stored), etag: record.r2_etag });
  const allEchoed = await readTrackLyrics(first, trackId);
  assert.equal(allEchoed.translationAvailable, false);
  assert.equal(allEchoed.translationState, 'unavailable');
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
