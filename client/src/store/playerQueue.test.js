import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planInsertNext,
  planQueueEdit,
  reorderQueue,
  sanitizePlayableQueue,
} from './playerQueue.js';

const song = id => ({
  id,
  title: id,
  artist: 'Artist',
  audio_url: `https://media.test/${id}.mp3`,
});

test('planInsertNext queues after current song without changing the active identity', () => {
  const current = song('current');
  const target = song('target');
  const later = song('later');

  const result = planInsertNext([current, later], current, target);

  assert.equal(result.action, 'queue');
  assert.deepEqual(result.playlist.map(item => item.id), ['current', 'target', 'later']);
});

test('planInsertNext queues the current song again after itself without noop', () => {
  const current = song('current');
  const later = song('later');

  const result = planInsertNext([current, later], current, current);

  assert.equal(result.action, 'queue');
  assert.deepEqual(result.playlist.map(item => item.id), ['current', 'current', 'later']);
  assert.equal(result.currentIndex, 0);
  assert.equal(result.insertIndex, 1);
});

test('planInsertNext starts a playable target and preserves the remaining queue when idle', () => {
  const target = song('target');
  const later = song('later');

  const result = planInsertNext([later], null, target);

  assert.equal(result.action, 'play');
  assert.deepEqual(result.playlist.map(item => item.id), ['target', 'later']);
  assert.deepEqual(planInsertNext([later, target], null, target).playlist.map(item => item.id), ['target', 'later', 'target']);
});

test('planInsertNext rejects incomplete song objects and removes existing ghosts', () => {
  const current = song('current');
  const ghost = { id: 'ghost', title: 'Ghost' };

  const result = planInsertNext([current, ghost], current, ghost);

  assert.equal(result.action, 'reject');
  assert.deepEqual(result.playlist.map(item => item.id), ['current']);
});

test('sanitizePlayableQueue removes ghosts while preserving duplicate ids and order', () => {
  const first = song('first');
  const second = song('second');
  const duplicate = { ...first, title: 'duplicate' };

  const result = sanitizePlayableQueue([first, { id: 'ghost' }, second, duplicate]);

  assert.deepEqual(result.map(item => item.id), ['first', 'second', 'first']);
  assert.equal(result[0].title, 'first');
  assert.equal(result[2].title, 'duplicate');
});

test('planInsertNext follows the current song at queue start, middle, and end', () => {
  const a = song('a');
  const b = song('b');
  const c = song('c');
  const x = song('x');

  assert.deepEqual(planInsertNext([a, b, c], a, x).playlist.map(item => item.id), ['a', 'x', 'b', 'c']);
  assert.deepEqual(planInsertNext([a, b, c], b, x).playlist.map(item => item.id), ['a', 'b', 'x', 'c']);
  assert.deepEqual(planInsertNext([a, b, c], c, x).playlist.map(item => item.id), ['a', 'b', 'c', 'x']);
});

test('planInsertNext inserts a copy of existing targets without moving or deleting originals', () => {
  const a = song('a');
  const b = song('b');
  const c = song('c');
  const d = song('d');

  assert.deepEqual(planInsertNext([a, b, c, d], c, a).playlist.map(item => item.id), ['a', 'b', 'c', 'a', 'd']);
  assert.deepEqual(planInsertNext([a, b, c, d], b, d).playlist.map(item => item.id), ['a', 'b', 'd', 'c', 'd']);
});

test('planInsertNext uses the authoritative currentIndex when duplicate ids exist in queue', () => {
  const a1 = song('a');
  const a2 = song('a');
  const b = song('b');
  const x = song('x');
  const queue = [a1, b, a2];

  assert.deepEqual(planInsertNext(queue, a1, x, { currentIndex: 2 }).playlist.map(item => item.id), ['a', 'b', 'a', 'x']);
  assert.equal(planInsertNext(queue, a1, x, { currentIndex: 2 }).currentIndex, 2);
  assert.deepEqual(planInsertNext(queue, a1, x, { currentIndex: 0 }).playlist.map(item => item.id), ['a', 'x', 'b', 'a']);
});

test('planQueueEdit inserts a batch after the current song allowing duplicates including current song', () => {
  const current = song('a');
  const b = song('b');
  const c = song('c');
  const x = song('x');

  const result = planQueueEdit([current, b, x, c], current, [x, b, current], 'insert_next');

  assert.equal(result.action, 'update');
  assert.deepEqual(result.playlist.map((item) => item.id), ['a', 'x', 'b', 'a', 'b', 'x', 'c']);
  assert.deepEqual(result.affectedSongIds, ['x', 'b', 'a']);
  assert.equal(result.currentIndex, 0);
});

test('planQueueEdit appends batches to the tail allowing duplicates without noop', () => {
  const a = song('a');
  const b = song('b');
  const c = song('c');
  assert.deepEqual(
    planQueueEdit([a, b], a, [c], 'append').playlist.map((item) => item.id),
    ['a', 'b', 'c'],
  );
  const appended = planQueueEdit([a, b, c], a, [b, c], 'append');
  assert.equal(appended.action, 'update');
  assert.deepEqual(appended.playlist.map((item) => item.id), ['a', 'b', 'c', 'b', 'c']);
});

test('planQueueEdit reports every appended target id even when already in queue', () => {
  const a = song('a');
  const b = song('b');
  const c = song('c');
  const x = song('x');
  const result = planQueueEdit([a, b, c], a, [c, x], 'append');
  assert.deepEqual(result.playlist.map((item) => item.id), ['a', 'b', 'c', 'c', 'x']);
  assert.deepEqual(result.affectedSongIds, ['c', 'x']);
});

test('reorderQueue moves items within bounds and handles invalid indices safely', () => {
  const a = song('a');
  const b = song('b');
  const c = song('c');
  const d = song('d');
  const queue = [a, b, c, d];

  // 正常移动：从前向后 (0 -> 2) => b, c, a, d
  assert.deepEqual(
    reorderQueue(queue, 0, 2).map((s) => s.id),
    ['b', 'c', 'a', 'd']
  );

  // 正常移动：从后向前 (3 -> 1) => a, d, b, c
  assert.deepEqual(
    reorderQueue(queue, 3, 1).map((s) => s.id),
    ['a', 'd', 'b', 'c']
  );

  // 原地移动 => 返回不变
  assert.deepEqual(
    reorderQueue(queue, 2, 2).map((s) => s.id),
    ['a', 'b', 'c', 'd']
  );

  // 越界 targetIndex 自动 clamp
  assert.deepEqual(
    reorderQueue(queue, 0, 99).map((s) => s.id),
    ['b', 'c', 'd', 'a']
  );
  assert.deepEqual(
    reorderQueue(queue, 3, -10).map((s) => s.id),
    ['d', 'a', 'b', 'c']
  );

  // 非法 fromIndex 保持不变
  assert.deepEqual(
    reorderQueue(queue, -1, 2).map((s) => s.id),
    ['a', 'b', 'c', 'd']
  );
  assert.deepEqual(
    reorderQueue(queue, 10, 2).map((s) => s.id),
    ['a', 'b', 'c', 'd']
  );
  assert.deepEqual(
    reorderQueue(queue, '0', 2).map((s) => s.id),
    ['a', 'b', 'c', 'd']
  );

  // 空队列与单元素
  assert.deepEqual(reorderQueue([], 0, 1), []);
  assert.deepEqual(reorderQueue([a], 0, 0).map((s) => s.id), ['a']);
});
