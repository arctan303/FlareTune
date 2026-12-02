import { DEFAULT_LYRIC_CHANNELS, isCustomLyricProtocol, normalizeLyricChannels } from '../../../../shared/lyricSources.js';
import { LyricSourceError } from '../../services/lyricSourceError.js';
import { createNamedLyricSourceLoader } from '../../services/namedLyricSourceLoader.js';
import { InstanceRequestError } from '../freshAuth.js';
import { requireOnlineLyrics } from './policy.js';

const invalid = message => new InstanceRequestError('INVALID_REQUEST', 400, message);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const probeId = 'lyric_00000000000000000000000000000000';

export async function readLyricSourceSettings(db) {
  const row = await db.prepare("SELECT value_json, revision FROM instance_settings WHERE key = 'lyrics.sources'").first();
  try {
    const value = row ? normalizeLyricChannels(JSON.parse(row.value_json), { migrateLegacy: true }) : DEFAULT_LYRIC_CHANNELS;
    return { setting: { value, revision: row?.revision ?? 0 } };
  } catch {
    throw new InstanceRequestError('LYRIC_SOURCE_UNAVAILABLE', 503, 'Lyric source settings are unavailable');
  }
}

export async function writeLyricSourceSettings(db, session, body) {
  if (!record(body) || Object.keys(body).some(key => !['value', 'expectedRevision'].includes(key))
    || body.value?.version !== 2 || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0) {
    throw invalid('Invalid lyric source settings');
  }
  let value;
  try { value = normalizeLyricChannels(body.value); }
  catch { throw invalid('Invalid lyric source settings'); }
  const now = new Date().toISOString();
  const { results } = await db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    SELECT 'lyrics.sources', ?, 1, ?, ? WHERE COALESCE((SELECT revision FROM instance_settings WHERE key = 'lyrics.sources'), 0) = ?
      AND EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
        JOIN account_credentials c USING (account_id) WHERE s.token_hash = ? AND s.account_id = ?
          AND s.revoked_at IS NULL AND s.expires_at > ? AND s.mode = 'normal'
          AND a.status = 'active' AND a.role = 'admin' AND c.must_change_password = 0)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, revision = instance_settings.revision + 1,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by
    RETURNING revision`)
    .bind(JSON.stringify(value), now, session.account.accountId, body.expectedRevision, session.tokenHash, session.account.accountId, now).all();
  if (!results[0]) throw new InstanceRequestError('CONFLICT', 409, 'Lyric source settings or administrator authority changed');
  return { setting: { value, revision: results[0].revision } };
}

function probeInput(body) {
  const { source, song } = body ?? {};
  if (!record(body) || Object.keys(body).some(key => !['source', 'song'].includes(key))
    || !record(source) || Object.keys(source).length !== 4
    || Object.keys(source).some(key => !['protocol', 'searchUrl', 'downloadUrl', 'translationLanguage'].includes(key))
    || !isCustomLyricProtocol(source.protocol)
    || !record(song) || Object.keys(song).some(key => !['title', 'artist', 'duration'].includes(key))
    || [song.title, song.artist].some(value => typeof value !== 'string' || !value.trim()
      || value.length > 300 || /[\u0000-\u001f\u007f]/u.test(value))
    || (song.duration !== undefined && (!Number.isFinite(song.duration) || song.duration <= 0 || song.duration > 86_400))) {
    throw invalid('Invalid lyric source test input');
  }
  let channels;
  try { channels = normalizeLyricChannels({ version: 2, sources: [{ ...source, id: probeId, name: 'Probe', note: '', enabled: true }] }); }
  catch { throw invalid('Invalid lyric source test input'); }
  return { channels, song: { ...song, title: song.title.trim(), artist: song.artist.trim() } };
}

// Runs an unsaved draft against fresh adapters. The result never exposes URLs, candidates, or lyrics.
export async function testLyricSourceSettings(context, body, { signal, fetchImpl = fetch } = {}) {
  const { channels, song } = probeInput(body);
  await requireOnlineLyrics(context.db);
  const started = Date.now();
  const timeout = AbortSignal.timeout(12_000);
  const bounded = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const loader = createNamedLyricSourceLoader({ channels, fetchImpl });
  let candidateCount = 0;
  let requests = 0;
  const requestBudget = { consume(provider) {
    if (requests >= 16) throw new LyricSourceError('rate_limited', provider, 'budget', 'Probe request budget exceeded');
    requests += 1;
  } };
  const summary = result => ({ ...result, candidateCount, elapsedMs: Date.now() - started });
  const failure = (stage, error) => summary({ status: 'failed', stage,
    kind: timeout.aborted ? 'timeout' : error instanceof LyricSourceError ? error.kind : 'upstream' });
  let snapshot;
  try { snapshot = await loader.createCandidateInspectionSnapshot(probeId, song, { signal: bounded, requestBudget }); }
  catch (error) { return failure('search', error); }
  candidateCount = snapshot.providerLyricIds.length;
  if (!candidateCount) return summary({ status: 'no_matches', stage: 'search' });
  let lastError;
  for (const id of snapshot.providerLyricIds.slice(0, 3)) {
    try {
      const document = await snapshot.loadDocument(id, { signal: bounded });
      return summary({ status: 'ready', stage: 'parse', syncMode: document.syncMode,
        lineCount: document.lines.length, hasTranslation: document.lines.some(line => Boolean(line.tlyric)) });
    } catch (error) {
      lastError = error;
      if (bounded.aborted || error.stage === 'budget') break;
    }
  }
  return failure(/parse|decode/u.test(lastError?.stage ?? '') ? 'parse' : 'download', lastError);
}
