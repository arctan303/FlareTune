import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SOURCE_BADGE_STORAGE_KEY,
  readStoredShowSourceBadges,
  subscribeShowSourceBadges,
  writeStoredShowSourceBadges,
} from './sourceBadgePreference.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
  };
}

test('source badge preference defaults to enabled and parses stored booleans', () => {
  assert.equal(readStoredShowSourceBadges(memoryStorage()), true);
  assert.equal(readStoredShowSourceBadges(memoryStorage({ [SOURCE_BADGE_STORAGE_KEY]: '0' })), false);
  assert.equal(readStoredShowSourceBadges(memoryStorage({ [SOURCE_BADGE_STORAGE_KEY]: 'false' })), false);
  assert.equal(readStoredShowSourceBadges(memoryStorage({ [SOURCE_BADGE_STORAGE_KEY]: '1' })), true);
  assert.equal(readStoredShowSourceBadges(memoryStorage({ [SOURCE_BADGE_STORAGE_KEY]: 'true' })), true);
  assert.equal(readStoredShowSourceBadges(memoryStorage({ [SOURCE_BADGE_STORAGE_KEY]: 'invalid' })), true);
});

test('writeStoredShowSourceBadges persists 0/1 and notifies subscribers', () => {
  const storage = memoryStorage();
  const seen = [];
  const unsubscribe = subscribeShowSourceBadges((value) => seen.push(value));
  try {
    assert.equal(writeStoredShowSourceBadges(false, storage), false);
    assert.equal(storage.map.get(SOURCE_BADGE_STORAGE_KEY), '0');
    assert.equal(writeStoredShowSourceBadges(true, storage), true);
    assert.equal(storage.map.get(SOURCE_BADGE_STORAGE_KEY), '1');
    assert.deepEqual(seen, [false, true]);
  } finally {
    unsubscribe();
  }
});

test('source badge preference stays resilient when storage throws', () => {
  const broken = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('quota'); },
  };
  const seen = [];
  const unsubscribe = subscribeShowSourceBadges((value) => seen.push(value));
  try {
    assert.equal(readStoredShowSourceBadges(broken), true);
    assert.equal(readStoredShowSourceBadges(undefined), true);
    assert.equal(writeStoredShowSourceBadges(false, broken), false);
    assert.deepEqual(seen, [false]);
  } finally {
    unsubscribe();
  }
});
