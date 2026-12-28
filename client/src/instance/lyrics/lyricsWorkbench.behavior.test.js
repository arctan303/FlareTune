import assert from 'node:assert/strict';
import test from 'node:test';
import { validateLyricRows } from '../../../../shared/extensions/web/lyrics-workbench/client/editor.js';
import { timelineShiftAtX } from '../../../../shared/extensions/web/lyrics-workbench/client/timelineShift.js';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];
const text = node => typeof node === 'string' ? node
  : [node?.props?.children].flat(Infinity).filter(child => child != null).map(text).join('');

test('validateLyricRows flags untimed rows before timed rows in red', () => {
  const errors = validateLyricRows([
    { key: '0', time: '', originalTime: '', text: 'intro', translation: '' },
    { key: '1', time: '00:05.000', originalTime: '00:05.000', text: 'first', translation: '' },
    { key: '2', time: '', originalTime: '', text: 'outro', translation: '' },
  ]);
  assert.equal(errors['0']?.time?.source, '请填写时间');
  assert.equal(errors['1'], undefined);
  assert.equal(errors['2'], undefined, 'trailing untimed row after timed rows is allowed');
  assert.equal(timelineShiftAtX(0, 100, 200), -5000);
  assert.equal(timelineShiftAtX(100, 100, 200), -5000);
  assert.equal(timelineShiftAtX(200, 100, 200), 0);
  assert.equal(timelineShiftAtX(300, 100, 200), 5000);
  assert.equal(timelineShiftAtX(400, 100, 200), 5000);
  assert.equal(timelineShiftAtX(100, 100, 0), 0);
  assert.equal(timelineShiftAtX(205, 100, 200), 250);
});

test('LyricsPluginPage resolves 409 conflict deadlock with explicit overwrite and uses saveTimeline for shift-only saves', async () => {
  const savedDocs = [];
  const savedTimelines = [];
  const translateCalls = [];
  const notices = [];
  const confirms = [];
  let rev = 1;
  let etag = 'etag-1';

  const makeWorkspace = () => ({
    revision: rev,
    recordingVersion: 'rec0',
    etag,
    aiCompletionEnabled: true,
    song: { id: 'trk_loc_1', title: 'Song', artist: 'Artist', language: 'en' },
    asset: {
      status: 'ready',
      offsetMs: 0,
      original: {
        source: 'lrclib',
        syncMode: 'line',
        interludes: [{ time: 10, endTime: 15 }],
        lines: [{ time: 5, text: 'Hello' }],
      },
      translation: { language: 'zh', lines: ['你好'] },
    },
    lyrics: {
      syncMode: 'line',
      lines: [{ time: 5, text: 'Hello', tlyric: '你好' }],
      tlyric: '[00:05.000]你好',
    },
  });

  const api = {
    getLyrics: async () => ({ data: makeWorkspace() }),
    saveLyricsTimeline: async (songId, payload) => {
      savedTimelines.push({ songId, payload });
      rev += 1;
      etag = `etag-${rev}`;
      return { data: makeWorkspace() };
    },
    saveLyricsDocument: async (songId, payload) => {
      savedDocs.push({ songId, payload });
      if (payload.expectedRevision === 1) {
        rev = 2;
        etag = 'etag-2';
        throw Object.assign(new Error('changed'), { status: 409, code: 'LYRIC_RESULT_CHANGED' });
      }
      rev += 1;
      etag = `etag-${rev}`;
      return { data: makeWorkspace() };
    },
    completeDraftLyrics: async (songId, body, options) => {
      translateCalls.push({ songId, body, signal: options?.signal });
      return { data: { lines: [{ time: 5.05, text: 'Hello', tlyric: '你好呀' }], translationLanguage: 'zh' } };
    },
  };

  const host = {
    isCurrent: () => true,
    signal: new AbortController().signal,
    session: { get: () => ({ authenticated: true, user: { role: 'member' } }) },
    notify: msg => notices.push(msg),
    navigate() {},
    returnToOrigin() {},
    lyrics: { changed() {} },
    beforeLeave: { register: () => () => {}, approve: () => true },
    player: { getSnapshot: () => ({ currentSong: null, currentTime: 0, duration: 100 }), subscribe: () => () => {} },
    features: { isAvailable: () => true },
  };

  const harness = createBackgroundModuleHarness({
    file: new URL('../../../../shared/extensions/web/lyrics-workbench/client/LyricsPluginPage.jsx', import.meta.url),
    render: (mod, props) => mod.default(props).type(props),
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../../../../../client/src/i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../../../../lyricSources.js': { lyricSourceLabel: source => source },
      '../../../../../client/src/components/SettingsControls.jsx': { SettingsToggle: 'toggle' },
      '../../../../../client/src/utils/lyricTimeline.js': { findActiveLyricLineIndex: () => -1 },
      '../../../../../client/src/components/lyrics/SyncedLyricText.jsx': 'synced-text',
      '../../../../../client/src/components/playerbar/ProgressBar.jsx': 'progress-bar',
      '../../../../../client/src/components/PageBackButton.jsx': 'back-button',
      './LyricsCandidatePanel.jsx': 'candidate-panel',
      './workspace.css': {},
      '../shared/messages.js': { workbenchMessage: key => key },
    },
    globals: {
      AbortController,
      crypto: { randomUUID: () => 'u1' },
      window: {
        confirm: msg => { confirms.push(msg); return true; },
        addEventListener() {},
        removeEventListener() {},
        setTimeout,
      },
      setTimeout,
      clearTimeout,
    },
  });

  const render = (pageId = 'current') => harness.render({ host, workspaceApi: api, pageId, context: { route: { songId: 'trk_loc_1' } } });
  render();
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  let tree = render();

  const btn = label => nodes(tree).find(node => node.type === 'button' && text(node).includes(label));

  // 1) Enabling cleanup in view mode persists across beginDraft() and shift-only edit still uses saveLyricsTimeline
  const viewAiMenuBtn = nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'cleanupWithDraft');
  assert.ok(viewAiMenuBtn, 'AI options popover trigger rendered in view mode');
  viewAiMenuBtn.props.onClick();
  tree = render();
  const viewCleanupToggle = nodes(tree).find(node => node.type === 'toggle' && node.props?.label === 'cleanupWithDraft');
  assert.ok(viewCleanupToggle, 'cleanupWithDraft toggle rendered inside AI popover in view mode');
  viewCleanupToggle.props.onChange({ target: { checked: true } });
  tree = render();

  btn('编辑歌词').props.onClick();
  tree = render();
  const editAiMenuBtn = nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'cleanupWithDraft');
  assert.ok(editAiMenuBtn.props.className.includes('has-option'), 'beginDraft preserves cleanupWithDraft option');
  assert.equal(
    nodes(tree).find(node => typeof node.props?.onChange === 'function' && node.props?.value === 0),
    undefined,
    'TimelineShiftRail is hidden by default until toggled open',
  );
  btn('时间轴位移').props.onClick();
  tree = render();
  const shiftRail = nodes(tree).find(node => typeof node.props?.onChange === 'function' && node.props?.value === 0);
  assert.ok(shiftRail, 'TimelineShiftRail rendered after toggling');
  shiftRail.props.onChange(50);
  tree = render();
  await btn('保存').props.onClick();
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  tree = render();
  assert.equal(savedTimelines.length, 1);
  assert.equal(savedTimelines[0].payload.deltaMs, 50);
  assert.equal(savedDocs.length, 0);

  // Reset rev/etag to trigger 409 on next document save
  rev = 1;
  etag = 'etag-1';
  await btn('刷新').props.onClick();
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  tree = render();

  // 2) Clear translation on tools tab emits feedback toast and hits 409 on save, then overwrites cleanly
  tree = render('tools');
  btn('清除译文').props.onClick();
  assert.ok(notices.includes('已清除草稿译文，保存后生效'));
  tree = render('current');
  await btn('保存').props.onClick();
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  tree = render();
  assert.equal(savedDocs.length, 1);
  assert.ok(btn('以当前草稿覆盖最新版'), '409 conflict exposes explicit overwrite action');

  await btn('以当前草稿覆盖最新版').props.onClick();
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  tree = render();
  assert.equal(savedDocs.length, 2);
  assert.equal(savedDocs[1].payload.expectedRevision, 2, 'overwrite syncs editingVersionRef to latest revision');
  assert.equal(savedDocs[1].payload.etag, 'etag-2');
  assert.equal(btn('以当前草稿覆盖最新版'), undefined);

  // 3) completeDraftWithLines passes AbortSignal, honors cleanup popover toggle, and shifts interludes before setShift(0)
  btn('编辑歌词').props.onClick();
  tree = render();
  assert.equal(
    nodes(tree).find(node => typeof node.props?.onChange === 'function' && node.props?.value === 0),
    undefined,
    'TimelineShiftRail resets to hidden after saving',
  );
  btn('时间轴位移').props.onClick();
  tree = render();
  const shiftRail2 = nodes(tree).find(node => typeof node.props?.onChange === 'function' && node.props?.value === 0);
  shiftRail2.props.onChange(50);
  tree = render();
  const aiMenuBtn = nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'cleanupWithDraft');
  assert.ok(aiMenuBtn, 'AI options popover trigger rendered');
  aiMenuBtn.props.onClick();
  tree = render();
  const cleanupToggle = nodes(tree).find(node => node.type === 'toggle' && node.props?.label === 'cleanupWithDraft');
  assert.ok(cleanupToggle, 'cleanupWithDraft toggle rendered inside AI popover');
  cleanupToggle.props.onChange({ target: { checked: true } });
  tree = render();
  await btn('AI 补全').props.onClick();
  await flushBackgroundAsync();
  await flushBackgroundAsync();
  tree = render();
  assert.equal(translateCalls.length, 1);
  assert.equal(translateCalls[0].body.cleanDirtyLyrics, true, 'cleanup popover option is forwarded to AI completion');
  assert.ok(translateCalls[0].signal instanceof AbortSignal, 'completeDraftLyrics receives AbortSignal');
  await btn('保存').props.onClick();
  await flushBackgroundAsync();
  assert.deepEqual(JSON.parse(JSON.stringify(savedDocs.at(-1).payload.interludes)), [{ time: 10.05, endTime: 15.05 }],
    'interludes shifted by +50ms before AI response reset shift to 0');

  harness.unmount();
});
