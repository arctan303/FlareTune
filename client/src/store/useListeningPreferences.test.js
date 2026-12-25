import assert from 'node:assert/strict';
import test from 'node:test';
import { useListeningPreferences } from './useListeningPreferences.js';
import { useUIStore } from './useUIStore.js';

const session = accountId => ({ authenticated: true, user: { accountId } });
const reply = data => Response.json({ ok: true, data });

test('preferences cache by account, patch one field, and ignore a previous account response', async (t) => {
  const app = useListeningPreferences.getState();
  const local = new Map();
  const requests = [];
  const previousAuth = useUIStore.getState().authSession;
  t.after(() => {
    useUIStore.setState({ authSession: previousAuth });
    void app.load(previousAuth);
  });
  t.mock.method(globalThis, 'fetch', (url, init) => new Promise(resolve => {
    requests.push({ url, init, resolve });
  }));
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => local.get(key) ?? null,
    setItem: (key, value) => local.set(key, value),
  } });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });

  const alice = session('alice');
  useUIStore.setState({ authSession: alice });
  const first = app.load(alice);
  assert.equal(requests[0].url, '/api/account/listening-preferences');
  assert.equal(requests[0].init.headers['X-FlareTune-Expected-Account'], 'alice');
  requests[0].resolve(reply({ preferences: { songClickAction: 'replace', showLyricInterludes: true } }));
  await first;

  const save = app.change('showLyricInterludes', false);
  assert.equal(requests[1].init.method, 'PATCH');
  assert.deepEqual(JSON.parse(requests[1].init.body), { showLyricInterludes: false });
  assert.equal(requests[1].init.headers['X-Requested-With'], 'FlareTune');
  assert.equal(requests[1].init.headers['X-CSRF-Token'], undefined);

  const bob = session('bob');
  useUIStore.setState({ authSession: bob });
  const second = app.load(bob);
  requests[1].resolve(reply({ showLyricInterludes: false }));
  requests[2].resolve(reply({ preferences: { songClickAction: 'insert', showLyricInterludes: true } }));
  await Promise.all([save, second]);
  assert.deepEqual(useListeningPreferences.getState().preferences, { songClickAction: 'insert', showLyricInterludes: true });
  assert.equal(JSON.parse(local.get('flaretune:listening-preferences:v1:alice')).showLyricInterludes, true);
});
