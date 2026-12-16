import assert from 'node:assert/strict';
import test from 'node:test';
import { createBrowseSync, readBrowseSnapshot, writeBrowseSnapshot } from './accountBrowseSync.js';
import { D1_QUOTA_CODE, observeD1Quota, quotaRetryAt } from './d1Quota.js';

const sevenMinutes = 7 * 60_000;

test('browse checks coalesce, throttle and refresh only the changed scope', async () => {
  let time = 0;
  let requests = 0;
  let saved = { catalogRevision: 1, libraryRevision: 1 };
  let remote = { ...saved };
  const catalog = [], library = [];
  const check = createBrowseSync({
    subject: 'alpha', now: () => time,
    read: async () => { requests += 1; return remote; },
    openSnapshot: () => saved, saveSnapshot: value => { saved = value; },
    catalogChanged: revision => catalog.push(revision),
    refreshLibrary: ({ revision }) => library.push(revision),
  });
  const first = check();
  assert.strictEqual(check(), first);
  await first;
  time += sevenMinutes - 1;
  await check();
  assert.equal(requests, 1);
  assert.deepEqual([catalog, library], [[], []]);
  time += 1;
  remote = { catalogRevision: 2, libraryRevision: 1 };
  await check();
  assert.deepEqual([catalog, library], [[2], []]);
  time += sevenMinutes;
  remote = { catalogRevision: 2, libraryRevision: 3 };
  await check();
  assert.deepEqual([catalog, library], [[2], [3]]);
  assert.deepEqual(saved, { ...remote, checkedAt: time });
  const nextTab = createBrowseSync({ subject: 'alpha', now: () => time, openSnapshot: () => saved,
    read: () => { requests += 1; return remote; }, saveSnapshot() {} });
  await nextTab();
  assert.equal(requests, 3, 'a new tab normally respects the fresh cached probe');
});

test('a failed library refresh leaves its revision pending, and an old identity cannot acknowledge a new revision', async () => {
  let time = 0;
  let saved = { catalogRevision: 1, libraryRevision: 1 };
  let active = true;
  let pendingReads = 0;
  let resolveRead;
  const check = createBrowseSync({
    subject: 'alpha', now: () => time, isCurrent: () => active,
    openSnapshot: () => saved, saveSnapshot: value => { saved = value; },
    read: () => ++pendingReads === 1 ? { catalogRevision: 2, libraryRevision: 2 } : new Promise(resolve => { resolveRead = resolve; }),
    catalogChanged() {}, refreshLibrary() { return false; },
  });
  await check();
  assert.deepEqual(saved, { catalogRevision: 2, libraryRevision: 1 });
  time += sevenMinutes;
  const oldCheck = check();
  await Promise.resolve();
  active = false;
  resolveRead({ catalogRevision: 3, libraryRevision: 3 });
  await oldCheck;
  assert.deepEqual(saved, { catalogRevision: 2, libraryRevision: 1 });
});

test('only changed history is fetched, with independent retry after a catalog metadata refresh fails', async () => {
  let now = 1;
  let saved = { catalogRevision: 1, libraryRevision: 1, historyRevision: 2 };
  let remote = { ...saved, historyRevision: 3 };
  const history = [], library = [];
  const check = createBrowseSync({
    subject: 'member', now: () => now, read: () => remote, catalogChanged() {},
    openSnapshot: () => saved, saveSnapshot: value => { saved = value; },
    refreshLibrary: ({ revision }) => library.push(revision),
    refreshHistory: options => {
      history.push(options);
      if (history.length === 2) throw new Error('temporary read failure');
      return true;
    },
  });
  await Promise.all([check(), check()]);
  assert.deepEqual(history, [{ revision: 3, force: false }]);
  assert.deepEqual(library, []);
  now += sevenMinutes;
  remote = { ...remote, catalogRevision: 2, libraryRevision: 2 };
  await check();
  assert.equal(saved.libraryRevision, 2);
  assert.deepEqual(library, [2]);
  assert.equal(saved.historyCatalogPending, true);
  now += sevenMinutes;
  await check();
  assert.deepEqual(history.slice(1), [{ revision: 3, force: true }, { revision: 3, force: true }]);
  assert.deepEqual(saved, { ...remote, checkedAt: now });
  now += sevenMinutes;
  await check();
  assert.equal(history.length, 3);
});

test('browse snapshots are isolated by instance and member', () => {
  const values = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
  } });
  try {
    writeBrowseSnapshot('https://first.example', 'alpha', 'revisions', { catalogRevision: 7 });
    assert.deepEqual(readBrowseSnapshot('https://first.example', 'alpha', 'revisions'), { catalogRevision: 7 });
    assert.equal(readBrowseSnapshot('https://first.example', 'beta', 'revisions'), null);
    assert.equal(readBrowseSnapshot('https://second.example', 'alpha', 'revisions'), null);
    assert.equal(readBrowseSnapshot('https://first.example', null, 'revisions'), null);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});

test('only a recognized quota response pauses automatic checks for that instance', async () => {
  const one = 'https://one.example';
  const two = 'https://two.example';
  let now = 1_000;
  let calls = 0;
  const unavailable = new Response(null, { status: 503, headers: { 'Retry-After': '25' } });
  observeD1Quota(`${two}/api/tracks`, unavailable, { error: 'INTERNAL_ERROR' }, now);
  observeD1Quota(`${one}/api/tracks`, unavailable, { error: D1_QUOTA_CODE }, now);
  const check = createBrowseSync({ subject: 'alpha', base: one, now: () => now,
    read: () => { calls += 1; return { catalogRevision: 0, libraryRevision: 0 }; }, openSnapshot: () => null, saveSnapshot() {} });
  assert.equal(quotaRetryAt(two, now), 0);
  assert.equal(quotaRetryAt(one, now), 26_000);
  await check();
  assert.equal(calls, 0);
  now = 26_000;
  await check();
  assert.equal(calls, 1);
});
