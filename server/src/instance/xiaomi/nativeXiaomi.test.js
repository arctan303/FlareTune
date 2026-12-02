import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { handleFreshXiaomi, handleFreshXiaomiMedia } from '../freshXiaomi.js';
import * as protocol from './adapter.js';

const now = '2026-01-01T00:00:00.000Z';
const songId = 'trk_loc_fixture';
const origin = 'https://flaretune.test';
const mediaKey = 'media/audio/fixture.mp3';
const sample = new TextEncoder().encode('0123456789');
const secret = 'synthetic-setup-secret-for-native-xiaomi';
const fakeToken = 'synthetic-xiaomi-service-token';

function protocolFixture() {
  const events = [];
  let qrPolls = 0;
  let audioId;
  const upstream = { events, beforePoll: null, expired: false };
  const fetchImpl = async (uri, options) => {
    const url = new URL(uri);
    assert.equal(options.redirect, 'manual');
    if (url.hostname === 'account.xiaomi.com') {
      if (url.pathname === '/pass/serviceLogin' && url.searchParams.get('sid') === 'mijia') {
        return Response.json({ _sign: 'test-sign', qs: 'test-qs', callback: 'test-callback' });
      }
      if (url.pathname === '/longPolling/loginUrl') {
        return Response.json({ lp: 'https://qr.lp.account.xiaomi.com/poll', qr: 'https://account.xiaomi.com/test.png' });
      }
      if (url.pathname === '/test.png') return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } });
      if (url.pathname === '/pass/serviceLogin' && url.searchParams.get('sid') === 'micoapi') {
        assert.match(options.headers.Cookie, /passToken=synthetic-pass-token/);
        return Response.json({ code: 0, nonce: '12345', ssecurity: 'fake-signing-value', userId: '1001',
          location: 'https://api2.mina.mi.com/exchange' });
      }
    }
    if (url.hostname === 'qr.lp.account.xiaomi.com' && url.pathname === '/poll') {
      await upstream.beforePoll?.();
      if (++qrPolls === 1) return new Response(null, { status: 204 });
      return Response.json({ code: 0, userId: '1001', passToken: 'synthetic-pass-token' });
    }
    assert.equal(url.hostname, 'api2.mina.mi.com');
    if (url.pathname === '/exchange') {
      assert.ok(url.searchParams.get('clientSign'));
      assert.doesNotMatch(options.headers.Cookie ?? '', /passToken/);
      return new Response(null, { headers: { 'Set-Cookie': `serviceToken=${fakeToken}; Path=/; Secure; HttpOnly` } });
    }
    assert.match(options.headers.Cookie, new RegExp(`serviceToken=${fakeToken}`));
    if (upstream.expired) return Response.json({ code: 401 }, { status: 401 });
    if (url.pathname === '/admin/v2/device_list') {
      return Response.json({ code: 0, data: [{ deviceID: 'private-mina-device', name: '测试音箱', hardware: 'L05B' },
        { deviceID: 'unsupported-mina-device', name: '另一台', hardware: 'OTHER' }] });
    }
    assert.equal(url.pathname, '/remote/ubus');
    const params = new URLSearchParams(options.body);
    assert.equal(params.get('deviceId'), 'private-mina-device');
    const method = params.get('method');
    const message = JSON.parse(params.get('message'));
    events.push({ method, message });
    if (method === 'player_play_music') audioId = message.startaudioid;
    if (method === 'player_get_play_status') return Response.json({ code: 0, data: { code: 0, info: { status: 1, volume: 42,
      play_song_detail: { audio_id: audioId, position: 1234, duration: 90_000 } } } });
    return Response.json({ code: 0, data: { code: 0 } });
  };
  upstream.adapter = {
    beginQr: () => protocol.beginQr({ fetchImpl }),
    pollQr: (state, options) => protocol.pollQr(state, { ...options, fetchImpl }),
    exchange: (login, state) => protocol.exchange(login, state, { fetchImpl }),
    listDevices: account => protocol.listDevices(account, { fetchImpl }),
    playMusic: (account, device, url, options) => protocol.playMusic(account, device, url, { ...options, fetchImpl }),
    getPlaybackState: (account, device) => protocol.getPlaybackState(account, device, { fetchImpl }),
    pauseMusic: (account, device) => protocol.pauseMusic(account, device, { fetchImpl }),
    resumeMusic: (account, device) => protocol.resumeMusic(account, device, { fetchImpl }),
    stopMusic: (account, device) => protocol.stopMusic(account, device, { fetchImpl }),
    seekMusic: (account, device, position) => protocol.seekMusic(account, device, position, { fetchImpl }),
    setVolume: (account, device, volume) => protocol.setVolume(account, device, volume, { fetchImpl }),
  };
  return upstream;
}

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  for (const id of ['first', 'second']) {
    sqlite.prepare(`INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?)`).run(id, id, id, now, now);
    sqlite.prepare(`INSERT INTO account_credentials(account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'pbkdf2-sha256-chain', 100000, ?, ?, ?)`).run(id, 'A'.repeat(22), 'B'.repeat(43), now);
    sqlite.prepare(`INSERT INTO account_sessions(token_hash, account_id, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(`${id}-key`, id, now);
  }
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, mime_type, media_ref, duration_sec, created_at, updated_at)
      VALUES (?, 'local', 'fixture', '"etag-original"', 'Native MP3', 'audio/mpeg', 'audio/fixture.mp3', 90, ?, ?)`)
    .run(songId, now, now);
  const db = { prepare(sql) { const statement = sqlite.prepare(sql); return { bind(...params) {
    return { async first() { return statement.get(...params); } };
  } }; } };
  const bucket = {
    etag: '"etag-original"', beforeGet: null, cancelled: 0,
    async head(key) { return key === mediaKey ? { httpEtag: bucket.etag, size: sample.length } : null; },
    async get(key, options) {
      assert.equal(key, mediaKey);
      assert.ok(options.onlyIf instanceof Headers);
      await bucket.beforeGet?.();
      const data = { httpEtag: bucket.etag, size: sample.length };
      if (options.onlyIf.get('If-Match') !== bucket.etag) return data;
      const { offset, length } = options.range ?? { offset: 0, length: sample.length };
      data.body = new ReadableStream({
        start(controller) { controller.enqueue(sample.slice(offset, offset + length)); },
        cancel() { bucket.cancelled += 1; },
        pull(controller) { controller.close(); },
      });
      return data;
    },
  };
  const upstream = protocolFixture();
  const env = { MEDIA_BUCKET: bucket, SETUP_SECRET: secret };
  const context = id => ({ db, env, session: { tokenHash: `${id}-key`, mode: 'normal', account: { accountId: id, role: 'member' } },
    services: { xiaomiAdapter: upstream.adapter } });
  const first = context('first');
  const second = context('second');
  const call = (suffix = '', ctx = first, input, method = input ? 'POST' : 'GET') => handleFreshXiaomi(new Request(`${origin}/api/speakers${suffix}`, {
    method, ...(input ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) } : {}),
  }), ctx, result => result);
  const media = (url, options, nextEnv = env) => handleFreshXiaomiMedia(new Request(url, options), { db, env: nextEnv });
  return { sqlite, first, second, bucket, upstream, call, media, env };
}

async function start(f) {
  const qr = await f.call('/login', f.first, {});
  assert.deepEqual(Object.keys(qr).sort(), ['expiresAt', 'loginId', 'qrDataUrl']);
  assert.match(qr.qrDataUrl, /^data:image\/png;base64,/);
  return qr;
}

async function connect(f) {
  const qr = await start(f);
  assert.deepEqual(await f.call('/login/poll', f.first, qr), { phase: 'waiting' });
  const ready = await f.call('/login/poll', f.first, qr);
  assert.equal(ready.phase, 'ready');
  assert.equal(ready.connected, true);
  return ready.devices[0].id;
}

async function play(f, speakerId, positionSeconds) {
  const response = await f.call('/play', f.first, { speakerId, songId, positionSeconds });
  assert.equal(response.outcome, 'sent');
  const { message } = f.upstream.events.at(-1);
  assert.match(response.playback.audioId, /^\d+$/);
  assert.equal(message.startaudioid, response.playback.audioId);
  const url = JSON.parse(message.music).payload.audio_items[0].stream.url;
  assert.match(url, /^https:\/\/flaretune\.test\/speaker-media\/audio\.mp3\?ticket=/);
  assert.doesNotMatch(JSON.stringify(response), /ticket|fixture|synthetic/);
  return { response, url };
}

test('native QR executes the preserved protocol and isolates encrypted account records', async t => {
  const f = fixture(t);
  const qr = await start(f);
  await assert.rejects(f.call('/login/poll', f.second, qr), { code: 'SPEAKER_LOGIN_NOT_FOUND', status: 404 });
  await assert.rejects(f.call('/login/poll', { ...f.first, session: { ...f.first.session, tokenHash: f.second.session.tokenHash } }, qr),
    { code: 'FORBIDDEN', status: 403 });
  assert.deepEqual(await f.call('/login/poll', f.first, qr), { phase: 'waiting' });
  const result = await f.call('/login/poll', f.first, qr);
  assert.deepEqual(result.devices.map(device => [device.hardware, device.supported]), [['L05B', true], ['OTHER', false]]);
  assert.doesNotMatch(JSON.stringify(result), /mina-device|synthetic|serviceToken/);
  const { devices } = result;
  assert.deepEqual((await f.call('/devices', f.first, {})).devices, devices);
  assert.deepEqual(await f.call('', f.second), { connected: false, needsReconnect: false, devices: [] });
  await assert.rejects(f.call('/play', f.second, { speakerId: devices[0].id, songId }), { code: 'SPEAKER_RECONNECT_REQUIRED' });
  await assert.rejects(f.call('/play', f.first, { speakerId: devices[1].id, songId }), { code: 'SPEAKER_NOT_FOUND' });
  const row = f.sqlite.prepare("SELECT * FROM xiaomi_connections WHERE account_id = 'first'").get();
  assert.doesNotMatch(JSON.stringify(row), /mina-device|synthetic|serviceToken/);
  f.sqlite.prepare(`INSERT INTO xiaomi_connections VALUES ('second', ?, ?, ?, ?)`)
    .run(row.credentials_enc, row.credentials_iv, row.status, row.updated_at);
  assert.deepEqual(await f.call('', f.second), { connected: false, needsReconnect: true, devices: [] });
  f.upstream.expired = true;
  await assert.rejects(f.call('/devices', f.first, {}), { code: 'XIAOMI_AUTH_EXPIRED', status: 409 });
  assert.equal((await f.call('', f.first)).needsReconnect, true);
});

test('private MP3 supports HEAD and single ranges, and pauses and state belong to the active session', async t => {
  const f = fixture(t);
  const speakerId = await connect(f);
  const { response, url } = await play(f, speakerId, 12.5);
  assert.equal(response.protocolVerified, false);
  assert.equal(f.upstream.events.at(-1).message.startOffset, 12500);
  const head = await f.media(url, { method: 'HEAD', headers: { Range: 'bytes=2-3' } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Length'), '10');
  assert.equal(head.headers.get('Cache-Control'), 'private, no-store');
  const partial = await f.media(url, { headers: { Range: 'bytes=2-4' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('Content-Range'), 'bytes 2-4/10');
  assert.equal(await partial.text(), '234');
  assert.equal(await (await f.media(url, { headers: { Range: 'bytes=-2' } })).text(), '89');
  assert.equal(await (await f.media(url, { headers: { Range: 'bytes=8-' } })).text(), '89');
  const invalid = await f.media(url, { headers: { Range: 'bytes=0-2,4-5' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('Content-Range'), 'bytes */10');
  assert.equal((await f.media(url.replace('flaretune.test', 'other.test'))).status, 403);
  assert.equal((await f.media(`${url}&ticket=duplicate`)).status, 403);
  assert.equal((await f.media(url, { method: 'POST' })).status, 405);
  const state = await f.call('/state', f.first, { speakerId });
  assert.deepEqual(state.playback, { audioId: response.playback.audioId, positionSeconds: 1.234,
    durationSeconds: 90, volume: 42, status: 'playing', matched: true });
  assert.equal((await f.call('/pause', f.first, { speakerId })).outcome, 'sent');
  assert.equal((await f.call('/resume', f.first, { speakerId })).outcome, 'sent');
  assert.equal((await f.call('/volume', f.first, { speakerId, volume: 40 })).outcome, 'sent');
  assert.equal((await f.call('/seek', f.first, { speakerId, positionSeconds: 15 })).protocolVerified, false);
  assert.equal(await (await f.media(url)).text(), '0123456789');
  f.sqlite.prepare(`INSERT INTO account_sessions(token_hash, account_id, csrf_token, mode, created_at, expires_at)
    VALUES ('new-key', 'first', 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(now);
  const newSession = { ...f.first, session: { ...f.first.session, tokenHash: 'new-key' } };
  assert.equal((await f.call('/state', newSession, { speakerId })).playback.audioId, null);
  await assert.rejects(f.call('/resume', newSession, { speakerId }), { code: 'SPEAKER_PLAYBACK_EXPIRED' });
  assert.equal((await f.call('/stop', f.first, { speakerId })).outcome, 'sent');
  assert.equal((await f.media(url)).status, 403);
});

test('recording and credential rotation plus late logout revoke the private media grant', async t => {
  const f = fixture(t);
  const speakerId = await connect(f);
  const { url } = await play(f, speakerId);
  const rotated = { ...f.env, SETUP_SECRET: 'a-distinct-synthetic-rotated-instance-secret' };
  assert.equal((await f.call('', { ...f.first, env: rotated })).needsReconnect, true);
  assert.equal((await f.media(url, undefined, rotated)).status, 403);
  f.bucket.etag = '"different-r2-object"';
  assert.equal((await f.media(url)).status, 404);
  f.bucket.etag = '"etag-original"';
  f.sqlite.prepare('UPDATE tracks SET recording_version = ? WHERE id = ?').run('"different-version"', songId);
  assert.equal((await f.media(url)).status, 404);
  f.sqlite.prepare('UPDATE tracks SET recording_version = ? WHERE id = ?').run('"etag-original"', songId);
  f.sqlite.prepare("UPDATE account_credentials SET salt = ? WHERE account_id = 'first'").run('!'.repeat(22));
  assert.equal((await f.media(url)).status, 403);
  f.sqlite.prepare("UPDATE account_credentials SET salt = ? WHERE account_id = 'first'").run('A'.repeat(22));
  f.bucket.beforeGet = () => f.sqlite.exec("UPDATE account_sessions SET revoked_at = '2026-01-01T00:00:00.000Z' WHERE token_hash = 'first-key'");
  assert.equal((await f.media(url)).status, 403);
  assert.equal(f.bucket.cancelled, 1);
  assert.equal((await f.media(url, { method: 'HEAD' })).status, 403);
  await assert.rejects(f.call('', f.first), { code: 'FORBIDDEN' });
});

test('disconnect wins over late QR confirmation and restores disconnected status without a login secret', async t => {
  const f = fixture(t);
  const qr = await start(f);
  assert.deepEqual(await f.call('/login/poll', f.first, qr), { phase: 'waiting' });
  let release;
  let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  f.upstream.beforePoll = async () => { entered(); await new Promise(resolve => { release = resolve; }); };
  const pending = f.call('/login/poll', f.first, qr);
  const rejected = assert.rejects(pending, { code: 'SPEAKER_CHANGED', status: 409 });
  await waiting;
  assert.deepEqual(await f.call('', f.first, {}, 'DELETE'), { connected: false, needsReconnect: false, devices: [] });
  release();
  await rejected;
  assert.deepEqual(await f.call('', f.first), { connected: false, needsReconnect: false, devices: [] });
});

test('test sound uses the fixed legacy sample, while track play rejects external media and short browser sessions', async t => {
  const f = fixture(t);
  const speakerId = await connect(f);
  assert.equal((await f.call('/test', f.first, { speakerId, url: 'https://untrusted.test/sample.mp3' })).outcome, 'sent');
  assert.equal(JSON.parse(f.upstream.events.at(-1).message.music).payload.audio_items[0].stream.url, 'https://www.w3schools.com/html/horse.mp3');
  f.sqlite.prepare("UPDATE tracks SET source = 'youtube' WHERE id = ?").run(songId);
  await assert.rejects(f.call('/play', f.first, { speakerId, songId }), { code: 'SPEAKER_MP3_REQUIRED', status: 415 });
  f.sqlite.prepare("UPDATE tracks SET source = 'local' WHERE id = ?").run(songId);
  f.sqlite.prepare("UPDATE account_sessions SET expires_at = ? WHERE token_hash = 'first-key'").run(new Date(Date.now() + 300_000).toISOString());
  await assert.rejects(f.call('/play', f.first, { speakerId, songId }), { code: 'SPEAKER_SESSION_EXPIRING', status: 409 });
});
