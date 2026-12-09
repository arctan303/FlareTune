import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDocumentPipController,
  getActiveLyricLineText,
  isDocumentPipSupported,
} from './documentPip.js';

function createFakeElement(tag) {
  const listeners = new Map();
  const attrs = new Map();
  return {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    children: [],
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    addEventListener(type, fn) { listeners.set(type, fn); },
    click() { listeners.get('click')?.(); },
  };
}

function createFakePipWindow() {
  const listeners = new Map();
  const body = createFakeElement('body');
  const head = createFakeElement('head');
  return {
    closed: false,
    focused: false,
    document: {
      title: '',
      head,
      body,
      createElement: createFakeElement,
    },
    addEventListener(type, fn) { listeners.set(type, fn); },
    focus() { this.focused = true; },
    close() { this.closed = true; },
    triggerPageHide() { listeners.get('pagehide')?.(); },
  };
}

test('Document PiP degrades gracefully with zero errors when unsupported', async () => {
  assert.equal(isDocumentPipSupported({}), false);
  assert.equal(isDocumentPipSupported(null), false);

  const controller = createDocumentPipController({ windowImpl: {} });
  assert.equal(controller.isSupported(), false);
  assert.equal(controller.isOpen(), false);
  const result = await controller.open({ title: 'Song' });
  assert.deepEqual(result, { supported: false, opened: false });
  assert.equal(controller.update({ title: 'Song' }), false);
  assert.equal(controller.close(), false);
});

test('Document PiP opens, renders track and lyric line, dispatches controls, and cleans up on pagehide', async () => {
  const fakePipWin = createFakePipWindow();
  const events = [];
  const openStates = [];
  const windowImpl = {
    documentPictureInPicture: {
      requestWindow: async () => fakePipWin,
    },
  };

  const controller = createDocumentPipController({
    windowImpl,
    onPrev: () => events.push('prev'),
    onTogglePlay: () => events.push('toggle'),
    onNext: () => events.push('next'),
    onOpenChange: (open) => openStates.push(open),
  });

  assert.equal(controller.isSupported(), true);
  const opened = await controller.open({
    title: 'Night Drive',
    artist: 'Synth',
    coverUrl: 'https://cdn.example/cover.png',
    lyricPrimary: 'Driving through the rain',
    lyricSecondary: '雨夜驰骋',
    isPlaying: true,
    labels: { prev: 'Prev', next: 'Next', play: 'Play', pause: 'Pause', noLyrics: 'No lyrics' },
  });
  assert.deepEqual(opened, { supported: true, opened: true });
  assert.equal(controller.isOpen(), true);
  assert.equal(fakePipWin.document.title, 'Night Drive · FlareTune');

  const root = fakePipWin.document.body.children[0];
  const controls = root.children[2].children;
  controls[0].click();
  controls[1].click();
  controls[2].click();
  assert.deepEqual(events, ['prev', 'toggle', 'next']);

  fakePipWin.triggerPageHide();
  assert.equal(controller.isOpen(), false);
  assert.deepEqual(openStates, [true, false]);
});

test('getActiveLyricLineText extracts primary and optional translation safely', () => {
  const lyrics = [
    { time: 1, text: 'Hello world', translation: '你好世界' },
    { time: 5, text: 'Second line' },
  ];
  assert.deepEqual(getActiveLyricLineText({ lyrics, currentLyricIndex: 0, translationEnabled: true }), {
    primary: 'Hello world',
    secondary: '你好世界',
  });
  assert.deepEqual(getActiveLyricLineText({ lyrics, currentLyricIndex: 0, translationEnabled: false }), {
    primary: 'Hello world',
    secondary: '',
  });
  assert.deepEqual(getActiveLyricLineText({ lyrics, currentLyricIndex: -1, translationEnabled: true }), {
    primary: '',
    secondary: '',
  });
});
