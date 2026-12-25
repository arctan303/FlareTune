import test from 'node:test';
import assert from 'node:assert/strict';
import { createImageLoadRegistry } from '../utils/imageLoadRegistry.js';

test('route invalidation advances route revision and notifies visibility listeners', () => {
  const registry = createImageLoadRegistry();
  let notifications = 0;
  const unsubscribe = registry.subscribeVisibility(() => { notifications += 1; });
  const initialRevision = registry.getRouteRevision();
  registry.invalidateRoute();
  assert.equal(registry.getRouteRevision(), initialRevision + 1);
  assert.equal(notifications, 1);
  unsubscribe();
  registry.invalidateRoute();
  assert.equal(notifications, 1);
});
