import { readdirSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sourceRoots = ['client', 'server', 'shared', 'tooling', 'tests'];
const generatedDirectories = new Set(['node_modules', '.git', '.wrangler', '.delivery', '.delivery-recovery', '.generated', 'dist', 'dist-demo', 'output']);

export function sourceTestFiles(directory = root) {
  const files = [];
  function visit(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = resolve(current, entry.name);
      if (entry.isDirectory() && !generatedDirectories.has(entry.name)) visit(path);
      else if (entry.isFile() && /\.test\.(?:js|mjs|cjs)$/u.test(entry.name)) files.push(path);
    }
  }
  for (const source of sourceRoots) visit(resolve(directory, source));
  return files.sort();
}

// The first-release Worker uses freshRouter. The unrestricted source suite is
// still available for historical contracts that are outside this runtime.
const retiredWebServices = new Set([
  'aiPlayerActionDispatch', 'aiProfileDraft', 'aiProviderDraft', 'aiThreadSync',
  'localLyricsWorkspaceApi', 'plugins', 'systemUpdate',
]);
const nativeWorkerSuites = [
  /^server\/src\/instance\/(?:fresh[^/]*\.test\.|(?:ai|google|lyrics|subsonic)\/)/u,
  /^server\/src\/instance\/(?:artistPhotoKugou|catalogIdentity|catalogManagement|catalogScript|credentialFormat|externalTrackRegistration|httpSecurity)\.test\./u,
  /^server\/src\/sources\//u,
  /^server\/src\/(?:auth\/local\/rateLimit|routes\/localCatalogMedia)\.test\./u,
  /^server\/src\/utils\/(?:artistParser|lyricDocument|lyricsParsing|songLanguage)\.test\./u,
  /^server\/src\/services\/(?:customLrcLyricLoader|jsonTaskResponse|lrclibRequestCoordinator|namedLyricSourceLoader|lyric(?:ArtifactStore|AssetWorkflow|AutomaticSelection|CandidateInspection|DominantLanguage|RequestBudget|Resolution|SourceAutomatic|SourceDurationRounding|SourceHttp|SourceLoader|SourceLoaderLimits|SourceMatching|SourceProgress|TranslationDecision|TranslationPolicy))\.test\./u,
];
const legacyWorkerChecks = new Set([
  'google-auth-http', 'phase02-migration-cli', 'roam-worker', 'schema-inventory-worker',
  'system-update-edge-fetch', 'worker-auth-http', 'youtube-runtime-actor-worker',
]);

function isReleaseTest(path) {
  const name = path.split('/').at(-1).split('.test.')[0];
  if (path.startsWith('client/src/')) {
    return !path.startsWith('client/src/plugins/')
      && !/assistant|roam|plugin|systemupdate/iu.test(name)
      && !retiredWebServices.has(name);
  }
  if (path.startsWith('tooling/verify/')) return !legacyWorkerChecks.has(name);
  return nativeWorkerSuites.some(pattern => pattern.test(path))
    || path.startsWith('tooling/dev/') || path.startsWith('tooling/release/') || path.startsWith('tooling/loudness/')
    || path.startsWith('tests/');
}

export function releaseTestFiles(directory = root) {
  return sourceTestFiles(directory).filter(file => isReleaseTest(relative(directory, file).replaceAll('\\', '/')));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const release = args[0] === '--release';
  if (release) args.shift();
  const files = release ? releaseTestFiles() : sourceTestFiles();
  if (!files.length) throw new Error('No source tests found');
  console.log(`Running ${files.length} ${release ? 'Server 1.0 release' : 'source'} test files`);
  const result = spawnSync(process.execPath, ['--experimental-sqlite', '--test', '--test-concurrency=4',
    // cwd-relative names preserve the exact selection without repeating a long
    // checkout prefix hundreds of times on Windows' bounded command line.
    ...args, ...files.map(path => relative(root, path))], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
