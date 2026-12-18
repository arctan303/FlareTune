import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const introductionTag = 'v1.0.0';

function section(text, tag) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const headings = lines.flatMap((line, index) => line.startsWith('## ') ? [{ line, index }] : []);
  const matching = headings.filter(({ line }) => line.startsWith(`## ${tag} — `));
  if (matching.length !== 1 || headings[0] !== matching[0]) {
    throw new Error(`The first changelog entry must be the unique ${tag} release`);
  }
  if (!new RegExp(`^## ${tag.replaceAll('.', '\\.')} — \\d{4}-\\d{2}-\\d{2}$`).test(matching[0].line)) {
    throw new Error('The release heading must include an ISO date');
  }
  const start = matching[0].index;
  const end = headings.find(({ index }) => index > start)?.index ?? lines.length;
  const body = lines.slice(start + 1, end).join('\n').trim();
  if (!body) throw new Error(`Empty changelog entry for ${tag}`);
  return { heading: matching[0].line, body };
}

function introduction(text, language) {
  const [title, ...lines] = text.trim().split(/\r?\n/);
  const body = lines.join('\n').trim();
  if (!/^# \S/.test(title) || !body) {
    throw new Error(`The ${language} release introduction must include a title and body`);
  }
  return body;
}

export function createReleaseNotes({ tag, packageJson, lockfile, chinese, english }) {
  const firstRelease = tag === introductionTag;
  const version = firstRelease ? '1.0.0' : typeof tag === 'string' && tag.startsWith('v') ? tag.slice(1) : tag;
  const stableTag = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  if (!stableTag || stableTag[0] !== version) {
    throw new Error('Release tags must use the stable vX.Y.Z format, the legacy X.Y.Z format, or the first release tag v1.0.0');
  }
  if ([packageJson.version, lockfile.version, lockfile.packages?.['']?.version].some((value) => value !== version)) {
    throw new Error('Tag, package version, and both lockfile versions must match');
  }
  if (firstRelease) {
    return bilingualNotes(introduction(chinese, 'Chinese'), introduction(english, 'English'));
  }
  const zh = section(chinese, version);
  const en = section(english, version);
  if (zh.heading !== en.heading) throw new Error('Chinese and English release dates must match');
  return bilingualNotes(zh.body, en.body);
}

function bilingualNotes(chinese, english) {
  return `## 简体中文\n\n${chinese}\n\n---\n\n## English\n\n${english}\n`;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--tag' || args[2] !== '--output') {
    throw new Error('Usage: node tooling/release/prepare-notes.mjs --tag TAG --output FILE');
  }
  const tag = args[1];
  const notesFiles = tag === introductionTag ? ['RELEASE-INTRO.md', 'RELEASE-INTRO.en.md'] : ['CHANGELOG.md', 'CHANGELOG.en.md'];
  const [pkg, lock, chinese, english] = await Promise.all(
    ['package.json', 'package-lock.json', ...notesFiles].map(file => readFile(file, 'utf8')),
  );
  const notes = createReleaseNotes({ tag, packageJson: JSON.parse(pkg), lockfile: JSON.parse(lock), chinese, english });
  await writeFile(args[3], notes, 'utf8');
  console.log(`Validated bilingual release notes for ${tag}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
