import { execFile, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const PREFIX = '/api/admin/catalog/audio-analysis';
const MAX_ANALYSIS_BYTES = 1024 * 1024 * 1024;
const TARGET_LUFS = -18;
const ANALYSIS_TIMEOUT_MS = 300_000;
const defaultFfmpeg = () => process.env.FLARETUNE_FFMPEG || 'ffmpeg';
const exec = promisify(execFile);

export async function requireFfmpeg(ffmpeg = defaultFfmpeg()) {
  try { await exec(ffmpeg, ['-version'], { windowsHide: true, timeout: 5000 }); }
  catch (error) { throw new Error('FFmpeg is required for audio analysis. Install it or set FLARETUNE_FFMPEG.', { cause: error }); }
}

export function parseEbur128(stderr) {
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const integrated = Number(summary.match(/Integrated loudness:\s+I:\s+(-?[\d.]+)\s+LUFS/)?.[1]);
  const peak = Number(summary.match(/True peak:\s+Peak:\s+(-?[\d.]+)\s+dBFS/)?.[1]);
  // FFmpeg prints -70 LUFS for silent/gated tracks. These are left at unity.
  if (!Number.isFinite(integrated) || integrated <= -70 || !Number.isFinite(peak)) return { failureReason: 'no_loudness' };
  return { trackGainDb: TARGET_LUFS - integrated, trackPeak: 10 ** (peak / 20) };
}

export async function measureAudioFile(path, { ffmpeg = defaultFfmpeg(), signal, timeout = ANALYSIS_TIMEOUT_MS } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const worker = spawn(ffmpeg, ['-nostdin', '-hide_banner', '-xerror', '-i', path,
    '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-'], {
    stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, signal: combined,
  });
  let stderr = '';
  worker.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-8192); });
  const result = await new Promise((resolve) => {
    let error;
    worker.on('error', failure => { error = failure; });
    worker.once('close', code => resolve({ code, error }));
  });
  signal?.throwIfAborted();
  if (deadline.aborted) return { failureReason: 'analysis_timeout' };
  if (result.error) {
    if (result.error.code === 'ENOENT') throw new Error('FFmpeg is required for audio analysis. Install it or set FLARETUNE_FFMPEG.', { cause: result.error });
    throw result.error;
  }
  if (result.code !== 0) return { failureReason: 'invalid_audio' };
  return parseEbur128(stderr);
}

const bodyRequest = (method, value, signal) => ({
  method, signal, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' },
});

async function measureOwnedVersion(remote, item, { signal, ffmpeg } = {}) {
  const { path, audioVersion, audioSizeBytes } = item;
  if (typeof path !== 'string' || !path.startsWith('/media/') || !Number.isSafeInteger(audioSizeBytes) || audioSizeBytes < 1
    || typeof audioVersion !== 'string' || !/^"[!#-~]{1,128}"$/.test(audioVersion)) throw new Error('Invalid media analysis item.');
  if (audioSizeBytes > MAX_ANALYSIS_BYTES) return { failureReason: 'size_limit' };
  const deadline = AbortSignal.timeout(ANALYSIS_TIMEOUT_MS);
  const fetchSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const response = await remote.request(path, { headers: { 'If-Match': audioVersion }, signal: fetchSignal });
  if (response.status !== 200 || !response.body || response.headers.get('etag') !== audioVersion
    || Number(response.headers.get('content-length')) !== audioSizeBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Could not read the selected media version (HTTP ${response.status}).`);
  }
  // Some formats need to seek to their decoder metadata. Spool exactly the
  // pinned bytes to a bounded temporary file, then run the native decoder.
  const directory = await mkdtemp(join(tmpdir(), 'flaretune-audio-analysis-'));
  const filename = join(directory, `source${extname(path)}`);
  try {
    let bytes = 0;
    const sizeCheck = new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        if (bytes > audioSizeBytes) done(new Error('Media length changed while reading.'));
        else done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), sizeCheck, createWriteStream(filename), { signal: fetchSignal });
    if (bytes !== audioSizeBytes) throw new Error('Incomplete media download.');
    return await measureAudioFile(filename, { signal, ffmpeg });
  } finally {
    await rm(filename, { force: true });
    // Only this process owns the mkdtemp directory. No recursive deletion.
    await rmdir(directory);
  }
}

export async function analyzeAudioItem(remote, item, options = {}) {
  const { path, audioVersion, audioSizeBytes, leaseToken } = item;
  const analysis = await measureOwnedVersion(remote, item, options);
  return remote.json(PREFIX, bodyRequest('PUT', { path, audioVersion, audioSizeBytes, leaseToken, ...analysis }, options.signal));
}

export async function analyzePendingAudio(remote, options = {}) {
  const endpoint = PREFIX + '/pending';
  const { signal } = options;
  let claim;
  try { claim = await remote.json(endpoint, { method: 'POST', signal }); }
  catch (error) {
    if (error.upstreamStatus !== 404) throw error;
    claim = await remote.json(endpoint, { signal });
  }
  if (!claim.item) return null;
  try {
    return await analyzeAudioItem(remote, claim.item, options);
  } catch (error) {
    const { path, audioVersion, audioSizeBytes, leaseToken } = claim.item;
    if (leaseToken && !signal?.aborted && ![401, 403, 409].includes(error.upstreamStatus)) {
      const deadline = AbortSignal.timeout(5_000);
      await remote.json(PREFIX, bodyRequest('PUT', { path, audioVersion, audioSizeBytes, leaseToken, retryLater: true },
        signal ? AbortSignal.any([signal, deadline]) : deadline)).catch(() => {});
    }
    throw error;
  }
}

export async function backfillAudio(remote, { retryFailed = false, signal, log = console.log, ffmpeg } = {}) {
  const totals = { complete: 0, failed: 0, skipped: 0, deferred: 0 };
  // The instance stores the result against the immutable version. A resumed
  // run can skip every completed or recorded-failure version on reinspection.
  let cursor = '';
  do {
    signal?.throwIfAborted();
    const page = await remote.json(PREFIX + '/catalog?after=' + encodeURIComponent(cursor), { signal });
    for (const song of page.items) {
      signal?.throwIfAborted();
      try {
        const { item } = await remote.json(PREFIX, bodyRequest('POST', { path: song.path }, signal));
        if (item.state === 'complete' || (item.state === 'failed' && !retryFailed)) {
          totals.skipped += 1;
          continue;
        }
        const result = await analyzeAudioItem(remote, item, { signal, ffmpeg });
        totals[result.item.state] += 1;
        if (result.item.failureReason) log(`${song.id}: ${result.item.failureReason}`);
      } catch (error) {
        signal?.throwIfAborted();
        if (error.cause?.code === 'ENOENT' || [401, 403].includes(error.upstreamStatus)) throw error;
        totals.deferred += 1;
        log(`${song.id}: ${error.message} (will retry on resume)`);
      }
    }
    cursor = page.next;
  } while (cursor !== null);
  return totals;
}
