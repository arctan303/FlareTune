import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDIO_QUALITY_STORAGE_KEY,
  AUDIO_QUALITY_TIERS,
  DEFAULT_AUDIO_QUALITY,
  isAudioQuality,
  parseAudioQuality,
  readStoredAudioQuality,
  stripAudioQuality,
  withAudioQuality,
  writeStoredAudioQuality,
} from '../../../shared/audioQuality.js';

test('audioQuality validates exactly three tiers and defaults missing values to high', () => {
  assert.deepEqual(AUDIO_QUALITY_TIERS, ['standard', 'high', 'lossless']);
  assert.equal(DEFAULT_AUDIO_QUALITY, 'high');
  assert.equal(parseAudioQuality(undefined), 'high');
  assert.equal(parseAudioQuality(null), 'high');
  assert.equal(parseAudioQuality(''), 'high');
  assert.equal(parseAudioQuality(' standard '), 'standard');
  assert.equal(parseAudioQuality('high'), 'high');
  assert.equal(parseAudioQuality('lossless'), 'lossless');
  for (const invalid of ['hi-res', 'hires', 'flac', '320', '128', 'HIGH']) {
    assert.equal(parseAudioQuality(invalid), null, invalid);
    assert.equal(isAudioQuality(invalid), false, invalid);
  }
});

test('withAudioQuality appends/replaces ?quality= and stripAudioQuality removes only that parameter', () => {
  assert.equal(withAudioQuality('/media/tracks/trk_kugou_1', 'lossless'), '/media/tracks/trk_kugou_1?quality=lossless');
  assert.equal(withAudioQuality('/media/tracks/trk_kugou_1?quality=standard&foo=1#frag', 'high'),
    '/media/tracks/trk_kugou_1?quality=high&foo=1#frag');
  assert.equal(withAudioQuality('https://node.example/media/tracks/trk_1?foo=bar', 'standard'),
    'https://node.example/media/tracks/trk_1?foo=bar&quality=standard');
  assert.equal(withAudioQuality('/media/tracks/trk_kugou_1', 'bogus'), '/media/tracks/trk_kugou_1?quality=high');
  assert.equal(withAudioQuality('//cdn.example/media/tracks/trk_1?x=1', 'standard'),
    '//cdn.example/media/tracks/trk_1?x=1&quality=standard');
  assert.equal(stripAudioQuality('//cdn.example/media/tracks/trk_1?quality=lossless&x=1'),
    '//cdn.example/media/tracks/trk_1?x=1');
  assert.equal(stripAudioQuality('/media/tracks/trk_kugou_1?quality=lossless'), '/media/tracks/trk_kugou_1');
  assert.equal(stripAudioQuality('/media/tracks/trk_kugou_1?foo=1&quality=lossless#part'), '/media/tracks/trk_kugou_1?foo=1#part');
  assert.equal(stripAudioQuality('https://node.example/media/tracks/trk_1?quality=high&x=2'), 'https://node.example/media/tracks/trk_1?x=2');
  assert.equal(stripAudioQuality('/media/tracks/trk_kugou_1'), '/media/tracks/trk_kugou_1');
  assert.equal(stripAudioQuality(''), '');
});

test('audio quality storage helpers tolerate blocked storage access', () => {
  const blocked = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  assert.equal(readStoredAudioQuality(blocked), 'high');
  assert.equal(writeStoredAudioQuality('lossless', blocked), false);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('blocked global'); },
  });
  try {
    assert.equal(readStoredAudioQuality(), 'high');
    assert.equal(writeStoredAudioQuality('standard'), false);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

test('local audio quality storage defaults safely and only persists valid tiers', () => {
  const map = new Map();
  const storage = {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
  };
  assert.equal(readStoredAudioQuality(storage), 'high');
  assert.equal(writeStoredAudioQuality('lossless', storage), true);
  assert.equal(map.get(AUDIO_QUALITY_STORAGE_KEY), 'lossless');
  assert.equal(readStoredAudioQuality(storage), 'lossless');
  assert.equal(writeStoredAudioQuality('hi-res', storage), false);
  assert.equal(readStoredAudioQuality(storage), 'lossless');
  map.set(AUDIO_QUALITY_STORAGE_KEY, 'bad');
  assert.equal(readStoredAudioQuality(storage), 'high');
  const throwing = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  assert.equal(readStoredAudioQuality(throwing), 'high');
  assert.equal(writeStoredAudioQuality('high', throwing), false);
  assert.equal(readStoredAudioQuality(undefined), 'high');
});
