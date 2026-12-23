import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LYRIC_SOURCES, normalizeLyricSources, validateLyricEndpoint, lyricSourceLabel } from '../../../shared/lyricSources.js';
import { createLyricSourceLoader, fetchLyricsDocumentWithFallback } from './lyricSourceLoader.js';
import { lyricSourceLoaderForDb } from './lyricSourcesConfig.js';
import { TEST_LYRIC_SOURCES } from '../test/lyricSourceConfigFixtures.js';
import { makeReadyArtifact } from '../test/lyricAssetFixtures.js';
import { validateLyricArtifact } from './lyricArtifactStore.js';
import { fixture } from '../subsonic/test-support.js';
import { setInstalled } from '../plugins/registry.js';
import { pluginBuilds } from '../../../shared/plugins/build.generated.js';

const song = { id: 's1', title: 'Song', artist: 'Artist', duration: 200 };
test('defaults query only LRCLIB; unconfigured adapters never fetch', async () => {
  const calls = [];
  const loader = createLyricSourceLoader({ fetchImpl: async (url, init) => {
    calls.push(new URL(url)); assert.equal(init.redirect, 'manual');
    return Response.json(new URL(url).pathname.endsWith('/get') ? {id:1,trackName:'Song',artistName:'Artist',duration:200,syncedLyrics:'[00:01.00]Hello'} : []);
  } });
  assert.deepEqual(loader.enabledSources, ['lrclib']);
  const doc = await fetchLyricsDocumentWithFallback('auto', song, loader.fetchSourceDocument, {enabledSources: loader.enabledSources});
  assert.equal(doc.source,'lrclib'); assert.ok(calls.length > 0); assert.ok(calls.every(url => url.hostname === 'lrclib.net'));
  const before = calls.length;
  for (const source of ['custom_krc','custom_lrc']) for (const method of ['fetchSourceDocument','listSourceCandidates','createCandidateInspectionSnapshot']) {
    await assert.rejects(loader[method](source,song),{kind:'unavailable'});
  }
  assert.equal(calls.length,before);
});
test('endpoint validation rejects local/literal/credential/redirect-injection input', () => {
  for(const url of ['http://lyrics.example.com','https://127.1/x','https://10.0.0.1/x','https://[::1]/x','https://localhost/x','https://x.local/x','https://x.internal/x','https://user:pass@lyrics.example.com/x','https://lyrics.example.com/x?token=secret','https://lyrics.example.com/x#x','https://lyrics.example.com:8443/x','https://lyrics.example.com\\@127.0.0.1/x']) assert.throws(()=>validateLyricEndpoint(url),undefined,url);
  assert.equal(validateLyricEndpoint('https://lyrics.example.com/search'),'https://lyrics.example.com/search');
  assert.throws(()=>normalizeLyricSources({...DEFAULT_LYRIC_SOURCES,custom_krc:{enabled:true}}));
});
test('configuration changes and different databases never share loaders or disabled-source caches', async () => {
  let settings = structuredClone(TEST_LYRIC_SOURCES);
  const db=()=>({prepare:()=>({first:async()=>({value_json:JSON.stringify(settings)})})});
  const first=db(), second=db();
  const a=await lyricSourceLoaderForDb(first);
  assert.equal(await lyricSourceLoaderForDb(first),a);
  assert.notEqual(await lyricSourceLoaderForDb(second),a);
  settings.custom_krc.enabled=false;
  const b=await lyricSourceLoaderForDb(first); assert.notEqual(a,b); assert.ok(!b.enabledSources.includes('custom_krc'));
});
test('members receive only enabled IDs; anonymous access and settings writes are refused', async t => {
  const f = await fixture(); t.after(() => f.close());
  f.sqlite.prepare(`INSERT INTO instance_settings(key,value_json,revision,updated_at,updated_by)
    VALUES ('lyrics.sources',?,1,1,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json`)
    .run(JSON.stringify(TEST_LYRIC_SOURCES), f.owner);
  const member = await f.signIn('member');
  const build = pluginBuilds.find(item => item.id === 'lyrics-workbench')?.sourceDigest;
  assert.match(build || '', /^[a-f0-9]{64}$/);
  const headers = { 'X-FlareTune-Plugin-Build': build };
  const routes = ['lyrics/sources', 'account/plugins/lyrics-workbench/sources'];
  for (const route of routes) {
    assert.equal((await f.api(route, 'GET', undefined, f.signed, { Cookie: '' })).status, 401, 'the real HTTP session gate rejects anonymous access');
    assert.equal((await f.api(route, 'GET', undefined, member, headers)).status, 409, 'the plugin is not installed');
  }
  await setInstalled(f.env, f.signed.session, 'lyrics-workbench', { installed: true, revision: 0 });
  for (const route of routes) {
    assert.equal((await f.api(route, 'GET', undefined, member)).status, 409, 'missing build is refused');
    assert.equal((await f.api(route, 'GET', undefined, member, { 'X-FlareTune-Plugin-Build': '0'.repeat(64) })).status, 409, 'an old build is refused');
    const response = await f.api(route, 'GET', undefined, member, headers); assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.data.sources, ['custom_krc', 'custom_lrc', 'lrclib']);
    assert.doesNotMatch(JSON.stringify(body), /https|example\.com|searchUrl|downloadUrl|secret/i);
    const before = f.sqlite.prepare("SELECT value_json,revision FROM instance_settings WHERE key='lyrics.sources'").get();
    assert.equal((await f.api(route, 'PUT', {}, member, headers)).status, 403, 'member writes are refused before reaching shared settings');
    assert.deepEqual(f.sqlite.prepare("SELECT value_json,revision FROM instance_settings WHERE key='lyrics.sources'").get(), before);
  }
});
test('old stored assets remain canonical and use expected UI labels', () => {
  for (const source of ['kugou','netease']) {
    const asset=makeReadyArtifact(); asset.original.source=source; if(asset.translation) asset.translation.source=source;
    const validated=validateLyricArtifact(asset); assert.equal(validated.valid,true); assert.equal(validated.artifact.original.source,source);
    assert.equal(lyricSourceLabel(source), source === 'kugou' ? '酷狗音乐' : '自定义逐行源');
  }
});
