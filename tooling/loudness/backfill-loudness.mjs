#!/usr/bin/env node
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { measureAudioFile, requireFfmpeg } from '../ingest-agent/audio-analysis.mjs';

const MAX_ANALYSIS_BYTES = 1024 * 1024 * 1024;
const DEFAULT_BATCH_SIZE = 50;
const DOWNLOAD_TIMEOUT_MS = 300_000;

export function normalizeBaseUrl(raw) {
  const url = new URL(String(raw || '').trim());
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Instance URL must use http or https.');
  }
  return url.origin + url.pathname.replace(/\/+$/u, '');
}

export function parseCliArgs(argv = [], env = process.env) {
  const opts = {
    url: env.FLARETUNE_URL || '',
    username: env.FLARETUNE_USERNAME || '',
    password: env.FLARETUNE_PASSWORD || '',
    ffmpeg: env.FLARETUNE_FFMPEG || 'ffmpeg',
    batchSize: DEFAULT_BATCH_SIZE,
    limit: null,
    dryRun: false,
    force: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--force') opts.force = true;
    else if (arg === '--url') opts.url = next();
    else if (arg === '--username') opts.username = next();
    else if (arg === '--password') opts.password = next();
    else if (arg === '--ffmpeg') opts.ffmpeg = next();
    else if (arg === '--batch-size') {
      const value = Number.parseInt(next(), 10);
      if (!Number.isFinite(value) || value < 1 || value > 100) {
        throw new Error('--batch-size must be an integer between 1 and 100.');
      }
      opts.batchSize = value;
    } else if (arg === '--limit') {
      const value = Number.parseInt(next(), 10);
      if (!Number.isFinite(value) || value < 1) {
        throw new Error('--limit must be a positive integer.');
      }
      opts.limit = value;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function usageText() {
  return [
    'Usage: npm run loudness:backfill -- --url <instance-url> --username <admin> --password <pass> [options]',
    '',
    'Options:',
    '  --url <url>           FlareTune instance base URL (or FLARETUNE_URL)',
    '  --username <user>     Administrator username (or FLARETUNE_USERNAME)',
    '  --password <pass>     Administrator password (or FLARETUNE_PASSWORD)',
    '  --batch-size <1-100>  Tracks fetched per page (default: 50)',
    '  --limit <n>           Maximum number of tracks to process in this run',
    '  --dry-run             Download & measure EBU R128 loudness without writing back',
    '  --force               Re-measure tracks that already have loudness values',
    '  --ffmpeg <path>       Path to ffmpeg binary (or FLARETUNE_FFMPEG)',
    '  -h, --help            Show this help message',
  ].join('\n');
}

export class FreshCatalogClient {
  constructor(baseUrl, fetchImpl = fetch) {
    this.base = normalizeBaseUrl(baseUrl);
    this.origin = new URL(this.base).origin;
    this.fetch = fetchImpl;
    this.cookie = '';
    this.csrf = '';
    this.accountId = '';
  }

  async request(path, { method = 'GET', body, headers = {}, signal } = {}) {
    const isMutation = method !== 'GET' && method !== 'HEAD';
    return this.fetch(this.base + path, {
      method,
      body,
      signal,
      redirect: 'error',
      headers: {
        'X-Requested-With': 'FlareTune',
        ...(isMutation ? { Origin: this.origin } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...(isMutation && this.csrf ? {
          'X-CSRF-Token': this.csrf,
          'X-FlareTune-Expected-Account': this.accountId,
        } : {}),
        ...headers,
      },
    });
  }

  async json(path, options = {}) {
    const response = await this.request(path, options);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      const error = new Error(payload.message || payload.error || `Request failed (${response.status}).`);
      error.status = response.status;
      error.code = payload.error || null;
      throw error;
    }
    return payload.data ?? payload;
  }

  async login(username, password, { signal } = {}) {
    const response = await this.request('/api/auth/login', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const payload = await response.json().catch(() => ({}));
    const data = payload.data ?? payload;
    if (!response.ok || payload.ok === false || !data.authenticated || data.user?.role !== 'admin' || data.mustChangePassword) {
      throw new Error(data.mustChangePassword
        ? 'Change the administrator password in the web app first.'
        : 'Administrator sign-in failed.');
    }
    const rawCookie = response.headers.get('set-cookie')?.split(';', 1)[0] || '';
    if (!/^(?:__Host-)?ft_session=/.test(rawCookie) || !data.csrfToken || !data.user?.accountId) {
      throw new Error('The instance did not return a usable administrator session.');
    }
    this.cookie = rawCookie;
    this.csrf = data.csrfToken;
    this.accountId = data.user.accountId;
    return data.user;
  }

  async logout() {
    if (!this.cookie) return;
    try {
      await this.request('/api/auth/logout', { method: 'POST' });
    } finally {
      this.cookie = '';
      this.csrf = '';
      this.accountId = '';
    }
  }

  async listLocalTracks({ cursor = null, limit = DEFAULT_BATCH_SIZE, missingLoudness = true, signal } = {}) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    if (missingLoudness) params.set('missingLoudness', '1');
    return this.json(`/api/admin/catalog/tracks?${params.toString()}`, { signal });
  }

  async updateTrackLoudness(trackId, { trackGainDb, trackPeak, expectedRecordingVersion }, { signal } = {}) {
    return this.json(`/api/admin/catalog/tracks/${encodeURIComponent(trackId)}/loudness`, {
      method: 'PUT',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackGainDb, trackPeak, expectedRecordingVersion }),
    });
  }
}

function extensionForMime(mimeType) {
  const mime = String(mimeType || '').toLowerCase().split(';', 1)[0].trim();
  const map = {
    'audio/mpeg': '.mp3',
    'audio/mp3': '.mp3',
    'audio/flac': '.flac',
    'audio/x-flac': '.flac',
    'audio/wav': '.wav',
    'audio/x-wav': '.wav',
    'audio/ogg': '.ogg',
    'audio/mp4': '.m4a',
    'audio/x-m4a': '.m4a',
    'audio/aac': '.aac',
  };
  return map[mime] || '.audio';
}

export async function downloadAndMeasureTrack(client, track, { ffmpeg, signal, measureFile = measureAudioFile } = {}) {
  if (!track?.mediaUrl || !track.recordingVersion) {
    return { failureReason: 'missing_recording_version' };
  }
  if (Number.isFinite(track.fileSize) && track.fileSize > MAX_ANALYSIS_BYTES) {
    return { failureReason: 'size_limit' };
  }
  const deadline = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const fetchSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const response = await client.request(track.mediaUrl, {
    headers: { 'If-Match': track.recordingVersion },
    signal: fetchSignal,
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel?.().catch(() => {});
    const error = new Error(`Failed to fetch track audio (HTTP ${response.status}).`);
    error.status = response.status;
    throw error;
  }
  const responseEtag = response.headers.get('etag');
  if (responseEtag && responseEtag !== track.recordingVersion) {
    await response.body.cancel?.().catch(() => {});
    const error = new Error('Track audio version changed while downloading.');
    error.status = 409;
    throw error;
  }

  const directory = await mkdtemp(join(tmpdir(), 'flaretune-loudness-'));
  const filename = join(directory, `source${extensionForMime(track.mimeType)}`);
  try {
    let bytes = 0;
    const sizeGuard = new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        if (bytes > MAX_ANALYSIS_BYTES) done(new Error('Audio exceeds maximum analysis size.'));
        else done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), sizeGuard, createWriteStream(filename), { signal: fetchSignal });
    if (bytes < 1) return { failureReason: 'empty_audio' };
    return await measureFile(filename, { ffmpeg, signal });
  } finally {
    await rm(filename, { force: true }).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}

export async function backfillCatalogLoudness(client, {
  batchSize = DEFAULT_BATCH_SIZE,
  limit = null,
  dryRun = false,
  force = false,
  ffmpeg,
  signal,
  log = console.log,
  measureTrack = downloadAndMeasureTrack,
} = {}) {
  const summary = {
    scanned: 0,
    measured: 0,
    updated: 0,
    dryRun: 0,
    skipped: 0,
    failed: 0,
  };
  let cursor = null;
  let processed = 0;

  do {
    signal?.throwIfAborted();
    const pageLimit = limit === null ? batchSize : Math.min(batchSize, limit - processed);
    if (pageLimit <= 0) break;
    const page = await client.listLocalTracks({
      cursor,
      limit: pageLimit,
      missingLoudness: !force,
      signal,
    });
    const tracks = Array.isArray(page?.tracks) ? page.tracks : [];
    for (const track of tracks) {
      signal?.throwIfAborted();
      if (limit !== null && processed >= limit) break;
      summary.scanned += 1;

      if (track.mediaType !== 'audio' || track.availability?.status !== 'available' || !track.recordingVersion) {
        summary.skipped += 1;
        continue;
      }
      if (!force && Number.isFinite(track.trackGainDb) && Number.isFinite(track.trackPeak)) {
        summary.skipped += 1;
        continue;
      }

      processed += 1;
      try {
        const result = await measureTrack(client, track, { ffmpeg, signal });
        if (result?.failureReason || !Number.isFinite(result?.trackGainDb) || !Number.isFinite(result?.trackPeak)) {
          summary.failed += 1;
          log(`[skip/fail] ${track.id} (${track.title}): ${result?.failureReason || 'invalid_measurement'}`);
          continue;
        }
        summary.measured += 1;
        const trackGainDb = Number(result.trackGainDb.toFixed(4));
        const trackPeak = Number(result.trackPeak.toFixed(6));
        if (dryRun) {
          summary.dryRun += 1;
          log(`[dry-run] ${track.id} (${track.title}): gain=${trackGainDb} dB, peak=${trackPeak}`);
          continue;
        }
        await client.updateTrackLoudness(track.id, {
          trackGainDb,
          trackPeak,
          expectedRecordingVersion: track.recordingVersion,
        }, { signal });
        summary.updated += 1;
        log(`[updated] ${track.id} (${track.title}): gain=${trackGainDb} dB, peak=${trackPeak}`);
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.status === 401 || error?.status === 403 || error?.cause?.code === 'ENOENT') {
          throw error;
        }
        if (error?.status === 409) {
          summary.skipped += 1;
          log(`[conflict] ${track.id} (${track.title}): ${error.message}`);
          continue;
        }
        summary.failed += 1;
        log(`[error] ${track.id} (${track.title}): ${error.message}`);
      }
    }
    cursor = page?.nextCursor || null;
  } while (cursor && (limit === null || processed < limit));

  return summary;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usageText());
    return;
  }
  if (!opts.url || !opts.username || !opts.password) {
    throw new Error(`Missing required connection credentials.\n\n${usageText()}`);
  }
  await requireFfmpeg(opts.ffmpeg);
  const client = new FreshCatalogClient(opts.url);
  await client.login(opts.username, opts.password);
  try {
    const summary = await backfillCatalogLoudness(client, {
      batchSize: opts.batchSize,
      limit: opts.limit,
      dryRun: opts.dryRun,
      force: opts.force,
      ffmpeg: opts.ffmpeg,
    });
    console.log(JSON.stringify(summary));
  } finally {
    await client.logout().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message || String(error));
    process.exitCode = 1;
  });
}
