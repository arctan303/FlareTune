import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import english from './en.js';
import { REQUEST_ERROR_KEYS, requestErrorSource } from './requestErrors.js';

const source = '歌曲仍被歌单、播放记录、收听历史、接力或歌词引用，无法删除。';

test('a TRACK_IN_USE 409 maps to a catalog source message translated in every locale', () => {
  const mapped = requestErrorSource({ ok: false, error: 'TRACK_IN_USE', message: 'Track is still referenced' },
    '曲库操作失败', 409);
  assert.equal(mapped, source);
  assert.ok(REQUEST_ERROR_KEYS.includes(source));
  assert.match(english[source], /playlist.*saved lyrics.*cannot be deleted/);
  for (const locale of ['ja', 'ko', 'zh-Hant']) {
    const catalog = JSON.parse(readFileSync(new URL(`./locales/${locale}.json`, import.meta.url), 'utf8'));
    assert.ok(typeof catalog[source] === 'string' && catalog[source].trim(), `${locale} translation`);
  }
});
