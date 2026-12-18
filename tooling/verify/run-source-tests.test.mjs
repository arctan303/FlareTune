import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, basename } from 'node:path';
import { releaseTestFiles, sourceTestFiles } from './run-source-tests.mjs';

test('source test discovery includes every source area and excludes old/generated snapshots', t => {
  const directory = mkdtempSync(join(tmpdir(), 'flaretune-source-tests-'));
  t.after(() => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('flaretune-source-tests-'));
    rmSync(directory, { recursive: true, force: true });
  });
  const expected = [];
  for (const source of ['client', 'server', 'shared', 'tooling', 'tests']) {
    const file = join(directory, source, 'nested', 'current.test.mjs');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '');
    expected.push(file);
  }
  for (const relative of ['output/old.test.js', 'dist/old.test.mjs', 'demo/old.test.js',
    'client/node_modules/vendor.test.js', 'server/.wrangler/old.test.js',
    'tooling/output/snapshot.test.mjs', 'shared/plugins/.delivery/vendor/package.test.js',
    'server/src/plugins/.generated/vendor.test.js', 'tooling/plugins/.delivery-recovery/old.test.js', 'tests/nested/helper.js']) {
    const file = join(directory, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '');
  }
  assert.deepEqual(sourceTestFiles(directory), expected.sort());
});

test('the release suite retains fresh HTTP, auth, media, source and web tests', () => {
  const paths = releaseTestFiles().map(file => file.replaceAll('\\', '/'));
  for (const test of [
    'tooling/verify/fresh-install-http.test.mjs', 'tooling/verify/fresh-account-avatar-http.test.mjs',
    'tooling/verify/source-file-line-limit.test.js', 'tooling/release/release-workflow.test.mjs',
    'tooling/loudness/backfill-loudness.test.mjs',
    'server/src/auth/local/rateLimit.test.js', 'server/src/routes/localCatalogMedia.test.js',
    'server/src/instance/credentialFormat.test.js', 'server/src/instance/catalogScript.test.js',
    'server/src/instance/freshHistory.test.js', 'server/src/instance/freshRetiredOutput.test.js',
    'server/src/instance/freshSession.test.js', 'server/src/utils/artistParser.test.js',
    'server/src/utils/lyricDocument.test.js', 'server/src/utils/lyricsParsing.test.js',
    'server/src/utils/songLanguage.test.js',
    'server/src/instance/ai/nativeAi.test.js', 'tooling/verify/ai-transport-worker.test.mjs',
    'tooling/verify/worker-wasm-preview.test.mjs', 'tooling/verify/youtube-upstream-worker.test.mjs',
    'server/src/instance/lyrics/nativeLyrics.test.js', 'server/src/instance/subsonic/freshSubsonic.test.js',
    'server/src/sources/youtube/youtube.test.js',
    'client/src/components/SearchView.test.js',
  ]) assert.ok(paths.some(path => path.endsWith('/' + test)), test);
  for (const test of ['tooling/verify/roam-worker.test.mjs', 'tooling/verify/system-update-edge-fetch.test.mjs',
    'tooling/verify/worker-auth-http.test.mjs', 'server/src/instance/upgradeDatabase.test.js']) {
    assert.ok(!paths.some(path => path.endsWith('/' + test)), test);
  }
});
