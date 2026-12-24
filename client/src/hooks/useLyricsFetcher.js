import { useEffect } from 'react';
import { getApiBaseUrl } from '../utils.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { songLanguageHasLyrics } from '../constants/language.js';
import { requestLyricTranslation } from '../services/lyricsApi.js';
import { getLocale } from '../i18n/index.js';
import { authenticatedFetch } from '../services/authenticatedFetch.js';
import { isLyricSourceId, LEGACY_LYRIC_SOURCES } from '../../../shared/lyricSources.js';

const pendingLyricsRequests = new Map();
const lyricsCacheEpochs = new Map();
const LYRICS_CACHE_SCHEMA = 3;
const NO_LYRICS = [{ time: 0, text: '纯音乐，请欣赏' }];
const EMPTY_LYRICS = [{ time: 0, text: '暂无歌词' }];
const ERROR_LYRICS = [{ time: 0, text: '歌词加载失败' }];
const LYRICS_RETRY_DELAYS_MS = [1_500, 3_000];
const isTransientLyricsError = error => error instanceof TypeError
    || [408, 425, 429, 500, 502, 503, 504].includes(Number(error?.status));
const PLACEHOLDER_LYRIC_PATTERN = /^(?:暂无歌词|无歌词|纯音乐(?:\s*[，,、-]?\s*请欣赏)?|此歌曲为纯音乐)[。.!！]?$/;
const VALID_SYNC_MODES = new Set(['word', 'line', 'none']);
const validResolvedSource = source => isLyricSourceId(source) || source === 'manual'
    || /^[a-z][a-z0-9-]{0,31}$/u.test(source || '')
    || /^plugin:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(source || '') || Object.hasOwn(LEGACY_LYRIC_SOURCES, source);
const VALID_TRANSLATION_STATES = new Set(['unavailable', 'missing', 'idle', 'pending', 'ready', 'failed', 'not_needed']);
const TRANSLATION_POLL_INTERVAL_MS = 2_000;
const TRANSLATION_POLL_WINDOW_MS = 30_000;
const pendingTranslationCompletions = new Map();
const translationRequestKey = (songId, ownership, resultRef) => `${songId}:${ownership}:${resultRef}`;

const waitForLyricsRetry = (delayMs, signal) => new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal?.addEventListener('abort', finish, { once: true });
});

const normalizeSongId = (songId) => (
    songId === undefined || songId === null ? '' : String(songId)
);

const cloneCanonicalLines = (lines) => (
    Array.isArray(lines)
        ? lines.map((line) => ({
            ...line,
            ...(Array.isArray(line?.words)
                ? { words: line.words.map((word) => ({ ...word })) }
                : {}),
        }))
        : []
);

const isPlaceholderLyrics = (lyrics) => (
    Array.isArray(lyrics)
    && lyrics.length === 1
    && PLACEHOLDER_LYRIC_PATTERN.test(String(lyrics[0]?.text || '').trim())
);

const hasTranslation = (lines) => (
    Array.isArray(lines)
    && lines.some((line) => typeof line?.translation === 'string' && line.translation.trim())
);

export const getLyricsRequestKey = (song) => (
    song?.id ? `v${LYRICS_CACHE_SCHEMA}|${encodeURIComponent(String(song.id))}` : ''
);

const getLyricsCacheEpoch = (songId) => lyricsCacheEpochs.get(normalizeSongId(songId)) || 0;

/**
 * Advance the song-scoped request epoch. A request started before a member
 * update can no longer publish its stale result into the player store.
 */
export const invalidateLyricsCacheForSong = (songId) => {
    const normalizedSongId = normalizeSongId(songId);
    if (!normalizedSongId) return { memory: 0, session: 0, pending: 0 };

    lyricsCacheEpochs.set(normalizedSongId, getLyricsCacheEpoch(normalizedSongId) + 1);
    const requestKey = `v${LYRICS_CACHE_SCHEMA}|${encodeURIComponent(normalizedSongId)}`;
    const pending = pendingLyricsRequests.delete(requestKey) ? 1 : 0;
    return { memory: 0, session: 0, pending };
};

export const normalizeLyricsResult = (value) => {
    const lyrics = cloneCanonicalLines(Array.isArray(value?.lyrics) ? value.lyrics : EMPTY_LYRICS);
    let status = value?.status;
    const validStatus = ['ready', 'none', 'unavailable', 'error'].includes(status);
    const placeholder = isPlaceholderLyrics(lyrics);
    if (placeholder && (!validStatus || status === 'ready')) status = 'unavailable';
    else if (!validStatus) status = 'ready';
    const noLyrics = placeholder || ['none', 'unavailable', 'error'].includes(status);
    const translationAvailable = !noLyrics && (typeof value?.translationAvailable === 'boolean'
        ? value.translationAvailable : hasTranslation(lyrics));
    const requestedTranslationState = VALID_TRANSLATION_STATES.has(value?.translationState)
        ? value.translationState
        : null;
    const translationState = noLyrics
        ? 'unavailable'
        : requestedTranslationState || (translationAvailable ? 'ready' : 'unavailable');
    const translationSupported = !noLyrics && (typeof value?.translationSupported === 'boolean'
        ? value.translationSupported
        : translationAvailable || Boolean(value?.resultRef) && ['idle', 'missing', 'pending', 'failed'].includes(translationState));
    const translationStartedAt = translationState === 'pending'
        && Number.isFinite(Date.parse(value?.translationStartedAt))
        ? new Date(value.translationStartedAt).toISOString()
        : null;
    return {
        version: LYRICS_CACHE_SCHEMA,
        source: validResolvedSource(value?.source) ? value.source : null,
        format: typeof value?.format === 'string' ? value.format : 'none',
        syncMode: noLyrics || !VALID_SYNC_MODES.has(value?.syncMode) ? 'none' : value.syncMode,
        lyrics,
        interludes: !noLyrics && Array.isArray(value?.interludes)
            ? value.interludes.filter(range => Number.isFinite(range?.time) && range.time >= 0
                && Number.isFinite(range.endTime) && range.endTime > range.time)
                .map(({ time, endTime }) => ({ time, endTime })) : [],
        rawLrc: value?.rawLrc || '',
        tlyric: translationAvailable ? (value?.tlyric || '') : '',
        translationAvailable,
        translationSupported,
        translationState,
        translationStartedAt,
        translationError: typeof value?.translationError?.message === 'string'
            ? { ...value.translationError } : null,
        resultRef: typeof value?.resultRef === 'string' ? value.resultRef : null,
        sourceId: typeof value?.sourceId === 'string' ? value.sourceId : null,
        offsetMs: Number.isInteger(value?.offsetMs) ? value.offsetMs : 0,
        provenance: value?.provenance && typeof value.provenance === 'object'
            ? { ...value.provenance }
            : null,
        updatedAt: typeof value?.updatedAt === 'string' ? value.updatedAt : null,
        status,
    };
};

const attachTranslation = (lines, data) => {
    const translatedLines = Array.isArray(data?.translation?.lines) ? data.translation.lines : [];
    return cloneCanonicalLines(lines).map((line, index) => {
        const translation = String(
            translatedLines[index] ?? line?.translation ?? line?.tlyric ?? '',
        ).trim();
        const { tlyric: _providerTranslation, ...originalLine } = line;
        return translation ? { ...originalLine, translation } : originalLine;
    });
};

export const createLyricsResultFromResponse = (payload, responseStatus = 200) => {
    if (responseStatus === 404 || payload?.code === 404) {
        if (payload?.reason === 'lyrics_not_found') {
            return normalizeLyricsResult({ lyrics: EMPTY_LYRICS, status: 'unavailable' });
        }
        const error = new Error(payload?.message || 'Lyric song is not available');
        error.status = 404;
        error.reason = payload?.reason || 'unknown';
        throw error;
    }
    if (responseStatus < 200 || responseStatus >= 300) {
        const error = new Error(payload?.message || 'Network error or no lyrics found');
        error.status = responseStatus;
        throw error;
    }

    const data = payload?.data || {};
    if (payload?.ok !== true) throw new Error('Unsupported lyric response');
    if (data.status === 'not_needed' || data.reason === 'instrumental') {
        return normalizeLyricsResult({ lyrics: NO_LYRICS, status: 'none' });
    }
    if (data.status === 'not_found') {
        return normalizeLyricsResult({ lyrics: EMPTY_LYRICS, status: 'unavailable' });
    }
    if (data.version !== 2
        || !validResolvedSource(data.source)
        || !VALID_SYNC_MODES.has(data.syncMode)
        || !Array.isArray(data.lines)) {
        throw new Error('Invalid canonical lyric document');
    }

    const lyrics = attachTranslation(data.lines, data);
    if (lyrics.length === 0) throw new Error('Canonical lyric document has no lines');
    return normalizeLyricsResult({
        source: data.source,
        format: data.format,
        syncMode: data.syncMode,
        lyrics,
        interludes: data.interludes,
        rawLrc: data.lrc || '',
        tlyric: data.tlyric || '',
        translationAvailable: Boolean(data.translationAvailable),
        translationSupported: data.translation?.supported,
        translationState: data.translation?.state || data.translationState,
        translationStartedAt: data.translationStartedAt,
        translationError: data.translation?.error,
        resultRef: data.resultRef,
        sourceId: data.sourceId,
        offsetMs: data.offsetMs,
        provenance: data.provenance,
        updatedAt: data.updatedAt,
        status: isPlaceholderLyrics(lyrics) ? 'unavailable' : 'ready',
    });
};

export const fetchLyricsAsset = async (song, options = {}) => {
    const requestOptions = options && typeof options === 'object' ? options : {};
    const requestKey = getLyricsRequestKey(song);
    const requestEpoch = getLyricsCacheEpoch(song?.id);
    const shouldDedupe = requestOptions.dedupe !== false && !requestOptions.signal && !requestOptions.resultRef;
    const pendingRequest = shouldDedupe ? pendingLyricsRequests.get(requestKey) : null;
    if (pendingRequest?.epoch === requestEpoch) return pendingRequest.promise;

    const request = (async () => {
        const url = `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(song.id)}/lyrics`
            + (requestOptions.resultRef ? `?resultRef=${encodeURIComponent(requestOptions.resultRef)}` : '');
        const response = requestOptions.signal
            ? await authenticatedFetch(url, { credentials: 'include', cache: 'no-store', signal: requestOptions.signal, headers: { 'Accept-Language': getLocale() } })
            : await authenticatedFetch(url, { credentials: 'include', headers: { 'Accept-Language': getLocale() } });
        const payload = await response.json().catch(() => {
            const error = new Error('Invalid lyric response');
            error.status = response.status;
            throw error;
        });
        return createLyricsResultFromResponse(payload, response.status);
    })();

    if (shouldDedupe) pendingLyricsRequests.set(requestKey, { epoch: requestEpoch, promise: request });
    try {
        return await request;
    } finally {
        if (shouldDedupe && pendingLyricsRequests.get(requestKey)?.promise === request) {
            pendingLyricsRequests.delete(requestKey);
        }
    }
};

const setTranslationSnapshot = (state, snapshot) => {
    if (typeof state.setTranslationSnapshot === 'function') {
        state.setTranslationSnapshot(snapshot);
        return;
    }
    state.setTranslationAvailable(snapshot.available);
    state.setTranslationState?.(snapshot.state);
    state.setTranslationStartedAt?.(snapshot.startedAt);
    state.setTranslationSupported?.(snapshot.supported);
    state.setTranslationError?.(snapshot.error || null);
};

const mergeTranslationIntoExistingLyrics = (existingLyrics, incomingLyrics, { allowClear = false } = {}) => {
    if (!Array.isArray(existingLyrics) || existingLyrics.length === 0) return incomingLyrics;
    if (!Array.isArray(incomingLyrics) || incomingLyrics.length === 0) return existingLyrics;

    let changed = false;
    const merged = existingLyrics.map((line, index) => {
        const incomingTranslation = typeof incomingLyrics[index]?.translation === 'string'
            ? incomingLyrics[index].translation.trim()
            : '';
        // A pending response can legitimately omit translation content. Keep any
        // existing fallback until the completed document contains a replacement.
        const currentTranslation = String(line?.translation || '').trim();
        if (incomingTranslation === currentTranslation || (!incomingTranslation && !allowClear)) {
            return line;
        }
        changed = true;
        if (!incomingTranslation) {
            const { translation: _staleTranslation, ...originalLine } = line;
            return originalLine;
        }
        return { ...line, translation: incomingTranslation };
    });

    return changed ? merged : existingLyrics;
};

const haveSameWords = (currentWords, incomingWords) => {
    const currentIsArray = Array.isArray(currentWords);
    const incomingIsArray = Array.isArray(incomingWords);
    if (currentIsArray !== incomingIsArray) return false;
    if (!currentIsArray) return true;
    const current = currentWords;
    const incoming = incomingWords;
    return current.length === incoming.length && current.every((word, index) => (
        word?.text === incoming[index]?.text
        && word?.startTime === incoming[index]?.startTime
        && word?.endTime === incoming[index]?.endTime
    ));
};

const hasSameOriginalDocument = (state, result) => (
    state.resolvedLyricSource === result.source
    && state.lyricFormat === result.format
    && state.lyricSyncMode === result.syncMode
    && state.lyricOffsetMs === result.offsetMs
    && (state.lyricInterludes?.length ?? 0) === result.interludes.length
    && result.interludes.every(({ time, endTime }, index) => state.lyricInterludes[index]?.time === time
        && state.lyricInterludes[index]?.endTime === endTime)
    && Array.isArray(state.lyrics)
    && state.lyrics.length === result.lyrics.length
    && state.lyrics.every((line, index) => {
        const incoming = result.lyrics[index];
        return line?.text === incoming?.text
            && line?.time === incoming?.time
            && line?.endTime === incoming?.endTime
            && haveSameWords(line?.words, incoming?.words);
    })
);

const applyLyricsDocumentSnapshot = (
    state,
    result,
    lyrics = result.lyrics,
) => {
    state.setLyricsDocumentSnapshot({
        lyrics,
        interludes: result.interludes,
        status: result.status,
        source: result.source,
        format: result.format,
        syncMode: result.syncMode,
        offsetMs: result.offsetMs,
        translationAvailable: result.translationAvailable,
        translationSupported: result.translationSupported,
        translationState: result.translationState,
        translationStartedAt: result.translationStartedAt,
        translationError: result.translationError,
        resultRef: result.resultRef,
        sourceId: result.sourceId,
    });
};

export function applyPublishedLyricsToPlayback(songId, document, getPlayerState = usePlayerStore.getState) {
    const state = getPlayerState();
    if (!state.currentSong || String(state.currentSong.id) !== String(songId)) return false;

    const result = createLyricsResultFromResponse({ ok: true, data: document });
    invalidateLyricsCacheForSong(songId);
    applyLyricsDocumentSnapshot(state, result);
    state.setIsLyricsLoading(false);
    return true;
}

export const getTranslationPollRemaining = (startedAt, now = Date.now()) => {
    const startedAtMs = Date.parse(startedAt);
    if (!Number.isFinite(startedAtMs)) return 0;
    return Math.max(0, (startedAtMs + TRANSLATION_POLL_WINDOW_MS) - now);
};

export function createLyricsTranslationPoller({
    songId,
    lyricsRefreshRevision,
    startedAt,
    resultRef = null,
    loadDocument,
    getPlayerState = usePlayerStore.getState,
    documentTarget = typeof document === 'undefined' ? null : document,
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    intervalMs = TRANSLATION_POLL_INTERVAL_MS,
}) {
    let stopped = false;
    let timer = null;
    let deadlineTimer = null;
    let deadlineReached = false;
    let requestGeneration = 0;
    let activeRequest = null;
    let pendingReads = 0;
    let consecutiveErrors = 0;

    const getMatchingPendingState = () => {
        const state = getPlayerState();
        return String(state.currentSong?.id) === String(songId)
            && state.lyricsRefreshRevision === lyricsRefreshRevision
            && (!resultRef || state.lyricsResultRef === resultRef)
            && state.translationState === 'pending'
            ? state
            : null;
    };
    const isCurrentPending = () => !stopped && !deadlineReached && Boolean(getMatchingPendingState());
    const isVisible = () => !documentTarget || documentTarget.visibilityState !== 'hidden';
    const clearScheduled = () => {
        if (timer !== null) clearTimer(timer);
        timer = null;
    };
    const clearDeadline = () => {
        if (deadlineTimer !== null) clearTimer(deadlineTimer);
        deadlineTimer = null;
    };
    const cancelActiveRequest = () => {
        requestGeneration += 1;
        activeRequest?.controller.abort();
        activeRequest = null;
    };
    const expire = () => {
        if (stopped || deadlineReached) return;
        deadlineReached = true;
        clearScheduled();
        clearDeadline();
        cancelActiveRequest();
        // Legacy responses have no stable result reference. Stop their bounded
        // polling without inventing a failure that the source never reported.
    };
    const schedule = () => {
        clearScheduled();
        if (!isCurrentPending() || !isVisible()) return;
        const remaining = resultRef ? Number.POSITIVE_INFINITY : getTranslationPollRemaining(startedAt, now());
        // Keep short translations responsive. Slow down after each three pending
        // reads or each consecutive outage, up to eight times the initial delay.
        const step = Math.min(3, Math.max(Math.floor(pendingReads / 3), consecutiveErrors));
        const delay = intervalMs * (2 ** step);
        timer = setTimer(() => void poll(remaining <= delay), Math.min(delay, remaining));
    };
    const poll = async (finalRead = false) => {
        clearScheduled();
        if (!isCurrentPending() || !isVisible() || activeRequest) return;
        const generation = ++requestGeneration;
        const request = { generation, controller: new AbortController() };
        activeRequest = request;
        let result = null;
        try {
            result = await loadDocument(request.controller.signal);
        } catch (error) {
            if (generation === requestGeneration && error?.name !== 'AbortError' && finalRead) expire();
        } finally {
            if (activeRequest?.generation === generation) activeRequest = null;
        }
        if (generation !== requestGeneration) return;
        if (!isCurrentPending()) return;
        if (result === null) {
            consecutiveErrors++;
        } else {
            consecutiveErrors = 0;
            pendingReads++;
        }
        if (!resultRef && (finalRead || getTranslationPollRemaining(startedAt, now()) <= 0)) {
            expire();
            return;
        }
        schedule();
    };
    const handleVisibilityChange = () => {
        clearScheduled();
        cancelActiveRequest();
        if (!isVisible() || !isCurrentPending()) return;
        void poll(!resultRef && getTranslationPollRemaining(startedAt, now()) <= 0);
    };
    const stop = () => {
        stopped = true;
        clearScheduled();
        clearDeadline();
        cancelActiveRequest();
        documentTarget?.removeEventListener?.('visibilitychange', handleVisibilityChange);
    };

    documentTarget?.addEventListener?.('visibilitychange', handleVisibilityChange);
    schedule();
    const deadlineRemaining = resultRef ? Number.POSITIVE_INFINITY : getTranslationPollRemaining(startedAt, now());
    if (deadlineRemaining <= 0) {
        expire();
    } else if (!resultRef) {
        deadlineTimer = setTimer(expire, deadlineRemaining);
    }
    return { stop, pollNow: () => poll(!resultRef && getTranslationPollRemaining(startedAt, now()) <= 0) };
}

export async function requestLyricsTranslationCompletion({
    songId,
    authenticated,
    completeTranslation,
    getPlayerState = usePlayerStore.getState,
    notify = () => {},
    now = Date.now,
}) {
    const normalizedSongId = normalizeSongId(songId);
    if (!normalizedSongId) return { state: 'ignored' };
    if (!authenticated) {
        notify('请先登录后补全歌词翻译');
        return { state: 'login_required' };
    }
    const current = getPlayerState();
    if (String(current.currentSong?.id) !== normalizedSongId) return { state: 'ignored' };
    if (!current.lyricsResultRef || current.translationSupported === false) return { state: 'unavailable' };
    if (current.translationState === 'ready') return { state: 'ready' };
    if (current.translationState === 'pending') return { state: 'pending' };
    const ownership = current.playbackOwnershipGeneration;
    const resultRef = current.lyricsResultRef;
    const revision = current.lyricsRefreshRevision;
    const requestKey = translationRequestKey(normalizedSongId, ownership, resultRef);
    const belongsToPlayback = latest => String(latest.currentSong?.id) === normalizedSongId
        && latest.playbackOwnershipGeneration === ownership
        && latest.lyricsRefreshRevision === revision
        && latest.lyricsResultRef === resultRef;
    const duplicate = pendingTranslationCompletions.get(requestKey);
    if (duplicate) return duplicate;

    const previousAvailable = Boolean(current.translationAvailable);
    setTranslationSnapshot(current, {
        available: previousAvailable,
        supported: current.translationSupported,
        state: 'pending',
        startedAt: new Date(now()).toISOString(),
        error: null,
    });
    const request = (async () => {
        try {
            const response = await (completeTranslation
                ? completeTranslation(resultRef)
                : requestLyricTranslation(normalizedSongId, resultRef));
            const responseState = response?.data?.status;
            const serverStartedAt = response?.data?.translationStartedAt ?? response?.data?.startedAt;
            const latest = getPlayerState();
            if (!belongsToPlayback(latest)) return { state: responseState || 'pending' };
            if (response?.data?.version === 2) {
                const result = createLyricsResultFromResponse(response);
                if (latest.lyrics?.length && !hasSameOriginalDocument(latest, result)) return { state: 'ignored' };
                applyLyricsDocumentSnapshot(latest, result);
                if (result.translationState === 'failed' && result.translationError?.message) notify(result.translationError.message);
                return { state: result.translationState };
            }
            if (responseState === 'not_needed') {
                setTranslationSnapshot(latest, { available: false, state: 'unavailable', startedAt: null });
                return { state: 'unavailable' };
            }
            setTranslationSnapshot(latest, {
                available: Boolean(latest.translationAvailable),
                state: 'pending',
                startedAt: Number.isFinite(Date.parse(serverStartedAt))
                    ? new Date(serverStartedAt).toISOString()
                    : latest.translationStartedAt,
            });
            return { state: 'pending' };
        } catch (error) {
            const latest = getPlayerState();
            if (belongsToPlayback(latest)) {
                setTranslationSnapshot(latest, {
                    available: Boolean(latest.translationAvailable),
                    state: latest.translationAvailable ? 'ready' : 'failed',
                    startedAt: null,
                    error: { code: error?.code || 'translation_request_failed', message: error?.message || '歌词翻译请求失败，请重试。' },
                });
            }
            if (belongsToPlayback(latest)) notify(error?.message || '歌词翻译补全提交失败');
            return { state: 'failed', error };
        } finally {
            pendingTranslationCompletions.delete(requestKey);
        }
    })();
    pendingTranslationCompletions.set(requestKey, request);
    return request;
}

export async function loadLyricsDocumentIntoStore({
    currentSong,
    resolvedHasLyrics,
    getPlayerState = usePlayerStore.getState,
    fetchLyrics = fetchLyricsAsset,
    isCancelled = () => false,
    lyricsRefreshRevision = null,
    preserveExisting = false,
    signal = null,
    reportError = (...args) => console.error(...args),
    waitBeforeRetry = waitForLyricsRetry,
}) {
    const store = getPlayerState;
    const resetDocumentMetadata = () => {
        store().setResolvedLyricSource(null);
        store().setLyricFormat('none');
        store().setLyricSyncMode('none');
        store().setLyricOffsetMs(0);
        store().setLyricInterludes?.([]);
        setTranslationSnapshot(store(), { available: false, supported: false, state: 'unavailable', startedAt: null, error: null });
        store().setLyricsResultRef?.(null);
        store().setLyricSourceId?.(null);
    };

    if (!currentSong) {
        store().setLyrics([]);
        store().setLyricsStatus('idle');
        store().setCurrentLyricIndex(0);
        store().setIsLyricsLoading(false);
        resetDocumentMetadata();
        return;
    }

    if (!preserveExisting) {
        store().setLyrics([]);
        store().setLyricsStatus(resolvedHasLyrics ? 'loading' : 'none');
        store().setCurrentLyricIndex(0);
        resetDocumentMetadata();
    }

    const requestIdentity = { songId: currentSong.id, lyricsRefreshRevision, epoch: getLyricsCacheEpoch(currentSong.id),
        ownership: store().playbackOwnershipGeneration };
    const isCurrent = () => (
        !isCancelled()
        && !signal?.aborted
        && store().currentSong?.id === requestIdentity.songId
        && getLyricsCacheEpoch(requestIdentity.songId) === requestIdentity.epoch
        && store().playbackOwnershipGeneration === requestIdentity.ownership
        && (requestIdentity.lyricsRefreshRevision === null
            || store().lyricsRefreshRevision === requestIdentity.lyricsRefreshRevision)
    );

    if (!resolvedHasLyrics) {
        if (!isCurrent()) return;
        store().setLyrics(NO_LYRICS);
        store().setLyricsStatus('none');
        store().setIsLyricsLoading(false);
        return;
    }

    if (!preserveExisting) store().setIsLyricsLoading(true);
    try {
        let result;
        for (let attempt = 0; ; attempt += 1) {
            if (!isCurrent()) return null;
            try {
                result = await fetchLyrics(currentSong, signal ? { signal } : undefined);
                break;
            } catch (error) {
                if (preserveExisting || !isTransientLyricsError(error) || attempt >= LYRICS_RETRY_DELAYS_MS.length || !isCurrent()) {
                    throw error;
                }
                await waitBeforeRetry(LYRICS_RETRY_DELAYS_MS[attempt], signal);
            }
        }
        if (!isCurrent()) return null;
        const currentState = store();
        const sameOriginal = preserveExisting && hasSameOriginalDocument(currentState, result);
        const syncQuality = { none: 0, line: 1, word: 2 };
        const upgraded = currentState.lyrics?.length > 0
            && (syncQuality[result.syncMode] ?? 0) > (syncQuality[currentState.lyricSyncMode] ?? 0);
        if (preserveExisting && !sameOriginal && (currentState.lyricsResultRef || upgraded)) {
            // The published original changed. Its translation cannot be applied
            // to this timeline, so stop polling and keep the playing version.
            setTranslationSnapshot(currentState, {
                available: Boolean(currentState.translationAvailable),
                state: currentState.translationAvailable ? 'ready' : 'unavailable',
                startedAt: null,
            });
            return result;
        }
        if (sameOriginal) {
            const currentLyrics = currentState.lyrics;
            const mergedLyrics = mergeTranslationIntoExistingLyrics(currentLyrics, result.lyrics, {
                allowClear: result.translationState === 'ready',
            });
            applyLyricsDocumentSnapshot(
                currentState,
                result,
                mergedLyrics,
            );
        } else {
            applyLyricsDocumentSnapshot(currentState, result);
        }
        return result;
    } catch (error) {
        if (!isCurrent()) return null;
        if (error?.name !== 'AbortError') reportError('加载歌词失败:', error);
        if (!preserveExisting) {
            store().setLyrics(ERROR_LYRICS);
            store().setLyricsStatus('error');
            resetDocumentMetadata();
        } else if (error?.name !== 'AbortError' && Number(error?.status) >= 400
            && !(store().lyricsResultRef && isTransientLyricsError(error))) {
            setTranslationSnapshot(store(), {
                available: Boolean(store().translationAvailable),
                supported: store().translationSupported,
                state: 'failed', startedAt: null,
                error: { code: error.code || error.reason || 'translation_read_failed', message: error.message },
            });
        }
        return null;
    } finally {
        if (!preserveExisting && isCurrent()) store().setIsLyricsLoading(false);
    }
}

export function useLyricsFetcher({ enabled = true } = {}) {
    const currentSong = usePlayerStore((state) => state.currentSong);
    const playbackOwnershipGeneration = usePlayerStore((state) => state.playbackOwnershipGeneration);
    const lyricsRefreshRevision = usePlayerStore((state) => state.lyricsRefreshRevision);
    const translationState = usePlayerStore((state) => state.translationState);
    const translationStartedAt = usePlayerStore((state) => state.translationStartedAt);
    const translationSupported = usePlayerStore((state) => state.translationSupported);
    const translationEnabled = usePlayerStore((state) => state.translationEnabled);
    const resultRef = usePlayerStore((state) => state.lyricsResultRef);
    const songId = currentSong?.id ?? null;
    const resolvedHasLyrics = songLanguageHasLyrics(currentSong?.language);

    // 依赖只绑定稳定的 songId（以及语言是否含歌词的布尔结果），不绑 currentSong 对象引用。
    // 收藏/歌单元数据刷新替换同 id 歌曲对象时不应清空歌词、重置行号或重发歌词请求。
    useEffect(() => {
        if (!enabled) return undefined;
        const controller = new AbortController();
        // 保留 currentSong 为 null 时清理歌词为 idle 的原逻辑。
        const activeSong = usePlayerStore.getState().currentSong;
        void loadLyricsDocumentIntoStore({
            currentSong: activeSong,
            resolvedHasLyrics,
            lyricsRefreshRevision,
            signal: controller.signal,
        });
        return () => controller.abort();
    }, [songId, enabled, resolvedHasLyrics, lyricsRefreshRevision, playbackOwnershipGeneration]);

    useEffect(() => {
        const activeSong = songId === null ? null : usePlayerStore.getState().currentSong;
        if (!enabled || !activeSong || activeSong.id !== songId || translationState !== 'pending' || (!resultRef && !translationStartedAt)) return undefined;
        const requestKey = translationRequestKey(normalizeSongId(songId), playbackOwnershipGeneration, resultRef);
        const poller = createLyricsTranslationPoller({
            songId,
            lyricsRefreshRevision,
            startedAt: translationStartedAt,
            resultRef,
            loadDocument: (signal) => {
                // The native submit streams the completed result. Only poll while no submit is awaiting its reply.
                if (pendingTranslationCompletions.has(requestKey)) return;
                return loadLyricsDocumentIntoStore({
                    currentSong: activeSong,
                    resolvedHasLyrics,
                    lyricsRefreshRevision,
                    preserveExisting: true,
                    fetchLyrics: (song) => fetchLyricsAsset(song, { signal, resultRef, dedupe: false }),
                    isCancelled: () => signal.aborted,
                    reportError: () => {},
                });
            },
        });
        return poller.stop;
    }, [songId, enabled, resolvedHasLyrics, lyricsRefreshRevision, translationStartedAt, translationState, resultRef, playbackOwnershipGeneration]);

    useEffect(() => {
        if (!enabled || songId === null || !translationEnabled || !translationSupported || !resultRef
            || !['idle', 'missing'].includes(translationState)) return;
        void requestLyricsTranslationCompletion({ songId, authenticated: true });
    }, [songId, enabled, translationEnabled, translationSupported, translationState, resultRef, playbackOwnershipGeneration]);

}
