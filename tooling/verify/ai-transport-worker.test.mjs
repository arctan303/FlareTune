import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { bundleWorkerModules } from '../dev/bundle-worker-modules.mjs';

test('native AI workerd transport keeps provider credentials off redirects', { timeout: 45000 }, async () => {
  const entryPoint = fileURLToPath(new URL('./ai-transport-worker.fixture.mjs', import.meta.url));
  const bundle = await bundleWorkerModules({ esbuild: { build }, entryPoint });
  const requests = [];
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'ai-transport-test',
    ...bundle, compatibilityDate: '2026-09-23',
    outboundService: request => {
      requests.push({ url: request.url, authorization: request.headers.get('Authorization'),
        apiKey: request.headers.get('x-goog-api-key') });
      if (request.url.includes('redirect')) return new Response('private upstream content',
        { status: 302, headers: { Location: 'https://attacker.example/collect' } });
      if (request.url.endsWith(':generateContent')) return Response.json({ candidates: [
        { content: { parts: [{ text: 'fixture reply' }] }, finishReason: 'STOP' },
      ] });
      return Response.json({ data: [{ id: 'fixture-model' }] });
    },
  }] }));
  try {
    const models = await mf.dispatchFetch('http://local.test/models');
    assert.equal(models.status, 200);
    assert.deepEqual((await models.json()).models, ['fixture-model']);
    const gemini = await mf.dispatchFetch('http://local.test/gemini');
    assert.equal(gemini.status, 200);
    assert.deepEqual(await gemini.json(), { text: 'fixture reply' });
    for (const path of ['models-redirect', 'gemini-redirect']) {
      const response = await mf.dispatchFetch(`http://local.test/${path}`);
      assert.equal(response.status, 502);
      assert.deepEqual(await response.json(), {
        error: 'AI_UPSTREAM_FAILURE', message: 'AI provider is unavailable',
      });
    }
    assert.deepEqual(requests, [
      { url: 'https://provider.example/models', authorization: 'Bearer test-only-key', apiKey: null },
      { url: 'https://provider.example/models/fixture:generateContent', authorization: null, apiKey: 'test-only-key' },
      { url: 'https://provider.example/redirect/models', authorization: 'Bearer test-only-key', apiKey: null },
      { url: 'https://provider.example/models/redirect:generateContent', authorization: null, apiKey: 'test-only-key' },
    ]);
  } finally { await mf.dispose(); }
});
