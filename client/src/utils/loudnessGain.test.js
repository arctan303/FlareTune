import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TRUE_PEAK_HEADROOM,
  computeNormalizationGain,
  createLoudnessController,
  isSameOriginAudioUrl,
} from './loudnessGain.js';

test('computeNormalizationGain matches Android ReplayGain + true-peak headroom limiting', () => {
  // Attenuation without clipping
  const quiet = computeNormalizationGain({ trackGainDb: -6, trackPeak: 1.0 });
  assert.ok(Math.abs(quiet - 10 ** (-6 / 20)) < 1e-6);

  // Positive gain limited by true-peak headroom (0.98 / peak)
  const peakLimited = computeNormalizationGain({ trackGainDb: 6, trackPeak: 0.95 });
  assert.ok(Math.abs(peakLimited - TRUE_PEAK_HEADROOM / 0.95) < 1e-6);

  // Positive gain within headroom
  const boosted = computeNormalizationGain({ trackGainDb: 6, trackPeak: 0.25 });
  assert.ok(Math.abs(boosted - 10 ** (6 / 20)) < 1e-6);

  // Missing, disabled, or invalid metadata falls back to unity (1)
  assert.equal(computeNormalizationGain(null), 1);
  assert.equal(computeNormalizationGain({ trackGainDb: -6, trackPeak: null }), 1);
  assert.equal(computeNormalizationGain({ trackGainDb: -6, trackPeak: 0 }), 1);
  assert.equal(computeNormalizationGain({ trackGainDb: -80, trackPeak: 0.9 }), 1);
  assert.equal(computeNormalizationGain({ trackGainDb: -6, trackPeak: 0.9 }, { enabled: false }), 1);
});

test('isSameOriginAudioUrl distinguishes same-origin media from cross-origin streams', () => {
  assert.equal(isSameOriginAudioUrl('/media/tracks/trk_loc_1', 'https://music.test'), true);
  assert.equal(isSameOriginAudioUrl('https://music.test/media/tracks/trk_loc_1', 'https://music.test'), true);
  assert.equal(isSameOriginAudioUrl('https://cdn.other.test/audio.mp3', 'https://music.test'), false);
  assert.equal(isSameOriginAudioUrl('//cdn.other.test/audio.mp3', 'https://music.test'), false);
  assert.equal(isSameOriginAudioUrl('', 'https://music.test'), false);
});

test('createLoudnessController attaches lazily, respects speaker mode, and degrades safely', () => {
  let createdContexts = 0;
  let resumedCount = 0;
  let lastTargetGain = null;

  class FakeAudioContext {
    constructor() {
      createdContexts += 1;
      this.state = 'suspended';
      this.currentTime = 1.5;
      this.destination = { kind: 'destination' };
    }
    createMediaElementSource(audio) {
      return { audio, connect() {}, disconnect() {} };
    }
    createGain() {
      return {
        gain: {
          value: 1,
          setTargetAtTime(val) {
            this.value = val;
            lastTargetGain = val;
          },
        },
        connect() {},
        disconnect() {},
      };
    }
    resume() {
      resumedCount += 1;
      this.state = 'running';
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  }

  const audio = { paused: false, src: '/media/tracks/trk_loc_1' };
  const controller = createLoudnessController({
    AudioContextClass: FakeAudioContext,
    getOrigin: () => 'https://music.test',
  });

  // Track without loudness data does not allocate AudioContext
  const noData = controller.sync({ audio, song: { audio_url: '/media/tracks/trk_loc_1', trackGainDb: null, trackPeak: null } });
  assert.equal(noData.attached, false);
  assert.equal(createdContexts, 0);

  // Cross-origin track does not attach AudioContext (avoids CORS muting)
  const crossOrigin = controller.sync({
    audio,
    song: { audio_url: 'https://cdn.other.test/song.mp3', trackGainDb: -6, trackPeak: 0.9 },
  });
  assert.equal(crossOrigin.attached, false);
  assert.equal(createdContexts, 0);

  // Speaker output mode does not attach AudioContext
  const speakerBeforeAttach = controller.sync({
    audio,
    song: { audio_url: '/media/tracks/trk_loc_1', trackGainDb: -6, trackPeak: 0.9 },
    speakerOutputEnabled: true,
  });
  assert.equal(speakerBeforeAttach.attached, false);
  assert.equal(createdContexts, 0);

  // Same-origin track with loudness data attaches GainNode and applies gain
  const applied = controller.sync({
    audio,
    song: { audio_url: '/media/tracks/trk_loc_1', trackGainDb: -6, trackPeak: 0.9 },
    speakerOutputEnabled: false,
  });
  assert.equal(applied.attached, true);
  assert.equal(createdContexts, 1);
  assert.equal(resumedCount, 1);
  assert.ok(Math.abs(lastTargetGain - 10 ** (-6 / 20)) < 1e-6);

  // Switching to Xiao AI speaker output resets gain to unity
  const speakerAfterAttach = controller.sync({
    audio,
    song: { audio_url: '/media/tracks/trk_loc_1', trackGainDb: -6, trackPeak: 0.9 },
    speakerOutputEnabled: true,
  });
  assert.equal(speakerAfterAttach.gain, 1);
  assert.equal(lastTargetGain, 1);

  controller.dispose();

  // Degrades cleanly when AudioContext throws
  const brokenController = createLoudnessController({
    AudioContextClass: class {
      constructor() {
        throw new Error('Blocked');
      }
    },
    getOrigin: () => 'https://music.test',
  });
  const degraded = brokenController.sync({
    audio,
    song: { audio_url: '/media/tracks/trk_loc_1', trackGainDb: -6, trackPeak: 0.9 },
  });
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.gain, 1);
});
