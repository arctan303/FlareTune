import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';
import { routeGlobalKeyboardShortcut } from './useKeyboard.js';

test('search shortcuts respect edit modals and consumed events but remain available in the player and ordinary pages', () => {
  const handlers = new Map();
  let topModal = null, searches = 0;
  const harness = createBackgroundModuleHarness({
    file: new URL('./useKeyboard.js', import.meta.url), exportName: 'useGlobalKeyboardShortcuts',
    modules: { '../i18n/index.js': { t: text => text } },
    globals: {
      document: { querySelectorAll: () => topModal ? [topModal] : [] },
      window: { addEventListener: (name, fn) => handlers.set(name, fn), removeEventListener: name => handlers.delete(name) },
    },
  });
  harness.render({ onOpenSearch: () => { searches++; }, togglePlay() {}, playPrev() {}, playNext() {}, setVolume() {}, showToast() {} });
  const press = (extra = {}) => {
    const event = { key: 'k', ctrlKey: true, target: { closest: () => null }, preventDefault() { this.defaultPrevented = true; }, ...extra };
    handlers.get('keydown')(event);
    return event;
  };
  press();
  assert.equal(searches, 1);
  press({ defaultPrevented: true });
  assert.equal(searches, 1);
  topModal = { getAttribute: () => null, classList: { contains: () => false } };
  press();
  press({ key: '/', ctrlKey: false });
  assert.equal(searches, 1, 'a dialog or drawer keeps both search shortcuts inside its transaction');
  topModal = { getAttribute: () => null, classList: { contains: name => name === 'app-player-surface' } };
  press();
  assert.equal(searches, 2, 'the existing fullscreen-to-search path remains available');
  topModal = null;
  press({ key: '/', ctrlKey: false });
  assert.equal(searches, 3);
  harness.unmount();
  assert.equal(handlers.size, 0);
});

test('desktop playback shortcuts route Space, Arrow seek/volume, J/K track switch, ? help, L lyrics, and F favorite cleanly', () => {
  const calls = [];
  const doc = { querySelectorAll: () => [] };
  const handlers = {
    isPlaying: false,
    volume: 0.5,
    togglePlay: () => calls.push('togglePlay'),
    playNext: () => calls.push('next'),
    playPrev: () => calls.push('prev'),
    seekBy: (delta) => { calls.push(`seek:${delta}`); return true; },
    setVolume: (v) => { handlers.volume = v; calls.push(`vol:${v}`); },
    onToggleLyrics: () => calls.push('lyrics'),
    onToggleFavorite: () => calls.push('favorite'),
    onToggleShortcutsHelp: () => calls.push('help'),
    showToast: (msg) => calls.push(`toast:${msg}`),
  };
  const makeEvent = (extra) => ({
    target: { tagName: 'DIV', closest: () => null },
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    ...extra,
  });

  const eSpace = makeEvent({ code: 'Space', key: ' ' });
  assert.equal(routeGlobalKeyboardShortcut(eSpace, handlers, { doc }), 'toggle-play');
  assert.equal(eSpace.defaultPrevented, true);

  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'ArrowLeft', key: 'ArrowLeft' }), handlers, { doc }), 'seek-backward');
  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'ArrowRight', key: 'ArrowRight' }), handlers, { doc }), 'seek-forward');
  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'ArrowUp', key: 'ArrowUp' }), handlers, { doc }), 'volume-up');
  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'ArrowDown', key: 'ArrowDown' }), handlers, { doc }), 'volume-down');
  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'KeyJ', key: 'j' }), handlers, { doc }), 'next');
  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'KeyK', key: 'k' }), handlers, { doc }), 'prev');
  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'Slash', key: '?', shiftKey: true }), handlers, { doc }), 'toggle-shortcuts-help');
  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'KeyL', key: 'l' }), handlers, { doc }), 'toggle-lyrics');
  assert.equal(routeGlobalKeyboardShortcut(makeEvent({ code: 'KeyF', key: 'f' }), handlers, { doc }), 'toggle-favorite');

  assert.ok(calls.includes('togglePlay'));
  assert.ok(calls.includes('next'));
  assert.ok(calls.includes('prev'));
  assert.ok(calls.includes('help'));
  assert.ok(calls.includes('seek:-5'));
  assert.ok(calls.includes('seek:5'));
  assert.ok(calls.includes('vol:0.6'));
  assert.ok(calls.includes('vol:0.5'));
  assert.ok(calls.includes('lyrics'));
  assert.ok(calls.includes('favorite'));
});

test('global shortcuts do not interfere with inputs, textareas, contentEditable, IME composition, or modifier keys', () => {
  const doc = { querySelectorAll: () => [] };
  let triggered = 0;
  const handlers = {
    togglePlay: () => { triggered++; },
    seekBy: () => { triggered++; },
    onToggleLyrics: () => { triggered++; },
    onToggleFavorite: () => { triggered++; },
  };
  const blockedTargets = [
    { tagName: 'INPUT', closest: () => null },
    { tagName: 'TEXTAREA', closest: () => null },
    { tagName: 'DIV', isContentEditable: true, closest: () => null },
    { tagName: 'SPAN', closest: (sel) => sel.includes('contenteditable') ? {} : null },
  ];
  for (const target of blockedTargets) {
    const ev = { code: 'KeyL', key: 'l', target, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(routeGlobalKeyboardShortcut(ev, handlers, { doc }), null);
    assert.equal(ev.defaultPrevented, undefined);
    const evJ = { code: 'KeyJ', key: 'j', target, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(routeGlobalKeyboardShortcut(evJ, handlers, { doc }), null);
    const evK = { code: 'KeyK', key: 'k', target, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(routeGlobalKeyboardShortcut(evK, handlers, { doc }), null);
    const evHelp = { code: 'Slash', key: '?', shiftKey: true, target, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(routeGlobalKeyboardShortcut(evHelp, handlers, { doc }), null);
  }
  let searches = 0;
  const searchHandlers = { ...handlers, onOpenSearch: () => { searches++; } };
  assert.equal(
    routeGlobalKeyboardShortcut({ code: 'KeyK', key: 'k', ctrlKey: true, target: { tagName: 'BODY', closest: () => null }, preventDefault() {} }, searchHandlers, { doc }),
    'search',
  );
  assert.equal(searches, 1);
  assert.equal(
    routeGlobalKeyboardShortcut({ code: 'KeyF', key: 'f', isComposing: true, target: { tagName: 'BODY', closest: () => null }, preventDefault() {} }, handlers, { doc }),
    null,
  );
  assert.equal(
    routeGlobalKeyboardShortcut({ code: 'KeyF', key: 'f', ctrlKey: true, target: { tagName: 'BODY', closest: () => null }, preventDefault() {} }, handlers, { doc }),
    null,
  );
  assert.equal(triggered, 0);
});
