import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...(tree.props?.children || []).flat(Infinity).flatMap(nodes)] : [];

function createFakeIO() {
  const instances = [];
  class FakeIntersectionObserver {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.disconnected = false;
      this.observed = [];
      instances.push(this);
    }
    observe(node) { this.observed.push(node); }
    unobserve() {}
    disconnect() { this.disconnected = true; }
    trigger(isIntersecting = true) {
      if (!this.disconnected) this.callback([{ isIntersecting }]);
    }
  }
  return { FakeIntersectionObserver, instances };
}

function mountLoader({ withIO = true, onLoadMore, initialProps = {} } = {}) {
  const io = createFakeIO();
  const outer = { tag: 'outer-scroll', parentElement: null };
  const inner = { tag: 'inner-scroll', parentElement: outer };
  const sentinel = { tag: 'sentinel', parentElement: inner };
  const harness = createBackgroundModuleHarness({
    file: new URL('./InfiniteSongLoader.jsx', import.meta.url),
    modules: {
      'lucide-react': { Loader2: 'loader-icon' },
      '../../i18n/index.js': { t: value => value },
    },
    globals: {
      ...(withIO ? { IntersectionObserver: io.FakeIntersectionObserver } : {}),
      document: { body: {}, documentElement: {} },
      window: {
        getComputedStyle(el) {
          return { overflowY: el.tag === 'inner-scroll' ? 'auto' : el.tag === 'outer-scroll' ? 'scroll' : 'visible' };
        },
      },
    },
    nodes: { div: sentinel },
  });
  const props = { enabled: true, hasMore: true, loadingMore: false, onLoadMore, resetKey: 'all', ...initialProps };
  let tree = harness.render(props);
  const activeIO = () => io.instances.filter(item => !item.disconnected).at(-1);
  return {
    io,
    activeIO,
    get tree() { return tree; },
    render(next) { tree = harness.render({ ...props, ...next }); return tree; },
    unmount() { harness.unmount(); },
  };
}

test('auto-loads through the inner scroll container and chains batches without overlapping requests', async () => {
  const pending = [];
  const view = mountLoader({
    onLoadMore: () => new Promise(resolve => pending.push(resolve)),
  });
  assert.equal(view.activeIO().options.root.tag, 'inner-scroll');
  view.activeIO().trigger(true);
  view.activeIO()?.trigger(true); // already disconnected after busy state flips
  assert.equal(pending.length, 1);
  view.render({ loadingMore: true });
  assert.equal(view.tree.props['data-state'], 'loading');

  pending[0](true);
  await flushBackgroundAsync();
  view.render({ loadingMore: false });
  assert.equal(view.activeIO() !== undefined, true);
  assert.equal(pending.length, 1, 'no extra call unless observer fires again');

  view.activeIO().trigger(true);
  assert.equal(pending.length, 2);
  pending[1](true);
  await flushBackgroundAsync();
  view.render({ hasMore: false, loadingMore: false });
  assert.equal(view.tree.props['data-state'], 'end');
  view.unmount();
});

test('stops auto-loading on failure, retries in place, and resets on resetKey change', async () => {
  const calls = [];
  let shouldFail = true;
  const view = mountLoader({
    onLoadMore: () => { calls.push(1); return Promise.resolve(!shouldFail); },
  });
  view.activeIO().trigger(true);
  await flushBackgroundAsync();
  view.render();
  assert.equal(view.tree.props['data-state'], 'error');
  assert.equal(view.activeIO(), undefined, 'observer disconnected after failure');

  view.io.instances.forEach(item => item.trigger(true));
  assert.equal(calls.length, 1, 'no repeated auto requests after failure');

  shouldFail = false;
  const retry = nodes(view.tree).find(node => node.type === 'button');
  assert.match(retry.props.children.join(''), /重试/);
  await retry.props.onClick();
  view.render();
  assert.equal(calls.length, 2);
  assert.equal(view.tree.props['data-state'], 'idle');

  shouldFail = true;
  view.activeIO().trigger(true);
  await flushBackgroundAsync();
  view.render();
  assert.equal(view.tree.props['data-state'], 'error');

  view.render({ resetKey: 'kugou' });
  assert.equal(view.tree.props['data-state'], 'idle');
  assert.notEqual(view.activeIO(), undefined);
  view.unmount();
});

test('renders explicit load-more button when IntersectionObserver is unavailable', async () => {
  let calls = 0;
  const view = mountLoader({ withIO: false, onLoadMore: async () => { calls += 1; return true; } });
  const button = nodes(view.tree).find(node => node.type === 'button');
  assert.equal(button.props.children.join(''), '加载更多');
  await button.props.onClick();
  assert.equal(calls, 1);
  view.unmount();
});
