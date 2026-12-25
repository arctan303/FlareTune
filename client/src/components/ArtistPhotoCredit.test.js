import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';

const nodes = tree => tree && typeof tree === 'object'
  ? [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)] : [];

const loadCredit = () => createBackgroundModuleHarness({
  file: new URL('./ArtistPhotoCredit.jsx', import.meta.url),
  modules: { '../i18n/index.js': { t: value => value } },
  globals: { URL },
});

test('ArtistPhotoCredit renders only https links and downgrades javascript/data/relative URLs to plain text', () => {
  const harness = loadCredit();
  const unsafe = {
    source: 'commons',
    credit: 'Photographer',
    pageUrl: 'javascript:alert(1)',
    license: 'CC BY 4.0',
    licenseUrl: 'data:text/html,<script>alert(1)</script>',
  };
  const unsafeTree = harness.render({ photo: unsafe });
  assert.equal(nodes(unsafeTree).filter(node => node.type === 'a').length, 0);
  assert.equal(harness.exports.hasArtistPhotoCredit({ pageUrl: 'javascript:alert(1)' }), false);
  assert.equal(harness.exports.hasArtistPhotoCredit({ pageUrl: '/relative/path' }), false);

  const safe = {
    source: 'commons',
    credit: 'Photographer',
    pageUrl: 'https://commons.wikimedia.org/wiki/File:Example.jpg',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  };
  const safeTree = harness.render({ photo: safe });
  const links = nodes(safeTree).filter(node => node.type === 'a');
  assert.equal(links.length, 2);
  assert.equal(links[0].props.href, safe.pageUrl);
  assert.equal(links[1].props.href, safe.licenseUrl);
  assert.equal(harness.exports.hasArtistPhotoCredit({ pageUrl: safe.pageUrl }), true);

  assert.equal(harness.exports.hasArtistPhotoCredit({ source: 'kugou' }), false);
  assert.equal(harness.render({ photo: { source: 'kugou' } }), null);
  harness.unmount();
});
