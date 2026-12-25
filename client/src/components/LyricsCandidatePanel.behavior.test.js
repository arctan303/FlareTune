import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { button, deferred, flushAsync, hookComponent, nodes } from '../test/lyricCandidateHarness.js';
import * as helpers from '../../../shared/extensions/web/lyrics-workbench/client/candidates.js';
import * as languages from '../../../shared/translationLanguages.js';

const hit = id => ({ source: id[0], providerLyricId: id, matchedTitle: id, matchedArtist: 'Artist', durationDelta: 0 });
const many = Array.from({ length: 52 }, (_, i) => hit('a' + (i + 1)));
const all = [...many, ...['b1', 'c1', 'd1', 'e1', 'b2', 'c2', 'd2', 'e2'].map(hit)];
const ready = (batch, language = 'zh') => ({ data: { targetLanguage: language, results: batch.map(candidate => {
  const best = candidate.providerLyricId === 'e2';
  return { ...candidate, state: 'ready', syncMode: best ? 'word' : 'line',
    ranking: { eligible: true, score: best ? 24 : 19, version: 11, sync: best ? 12 : 8, translation: best ? 1 : 0 } };
}) } });
const cards = tree => nodes(tree).filter(node => node.props['aria-pressed'] !== undefined);
const selected = tree => nodes(tree).find(node => node.type === 'preview')?.props.value.providerLyricId;
const submit = tree => nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
const renderNext = async ui => { await flushAsync(); return ui.render(); };

async function panel(t, { inspect = batch => ready(batch), search = () => ({ data: { candidates: all } }) } = {}) {
  const calls = [];
  const ui = hookComponent({
    file: fileURLToPath(new URL('../../../shared/extensions/web/lyrics-workbench/client/LyricsCandidatePanel.jsx', import.meta.url)),
    modules: {
      'lucide-react': { Loader2: 'loading', Search: 'search' },
      '../../../../../client/src/i18n/index.js': { t: value => value, useLocale: () => 'zh' },
      '../../../../../client/src/components/SelectControl.jsx': 'select',
      './candidates.js': helpers,
      '../../../../translationLanguages.js': languages,
    },
    globals: { AbortController, setInterval, clearInterval },
  });
  const props = {
    authenticated: true, canEdit: true, Preview: 'preview', song: { id: 'song', title: 'Song', artist: 'Artist' },
    onImport() { assert.fail('Checking lyrics must not import a draft'); },
    api: {
      async getSources() { return { data: { targetLanguage: 'zh', sources: ['a', 'b', 'c', 'd', 'e'] } }; },
      getLyricsCandidates: search,
      inspectLyricsCandidates(id, batch, { signal }) {
        calls.push({ id, ids: Array.from(batch, item => item.providerLyricId), signal });
        return inspect(batch, calls.length);
      },
    },
  };
  t.after(() => ui.unmount());
  submit(ui.render(props));
  await renderNext(ui);
  return { ui, props, calls };
}

test('first round is usable while the next is pending, keeps manual selection and stops before extra candidates', async t => {
  const pause = deferred();
  const { ui, calls } = await panel(t, { inspect: async (batch, index) => {
    if (index === 2) await pause.promise;
    return ready(batch);
  } });
  const first = await renderNext(ui);
  assert.deepEqual(calls.map(call => call.ids), [['a1', 'b1', 'c1', 'd1'], ['e1', 'a2', 'b2', 'c2']]);
  assert.equal(selected(first), 'a1');
  cards(first).find(card => card.props.key === 'b:b1').props.onClick();
  assert.equal(selected(ui.render()), 'b1');
  assert.equal(calls[1].signal.aborted, false);
  pause.resolve();
  await renderNext(ui);
  const complete = await renderNext(ui);
  assert.deepEqual(calls.map(call => call.ids).slice(2), [['d2', 'e2']]);
  assert.equal(cards(complete)[0].props.key, 'e:e2');
  assert.equal(selected(complete), 'b1');
  button(complete, '继续检查').props.onClick();
  const continued = await renderNext(ui);
  assert.deepEqual(calls[3].ids, ['a3', 'a4', 'a5', 'a6']);
  assert.equal(selected(continued), 'b1');
  assert.equal(calls.length, 4);
});

test('a failed batch cannot hide the better second result of the last source', async t => {
  const { ui, calls } = await panel(t, { inspect: async (batch, index) => {
    if (index === 2) throw new Error('Temporary failure');
    return ready(batch);
  } });
  await renderNext(ui);
  await renderNext(ui);
  const result = await renderNext(ui);
  assert.equal(calls.length, 3);
  assert.equal(selected(result), 'e2');
  assert.ok(button(result, '重试失败项'));
});

test('a replacement search cancels the old batch and ignores its late winner', async t => {
  const pause = deferred();
  let searches = 0;
  const { ui, calls } = await panel(t, {
    search: () => ({ data: { candidates: ++searches === 1 ? all : [hit('x1')] } }),
    inspect: async (batch, index) => {
      if (index === 2) await pause.promise;
      return ready(batch);
    },
  });
  submit(await renderNext(ui));
  assert.equal(calls[1].signal.aborted, true);
  await renderNext(ui);
  assert.equal(selected(await renderNext(ui)), 'x1');
  pause.resolve();
  assert.equal(selected(await renderNext(ui)), 'x1');
  assert.equal(calls.length, 3);
});

test('hiding the workbench or ending the session cancels outstanding work', async t => {
  const pause = deferred();
  const { ui, props, calls } = await panel(t, { inspect: () => pause.promise });
  ui.render({ ...props, active: false });
  assert.equal(calls[0].signal.aborted, true);
  pause.resolve(ready(all));
  assert.equal(selected(await renderNext(ui)), undefined);
  ui.render({ ...props, authenticated: false });
  ui.render(props);
  assert.equal(calls.length, 1);
  assert.equal(cards(ui.render()).length, 0);
});

test('unmounting a song cancels an unfinished search before it can schedule any previews', async t => {
  const response = deferred();
  let signal;
  const { ui, calls } = await panel(t, { search: (_, options) => { signal = options.signal; return response.promise; } });
  ui.unmount();
  assert.equal(signal.aborted, true);
  response.resolve({ data: { candidates: all } });
  await flushAsync();
  assert.equal(calls.length, 0);
});
