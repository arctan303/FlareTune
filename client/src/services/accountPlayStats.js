import { runtimeFetch } from './runtimeFetch.js';
import { getApiBaseUrl } from './apiBase.js';
import { requestAccountJson } from './accountApiRequest.js';
import { trackToSong } from '../utils.js';
import { listeningEventFields } from '../store/listeningSession.js';

export class AccountPlayStatsRequestError extends Error {
  constructor(message, { status = 0, code = 'REQUEST_FAILED', data } = {}) {
    super(message || code);
    this.name = 'AccountPlayStatsRequestError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export async function fetchAccountPlayStats({
  limit = 20,
  summaryOnly = false,
  expectedSubject,
  fetchImpl = runtimeFetch,
  apiBase,
} = {}) {
  const base = typeof apiBase === 'string' ? apiBase.replace(/\/$/, '') : getApiBaseUrl();
  const data = await requestAccountJson({
    fetchImpl,
    base,
    path: `/api/account/play-events?limit=${encodeURIComponent(limit)}${summaryOnly ? '&view=summary&includeHistoryRevision=1' : ''}`,
    init: {
      method: 'GET',
      headers: expectedSubject ? { 'X-FlareTune-Expected-Account': expectedSubject } : {},
    },
    ErrorType: AccountPlayStatsRequestError,
    errorLabel: '获取播放统计失败',
  });
  return { ...data, songs: data.tracks.map(track => ({
    ...trackToSong(track), play_count: track.playCount, last_played_at: track.lastPlayedAt,
  })) };
}

export function requestAccountHistory({ expectedSubject, mutation, signal, fetchImpl = runtimeFetch,
  apiBase = getApiBaseUrl() } = {}) {
  if (!expectedSubject) throw new AccountPlayStatsRequestError('Missing history owner');
  return requestAccountJson({
    fetchImpl,
    base: apiBase.replace(/\/$/, ''),
    path: '/api/account/history',
    init: {
      method: mutation ? 'DELETE' : 'GET',
      ...(mutation ? { body: JSON.stringify(mutation) } : {}),
      signal,
      headers: { 'X-FlareTune-Expected-Account': expectedSubject },
    },
    ErrorType: AccountPlayStatsRequestError,
    errorLabel: '请求没有完成，请稍后重试。',
  });
}

export async function submitAccountPlayStats(events, {
  expectedSubject,
  fetchImpl = runtimeFetch,
  apiBase,
  keepalive = false,
} = {}) {
  if (!Array.isArray(events) || events.length === 0) return { recorded: 0, acceptedEventIds: [] };
  const base = typeof apiBase === 'string' ? apiBase.replace(/\/$/, '') : getApiBaseUrl();
  return requestAccountJson({
    fetchImpl,
    base,
    path: '/api/account/play-events',
    init: {
      method: 'POST',
      body: JSON.stringify({ events: events.map(event => ({
        eventId: event.event_id, trackId: event.song_id, playedAt: event.played_at, ...listeningEventFields(event),
      })) }),
      keepalive,
      headers: expectedSubject ? { 'X-FlareTune-Expected-Account': expectedSubject } : {},
    },
    ErrorType: AccountPlayStatsRequestError,
    errorLabel: '提交播放统计失败',
  });
}
