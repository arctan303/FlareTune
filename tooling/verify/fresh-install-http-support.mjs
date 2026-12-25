import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import * as esbuild from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_readConfig as readWranglerConfig } from 'wrangler';
import { bundleWorkerModules } from '../dev/bundle-worker-modules.mjs';

const origin = 'https://fresh-install.test';
export const setupSecret = 'isolated-fresh-install-synthetic-proof-2026';

export function photoFixturePng(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc(height * (1 + 3 * width)))), chunk('IEND', Buffer.alloc(0))]);
}

export async function runtime(t, outboundService = () => { throw new Error('External requests are disabled in this fixture'); },
  { measureD1 = false } = {}) {
  const sourceRoot = process.env.FLARETUNE_WORKER_SOURCE_ROOT || fileURLToPath(new URL('../../', import.meta.url));
  const config = readWranglerConfig({ config: resolve(sourceRoot, 'wrangler.toml') });
  const mediaRuntime = config.durable_objects.bindings.find(({ name }) => name === 'YTM_MEDIA_RUNTIME');
  assert.ok(mediaRuntime && !mediaRuntime.script_name, 'Fresh installations need a same-Worker YouTube media runtime');
  const useSQLite = config.migrations.some(({ new_sqlite_classes }) => new_sqlite_classes?.includes(mediaRuntime.class_name));
  assert.ok(useSQLite, 'Fresh installations must create the YouTube media runtime with SQLite storage');
  const entryPoint = resolve(sourceRoot, measureD1 ? 'tooling/verify/multisource-meter.mjs' : config.main);
  const bundle = await bundleWorkerModules({ esbuild, entryPoint, buildOptions: { absWorkingDir: sourceRoot } });
  const workers = [{
    name: 'fresh-install',
    ...bundle,
    compatibilityDate: config.compatibility_date,
    bindings: { SETUP_SECRET: setupSecret },
    d1Databases: ['DB'],
    r2Buckets: ['MEDIA_BUCKET'],
    kvNamespaces: config.kv_namespaces.map(({ binding }) => binding),
    durableObjects: { [mediaRuntime.name]: { className: mediaRuntime.class_name, useSQLite } },
    outboundService,
  }];
  const worker = new Miniflare(convertV4MiniflareOptions({ workers }));
  t.after(() => worker.dispose());
  return worker;
}

export function client(worker) {
  return async (path, { method = 'GET', body, session, headers = {} } = {}) => {
    const metadata = new Headers(headers);
    if (!metadata.has('CF-Connecting-IP')) metadata.set('CF-Connecting-IP', '192.0.2.6');
    if (method !== 'GET' && method !== 'HEAD') {
      if (!metadata.has('Origin')) metadata.set('Origin', origin);
      if (!metadata.has('X-Requested-With')) metadata.set('X-Requested-With', 'FlareTune');
      if (body && !metadata.has('Content-Type')) {
        metadata.set('Content-Type', 'application/json');
        body = JSON.stringify(body);
      }
    }
    if (session) {
      metadata.set('Cookie', session.cookie);
    }
    return worker.dispatchFetch(origin + path, { method, body, headers: metadata });
  };
}

export async function inspect(response, status) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(body.ok, status < 400);
  return body.data ?? body;
}

export async function signIn(call, username, password) {
  const response = await call('/api/auth/login', { method: 'POST', body: { username, password } });
  const cookie = response.headers.get('Set-Cookie');
  const data = await inspect(response, 200);
  assert.match(cookie, /^__Host-ft_session=/u);
  assert.match(cookie, /; HttpOnly; SameSite=Strict; .*; Secure$/u);
  return { data, cookie: cookie.split(';', 1)[0] };
}
