import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCompactPlayerPlacement } from './useCompactPlayerPlacement.js';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';

test('lyrics workspace temporarily uses the sidebar without replacing the chosen layout', () => {
  const selected = { preferred: 'dock' };
  assert.equal(resolveCompactPlayerPlacement({ ...selected, activePage: 'home' }), 'dock');
  assert.equal(resolveCompactPlayerPlacement({ ...selected, activePage: 'lyrics' }), 'sidebar');
  assert.equal(resolveCompactPlayerPlacement({ ...selected, activePage: 'discover' }), 'dock');
  assert.equal(selected.preferred, 'dock');
});

test('the global sidebar preference resumes after page overrides', () => {
  assert.equal(resolveCompactPlayerPlacement({ preferred: 'sidebar', activePage: 'home' }), 'sidebar');
  assert.equal(resolveCompactPlayerPlacement({ preferred: 'sidebar', activePage: 'lyrics' }), 'sidebar');
  assert.equal(resolveCompactPlayerPlacement({ preferred: 'dock', activePage: 'home' }), 'dock');
});

test('native lyrics workspace overrides the dock while preserving manual dock/sidebar switching', () => {
  const ui = { compactPlayerPlacement: 'dock', compactPlayerTransition: null };
  const view = createBackgroundModuleHarness({
    file: new URL('./useCompactPlayerPlacement.js', import.meta.url),
    exportName: 'useCompactPlayerPlacement',
    modules: {
      '../store/useUIStore.js': { useUIStore: select => select(ui) },
      '../components/fullscreen/useMediaQuery.js': { useMediaQuery: () => true },
    },
    globals: {},
  });
  assert.equal(view.render({ page: 'home' }).placement, 'dock');
  const lyrics = view.render({ page: 'lyrics' });
  assert.equal(lyrics.placement, 'sidebar');
  assert.equal(lyrics.isPageOverride, true);
  assert.equal(ui.compactPlayerPlacement, 'dock');
  assert.equal(view.render({ page: 'home' }).isPageOverride, false);
  ui.compactPlayerPlacement = 'sidebar';
  assert.equal(view.render({ page: 'home' }).placement, 'sidebar');
  assert.equal(view.render({ page: 'home' }).isPageOverride, false);
  view.unmount();
});
