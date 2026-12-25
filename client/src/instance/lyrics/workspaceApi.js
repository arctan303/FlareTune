import { InstanceApiError, instanceRequest } from '../api.js';
import { authenticatedFetch } from '../../services/authenticatedFetch.js';
import { runtimeFetch } from '../../services/runtimeFetch.js';

const workspacePath = songId => `tracks/${encodeURIComponent(songId)}/lyrics`;

export function createNativeLyricsWorkspaceApi({ session, signal, isCurrent, fetchImpl = runtimeFetch }) {
  async function request(path, { method, body, query, signal: requestSignal } = {}) {
    if (!isCurrent()) throw new DOMException('Lyrics workspace closed', 'AbortError');
    const combinedSignal = requestSignal && signal ? AbortSignal.any([requestSignal, signal]) : requestSignal || signal;
    const search = new URLSearchParams(Object.entries(query || {}).filter(([, value]) => value));
    const suffix = search.size ? `?${search}` : '';
    let data;
    try {
      data = await instanceRequest(path + suffix, {
        method, body,
        expectedAccountId: session.user.accountId,
        fetchImpl: (url, options) => authenticatedFetch(url, { ...options, signal: combinedSignal }, fetchImpl),
      });
    } catch (error) {
      if (combinedSignal?.aborted || !isCurrent()) throw new DOMException('Lyrics workspace closed', 'AbortError');
      if (error instanceof InstanceApiError) {
        if (error.code === 'INVALID_LYRICS') error.message = '请先修正标红的歌词或时间';
        if (error.code === 'AI_PROVIDER_UNCONFIGURED') error.message = '尚未配置 AI 模型，请联系管理员。';
      }
      throw error;
    }
    if (!isCurrent() || combinedSignal?.aborted) throw new DOMException('Lyrics workspace closed', 'AbortError');
    return { data };
  }

  return {
    getSources: trackId => request('lyrics/sources', { query: { trackId } }),
    getLyrics: songId => request(`${workspacePath(songId)}/workspace`),
    rescrapeLyrics: (songId, { revision, recordingVersion, etag }) => request(`${workspacePath(songId)}/rescrape`, {
      method: 'POST', body: { expectedRevision: revision, recordingVersion, etag },
    }),
    getLyricsCandidates: (songId, { title, artist, source, signal: requestSignal } = {}) => request(`${workspacePath(songId)}/candidates`, {
      query: { title, artist, source: source === 'all' ? undefined : source }, signal: requestSignal,
    }),
    inspectLyricsCandidates: (songId, candidates, { title, artist, signal: requestSignal } = {}) => request(`${workspacePath(songId)}/candidates/inspect`, {
      method: 'POST', body: { candidates, searchTitle: title, searchArtist: artist }, signal: requestSignal,
    }),
    prepareLyricsDraft: (songId, input) => request(`${workspacePath(songId)}/preview`, { method: 'POST', body: input }),
    saveLyricsTimeline: (songId, { deltaMs, etag }) => request(workspacePath(songId), {
      method: 'PUT', body: { deltaMs, etag },
    }),
    saveLyricsDocument: (songId, { lines, interludes, etag, expectedRevision, recordingVersion, translationLanguage, offsetMs, restoreAsset, reset }) =>
      request(workspacePath(songId), {
        method: 'PUT', body: reset
          ? { etag, expectedRevision, recordingVersion, reset: true }
          : { lines, interludes, etag, expectedRevision, recordingVersion, translationLanguage: translationLanguage || undefined,
            offsetMs, restoreAsset: restoreAsset || undefined },
      }),
    completeDraftLyrics: (songId, { lines, etag, expectedRevision, recordingVersion, cleanDirtyLyrics }, { signal: requestSignal } = {}) =>
      request(`${workspacePath(songId)}/translate`, {
        method: 'POST', body: { lines, etag, expectedRevision, recordingVersion, cleanDirtyLyrics }, signal: requestSignal,
      }),
  };
}
