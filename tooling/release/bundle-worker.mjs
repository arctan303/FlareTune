import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));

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
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
  }
  return results;
}

export async function generateWorkerBundleManifest({
  root = ROOT,
  distDir = join(root, 'dist'),
  outDir = join(root, 'output', 'worker-bundle'),
} = {}) {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const workerEntry = join(root, 'server', 'src', 'flaretune.js');
  const entryStat = await stat(workerEntry);
  const entryBytes = await readFile(workerEntry);
  let assets = [];
  try {
    if ((await stat(distDir)).isDirectory()) {
      assets = await walkFiles(distDir);
    }
  } catch { /* dist not built yet */ }

  const manifest = {
    schemaVersion: 1,
    version: pkg.version,
    generatedAt: new Date().toISOString(),
    worker: {
      entry: 'server/src/flaretune.js',
      size: entryStat.size,
      sha256: createHash('sha256').update(entryBytes).digest('hex'),
    },
    assetsCount: assets.length,
    assets,
  };
  await mkdir(outDir, { recursive: true });
  const outPath = join(outDir, 'manifest.json');
  await writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { outPath, manifest };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outPath, manifest } = await generateWorkerBundleManifest();
  process.stdout.write(`Worker bundle manifest written: ${outPath} (v${manifest.version}, ${manifest.assetsCount} assets)\n`);
}
