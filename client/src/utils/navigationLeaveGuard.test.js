import test from 'node:test';
import assert from 'node:assert/strict';
import { registerNavigationLeaveGuard } from './navigationLeaveGuard.js';
import { syncBrowserHistory, parsePathname } from './navigation.js';

test('a rejected leave guard never changes URL, history or emits a route update', () => {
  const previousWindow = globalThis.window, previousEvent = globalThis.CustomEvent;
  const actions = [];
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  globalThis.window = {
    location: { pathname: '/lyrics/one/current', search: '' },
    history: { state: {}, replaceState: () => actions.push('replace'), pushState: () => actions.push('push') },
    dispatchEvent: () => actions.push('event'),
  };
  let allow = false;
  const dispose = registerNavigationLeaveGuard(() => allow);
  try {
    syncBrowserHistory('/settings/appearance');
    assert.deepEqual(actions, []);
    allow = true;
    syncBrowserHistory('/settings/appearance');
    assert.ok(actions.includes('push'));
    assert.ok(actions.includes('event'));
    actions.length = 0;
    allow = false;
    dispose();
    syncBrowserHistory('/library');
    assert.ok(actions.includes('push'));
  } finally {
    dispose();
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousEvent;
  }
});

test('lyrics workspace route preserves song identity across sections', () => {
  assert.deepEqual(parsePathname('/lyrics/yt%3Aabc/tools'), {
    type: 'page', page: 'lyrics', songId: 'yt:abc', section: 'tools',
  });
});
