import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const artist = { id: 'local-14', name: 'Artist' };
const session = { user: { accountId: 'member' }, csrfToken: 'csrf' };

function createMenu(instanceRequest) {
  const toasts = [];
  const saved = [];
  const harness = createBackgroundModuleHarness({ file: new URL('./ArtistPhotoMenu.jsx', import.meta.url),
    modules: {
      'lucide-react': { Ellipsis: 'ellipsis', Loader2: 'loader' },
      '../i18n/index.js': { t: value => value },
      '../instance/api.js': { instanceRequest },
      '../store/useUIStore.js': { showToast: value => toasts.push(value) },
      '../utils/playerMenuKeyboard.js': { handlePlayerMenuKeyDown() {} },
      './ArtistPhotoSettings.jsx': 'manual-editor', './catalog/FloatingTrackMenu.jsx': 'floating-menu',
    }, globals: { AbortController }, nodes: { button: { focus() {} } },
  });
  const render = () => harness.render({ artist, session, onSaved: value => saved.push(value) });
  const open = () => {
    render().props.children[0].props.onClick();
    return render().props.children[1];
  };
  return { harness, render, open, toasts, saved };
}

test('artist photo menu offers automatic and manual replacement, and closing the manual draft writes nothing', () => {
  const fixture = createMenu(() => assert.fail('closing a draft must not call an automatic mutation'));
  const menu = fixture.open();
  assert.deepEqual(Array.from(menu.props.children, option => option.props.children.join('')), ['自动', '手动替换']);
  menu.props.children[1].props.onClick();
  const editor = fixture.render().props.children[2];
  assert.equal(editor.type, 'manual-editor');
  assert.equal(editor.props.artist.id, artist.id);
  editor.props.onClose();
  assert.equal(fixture.render().props.children[2], false);
  assert.deepEqual(fixture.saved, []);
  fixture.harness.unmount();
});

test('a normal member can request automatic selection without replacing the current photo on a miss', async () => {
  const calls = [];
  const fixture = createMenu(async (path, options) => {
    calls.push({ path, options });
    return calls.length === 1 ? { revision: 7 } : { revision: 7, outcome: 'no_match' };
  });
  await fixture.open().props.children[0].props.onClick();
  assert.deepEqual(calls.map(({ path }) => path), ['artists/local-14/photos', 'artists/local-14/photos/automatic']);
  assert.equal(calls[1].options.expectedAccountId, 'member');
  assert.equal(calls[1].options.method, 'POST');
  assert.equal(calls[1].options.body.expectedRevision, 7);
  assert.deepEqual(fixture.saved, []);
  assert.deepEqual(fixture.toasts, ['没有找到合适的高清横图。']);
  fixture.harness.unmount();
});

test('a pending manual save cannot update the next artist after leaving the editor', async () => {
  const saved = [];
  let finishSave, saveSignal;
  const harness = createBackgroundModuleHarness({ file: new URL('./ArtistPhotoSettings.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: value => value },
      '../instance/api.js': { async instanceRequest(path, options) {
        if (path.endsWith('/candidates')) return { candidates: [{ id: 'photo-one' }] };
        if (options.method !== 'PUT') return { revision: 0, photos: [] };
        saveSignal = options.signal;
        return new Promise(resolve => { finishSave = resolve; });
      } },
      '../services/runtimeFetch.js': {}, '../services/imageProcessing.js': {},
      './SettingsEditDialog.jsx': 'dialog', './SettingsControls.jsx': { SettingsActions: 'actions', SettingsButton: 'button' },
      './ArtistPhotoCredit.jsx': 'credit',
    }, globals: { AbortController },
  });
  const descendants = node => node && typeof node === 'object'
    ? [node, ...(node.props?.children || []).flat(Infinity).flatMap(descendants)] : [];
  harness.render({ artist, session, onSaved: value => saved.push(value) });
  await flushBackgroundAsync();
  descendants(harness.render()).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await flushBackgroundAsync();
  descendants(harness.render()).find(node => node.props.type === 'radio').props.onChange();
  descendants(harness.render()).find(node => node.props.variant === 'primary').props.onClick();
  harness.unmount();
  assert.equal(saveSignal.aborted, true);
  finishSave({ revision: 1, photos: [{ url: '/artist-one.png' }] });
  await flushBackgroundAsync();
  assert.deepEqual(saved, []);
});
