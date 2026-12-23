import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';

function load() {
  const state = {
    session: { authenticated: true, user: { accountId: 'listener' }, csrfToken: 'csrf-token' },
    requests: [],
    fail: false,
  };
  const request = async (path, options) => {
    state.requests.push([path, options]);
    if (state.fail) throw new Error('offline');
    return { trackIds: [options.body.trackId], admitted: [options.body.trackId], alreadyAdmitted: [] };
  };
  const listeners = new Map();
  const window = {
    addEventListener: (name, callback) => {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(callback);
    },
    removeEventListener: (name, callback) => {
      listeners.set(name, (listeners.get(name) || []).filter(item => item !== callback));
    },
    dispatchEvent(event) {
      for (const callback of listeners.get(event.type) || []) callback(event);
    },
  };
  const ui = createBackgroundModuleHarness({
    file: new URL('./trackAdmission.js', import.meta.url),
    modules: {
      '../instance/api.js': { instanceRequest: request },
      '../store/useUIStore.js': { useUIStore: { getState: () => ({ authSession: state.session }) } },
      '../utils/musicSource.js': { isExternalEntity: song => Boolean(song?.source && song.source !== 'local') },
    },
    globals: { window },
  });
  return { ...ui, state, window };
}

test('the admission clock counts ten seconds of real playback and ignores jumps, pauses and restarts', () => {
  let now = 0;
  const { exports: { createTrackAdmissionClock, resetTrackAdmissionSession } } = load();
  resetTrackAdmissionSession();
  const clock = createTrackAdmissionClock(() => now);
  const play = { id: 'trk_youtube_aBcDefGhijk' };
  const account = 'listener';
  const audio = { currentTime: 0, duration: 200, paused: false, seeking: false, playbackRate: 1 };
  clock.anchor(play, account, 0);
  const tick = second => { now += 1000; audio.currentTime = second; return clock.sample(play, account, audio, 200); };
  for (let second = 1; second <= 9; second++) assert.equal(tick(second), false);
  assert.equal(tick(10), true, 'ten seconds of cumulative playback admits once');
  assert.equal(tick(11), false, 'one play triggers a single admission');

  clock.reset();
  clock.anchor(play, account, 0);
  now += 1000; audio.currentTime = 60;
  assert.equal(clock.sample(play, account, audio, 200), false, 'a forward jump is not listening time');
  now += 1000; audio.currentTime = 61;
  assert.equal(clock.sample(play, account, audio, 200), false);

  clock.reset();
  clock.anchor(play, account, 0);
  audio.paused = true;
  for (let second = 1; second <= 12; second++) {
    now += 1000; audio.currentTime = second;
    assert.equal(clock.sample(play, account, audio, 200), false);
  }
  audio.paused = false;
  now += 1000; audio.currentTime = 13;
  assert.equal(clock.sample(play, account, audio, 200), false, 'paused time never accumulates');

  clock.reset();
  clock.anchor(play, account, 0);
  now += 1000; audio.currentTime = 13;
  audio.duration = 8;
  assert.equal(clock.sample(play, account, audio, 8), false);
  assert.equal(clock.ended(play, account, audio, 8), true, 'short tracks admit when they finish');
  assert.equal(clock.ended(play, account, audio, 8), false);
  audio.duration = 12;
  assert.equal(clock.ended(play, account, audio, 12), false);
});

test('natural playback past ten seconds admits after a mid-track seek to eight seconds', () => {
  let now = 0;
  const { exports: { createTrackAdmissionClock } } = load();
  const clock = createTrackAdmissionClock(() => now);
  const play = { id: 'trk_youtube_aBcDefGhijk' };
  const audio = { currentTime: 0, duration: 200, paused: false, seeking: false, playbackRate: 1 };
  clock.anchor(play, 'listener', 0);
  const tick = second => { now += 1000; audio.currentTime = second; return clock.sample(play, 'listener', audio, 200); };
  for (let second = 1; second <= 2; second++) assert.equal(tick(second), false);
  // The listener drags to 8s while playing; the seek itself stays below the threshold.
  audio.currentTime = 8;
  assert.equal(clock.seek(play, 'listener', audio), false, 'an eight-second seek does not admit yet');
  for (let second = 9; second <= 9; second++) assert.equal(tick(second), false);
  assert.equal(tick(10), true, 'listening through the ten-second mark admits');
  assert.equal(clock.sample(play, 'listener', audio, 200), false, 'one play admits once');
});

test('a removed catalog song clears its pending admission for the same session', async () => {
  const ui = load();
  const { requestTrackAdmission, resetTrackAdmissionSession } = ui.exports;
  resetTrackAdmissionSession();
  const song = { id: 'trk_youtube_aBcDefGhijk', source: 'youtube' };
  const first = requestTrackAdmission(song, { request: ui.state.request });
  assert.equal(requestTrackAdmission(song, { request: ui.state.request }), first);
  await first;
  assert.equal(ui.state.requests.length, 1);
  assert.equal(requestTrackAdmission(song, { request: ui.state.request }), first,
    'a finished admission stays deduplicated');

  ui.window.dispatchEvent({ type: 'flaretune:catalog-song-updated', detail: { removedId: song.id } });
  const second = requestTrackAdmission(song, { request: ui.state.request });
  assert.notEqual(second, first);
  await second;
  assert.equal(ui.state.requests.length, 2, 'a re-added song can be admitted again after removal');

  ui.window.dispatchEvent({ type: 'flaretune:catalog-song-updated', detail: { removedId: 'trk_other' } });
  assert.equal(requestTrackAdmission(song, { request: ui.state.request }), second,
    'an unrelated removal keeps the admission promise');
  assert.equal(ui.state.requests.length, 2);
});

test('the admission clock admits a manual seek to ten seconds only while playing', () => {
  let now = 0;
  const { exports: { createTrackAdmissionClock } } = load();
  const clock = createTrackAdmissionClock(() => now);
  const play = { id: 'trk_kugou_1234' };
  const audio = { currentTime: 15, duration: 200, paused: false, seeking: false, playbackRate: 1 };
  assert.equal(clock.seek(play, 'listener', audio), true);
  assert.equal(clock.seek(play, 'listener', audio), false, 'a seek-to-admit fires once per play');
  clock.anchor(null, null, 0);
  audio.paused = true;
  assert.equal(clock.seek(play, 'listener', audio), false, 'paused seeks do not admit');
  audio.paused = false;
  audio.seeking = true;
  assert.equal(clock.seek(play, 'listener', audio), false, 'still-seeking positions do not admit');
  audio.seeking = false;
  audio.currentTime = 9.9;
  assert.equal(clock.seek(play, 'listener', audio), false);
  clock.anchor(null, null, 0);
  audio.currentTime = 10;
  assert.equal(clock.seek(play, 'listener', audio), true);
});

test('admission requests are authenticated, idempotent per account and track, and retry after failure', async () => {
  const ui = load();
  const { requestTrackAdmission, resetTrackAdmissionSession } = ui.exports;
  resetTrackAdmissionSession();
  const song = { id: 'trk_youtube_aBcDefGhijk', source: 'youtube' };
  const first = requestTrackAdmission(song, { request: ui.state.request });
  const duplicate = requestTrackAdmission(song, { request: ui.state.request });
  assert.equal(first, duplicate);
  await first;
  assert.equal(ui.state.requests.length, 1);
  const [path, options] = ui.state.requests[0];
  assert.equal(path, 'tracks/admit');
  assert.equal(options.method, 'POST');
  assert.equal(options.csrfToken, 'csrf-token');
  assert.equal(options.expectedAccountId, 'listener');
  assert.deepEqual(JSON.parse(JSON.stringify(options.body)), { trackId: song.id });

  ui.state.session = { ...ui.state.session, user: { accountId: 'other' } };
  await requestTrackAdmission(song, { request: ui.state.request });
  assert.equal(ui.state.requests.length, 2);

  resetTrackAdmissionSession();
  ui.state.session = { authenticated: true, user: { accountId: 'listener' }, csrfToken: 'csrf-token' };
  ui.state.fail = true;
  assert.equal(await requestTrackAdmission(song, { request: ui.state.request }), null);
  ui.state.fail = false;
  await requestTrackAdmission(song, { request: ui.state.request });
  assert.equal(ui.state.requests.length, 4, 'failed admission can be retried');

  resetTrackAdmissionSession();
  assert.equal(requestTrackAdmission({ id: 'trk_loc_1', source: 'local' }, { request: ui.state.request }), null);
  assert.equal(requestTrackAdmission({ id: 'yt:abcdefghijk', source: 'youtube' }, { request: ui.state.request }), null);
  ui.state.session = { authenticated: false };
  assert.equal(requestTrackAdmission(song, { request: ui.state.request }), null);
  assert.equal(ui.state.requests.length, 4);
});
