import test from 'node:test';
import assert from 'node:assert/strict';
import { requestLyricTranslation } from './lyricsApi.js';

test('unified translation submits only the signed result to the current track with session mutation guards', async () => {
  let request;
  const result = await requestLyricTranslation('trk_youtube_fixture', 'opaque-result', {
    session: { user: { accountId: 'account-fixture' } },
    fetchImpl: async (url, init) => {
      request = { url, init };
      return Response.json({ ok: true, data: { translation: { state: 'pending' } } });
    },
  });
  assert.ok(request.url.endsWith('/api/tracks/trk_youtube_fixture/lyrics/translate'));
  assert.equal(request.init.method, 'POST');
  assert.deepEqual(JSON.parse(request.init.body), { resultRef: 'opaque-result' });
  assert.equal(request.init.headers['X-Requested-With'], 'FlareTune');
  assert.equal(request.init.headers['X-CSRF-Token'], undefined);
  assert.equal(request.init.headers['X-FlareTune-Expected-Account'], 'account-fixture');
  assert.equal(result.data.translation.state, 'pending');
});
