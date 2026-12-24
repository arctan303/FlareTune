import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

test('queue drawer and discovery/browse views gate source labels on mixed sources', () => {
  const drawer = readSource('./PlaylistDrawer.jsx');
  const editable = readSource('./PlaylistEditableTracks.jsx');
  const discover = readSource('./DiscoverView.jsx');
  const browser = readSource('./CatalogBrowserView.jsx');
  assert.match(drawer, /listHasMixedSources\(playlist\)/);
  assert.match(drawer, /showQueueSource \? trackSourceLabel\(song\) : ''/);
  assert.match(editable, /listHasMixedSources\(songs\)/);
  assert.match(editable, /showSource && trackSourceLabel\(song\)/);
  for (const view of [discover, browser]) {
    assert.match(view, /useEnabledSearchSources\(/);
    assert.match(view, /const showSource = enabledSources\.length >= 2;/);
    // Browsing uses the shared source filter trigger (also hosting sort on
    // browse pages): it renders for multiple sources, the picked source feeds
    // useCatalogPage and a single-source selection hides the per-item badges.
    assert.match(view, /<SourceFilterMenuButton\s+sources=\{enabledSources\}\s+value=\{sourceFilter\}\s+onChange=\{setSourceFilter\}/);
    assert.match(view, /source: activeSourceParam/);
    assert.match(view, /const showSourceLabels = showSource && sourceFilter === 'all';/);
    assert.equal((view.match(/showSource=\{showSource\}/gu) || []).length, 0);
  }
  assert.match(discover, /<AlbumPreviewGrid[^>]*showSource=\{showSourceLabels\}/);
  assert.equal((browser.match(/<AlbumPreviewGrid[^>]*showSource=\{showSourceLabels\}/gu) || []).length, 2);
});

test('album and artist detail pages surface partial source warnings with a retry', () => {
  const album = readSource('./AlbumDetailView.jsx');
  assert.match(album, /album\.sourceWarnings\?\.length > 0/);
  assert.match(album, /部分音源暂不可用。/);
  const artist = readSource('./ArtistDetailView.jsx');
  assert.match(artist, /sourceWarnings/);
});
