import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const flatten = node => node && typeof node === 'object'
  ? [node, ...(node.props?.children || []).flat(Infinity).flatMap(flatten)] : [];
const text = node => typeof node === 'string' ? node : node?.props?.children?.flat(Infinity).map(text).join('') ?? '';
const button = (tree, label) => flatten(tree).find(node => node.type === 'button' && (text(node) === label || node.props?.['aria-label'] === label));

function settingsHarness(request, { currentSong = () => null, exportName, file = './LyricWorkbenchSettings.jsx' } = {}) {
  return createBackgroundModuleHarness({ file: new URL(file, import.meta.url), exportName, globals: { AbortController, AbortSignal },
    modules: {
      'lucide-react': new Proxy({}, { get: () => 'icon' }),
      '../../../shared/lyricSources.js': { LYRIC_TRANSLATION_TARGETS: ['zh', 'en'], MAX_LYRIC_SOURCES: 8 },
      '../../../shared/extensions/web/lyrics-workbench/shared/translation-languages.js': { translationTargetLabel: value => value },
      '../i18n/index.js': { t: (value, fields) => value.replace(/\{(\w+)\}/gu, (_, key) => fields?.[key] ?? key),
        useLocale: () => 'zh', formatNumber: value => new Intl.NumberFormat('zh').format(value) },
      '../instance/api.js': { instanceRequest: request },
      '../store/usePlayerStore.js': { usePlayerStore: select => select({ currentSong: currentSong() }) },
      './SettingsSection.jsx': 'section', './SettingsEditDialog.jsx': 'dialog', './SettingsSkeleton.jsx': 'skeleton',
      './SelectControl.jsx': 'select', './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button', SettingsToggle: 'toggle' },
      './SettingsReadOnly.jsx': { SettingsInput: 'input', SettingsTextarea: 'textarea' },
    },
  });
}

test('editing lyric policy survives a same-account session refresh and saves with the current CSRF token', async () => {
  const calls = [];
  const policy = { revision: 4, value: { onlineEnabled: true, completionEnabled: true, targetLanguage: 'zh' } };
  const harness = settingsHarness(async (path, options) => {
    calls.push({ path, options });
    if (path === 'admin/ai/plans') return { plans: [{ id: 'aim_one', model: 'fixture', name: 'Plan', isDefault: true, enabled: true, hasKey: true }] };
    if (options.method === 'PUT') return { revision: 5, value: options.body.value };
    return policy;
  });
  harness.render({ session: { user: { accountId: 'same-admin' }, csrfToken: 'old' } });
  await flushBackgroundAsync();
  flatten(harness.render()).find(node => node.type === 'section').props.action.props.onClick();
  const view = harness.render({ session: { user: { accountId: 'same-admin' }, csrfToken: 'current' } });
  assert.ok(flatten(view).some(node => node.type === 'dialog'));
  const select = flatten(view).find(node => node.type === 'select');
  assert.equal(select.props.value, 'aim_one');
  select.props.onChange({ target: { value: '' } });
  flatten(harness.render()).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  const mutation = calls.find(call => call.options.method === 'PUT');
  assert.equal(mutation.options.csrfToken, 'current');
  assert.equal(mutation.options.body.value.aiProfileId, null);
  assert.equal(mutation.options.body.expectedRevision, 4);
  assert.equal(calls.length, 3);
  harness.unmount();
});

test('inline translation language cancels locally and retries without losing the shared policy', async () => {
  const writes = [];
  const policy = { revision: 4, value: { onlineEnabled: true, targetLanguage: 'zh' } };
  const harness = settingsHarness(async (_path, options) => {
    if (options.method !== 'PUT') return policy;
    writes.push(options.body);
    if (writes.length === 1) throw new Error('offline');
    return { revision: 5, value: options.body.value };
  }, { file: './LyricTranslationLanguageSettings.jsx' });
  harness.render({ session: { user: { accountId: 'admin' }, csrfToken: 'csrf' } });
  await flushBackgroundAsync();
  const field = type => flatten(harness.render()).find(node => node.type === type);
  const change = () => field('select').props.onChange({ target: { value: 'en' } });
  assert.equal(field('dialog'), undefined);
  change();
  button(harness.render(), '取消').props.onClick();
  assert.equal(field('select').props.value, 'zh');
  assert.equal(writes.length, 0);
  change();
  await field('form').props.onSubmit({ preventDefault() {} });
  assert.equal(field('select').props.value, 'en');
  assert.ok(button(harness.render(), '保存'));
  await field('form').props.onSubmit({ preventDefault() {} });
  assert.equal(writes.length, 2);
  assert.equal(writes[1].expectedRevision, 4);
  assert.equal(writes[1].value.onlineEnabled, true);
  assert.equal(writes[1].value.targetLanguage, 'en');
  assert.equal(button(harness.render(), '保存'), undefined);
  harness.unmount();
});

test('content language submits only confirmed changes and detects a server ignoring script preferences', async () => {
  const writes = [];
  const policy = { revision: 3, value: { onlineEnabled: true, targetLanguage: 'ja', chineseScript: 'original' } };
  const harness = settingsHarness(async (_path, options) => {
    if (options.method !== 'PUT') return policy;
    writes.push(options.body);
    if (writes.length === 1) throw new Error('offline');
    if (writes.length === 2) return { revision: 4, value: options.body.value };
    return { revision: 5, value: { onlineEnabled: true, targetLanguage: 'ja' } };
  }, { file: './LyricTranslationLanguageSettings.jsx' });
  harness.render({ session: { user: { accountId: 'admin' }, csrfToken: 'csrf' } });
  await flushBackgroundAsync();
  const view = () => flatten(harness.render());
  const script = () => view().find(node => node.props?.['aria-label'] === '中文简繁转换');
  const change = value => script().props.onChange({ target: { value } });
  const save = () => view().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  change('traditional');
  button(harness.render(), '取消').props.onClick();
  assert.equal(script().props.value, 'original');
  assert.equal(writes.length, 0);
  change('simplified');
  await save();
  assert.equal(script().props.value, 'simplified');
  await save();
  assert.equal(writes[1].value.targetLanguage, 'ja');
  assert.equal(writes[1].value.chineseScript, 'simplified');
  assert.equal(button(harness.render(), '保存'), undefined);
  change('traditional');
  await save();
  assert.equal(script(), undefined);
  assert.match(text(harness.render()), /简繁转换未保存/);
  harness.unmount();
});

test('DeepSeek thinking starts off and shares the lyric settings draft and save lifecycle', async () => {
  const mutations = [];
  const plans = [
    { id: 'deepseek', kind: 'deepseek', model: 'deepseek-flash', name: 'DeepSeek', isDefault: true, enabled: true, hasKey: true },
    { id: 'other', kind: 'openai', model: 'gpt-example', name: 'Other', enabled: true, hasKey: true },
  ];
  const harness = settingsHarness(async (path, options) => {
    if (path === 'admin/ai/plans') return { plans };
    if (options.method === 'PUT') {
      mutations.push(options.body);
      return { revision: 5, value: options.body.value };
    }
    return { revision: 4, value: { onlineEnabled: true, completionEnabled: true, targetLanguage: 'zh' } };
  });
  const view = () => flatten(harness.render());
  const open = () => view().find(node => node.type === 'section').props.action.props.onClick();
  const thinking = () => view().find(node => node.type === 'toggle' && node.props.label === '思考模式');
  const select = value => view().find(node => node.type === 'select').props.onChange({ target: { value } });
  const summaryState = () => view().find(node => node.type === 'section').props.meta;
  harness.render({ session: { user: { accountId: 'admin' }, csrfToken: 'csrf' } });
  await flushBackgroundAsync();

  assert.equal(summaryState(), '联网获取歌词 · 歌词 AI');
  open();
  assert.equal(thinking().props.checked, false);
  assert.equal(thinking().props['aria-describedby'], thinking().props.description.props.id);
  assert.match(text(thinking().props.description), /可能改善歌词翻译效果.*增加补译耗时/);
  thinking().props.onChange({ target: { checked: true } });
  select('other');
  assert.equal(thinking(), undefined);
  select('deepseek');
  assert.equal(thinking().props.checked, true);
  assert.equal(summaryState(), '联网获取歌词 · 歌词 AI');
  view().find(node => node.type === 'dialog').props.onClose();
  assert.equal(mutations.length, 0);

  open();
  assert.equal(thinking().props.checked, false);
  thinking().props.onChange({ target: { checked: true } });
  view().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].value.thinkingEnabled, true);
  assert.equal(mutations[0].expectedRevision, 4);
  assert.equal(summaryState(), '联网获取歌词 · 歌词 AI');
  open();
  assert.equal(thinking().props.checked, true);
  harness.unmount();
});

test('source probe uses the current track, shows the failed stage and allows a fresh lookup without saving', async () => {
  let playing = { title: 'First track', artist: 'First artist', duration: 190 };
  const calls = [], busy = [];
  const harness = settingsHarness(async (path, options) => {
    calls.push({ path, options });
    return calls.length === 1 ? { status: 'failed', stage: 'download', kind: 'timeout', candidateCount: 2, elapsedMs: 2100 }
      : { status: 'ready', stage: 'parse', syncMode: 'word', candidateCount: 3, lineCount: 20, hasTranslation: false, elapsedMs: 500 };
  }, { currentSong: () => playing, exportName: 'SourceProbe' });
  const draft = { protocol: 'auto', searchUrl: 'https://lyrics.example.com/search',
    downloadUrl: 'https://lyrics.example.com/download', translationLanguage: 'zh' };
  const view = () => harness.render();
  const input = (tree, index) => flatten(tree).filter(node => node.type === 'input')[index];
  const feedback = tree => {
    const node = flatten(tree).find(node => typeof node.type === 'function');
    return node ? node.type(node.props) : null;
  };
  harness.render({ draft, options: { csrfToken: 'csrf' }, disabled: false, setParentBusy: value => busy.push(value) });
  assert.equal(input(view(), 0).props.value, 'First track');
  assert.equal(input(view(), 1).props.value, 'First artist');
  button(view(), '开始测试').props.onClick();
  await flushBackgroundAsync();
  const error = feedback(view());
  assert.equal(error.props.role, 'alert');
  assert.match(text(error), /测试失败（下载）：请求超时/);
  assert.match(text(error), /耗时 2\.1 秒/);
  assert.equal(calls[0].options.body.song.duration, 190);

  playing = { title: 'Second track', artist: 'Second artist', duration: 200 };
  button(view(), '使用当前歌曲').props.onClick();
  assert.equal(feedback(view()), null);
  assert.equal(input(view(), 0).props.value, 'Second track');
  input(view(), 1).props.onChange({ target: { value: ' Alternate artist ' } });
  button(view(), '开始测试').props.onClick();
  await flushBackgroundAsync();
  const success = feedback(view());
  assert.equal(success.props.role, 'status');
  assert.match(text(success), /3 个候选，20 行歌词，逐字，无翻译/);
  assert.match(text(success), /耗时 0\.5 秒/);
  assert.equal(calls[1].options.body.song.artist, 'Alternate artist');
  assert.equal(calls[1].options.body.song.duration, undefined);
  assert.ok(calls.every(call => call.path === 'admin/lyrics/sources/test' && call.options.method === 'POST'));
  assert.deepEqual(busy, [true, false, true, false]);
  harness.unmount();
});
