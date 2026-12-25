import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import YAML from 'yaml';

const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const stages = [
  workflow.jobs.validate.steps.find((step) => step.id === 'release').run,
  workflow.jobs.publish.steps.find((step) => step.name === 'Confirm immutable tag and prepare notes').run,
];
const tag = '1.1.3';

function fixture(t, { lightweight = false, offMain = false, releaseTag = tag } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'flaretune-release-test-'));
  t.after(() => {
    const target = resolve(root);
    assert.equal(dirname(target), resolve(tmpdir()));
    assert.ok(basename(target).startsWith('flaretune-release-test-'));
    rmSync(target, { recursive: true, force: true });
  });
  const source = join(root, 'source');
  const remote = join(root, 'remote.git');
  const clone = join(root, 'checkout');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(source);
  git(source, 'init', '--initial-branch=main');
  git(source, 'config', 'user.name', 'Release fixture');
  git(source, 'config', 'user.email', 'fixture@example.invalid');
  mkdirSync(join(source, 'tooling', 'release'), { recursive: true });
  copyFileSync(new URL('./prepare-notes.mjs', import.meta.url), join(source, 'tooling', 'release', 'prepare-notes.mjs'));
  const version = releaseTag.replace(/^v/, '');
  writeFileSync(join(source, 'package.json'), JSON.stringify({ version }));
  writeFileSync(join(source, 'package-lock.json'), JSON.stringify({ version, packages: { '': { version } } }));
  if (releaseTag === 'v1.0.0') {
    writeFileSync(join(source, 'RELEASE-INTRO.md'), '# 首发介绍\n\n部署并开始听歌。\n');
    writeFileSync(join(source, 'RELEASE-INTRO.en.md'), '# Release introduction\n\nDeploy and start listening.\n');
  } else {
    for (const path of ['CHANGELOG.md', 'CHANGELOG.en.md']) writeFileSync(join(source, path), `## ${version} — 2026-10-03\n\nA complete release.\n`);
  }
  git(source, 'add', '.');
  git(source, 'commit', '-m', 'main');
  if (offMain) {
    git(source, 'switch', '-c', 'outside');
    writeFileSync(join(source, 'outside.txt'), 'outside main');
    git(source, 'add', '.'); git(source, 'commit', '-m', 'outside');
  }
  const commit = git(source, 'rev-parse', 'HEAD');
  if (lightweight) git(source, 'tag', releaseTag);
  else git(source, 'tag', '-a', releaseTag, '-m', 'fixture');
  git(root, 'init', '--bare', '--initial-branch=main', remote);
  git(source, 'remote', 'add', 'origin', remote);
  git(source, 'push', 'origin', 'main', '--tags');
  git(root, 'clone', remote, clone);
  git(clone, 'checkout', commit);
  // Reproduce actions/checkout's fallback refspec replacing the local tag with event SHA.
  git(clone, 'update-ref', `refs/tags/${releaseTag}`, commit);
  const output = join(root, 'outputs');
  return { root, clone, source, remote, commit, git, run: (script, inputTag = releaseTag) => spawnSync(bash, ['-e', '-c', script], {
    cwd: clone, encoding: 'utf8', env: { ...process.env, RELEASE_TAG: inputTag, RUNNER_TEMP: root, GITHUB_OUTPUT: output },
  }) };
}

test('release stages use the authoritative remote annotated tag after checkout synthesized a lightweight local ref', (t) => {
  const candidate = fixture(t);
  assert.equal(candidate.git(candidate.clone, 'cat-file', '-t', tag), 'commit');
  for (const script of stages) {
    const result = candidate.run(script);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Validated bilingual release notes/);
  }
});

test('both release stages reject remote lightweight and off-main tags', (t) => {
  for (const options of [{ lightweight: true }, { offMain: true }]) {
    const candidate = fixture(t, options);
    for (const script of stages) assert.notEqual(candidate.run(script).status, 0);
  }
});

test('v1.0.0 validates the bilingual introduction for a main PR, a tag push, and recovery', (t) => {
  const candidate = fixture(t, { releaseTag: 'v1.0.0' });
  assert.ok(workflow.on.push.tags.includes('v[0-9]*.[0-9]*.[0-9]*'));
  const recovery = workflow.jobs.validate.steps.find((step) => step.name === 'Validate recovery input').run;
  assert.equal(candidate.run(recovery).status, 0);
  assert.notEqual(candidate.run(recovery, 'v1.0.01').status, 0);

  for (const [script, input] of [[stages[0], ''], [stages[0], 'v1.0.0'], [stages[1], 'v1.0.0']]) {
    const result = candidate.run(script, input);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Validated bilingual release notes for v1\.0\.0/);
    assert.equal(readFileSync(join(candidate.root, 'release-notes.md'), 'utf8'),
      '## 简体中文\n\n部署并开始听歌。\n\n---\n\n## English\n\nDeploy and start listening.\n');
  }
});

test('v-prefixed 1.0 patch tags validate PR, tag push, recovery, and publication stages', (t) => {
  const candidate = fixture(t, { releaseTag: 'v1.0.4' });
  const recovery = workflow.jobs.validate.steps.find((step) => step.name === 'Validate recovery input').run;
  assert.equal(candidate.run(recovery, 'v1.0.4').status, 0);
  assert.equal(candidate.run(recovery, '1.0.4').status, 0);
  assert.notEqual(candidate.run(recovery, 'v1.0.04').status, 0);
  for (const [script, input, expected] of [
    [stages[0], '', /Validated bilingual release notes for 1\.0\.4/],
    [stages[0], 'v1.0.4', /Validated bilingual release notes for v1\.0\.4/],
    [stages[1], 'v1.0.4', /Validated bilingual release notes for v1\.0\.4/],
  ]) {
    const result = candidate.run(script, input);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, expected);
  }
});

test('release publication rejects a moved remote tag instead of publishing the validated commit under another identity', (t) => {
  const candidate = fixture(t);
  assert.equal(candidate.run(stages[0]).status, 0);
  writeFileSync(join(candidate.source, 'next.txt'), 'another commit');
  candidate.git(candidate.source, 'add', '.'); candidate.git(candidate.source, 'commit', '-m', 'next');
  candidate.git(candidate.source, 'tag', '-fa', tag, '-m', 'moved');
  candidate.git(candidate.source, 'push', '--force', 'origin', 'main', `refs/tags/${tag}`);
  candidate.git(candidate.clone, 'update-ref', '-d', 'refs/release-candidate');
  assert.notEqual(candidate.run(stages[1]).status, 0);
});

test('PR validation cannot start the publication job and recovery checks out the original validated commit', () => {
  assert.equal(workflow.permissions.contents, 'read');
  assert.equal(workflow.jobs.publish.permissions.contents, 'write');
  assert.equal(workflow.jobs.publish.steps[0].with.ref, '${{ needs.validate.outputs.commit }}');
  assert.equal(workflow.jobs.validate.steps[1].with.ref, '${{ inputs.tag || github.ref }}');
  assert.equal(workflow.on.workflow_dispatch.inputs.tag.required, true);
  assert.deepEqual(workflow.jobs.publish.needs, ['validate']);
  assert.equal(workflow.jobs['publish-npm'], undefined);
});

test('publication conditions reject PRs, failed validation and cancelled runs', () => {
  const permitted = ({ validation = 'success', cancelled = false, event = 'push', refType = 'tag' } = {}) => {
    const expression = workflow.jobs.publish.if;
    return Function('needs', 'github', 'always', 'cancelled', `return Boolean(${expression});`)(
      { validate: { result: validation } },
      { event_name: event, ref_type: refType }, () => true, () => cancelled);
  };
  assert.equal(permitted(), true);
  assert.equal(permitted({ event: 'workflow_dispatch' }), true);
  for (const options of [{ validation: 'failure' }, { event: 'pull_request' }, { refType: 'branch' }, { cancelled: true }]) {
    assert.equal(permitted(options), false);
  }
});

test('release workflow builds, verifies, and uploads prebuilt Worker bundle, manifest, and checksum', () => {
  const validateBundle = workflow.jobs.validate.steps.find((step) => step.name === 'Build and verify prebuilt Worker release bundle');
  assert.ok(validateBundle, 'validate job must build and verify the prebuilt Worker bundle');
  assert.match(validateBundle.run, /npm run release:bundle-worker/);
  assert.match(validateBundle.run, /sha256sum -c/);
  assert.match(validateBundle.run, /migrations\/0001_baseline\.sql/);
  assert.match(validateBundle.run, /migrations\/1\.0\.4-to-1\.1\.0\.sql/);

  const publishBundle = workflow.jobs.publish.steps.find((step) => step.name === 'Build prebuilt Worker release bundle');
  assert.ok(publishBundle, 'publish job must build the prebuilt Worker bundle');
  assert.match(publishBundle.run, /npm run release:bundle-worker/);

  const createRelease = workflow.jobs.publish.steps.find((step) => step.name === 'Create GitHub Release');
  assert.match(createRelease.run, /gh release create "\$RELEASE_TAG" "\$ARCHIVE" "\$MANIFEST" "\$CHECKSUM"/);
});
