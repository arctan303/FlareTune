import test from 'node:test';
import assert from 'node:assert/strict';
import * as navigation from './authNavigation.js';
import { getSession } from './instance/api.js';
import { toShellAuthSession } from './instance/state.js';
import { createBackgroundModuleHarness, flushBackgroundAsync } from './test/fullscreenBackgroundHarness.js';

const account = id => ({ authenticated: true, csrfToken: 'token-' + id, user: { accountId: id, username: id } });

function mountMenu(t) {
  const target = new EventTarget();
  const requests = [], events = [];
  for (const name of [navigation.AUTH_SESSION_UPDATED_EVENT, navigation.AUTH_SESSION_INVALIDATED_EVENT]) {
    target.addEventListener(name, event => events.push(event));
  }
  const state = { authSession: account('a'), setAuthSession(next) { state.authSession = next; } };
  const useUIStore = Object.assign(select => select(state), { getState: () => state });
  const harness = createBackgroundModuleHarness({
    file: new URL('./components/AccountMenu.jsx', import.meta.url),
    modules: {
      '../i18n/index.js': { t: text => text }, '../store/useUIStore.js': { useUIStore },
      '../instance/api.js': { getSession: () => getSession(() => new Promise(resolve => requests.push(resolve))) },
      './AccountAvatar.jsx': 'avatar', '../instance/state.js': { toShellAuthSession },
      '../authNavigation.js': navigation, '../services/d1Quota.js': { quotaRetryAt: () => 0 },
    },
    globals: { window: target, Event, CustomEvent, URL, AbortController, AbortSignal },
  });
  harness.render({});
  t.after(() => harness.unmount());
  const notify = status => navigation.notifyAuthenticationRequired({ status }, target);
  return { state, events, requests, notify, target };
}

test('a burst of protected 401s requests one check and a valid login survives', async t => {
  const s = mountMenu(t);
  s.notify(403);
  assert.equal(s.requests.length, 0);
  for (let i = 0; i < 10; i++) s.notify(401);
  assert.equal(s.events.length, 0);
  assert.equal(s.requests.length, 1);
  s.requests.shift()(Response.json({ ok: true, data: account('a') }));
  await flushBackgroundAsync();
  assert.equal(s.events.length, 0);
  assert.equal(s.state.authSession.authenticated, true);
  s.notify(401);
  s.requests.shift()(Response.json({ ok: true, data: { authenticated: false } }));
  await flushBackgroundAsync();
  assert.deepEqual(s.events.map(e => e.type), [navigation.AUTH_SESSION_INVALIDATED_EVENT]);
});

test('a stale session probe cannot sign out a different login', async t => {
  const s = mountMenu(t);
  s.notify(401);
  s.state.authSession = account('b');
  s.requests.shift()(Response.json({ ok: true, data: { authenticated: false } }));
  await flushBackgroundAsync();
  assert.equal(s.events.length, 0);
  assert.equal(s.state.authSession.user.accountId, 'b');
});

test('a session change in another tab updates the shell and does not demand credentials', async t => {
  const s = mountMenu(t);
  s.notify(401);
  s.requests.shift()(Response.json({ ok: true, data: account('b') }));
  await flushBackgroundAsync();
  assert.deepEqual(s.events.map(e => e.type), [navigation.AUTH_SESSION_UPDATED_EVENT]);
  assert.equal(s.events[0].detail.user.accountId, 'b');
});

test('an upstream 401 or malformed session payload is not confirmation of logout', async () => {
  for (const response of [new Response('proxy', { status: 401 }), Response.json({ error: 'proxy' }, { status: 401 }),
    Response.json({ ok: true, data: {} }), Response.json({ ok: true, data: { authenticated: true } })]) {
    await assert.rejects(getSession(async () => response));
  }
});
