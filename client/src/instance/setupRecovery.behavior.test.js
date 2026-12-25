import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';
import { messageForError, InstanceApiError } from './api.js';
import { validLocalPassword } from './state.js';

function nodesOf(view, predicate, found = []) {
  if (Array.isArray(view)) { view.forEach(child => nodesOf(child, predicate, found)); return found; }
  if (!view || typeof view !== 'object') return found;
  if (predicate(view)) found.push(view);
  nodesOf(view.props?.children, predicate, found);
  return found;
}

test('single-step setup submits setupSecret, username and password directly and preserves draft on error', async () => {
  let complete = 0;
  const requests = [];
  const harness = createBackgroundModuleHarness({
    file: new URL('./InstanceGate.jsx', import.meta.url), exportName: 'SetupPage',
    modules: {
      'lucide-react': {},
      './state.js': { validLocalPassword },
      './api.js': {
        messageForError,
        setupInstance: async body => {
          requests.push(body);
          if (requests.length === 1) throw new InstanceApiError(403, 'invalid_setup');
        },
      },
      '../authNavigation.js': {}, '../utils/imageLoadRegistry.js': {},
      '../components/TuneWordmark.jsx': {}, '../components/GoogleLogin.jsx': {},
      './theme.js': {}, '../i18n/index.js': { t: text => text }, './instance.css': {},
    },
    globals: { queueMicrotask: fn => fn() },
  });
  const props = { onComplete: () => { complete++; } };
  let view = harness.render(props);
  const field = id => nodesOf(view, node => node.props?.id === id)[0];
  const submit = async () => {
    await nodesOf(view, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    view = harness.render(props);
  };
  assert.equal(view.props.title, '创建管理员');
  for (const [id, value] of [
    ['setup-secret', 'wrong-secret'],
    ['setup-username', 'new_admin'],
    ['setup-password', 'retained-password'],
    ['setup-confirm', 'retained-password'],
  ]) {
    field(id).props.onChange({ target: { value } });
  }
  view = harness.render(props);
  await submit();
  assert.equal(complete, 0);
  assert.equal(field('setup-username').props.value, 'new_admin');
  assert.equal(field('setup-password').props.value, 'retained-password');
  assert.equal(field('setup-confirm').props.value, 'retained-password');

  field('setup-secret').props.onChange({ target: { value: 'right-secret' } });
  view = harness.render(props);
  await submit();
  assert.equal(complete, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [
    { setupSecret: 'wrong-secret', username: 'new_admin', password: 'retained-password' },
    { setupSecret: 'right-secret', username: 'new_admin', password: 'retained-password' },
  ]);
  harness.unmount();
});
