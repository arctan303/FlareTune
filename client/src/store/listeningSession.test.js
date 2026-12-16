import assert from 'node:assert/strict';
import test from 'node:test';
import { createListeningClock } from './listeningSession.js';

function fixture() {
  let now = 0;
  const clock = createListeningClock(() => now);
  const play = { id: 'song' };
  clock.anchor(play, 'me', 0);
  return {
    sample(time, elapsed, props = {}, owner = 'me') {
      now += elapsed * 1000;
      return clock.sample(play, owner, { currentTime: time, duration: 120, ...props }, props.fallback);
    },
    anchor(position) { clock.anchor(play, 'me', position); },
    repeat() { return clock.sample({ id: play.id }, 'me', { currentTime: 0, duration: 120 }); },
  };
}

test('half of a short track qualifies, including a fallback duration before metadata resolves', () => {
  for (const props of [{ duration: 20 }, { duration: NaN, fallback: 20 }]) {
    const clock = fixture();
    assert.equal(clock.sample(9.8, 10, props), false);
    assert.equal(clock.sample(10, 0.2, props), true);
    assert.equal(clock.sample(19.9, 10, props), false);
  }
});

test('background updates count heard intervals and exclude seeks, pauses or unexplained jumps', () => {
  const clock = fixture();
  assert.equal(clock.sample(14, 14), false);
  assert.equal(clock.sample(60, 1), false);
  assert.equal(clock.sample(65, 10, { paused: true }), false);
  assert.equal(clock.sample(90, 1, { seeking: true }), false);
  clock.anchor(4);
  assert.equal(clock.sample(19, 7.5, { playbackRate: 2 }), false);
  assert.equal(clock.sample(20, 1), true);
  clock.anchor(0);
  assert.equal(clock.sample(31, 31), false);
  assert.equal(clock.repeat(), false);
});

test('unconfirmed and prior account listening never carries over to a new identity', () => {
  const clock = fixture();
  assert.equal(clock.sample(29, 29), false);
  assert.equal(clock.sample(30, 1, {}, null), false);
  assert.equal(clock.sample(32, 2, {}, 'other'), false);
  assert.equal(clock.sample(61, 29, {}, 'other'), false);
  assert.equal(clock.sample(62, 1, {}, 'other'), true);
});
