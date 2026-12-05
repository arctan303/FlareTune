import assert from 'node:assert/strict';
import test from 'node:test';
import { routeFreshRequest } from './freshRouter.js';

test('D1 read quota and transient errors return 503 without provisioning probes', async () => {
  const failures = [
    [new Error('D1_ERROR', { cause: new Error('Your account has exceeded D1’s free tier daily row read limit.') }), 'D1_READ_QUOTA_EXCEEDED'],
    [new Error('D1_ERROR: D1 DB is overloaded. Too many requests queued.'), 'D1_TEMPORARILY_UNAVAILABLE'],
  ];
  for (const [error, code] of failures) {
    const attempts = [];
    const environment = { DB: {
      prepare(sql) {
        attempts.push(sql);
        return { bind: () => ({ first: async () => { throw error; } }) };
      },
      batch() { throw new Error('Expected read-only request'); },
    } };
    const response = await routeFreshRequest(new Request('https://fixture.test/api/instance/status'), environment);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, code);
    assert.equal(attempts.length, 1);
    assert.match(attempts[0], /FROM ft_instance/u);
    if (code === 'D1_READ_QUOTA_EXCEEDED') {
      const retry = Number(response.headers.get('Retry-After'));
      assert.ok(retry >= 1 && retry <= 86_400);
    } else {
      assert.equal(response.headers.get('Retry-After'), null);
    }
  }
});
