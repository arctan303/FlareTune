import assert from 'node:assert/strict';
import test from 'node:test';
import { createOriginalTitleResolver } from './original-title.js';

const track = { source: 'youtube', sourceId: 'LOZuxwVk7TU', title: '口水有毒', artist: '布兰妮' };
const toxic = { author_name: 'BritneySpearsVEVO', title: 'Britney Spears - Toxic (Official HD Video)' };
const response = data => Response.json({ provider_name: 'YouTube', type: 'video', ...data });

test('publisher credits identify the song without replacing localized credits or losing a version', async () => {
  let calls = 0;
  const resolve = createOriginalTitleResolver({
    cache: new Map(), fetchImpl: async () => { calls++; return response(toxic); },
  });
  const [song] = await resolve([track]);
  assert.deepEqual(song, { ...track, title: 'Toxic', displayTitle: 'Toxic' });
  const live = { ...track, title: 'Toxic (Live)' };
  assert.equal((await resolve([live]))[0], live);
  const edit = { ...track, title: 'Toxic - Radio Edit' };
  assert.equal((await resolve([edit]))[0], edit);
  assert.equal(calls, 1);
});

test('Japanese publisher title replaces romanization without guessing a language', async () => {
  const resolve = createOriginalTitleResolver({
    cache: new Map(), fetchImpl: async () => response({
      title: 'YOASOBI「夜に駆ける」 Official Music Video', author_name: 'YOASOBI',
    }),
  });
  const [song] = await resolve([{ ...track, sourceId: 'x8VYWazR5mE', title: 'Yoru ni Kakeru', artist: 'YOASOBI' }]);
  assert.equal(song.title, '夜に駆ける');
});

test('topic romanizations do not erase the source script or shared English subtitle', async () => {
  for (const [artist, title, published, expected] of [
    ['Aimer', '残響散歌 - Zankyosanka', 'Zankyosanka', '残響散歌'],
    ['Kenshi Yonezu', '地球儀 - Spinning Globe - Chikyugi - Spinning Globe', 'Chikyugi - Spinning Globe', '地球儀 - Spinning Globe'],
    ['YOASOBI', '夜に駆ける', 'Yoru ni Kakeru', '夜に駆ける'],
    ['Utada', 'First Love - From THE FIRST TAKE', 'First Love - From THE FIRST TAKE', 'First Love - From THE FIRST TAKE'],
  ]) {
    const resolve = createOriginalTitleResolver({ cache: new Map(),
      fetchImpl: async () => response({ title: published, author_name: artist + ' - Topic' }) });
    assert.equal((await resolve([{ ...track, artist, title }]))[0].title, expected);
  }
});

test('ambiguous packaging, mismatched video, failures and timeouts preserve music metadata', async () => {
  for (const fetchImpl of [
    async () => response({ title: 'Someone Else - Toxic (Official Video)' }),
    async () => response({ ...toxic, html: '<iframe src="https://www.youtube.com/embed/x8VYWazR5mE"></iframe>' }),
    async () => response({ title: 'Toxic | Britney Spears | Lyrics Video' }),
    async () => new Response(null, { status: 404 }),
    async () => new Promise(() => {}),
  ]) {
    const resolve = createOriginalTitleResolver({ cache: new Map(), timeoutMs: 25, fetchImpl });
    assert.equal((await resolve([track]))[0], track);
  }
});

test('a large batch shares duplicate lookups and does not exceed 20 requests', async () => {
  let calls = 0;
  const resolve = createOriginalTitleResolver({
    cache: new Map(), fetchImpl: async () => { calls++; return response(toxic); },
  });
  const rows = [track, track, ...Array.from({ length: 25 }, (_, index) =>
    ({ ...track, sourceId: String(index).padStart(11, '0') }))];
  const result = await resolve(rows);
  assert.equal(calls, 20);
  assert.equal(result.filter(row => row.title === 'Toxic').length, 21);
  assert.equal(result.at(-1), rows.at(-1));
});

test('retry missing evidence after 30 seconds and refresh a successful title after ten minutes', async () => {
  let now = 1000, calls = 0;
  const resolve = createOriginalTitleResolver({
    cache: new Map(), now: () => now,
    fetchImpl: async () => ++calls === 1 ? new Response(null, { status: 503 }) : response(toxic),
  });
  for (const [elapsed, expected] of [[0, 1], [29999, 1], [30000, 2], [629999, 2], [630000, 3]]) {
    now = 1000 + elapsed;
    await resolve([track]);
    assert.equal(calls, expected);
  }
});
