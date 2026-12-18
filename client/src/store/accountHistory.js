import { getApiBaseUrl } from '../services/apiBase.js';
import { clearBrowseSnapshot, readBrowseSnapshot, writeBrowseSnapshot } from '../services/accountBrowseSync.js';
import { requestAccountHistory } from '../services/accountPlayStats.js';
import { quotaRetryAt } from '../services/d1Quota.js';
import { resolveCoverUrl, trackToSong } from '../utils.js';
import { canonicalArtist } from '../utils/musicSource.js';
import { continueListening } from '../utils/continueListening.js';

export const MAX_HISTORY_COUNT = 100;
export const MAX_ARTIST_HISTORY_COUNT = 40;
export const MAX_COLLECTION_HISTORY_COUNT = 40;
const snapshotKey = 'listening-history';
const validRevision = value => Number.isSafeInteger(value) && value >= 0;
const keyOf = item => JSON.stringify([['album', 'playlist'].includes(item.kind) ? item.kind : null, String(item.id)]);
const byRecent = (a, b) => b.playedAt - a.playedAt;

function recentRows(rows, maximum) {
  const seen = new Set();
  return rows.filter(row => row?.id && Number.isFinite(row.playedAt)).sort(byRecent).filter(row => {
    const key = keyOf(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, maximum);
}

function projectSnapshot(data) {
  if (!validRevision(data?.revision) || ![data.tracks, data.artists, data.collections].every(Array.isArray)) {
    throw new Error('Invalid history snapshot');
  }
  return {
    revision: data.revision,
    history: recentRows(data.tracks.map(trackToSong), MAX_HISTORY_COUNT),
    artistHistory: recentRows(data.artists.map(row => ({
      ...canonicalArtist(row), coverUrl: resolveCoverUrl(row.photoUrl || row.coverUrl),
    })), MAX_ARTIST_HISTORY_COUNT),
    collectionHistory: recentRows(data.collections.filter(row => ['album', 'playlist'].includes(row.kind))
      .map(row => ({ ...row, coverUrl: resolveCoverUrl(row.coverUrl) })), MAX_COLLECTION_HISTORY_COUNT),
  };
}

function appendPlay(rows, item, event, maximum) {
  const previous = rows.find(row => keyOf(row) === keyOf(item));
  if (previous?.lastEventId === event.event_id || previous?.playedAt > event.played_at) return rows;
  const manual = event.mode === 'manual';
  const updated = { ...previous, ...item, playedAt: event.played_at, lastEventId: event.event_id,
    playCount: (previous?.playCount || 0) + 1, manualCount: (previous?.manualCount || 0) + Number(manual),
    lastManualAt: manual ? event.played_at : previous?.lastManualAt ?? null };
  return [updated, ...rows.filter(row => row !== previous)].slice(0, maximum);
}

function localPlay(state, { event, song, origin }) {
  const patch = { history: appendPlay(state.history, song, event, MAX_HISTORY_COUNT) };
  if (origin?.id && origin.id === event.originId && origin.kind === event.originKind) {
    if (origin.kind === 'artist') {
      patch.artistHistory = appendPlay(state.artistHistory, origin, event, MAX_ARTIST_HISTORY_COUNT);
    } else {
      patch.collectionHistory = appendPlay(state.collectionHistory, origin, event, MAX_COLLECTION_HISTORY_COUNT);
    }
  }
  return patch;
}

const empty = () => ({
  revision: null, history: [], artistHistory: [], collectionHistory: [], continueBatch: [],
  historyLoading: false, historySaving: false, historyError: false,
});

// This state only publishes verified snapshots to local storage. New plays can
// appear immediately in memory. Never replay a disk receipt into a cleared view.
export function createAccountHistory(set, get, request = requestAccountHistory) {
  let generation = 0;
  let flight;
  let owner;
  let sequence = 0;
  let provisional = [];
  let playlistIds = new Set();

  function cached() {
    const state = get();
    const snapshot = readBrowseSnapshot(state.base, state.subject, snapshotKey);
    return validRevision(snapshot?.revision) ? snapshot : null;
  }

  function publish(data, { through = sequence, persist = true, rebuild = false } = {}) {
    const state = get();
    const newer = cached();
    if (newer && newer.revision > data.revision) {
      data = newer;
      persist = false;
    }
    const snapshot = projectSnapshot(data);
    if (snapshot.revision < state.revision) return false;
    if (persist && !writeBrowseSnapshot(state.base, state.subject, snapshotKey, data)) {
      // Never let a full disk revive older deleted entries after a reload.
      clearBrowseSnapshot(state.base, state.subject, snapshotKey);
    }
    provisional = provisional.filter(play => play.sequence > through);
    for (const play of provisional) Object.assign(snapshot, localPlay(snapshot, play));
    const retained = new Map([
      ...snapshot.history.map(item => ['song:' + item.id, item]),
      ...snapshot.artistHistory.map(item => ['artist:' + item.id, item]),
      ...snapshot.collectionHistory.map(item => [item.kind + ':' + item.id, item]),
    ]);
    const replace = rebuild || !state.continueBatch.length || state.continueBatch.some(item => {
      const row = retained.get(item.key);
      return !row || (item.kind !== 'song' && row.manualCount < 2);
    });
    const continueBatch = replace
      ? continueListening({ ...snapshot, playlistIds })
      : state.continueBatch.map(card => ({ ...card, [card.kind]: retained.get(card.key) }));
    set({ ...snapshot, historyError: false, continueBatch });
    return true;
  }

  async function refreshHistory({ revision, force = false, rebuild = false } = {}) {
    // Playback can start while this read (or a joined read) is in flight.
    const shouldRebuild = typeof rebuild === 'function' ? rebuild : () => rebuild;
    let state = get();
    if (!state.subject || !owner || state.historySaving) return false;
    const newer = cached();
    if (newer && newer.revision > state.revision) {
      try {
        publish(newer, { persist: false });
        state = get();
      } catch { force = true; }
    }
    if (!force && validRevision(state.revision) && (!validRevision(revision) || revision <= state.revision)) {
      if (shouldRebuild()) state.refreshContinueListening();
      return true;
    }
    if (quotaRetryAt(state.base)) return false;
    const expected = generation;
    if (flight) {
      const success = await flight;
      if (expected !== generation || !success) return false;
      if (validRevision(revision) && revision > get().revision) return refreshHistory({ revision, rebuild });
      if (shouldRebuild()) get().refreshContinueListening();
      return true;
    }
    const through = sequence;
    set({ historyLoading: true });
    const fetchHistory = async () => {
      try {
        const data = await request({ expectedSubject: state.subject, apiBase: state.base,
          signal: AbortSignal.any([owner.signal, AbortSignal.timeout(10_000)]) });
        if (expected !== generation) return false;
        return publish(data, { through, rebuild: shouldRebuild() });
      } catch {
        if (expected === generation) set({ historyError: true });
        return false;
      } finally {
        if (expected === generation) {
          flight = null;
          set({ historyLoading: false });
        }
      }
    };
    flight = Promise.resolve().then(() => expected === generation && fetchHistory());
    return flight;
  }

  async function remove(kind, ids) {
    const state = get();
    if (!state.subject || !validRevision(state.revision) || state.historySaving || !owner) return { ok: false };
    const targets = ids && [...new Set(ids.filter(Boolean).map(String))];
    if (targets && !targets.length) return { ok: false };
    const mutation = { expectedRevision: state.revision, kind, ...(targets && { ids: targets }) };
    const expected = ++generation;
    flight = null;
    owner.abort();
    owner = new AbortController();
    const through = sequence;
    set({ historySaving: true, historyLoading: false });
    try {
      const data = await request({ expectedSubject: state.subject, apiBase: state.base, mutation,
        signal: AbortSignal.any([owner.signal, AbortSignal.timeout(10_000)]) });
      if (expected !== generation) return { retired: true };
      return { ok: publish(data, { through, rebuild: true }) };
    } catch (error) {
      if (expected !== generation) return { retired: true };
      if (error.status === 409) {
        set({ historySaving: false });
        const refreshed = await refreshHistory({ force: true, rebuild: true });
        return expected !== generation ? { retired: true } : { ok: false, conflict: refreshed };
      }
      return { ok: false };
    } finally {
      if (expected === generation) set({ historySaving: false });
    }
  }

  return {
    ...empty(), subject: null, base: getApiBaseUrl(),
    setSubject(accountId, base = getApiBaseUrl()) {
      const subject = accountId ? String(accountId) : null;
      const state = get();
      if (owner && state.subject === subject && state.base === base) return;
      generation++;
      owner?.abort();
      owner = subject ? new AbortController() : null;
      flight = null;
      provisional = [];
      playlistIds = new Set();
      set({ ...empty(), subject, base,
        pastQueues: subject && state.subject === subject && state.base === base ? state.pastQueues : [] });
      if (!subject) return;
      const stored = cached();
      if (stored) {
        try { publish(stored, { persist: false }); } catch { /* Fetch a clean copy after sign-in. */ }
      }
    },
    refreshHistory,
    refreshContinueListening(ids) {
      if (ids) playlistIds = new Set(ids);
      set({ continueBatch: continueListening({ ...get(), playlistIds }) });
    },
    recordQualifiedPlay(account, event, song, origin) {
      const state = get();
      if (!owner || !account || account !== state.subject || event?.song_id !== song?.id || !event?.event_id) return;
      const play = { event, song, origin, sequence: ++sequence };
      provisional.push(play);
      if (provisional.length > MAX_HISTORY_COUNT) provisional.shift();
      set(localPlay(state, play));
    },
    removeSong: id => remove('track', [id]),
    removeSongs: ids => remove('track', ids),
    removeArtist: artist => remove('artist', [artist?.id]),
    removeCollection: (kind, id) => remove(kind, [id]),
    clearHistory: () => remove('track'),
    clearArtistHistory: () => remove('artist'),
    clearCollectionHistory: () => remove('collection'),
  };
}
