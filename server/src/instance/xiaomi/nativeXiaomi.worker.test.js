import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { saveRecord } from './store.js';

const srcRoot = new URL('../../', import.meta.url);
const SETUP_SECRET = 'synthetic-native-xiaomi-workerd-only-fixture';
const session = { mode: 'normal', tokenHash: 'speaker-session', account: { accountId: 'listener', role: 'member' } };
const audioPath = 'audio/speaker-fixture.mp3';
const insertDate = '2026-01-01T00:00:00.000Z';
const expires = '2099-01-01T00:00:00.000Z';

const script = `
import { handleFreshXiaomi, handleFreshXiaomiMedia } from './instance/freshXiaomi.js';
export default { async fetch(request, env) {
  const context = { db: env.DB, env };
  if (new URL(request.url).pathname === '/speaker-media/audio.mp3') return handleFreshXiaomiMedia(request, context);
  let lastUrl;
  const services = { xiaomiAdapter: { async playMusic(account, device, url) {
    lastUrl = url;
    return { outcome: 'sent', audioId: 'fixture-id' };
  } } };
  return handleFreshXiaomi(request, { ...context, session: ${JSON.stringify(session)}, services },
    result => Response.json({ ...result, fixtureUrl: lastUrl }));
} };`;

test('local Workerd preserves a native Xiaomi R2 Range and rejects the revoked D1 session', { timeout: 30_000 }, async t => {
  const dependencies = ['instance/freshXiaomi.js', 'instance/freshAuth.js', 'instance/freshD1Errors.js', 'instance/baseline.generated.js',
    'instance/httpSecurity.js', 'instance/credentialFormat.js', 'instance/xiaomi/adapter.js',
    'instance/xiaomi/store.js', 'instance/xiaomi/media.js', 'auth/local/crypto.js', 'sources/local/mediaStream.js'];
  const modules = [{ type: 'ESModule', path: fileURLToPath(new URL('speaker-fixture.mjs', srcRoot)), contents: script },
    ...await Promise.all(dependencies.map(async path => {
      const url = new URL(path, srcRoot);
      return { type: 'ESModule', path: fileURLToPath(url), contents: await readFile(url, 'utf8') };
    }))];
  const worker = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'native-xiaomi',
    modulesRoot: fileURLToPath(srcRoot), modules, compatibilityDate: '2026-09-23',
    d1Databases: ['DB'], r2Buckets: ['MEDIA_BUCKET'], bindings: { SETUP_SECRET },
    outboundService() { throw new Error('Fixture cannot contact Xiaomi or any external network'); } }] }));
  t.after(() => worker.dispose());
  const { DB: db, MEDIA_BUCKET: bucket } = await worker.getBindings();
  await db.batch(BASELINE_STATEMENTS.map(sql => db.prepare(sql)));
  const stored = await bucket.put(`media/${audioPath}`, 'ID3fixture-audio', { httpMetadata: { contentType: 'audio/mpeg' } });
  await db.batch([
    db.prepare("INSERT INTO accounts(account_id,username,display_name,role,created_at,updated_at) VALUES ('listener','listener','Listener','member',?,?)")
      .bind(insertDate, insertDate),
    db.prepare(`INSERT INTO account_credentials(account_id,kdf,kdf_iterations,salt,password_hash,updated_at)
      VALUES ('listener','pbkdf2-sha256-chain',100000,?,?,?)`).bind('A'.repeat(22), 'B'.repeat(43), insertDate),
    db.prepare(`INSERT INTO account_sessions(token_hash,account_id,csrf_token,mode,created_at,expires_at)
      VALUES ('speaker-session','listener','csrf','normal',?,?)`).bind(insertDate, expires),
    db.prepare(`INSERT INTO tracks(id, source,source_id,recording_version,title,mime_type,media_ref,duration_sec,created_at,updated_at)
      VALUES ('workerd-song','local','fixture',?,'Fixture','audio/mpeg',?,60,?,?)`).bind(stored.httpEtag, audioPath, insertDate, insertDate),
  ]);
  await saveRecord({ db, env: { SETUP_SECRET }, session }, { revision: null }, { binding: {
    id: 'fixture-binding', account: { userId: '1000', serviceToken: 'dummy' },
    devices: [{ id: 'fixture-device', minaId: 'private-fixture', supported: true, hardware: 'L05B', name: 'Fixture' }], tickets: {},
  } });
  const play = await worker.dispatchFetch('https://speaker.test/api/speakers/play', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ speakerId: 'fixture-device', songId: 'workerd-song' }) });
  assert.equal(play.status, 200);
  const sent = await play.json();
  assert.equal(sent.outcome, 'sent');
  const range = await worker.dispatchFetch(sent.fixtureUrl, { headers: { Range: 'bytes=3-9' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('Content-Range'), 'bytes 3-9/16');
  assert.equal(await range.text(), 'fixture');
  await db.prepare("UPDATE account_sessions SET revoked_at = ? WHERE token_hash = 'speaker-session'").bind(insertDate).run();
  const revoked = await worker.dispatchFetch(sent.fixtureUrl, { method: 'HEAD' });
  assert.equal(revoked.status, 403);
  assert.equal(revoked.headers.get('Cache-Control'), 'private, no-store');
});
