import { readBoundedJson, RequestBodyError } from '../instance/httpSecurity.js';
import { requestAuthorizationSnapshot } from '../services/requestAuthorization.js';
import { lyricArtifactStoreForEnv, projectLyricArtifact } from '../services/lyricAssetWorkflow.js';
import { LyricArtifactValidationError, normalizeLyricArtifactSongId } from '../services/lyricArtifactStore.js';
import { guardExternalLyricStore, PlaybackLyricsError, resolveLyricSong } from '../services/playbackLyrics.js';
import { guardStoreAuthority } from '../services/storeAuthority.js';
import { LYRIC_DOCUMENT_LIMITS } from '../utils/lyricDocument.js';
import { storedLyricTranslationLanguage } from '../../../shared/lyricSources.js';

const timelinePath = /^\/api\/lyrics\/([^/]+)\/timeline$/u;
const json = (status, body, headers = {}) => new Response(JSON.stringify({ code: status, ...body }), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', ...headers },
});
const failure = (status, error, headers) => json(status, { error }, headers);
// Match the Android preview. This only corrects floating-point addition at the
// bounds, preserving sub-millisecond timestamps elsewhere.
const TIME_BOUNDARY_EPSILON_SECONDS = 1e-10;

function shiftedLines(lines, deltaMs) {
  if (deltaMs === 0) return lines;
  const { maxTimeSeconds } = LYRIC_DOCUMENT_LIMITS;
  const shift = time => {
    const shifted = time + deltaMs / 1000;
    if (shifted < -TIME_BOUNDARY_EPSILON_SECONDS || shifted > maxTimeSeconds + TIME_BOUNDARY_EPSILON_SECONDS) {
      throw new RangeError('Timestamp out of range');
    }
    return Math.max(0, Math.min(maxTimeSeconds, shifted));
  };
  return lines.map(line => ({
    ...line,
    ...(line.time === undefined ? {} : { time: shift(line.time) }),
    ...(line.endTime === undefined ? {} : { endTime: shift(line.endTime) }),
    ...(line.words ? { words: line.words.map(word => ({ ...word, startTime: shift(word.startTime), endTime: shift(word.endTime) })) } : {}),
  }));
}

function timelineData(artifact, song, lines = artifact.original.lines) {
  const projection = projectLyricArtifact({ ...artifact, original: { ...artifact.original, lines }, offsetMs: 0 }, { song });
  const translated = projection.translation?.lines;
  const translationLanguage = storedLyricTranslationLanguage(projection.translation);
  return {
    syncMode: artifact.original.syncMode,
    ...(translationLanguage ? { translationLanguage } : {}),
    lines: lines.map((line, index) => {
      const tlyric = translated?.[index]?.trim();
      return tlyric ? { ...line, tlyric } : line;
    }),
  };
}

// This entry point is downstream of the host Origin, CSRF and expected-account
// checks. Require its request authorization so a plugin session alone cannot
// reach a native shared-file mutation.
export async function handleLyricTimelineRoute(request, url, env, session, deps = {}) {
  const match = timelinePath.exec(url.pathname);
  if (!match) return null;
  if (!['GET', 'PATCH'].includes(request.method)) return failure(405, 'method_not_allowed', { Allow: 'GET, PATCH' });
  let songId;
  try { songId = normalizeLyricArtifactSongId(decodeURIComponent(match[1])); }
  catch { return failure(400, 'invalid_song_id'); }
  if (url.searchParams.size) return failure(400, 'invalid_input');

  const mutate = request.method === 'PATCH';
  try {
    const authorized = requestAuthorizationSnapshot(env, session);
    if (!authorized) return failure(session ? 403 : 401, session ? 'forbidden' : 'authentication_required');

    const body = mutate ? await readBoundedJson(request, 1024) : null;
    if (mutate && (Object.keys(body).length !== 2 || !Number.isInteger(body.deltaMs) || Math.abs(body.deltaMs) > 5000
      || typeof body.etag !== 'string' || !body.etag || body.etag.length > 256 || /[\u0000-\u001f\u007f]/u.test(body.etag))) {
      return failure(400, 'invalid_input');
    }

    // External tracks require an existing account-owned reference and live
    // host-verified access. No provider lookup can create a timeline here.
    const songDeps = { session, songStillExists: deps.songStillExists };
    const readSong = () => resolveLyricSong(env.DB, songId, songDeps);
    const song = await readSong();
    if (!song) return failure(404, 'song_not_found');
    const baseStore = guardStoreAuthority(lyricArtifactStoreForEnv(env), authorized.assertCurrent);
    const store = guardExternalLyricStore(baseStore, songId, async () => Boolean(await readSong()));
    const current = await store.get(songId);
    const artifact = current.artifact;
    if (mutate && artifact?.status === 'deleting') return failure(409, 'lyric_timeline_conflict');
    if (current.state === 'legacy') return failure(422, 'lyric_timeline_unsupported');
    if (artifact?.status !== 'ready') return failure(404, 'lyric_timeline_not_found');
    if (mutate && body.etag !== current.etag) return failure(409, 'lyric_timeline_conflict');
    if (artifact.original.syncMode === 'none') return failure(422, 'lyric_timeline_unsupported');

    const baseLines = shiftedLines(artifact.original.lines, artifact.offsetMs);
    if (!mutate || body.deltaMs === 0) {
      return json(200, { data: { etag: current.etag, ...timelineData(artifact, song, baseLines) } });
    }

    const lines = shiftedLines(baseLines, body.deltaMs);
    const next = {
      ...artifact,
      original: { ...artifact.original, lines },
      provenance: { ...artifact.provenance, evaluation: 'manual' },
      offsetMs: 0,
      updatedAt: new Date().toISOString(),
    };
    const data = timelineData(next, song);
    const saved = await store.putIfMatch(songId, next, current.etag, { signal: request.signal });
    if (saved.state === 'conflict') return failure(409, 'lyric_timeline_conflict');
    return json(200, { data: { etag: saved.etag, ...data } });
  } catch (error) {
    if (error instanceof RequestBodyError) return failure(400, error.code);
    if (error instanceof RangeError) return failure(422, 'lyric_timeline_out_of_range');
    if (error instanceof LyricArtifactValidationError) return failure(422, 'lyric_timeline_unsupported');
    if (error instanceof PlaybackLyricsError) return failure(404, 'song_not_found');
    if (error?.name === 'AuthError') return failure(403, 'forbidden');
    return failure(503, 'lyric_timeline_unavailable');
  }
}
