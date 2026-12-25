import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

// Controlled handler completion is the established failure mechanism. This
// does not claim to reproduce a historical production HTTP disconnection.
test('shared lyric source singleflight survives an owner finishing early', { timeout: 45_000 }, async () => {
  const bundle = await build({ stdin: { resolveDir: resolve('.'), contents: `
    import {createSingleFlightDocumentFetcherCore} from './server/src/services/lyricSourceCache.js';
    const source = createSingleFlightDocumentFetcherCore(async (provider,song,{signal}) => {
      const response = await fetch('https://upstream.invalid/'+song.id,{signal}); return response.text();
    },{optionsKey:()=>'',createAbortError:()=>new DOMException('Canceled','AbortError')});
    export default {async fetch(request,env,ctx) {
      const url = new URL(request.url);
      const key = url.searchParams.get('key');
      const cancel = Number(url.searchParams.get('cancel') || 0);
      const controller = new AbortController();
      if (cancel) setTimeout(()=>controller.abort(),cancel);
      try {
        const task = source('custom_krc',{id:key},{signal:controller.signal,executionContext:ctx});
        return Response.json({value:await task});
      } catch (error) { return Response.json({error:error.name},{status:499}); }
    }};` }, bundle: true, write: false, format: 'esm', platform: 'browser' });
  let sourceCalls = 0;
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name:'shared-task',
    modules:true, script:bundle.outputFiles[0].text, compatibilityDate:'2026-09-23',
    outboundService:async()=>{sourceCalls++; await new Promise(r=>setTimeout(r,250)); return new Response('Fixture lyrics');},
  }] }));
  try {
    const call = async params => {
      const response = await mf.dispatchFetch('https://local/?'+new URLSearchParams(params),{signal:AbortSignal.timeout(3000)});
      return {status:response.status,body:await response.json()};
    };
    const owner = call({key:'source-1',cancel:'80'});
    await new Promise(r=>setTimeout(r,25));
    const waiter = call({key:'source-1'});
    const [first,second] = await Promise.all([owner,waiter]);
    assert.equal(first.status,499);
    assert.equal(second.status,200,JSON.stringify(second));
    assert.equal(second.body.value,'Fixture lyrics');
    assert.equal(sourceCalls,1);
  } finally { await mf.dispose(); }
});
