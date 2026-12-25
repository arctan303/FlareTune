import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWorkerReleaseBundle } from './bundle-worker.mjs';

const repoRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)));

test('buildWorkerReleaseBundle builds flat tar.gz with worker.js, wasm, dist, migrations, manifest, and checksum', { timeout: 30_000 }, async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'flaretune-bundle-test-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));

  const fakeDist = join(scratch, 'dist');
  mkdirSync(join(fakeDist, 'assets'), { recursive: true });
  writeFileSync(join(fakeDist, 'index.html'), '<!doctype html><html><body>FlareTune</body></html>', 'utf8');
  writeFileSync(join(fakeDist, 'assets', 'app.js'), 'console.log("ok");', 'utf8');

  const outDir = join(scratch, 'worker-bundle');
  const archiveDir = join(scratch, 'archives');

  const result = await buildWorkerReleaseBundle({
    root: repoRoot,
    distDir: fakeDist,
    outDir,
    archiveDir,
    requireDist: true,
  });

  const { manifest, archivePath, checksumPath, archive } = result;
  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.version, '1.1.0');
  assert.equal(manifest.requiredDbVersion, '1.1.0');
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.minClientVersion, '1.1.0');
  assert.deepEqual(manifest.upgradeFrom, ['1.0.4']);
  assert.equal(manifest.compatibilityDate, '2026-09-23');
  assert.deepEqual(manifest.compatibilityFlags, []);
  assert.equal(manifest.mainModule, 'worker.js');
  assert.equal(manifest.worker.path, 'worker.js');
  assert.ok(manifest.worker.size > 1000);
  assert.equal(manifest.wasmModules.length, 1);
  assert.equal(manifest.wasmModules[0].name, 'quickjs-release.wasm');
  assert.equal(manifest.wasmModules[0].path, 'quickjs-release.wasm');
  assert.equal(manifest.assets.dir, 'dist');
  assert.equal(manifest.assets.binding, 'ASSETS');
  assert.equal(manifest.assets.notFoundHandling, 'single-page-application');
  assert.equal(manifest.assets.htmlHandling, 'auto-trailing-slash');
  assert.equal(manifest.assets.count, 2);
  assert.ok(manifest.assets.runWorkerFirst.includes('/api/*'));
  assert.equal(manifest.migrations.baseline.path, 'migrations/0001_baseline.sql');
  assert.equal(manifest.migrations.upgrades[0].path, 'migrations/1.0.4-to-1.1.0.sql');
  assert.deepEqual(manifest.requiredBindings.map(b => `${b.type}:${b.name}`), [
    'd1:DB',
    'r2_bucket:MEDIA_BUCKET',
    'secret_text:SETUP_SECRET',
  ]);
  assert.ok(manifest.optionalBindings.some(b => b.type === 'durable_object_namespace' && b.name === 'YTM_MEDIA_RUNTIME'));
  assert.deepEqual(manifest.durableObjects, [
    { name: 'YTM_MEDIA_RUNTIME', className: 'YouTubeMediaRuntime', sqlite: true, migrationTag: 'ytm-media-v1' },
  ]);

  const workerSource = readFileSync(join(outDir, 'worker.js'), 'utf8');
  assert.match(workerSource, /\.\/quickjs-release\.wasm/);
  assert.match(workerSource, /YouTubeMediaRuntime/);

  const archiveBytes = readFileSync(archivePath);
  const actualSha = createHash('sha256').update(archiveBytes).digest('hex');
  assert.equal(actualSha, archive.sha256);
  assert.equal(readFileSync(checksumPath, 'utf8'), `${actualSha}  flaretune-server-v1.1.0.tar.gz\n`);

  const listing = execFileSync('tar', ['-tzf', archivePath], { encoding: 'utf8' })
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  assert.ok(listing.includes('manifest.json'));
  assert.ok(listing.includes('worker.js'));
  assert.ok(listing.includes('quickjs-release.wasm'));
  assert.ok(listing.includes('dist/index.html'));
  assert.ok(listing.includes('dist/assets/app.js'));
  assert.ok(listing.includes('migrations/0001_baseline.sql'));
  assert.ok(listing.includes('migrations/1.0.4-to-1.1.0.sql'));
  assert.ok(listing.every(entry => !entry.startsWith('./') && !entry.startsWith('/') && !entry.includes('..')));
});
