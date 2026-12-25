import { existsSync, readdirSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sourceRoots = ['client', 'server', 'shared', 'tooling', 'tests'];
const generatedDirectories = new Set(['node_modules', '.git', '.wrangler', '.delivery', '.delivery-recovery', '.generated', 'dist', 'dist-demo', 'output']);

export function sourceTestFiles(directory = root) {
  const files = [];
  function visit(current) {
    if (!existsSync(current)) return;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = resolve(current, entry.name);
      if (entry.isDirectory() && !generatedDirectories.has(entry.name)) visit(path);
      else if (entry.isFile() && /\.test\.(?:js|mjs|cjs)$/u.test(entry.name)) files.push(path);
    }
  }
  for (const source of sourceRoots) visit(resolve(directory, source));
  return files.sort();
}

export function releaseTestFiles(directory = root) {
  return sourceTestFiles(directory);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const release = args[0] === '--release';
  if (release) args.shift();
  const files = release ? releaseTestFiles() : sourceTestFiles();
  if (!files.length) throw new Error('No source tests found');
  console.log(`Running ${files.length} source test files`);
  const result = spawnSync(process.execPath, ['--experimental-sqlite', '--test', '--test-concurrency=4',
    // cwd-relative names preserve the exact selection without repeating a long
    // checkout prefix hundreds of times on Windows' bounded command line.
    ...args, ...files.map(path => relative(root, path))], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
