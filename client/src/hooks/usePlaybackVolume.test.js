import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';

function volumeHarness({ render = (module, props) => module.usePlaybackVolume(props) } = {}) {
  const localWrites = [], audio = { volume: 0.3, muted: true };
  const local = { volume: 0.3, audioRef: { current: audio }, setVolume: value => { local.volume = value; localWrites.push(value); } };
  const playerStore = Object.assign(selector => selector(local), { getState: () => local });
  const harness = createBackgroundModuleHarness({
    file: new URL('./usePlaybackVolume.js', import.meta.url),
    modules: { '../store/usePlayerStore.js': { usePlayerStore: playerStore } },
    globals: {},
    render,
  });
  return { ...harness, local, audio, localWrites, view: (props = {}) => harness.render(props) };
}

test('the single volume hook routes local writes through the store and audio element', () => {
  const subject = volumeHarness(), target = subject.view();
  assert.equal(target.volume, 0.3);
  target.setVolume(0.4);
  assert.deepEqual(subject.localWrites, [0.4]);
  assert.equal(subject.audio.volume, 0.4);
  assert.equal(subject.audio.muted, true, 'volume adjustment does not bypass an existing mute gate');
  subject.unmount();
});

test('a control opened after muting restores the shared value instead of its fallback', () => {
  const subject = volumeHarness({ render: (module, props) => ({ dock: module.usePlaybackVolume(),
    fullscreen: props?.fullscreen ? module.usePlaybackVolume() : null }) });
  subject.view().dock.toggleMute();
  assert.equal(subject.local.volume, 0);
  subject.view({ fullscreen: true }).fullscreen.toggleMute();
  assert.equal(subject.local.volume, 0.3);
  subject.unmount();
});

test('optional local props remain compatible', () => {
  const subject = volumeHarness(), audio = { volume: 0.2, muted: false }, writes = [];
  const props = { volume: 0.2, audioRef: { current: audio }, setVolume: value => { props.volume = value; writes.push(value); } };
  assert.equal(subject.view(props).volume, 0.2);
  subject.view(props).setVolume(0.4);
  assert.deepEqual(writes, [0.4]);
  assert.equal(audio.volume, 0.4);
  assert.deepEqual(subject.localWrites, []);
  subject.unmount();
});

test('invalid volume is ignored and bounds are clamped', () => {
  const subject = volumeHarness();
  subject.view().setVolume(Number.NaN);
  subject.view().setVolume(4);
  subject.view().setVolume(-2);
  assert.deepEqual(subject.localWrites, [1, 0]);
  assert.equal(subject.audio.muted, true);
  subject.unmount();
});

test('global volume keyboard shortcuts use the same volume setter as sliders', () => {
  const subject = volumeHarness(), handlers = new Map();
  const keyboard = createBackgroundModuleHarness({ file: new URL('./useKeyboard.js', import.meta.url), exportName: 'useGlobalKeyboardShortcuts',
    modules: { '../i18n/index.js': { t: text => text }, '../utils/keyboardActivation.js': { isInteractiveKeyboardTarget: () => false } },
    globals: { window: { addEventListener: (name, handler) => handlers.set(name, handler), removeEventListener: name => handlers.delete(name) } } });
  const props = () => ({ volume: subject.view().volume, setVolume: subject.view().setVolume,
    togglePlay() {}, playPrev() {}, playNext() {}, showToast() {} });
  const up = () => handlers.get('keydown')({ code: 'ArrowUp', key: 'ArrowUp', target: {}, preventDefault() {} });
  keyboard.render(props()); up();
  assert.equal(subject.local.volume, 0.4);
  assert.equal(subject.audio.muted, true);
  keyboard.unmount(); subject.unmount();
});
