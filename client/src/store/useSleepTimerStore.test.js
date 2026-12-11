import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SLEEP_TIMER_PRESET_MINUTES,
  createSleepTimerStore,
  formatSleepTimerRemaining,
} from './useSleepTimerStore.js';

function createFakeClock() {
  let current = 1_000_000;
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  return {
    now: () => current,
    setTimeoutImpl: (fn, ms) => {
      const id = nextId++;
      timeouts.set(id, { fn, at: current + ms });
      return id;
    },
    clearTimeoutImpl: (id) => { timeouts.delete(id); },
    setIntervalImpl: (fn, ms) => {
      const id = nextId++;
      intervals.set(id, { fn, ms, nextAt: current + ms });
      return id;
    },
    clearIntervalImpl: (id) => { intervals.delete(id); },
    advanceBy: (ms) => {
      current += ms;
      for (const [id, item] of [...timeouts.entries()]) {
        if (item.at <= current) {
          timeouts.delete(id);
          item.fn();
        }
      }
      for (const item of [...intervals.values()]) {
        while (item.nextAt <= current && intervals.size > 0) {
          item.nextAt += item.ms;
          item.fn();
        }
      }
    },
    activeTimerCount: () => timeouts.size + intervals.size,
  };
}

test('formatSleepTimerRemaining formats mm:ss with ceiling seconds', () => {
  assert.equal(formatSleepTimerRemaining(0), '00:00');
  assert.equal(formatSleepTimerRemaining(500), '00:01');
  assert.equal(formatSleepTimerRemaining(15 * 60 * 1000), '15:00');
  assert.equal(formatSleepTimerRemaining(61_000), '01:01');
  assert.deepEqual(SLEEP_TIMER_PRESET_MINUTES, [15, 30, 45, 60]);
});

test('countdown sleep timer ticks, pauses playback on expiry, and cleans up timers', () => {
  const clock = createFakeClock();
  let paused = 0;
  const toasts = [];
  const store = createSleepTimerStore({
    ...clock,
    pausePlayback: () => { paused++; },
    notify: (msg) => toasts.push(msg),
  });

  assert.equal(store.getState().startMinutes(15), true);
  assert.equal(store.getState().mode, 'countdown');
  assert.equal(store.getState().remainingMs, 15 * 60 * 1000);
  assert.equal(paused, 0);

  clock.advanceBy(60_000);
  assert.equal(store.getState().remainingMs, 14 * 60 * 1000);
  assert.equal(paused, 0);

  clock.advanceBy(14 * 60 * 1000);
  assert.equal(store.getState().mode, 'off');
  assert.equal(store.getState().remainingMs, 0);
  assert.equal(paused, 1);
  assert.equal(clock.activeTimerCount(), 0);
  assert.equal(toasts.length, 2);
});

test('end-of-track mode pauses playback when track ends and cancel resets active countdown', () => {
  const clock = createFakeClock();
  let paused = 0;
  const store = createSleepTimerStore({
    ...clock,
    pausePlayback: () => { paused++; },
    notify: () => {},
  });

  store.getState().startMinutes(30);
  assert.equal(clock.activeTimerCount() > 0, true);
  assert.equal(store.getState().cancel(), true);
  assert.equal(store.getState().mode, 'off');
  assert.equal(clock.activeTimerCount(), 0);

  store.getState().startEndOfTrack();
  assert.equal(store.getState().mode, 'end-of-track');
  assert.equal(store.getState().consumeEndOfTrack(), true);
  assert.equal(store.getState().mode, 'off');
  assert.equal(paused, 1);
  assert.equal(store.getState().consumeEndOfTrack(), false);
});
