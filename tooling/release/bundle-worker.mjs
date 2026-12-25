import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import * as esbuild from 'esbuild';
import { unstable_readConfig as readWranglerConfig } from 'wrangler';
import {
  MIN_CLIENT_VERSION,
  REQUIRED_DB_VERSION,
  SERVER_VERSION,
  TARGET_SCHEMA_VERSION,
} from '../../server/src/instance/freshAuth.js';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function walkFiles(dir, base = dir) {
  const results = [];
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...await walkFiles(full, base));
    } else if (entry.isFile()) {
      const bytes = await readFile(full);
      results.push({
        path: relative(base, full).replaceAll('\\', '/'),
        size: bytes.length,
        sha256: sha256Hex(bytes),
      });
    }
  }
  return results;
}

function encodeOctal(value, length) {
  return `${Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, '0')}\0`;
}

function splitTarPath(entryPath) {
  const bytes = Buffer.from(entryPath, 'utf8');
  if (bytes.length <= 100) return { name: entryPath, prefix: '' };
  const slash = entryPath.lastIndexOf('/');
  if (slash > 0) {
    const prefix = entryPath.slice(0, slash);
    const name = entryPath.slice(slash + 1);
    if (Buffer.byteLength(prefix, 'utf8') <= 155 && Buffer.byteLength(name, 'utf8') <= 100) {
      return { name, prefix };
    }
  }
  throw new Error(`Tar entry path exceeds USTAR limit: ${entryPath}`);
}

function createTarHeader(entryPath, size, mtimeSec) {
  const { name, prefix } = splitTarPath(entryPath);
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, 'utf8');
  header.write(encodeOctal(0o644, 8), 100, 8, 'ascii');
  header.write(encodeOctal(0, 8), 108, 8, 'ascii');
  header.write(encodeOctal(0, 8), 116, 8, 'ascii');
  header.write(encodeOctal(size, 12), 124, 12, 'ascii');
  header.write(encodeOctal(mtimeSec, 12), 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) header.write(prefix, 345, 155, 'utf8');
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i];
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

export async function createFlatTarGz(sourceDir, archivePath) {
  const files = await walkFiles(sourceDir);
  const chunks = [];
  const mtimeSec = Math.floor(Date.now() / 1000);
  for (const file of files) {
    const content = await readFile(join(sourceDir, file.path));
    chunks.push(createTarHeader(file.path, content.length, mtimeSec));
    chunks.push(content);
    const remainder = content.length % 512;
    if (remainder !== 0) chunks.push(Buffer.alloc(512 - remainder, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  const gzipped = gzipSync(Buffer.concat(chunks), { level: 9 });
  await writeFile(archivePath, gzipped);
  return {
    archivePath,
    size: gzipped.length,
    sha256: sha256Hex(gzipped),
    fileCount: files.length,
  };
}

async function bundleReleaseWorker({ root, entryPoint }) {
  const workingDirectory = resolve(root);
  const entry = resolve(workingDirectory, entryPoint);
  const outPath = resolve(workingDirectory, 'output', 'worker-bundle', 'worker.js');
  const compiledWasm = new Map();

  const wasmPlugin = {
    name: 'release-compiled-wasm',
    setup(build) {
      build.onResolve({ filter: /\.wasm$/ }, async args => {
        const source = resolve(args.resolveDir || workingDirectory, args.path);
        const bytes = await readFile(source);
        const fileName = basename(source);
        const existing = compiledWasm.get(fileName);
        if (existing && !existing.contents.equals(bytes)) {
          throw new Error(`Conflicting Wasm module basename: ${fileName}`);
        }
        compiledWasm.set(fileName, { name: fileName, path: fileName, contents: bytes });
        return { path: `./${fileName}`, external: true };
      });
    },
  };

  const localJavaScript = {
    name: 'flaretune-release-local-modules',
    setup(build) {
      build.onResolve({ filter: /(?:^\.|\.m?js$)/ }, args => {
        if (args.kind !== 'entry-point' && !args.path.startsWith('.')) return undefined;
        if (!/\.m?js$/u.test(args.path)) return undefined;
        return { path: resolve(args.resolveDir || workingDirectory, args.path), namespace: 'flaretune-release-source' };
      });
      build.onLoad({ filter: /.*/, namespace: 'flaretune-release-source' }, async args => ({
        contents: await readFile(args.path, 'utf8'),
        loader: 'js',
        resolveDir: dirname(args.path),
      }));
    },
  };

  const result = await esbuild.build({
    absWorkingDir: workingDirectory,
    entryPoints: [entry],
    outfile: outPath,
    bundle: true,
    write: false,
    splitting: false,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'browser'],
    plugins: [wasmPlugin, localJavaScript],
  });
  const script = result.outputFiles?.find(file => file.path === outPath) || result.outputFiles?.[0];
  if (typeof script?.text !== 'string') {
    throw new Error('Release bundler did not return an ES module');
  }
  return {
    workerCode: Buffer.from(script.text, 'utf8'),
    wasmModules: [...compiledWasm.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function deriveBindingsFromWrangler(config) {
  const requiredBindings = [];
  const optionalBindings = [];
  const durableObjects = [];

  for (const d1 of config.d1_databases ?? []) {
    requiredBindings.push({ type: 'd1', name: d1.binding });
  }
  for (const r2 of config.r2_buckets ?? []) {
    requiredBindings.push({ type: 'r2_bucket', name: r2.binding });
  }
  requiredBindings.push({ type: 'secret_text', name: 'SETUP_SECRET' });

  for (const [name, defaultValue] of Object.entries(config.vars ?? {})) {
    optionalBindings.push({ type: 'plain_text', name, default: String(defaultValue) });
  }
  for (const kv of config.kv_namespaces ?? []) {
    optionalBindings.push({ type: 'kv_namespace', name: kv.binding });
  }
  const sqliteClasses = new Set();
  const migrationTagByClass = new Map();
  for (const migration of config.migrations ?? []) {
    for (const className of migration.new_sqlite_classes ?? []) {
      sqliteClasses.add(className);
      migrationTagByClass.set(className, migration.tag);
    }
    for (const className of migration.new_classes ?? []) {
      if (!migrationTagByClass.has(className)) migrationTagByClass.set(className, migration.tag);
    }
  }
  for (const binding of config.durable_objects?.bindings ?? []) {
    optionalBindings.push({
      type: 'durable_object_namespace',
      name: binding.name,
      className: binding.class_name,
    });
    durableObjects.push({
      name: binding.name,
      className: binding.class_name,
      sqlite: sqliteClasses.has(binding.class_name),
      migrationTag: migrationTagByClass.get(binding.class_name) ?? null,
    });
  }

  return { requiredBindings, optionalBindings, durableObjects };
}

export async function buildWorkerReleaseBundle({
  root = ROOT,
  distDir = join(root, 'dist'),
  outDir = join(root, 'output', 'worker-bundle'),
  archiveDir = join(root, 'output'),
  requireDist = true,
} = {}) {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const version = pkg.version;
  const wranglerConfig = readWranglerConfig({ config: join(root, 'wrangler.toml') });

  const distStat = await stat(distDir).catch(() => null);
  if (!distStat?.isDirectory()) {
    if (requireDist) throw new Error(`Missing built frontend assets directory: ${distDir} (run npm run build first)`);
  } else if (requireDist) {
    const indexStat = await stat(join(distDir, 'index.html')).catch(() => null);
    if (!indexStat?.isFile()) throw new Error(`Missing ${join(distDir, 'index.html')} (run npm run build first)`);
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await mkdir(archiveDir, { recursive: true });

  const { workerCode, wasmModules } = await bundleReleaseWorker({
    root,
    entryPoint: wranglerConfig.main || 'server/src/flaretune.js',
  });

  const workerPath = join(outDir, 'worker.js');
  await writeFile(workerPath, workerCode);

  const wasmManifestEntries = [];
  for (const wasm of wasmModules) {
    await writeFile(join(outDir, wasm.path), wasm.contents);
    wasmManifestEntries.push({
      name: wasm.name,
      path: wasm.path,
      size: wasm.contents.length,
      sha256: sha256Hex(wasm.contents),
    });
  }

  const bundleDistDir = join(outDir, 'dist');
  let assetFiles = [];
  if (distStat?.isDirectory()) {
    await cp(distDir, bundleDistDir, { recursive: true });
    assetFiles = await walkFiles(bundleDistDir);
  }

  const bundleMigrationsDir = join(outDir, 'migrations');
  await mkdir(bundleMigrationsDir, { recursive: true });
  const baselineSource = join(root, 'server', 'db', 'migrations-flaretune', '0001_baseline.sql');
  const upgradeSource = join(root, 'server', 'db', 'upgrades', '1.0.4-to-1.1.0.sql');
  const baselineBytes = await readFile(baselineSource);
  const upgradeBytes = await readFile(upgradeSource);
  await writeFile(join(bundleMigrationsDir, '0001_baseline.sql'), baselineBytes);
  await writeFile(join(bundleMigrationsDir, '1.0.4-to-1.1.0.sql'), upgradeBytes);

  const { requiredBindings, optionalBindings, durableObjects } = deriveBindingsFromWrangler(wranglerConfig);
  const assetsConfig = wranglerConfig.assets ?? {};

  const manifest = {
    manifestVersion: 1,
    version,
    requiredDbVersion: REQUIRED_DB_VERSION,
    schemaVersion: TARGET_SCHEMA_VERSION,
    minClientVersion: MIN_CLIENT_VERSION,
    upgradeFrom: ['1.0.4'],
    generatedAt: new Date().toISOString(),
    compatibilityDate: wranglerConfig.compatibility_date || '2026-09-23',
    compatibilityFlags: Array.isArray(wranglerConfig.compatibility_flags) ? [...wranglerConfig.compatibility_flags] : [],
    mainModule: 'worker.js',
    worker: {
      path: 'worker.js',
      size: workerCode.length,
      sha256: sha256Hex(workerCode),
    },
    wasmModules: wasmManifestEntries,
    assets: {
      dir: 'dist',
      binding: assetsConfig.binding || 'ASSETS',
      htmlHandling: assetsConfig.html_handling || 'auto-trailing-slash',
      notFoundHandling: assetsConfig.not_found_handling || 'single-page-application',
      runWorkerFirst: Array.isArray(assetsConfig.run_worker_first) ? [...assetsConfig.run_worker_first] : [],
      count: assetFiles.length,
      files: assetFiles,
    },
    migrations: {
      baseline: {
        path: 'migrations/0001_baseline.sql',
        sha256: sha256Hex(baselineBytes),
      },
      upgrades: [
        {
          from: '1.0.4',
          to: SERVER_VERSION,
          path: 'migrations/1.0.4-to-1.1.0.sql',
          sha256: sha256Hex(upgradeBytes),
        },
      ],
    },
    requiredBindings,
    optionalBindings,
    durableObjects,
  };

  const outPath = join(outDir, 'manifest.json');
  await writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const archiveName = `flaretune-server-v${version}.tar.gz`;
  const archivePath = join(archiveDir, archiveName);
  const checksumPath = join(archiveDir, `flaretune-server-v${version}.sha256`);
  const archive = await createFlatTarGz(outDir, archivePath);
  await writeFile(checksumPath, `${archive.sha256}  ${archiveName}\n`, 'utf8');

  return { outPath, manifest, archivePath, checksumPath, archive };
}

export const generateWorkerBundleManifest = buildWorkerReleaseBundle;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outPath, manifest, archivePath, checksumPath, archive } = await buildWorkerReleaseBundle();
  process.stdout.write(
    `Worker release bundle built: ${archivePath} (${archive.size} bytes, ${archive.fileCount} files)\n`
    + `Manifest: ${outPath} (v${manifest.version}, schema v${manifest.schemaVersion}, ${manifest.assets.count} assets, ${manifest.wasmModules.length} wasm)\n`
    + `Checksum: ${checksumPath} (${archive.sha256})\n`,
  );
}
