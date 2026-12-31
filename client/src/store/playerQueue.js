import { hasStreamReference, isPlayableSong } from '../utils.js';

// Queue membership is structural: a temporarily disabled source keeps its entries
// in the queue so re-enabling restores them. Playback entry points filter targets
// by isPlayableSong() (current runtime availability).
// The queue is a playback sequence: repeated songs with the same id are allowed.
export function sanitizePlayableQueue(playlist) {
    if (!Array.isArray(playlist)) return [];
    return playlist.filter(song => hasStreamReference(song));
}

// Resolve the authoritative current queue position. Prefer the stored index when
// it still points at the current song id; only fall back to the first id match
// for callers that mutated state without maintaining currentIndex.
export function resolveQueueIndex(playlist, currentSong, currentIndex) {
    if (!Array.isArray(playlist) || !currentSong) return -1;
    if (Number.isInteger(currentIndex)
        && currentIndex >= 0
        && currentIndex < playlist.length
        && playlist[currentIndex]?.id === currentSong.id) {
        return currentIndex;
    }
    return playlist.findIndex(song => song?.id === currentSong.id);
}

export function planInsertNext(playlist, currentSong, targetSong, options = {}) {
    const playableQueue = sanitizePlayableQueue(playlist);
    if (!isPlayableSong(targetSong)) {
        return { action: 'reject', playlist: playableQueue };
    }

    const sourceQueue = Array.isArray(playlist) ? playlist : [];
    // A3 only starts playback on a genuinely empty queue. Grey/unplayable
    // currentSong or currentSong outside a non-empty queue never interrupts
    // or replaces the current playback state.
    if (sourceQueue.length === 0) {
        return {
            action: 'play',
            playlist: [targetSong],
            currentIndex: 0,
            insertIndex: 0,
        };
    }

    // Queue is non-empty: insert exactly one copy of targetSong and leave the
    // current song, isPlaying, and progress untouched.
    const currentIndex = resolveQueueIndex(sourceQueue, currentSong, options.currentIndex);
    if (currentIndex >= 0) {
        const insertIndex = currentIndex + 1;
        const nextPlaylist = [
            ...sourceQueue.slice(0, insertIndex),
            targetSong,
            ...sourceQueue.slice(insertIndex),
        ];
        return {
            action: 'queue',
            playlist: nextPlaylist,
            currentIndex,
            insertIndex,
        };
    }

    // Current item cannot be located in the non-empty queue: insert one copy at
    // the front without inserting currentSong, keeping currentIndex (-1 or
    // original out-of-band value) unchanged so no active item is invented.
    return {
        action: 'queue',
        playlist: [targetSong, ...sourceQueue],
        currentIndex: Number.isInteger(options.currentIndex) ? options.currentIndex : -1,
        insertIndex: 0,
    };
}

// Map an index from the caller's original list into the filtered queue while
// keeping track of the exact occurrence (including duplicate ids/references).
export function resolvePlayableTargetIndex(list, playableList, song, queueIndex) {
    if (!Array.isArray(playableList) || playableList.length === 0) return -1;
    if (Number.isInteger(queueIndex) && queueIndex >= 0 && Array.isArray(list)) {
        if (queueIndex < list.length) {
            const rawTarget = list[queueIndex];
            if (rawTarget === song || rawTarget?.id === song.id) {
                // sanitizePlayableQueue preserves order and object references,
                // so counting surviving items before queueIndex maps the exact copy.
                const playableOffset = list.slice(0, queueIndex).filter((item) => hasStreamReference(item)).length;
                if (playableList[playableOffset] === rawTarget) return playableOffset;
                const byReference = playableList.indexOf(rawTarget);
                if (byReference >= 0) return byReference;
            }
        }
        // Compatibility fallback for callers passing an already-filtered index.
        if (queueIndex < playableList.length && playableList[queueIndex]?.id === song.id) {
            return queueIndex;
        }
    }
    return -1;
}

export function planQueueEdit(playlist, currentSong, targetSongs, operation = 'insert_next', options = {}) {
    const playableQueue = sanitizePlayableQueue(playlist);
    const playableTargets = sanitizePlayableQueue(targetSongs).filter(isPlayableSong);
    if (playableTargets.length === 0 || !['insert_next', 'append'].includes(operation)) {
        return { action: 'reject', playlist: playableQueue, affectedSongIds: [] };
    }

    const currentIsPlayable = isPlayableSong(currentSong);
    const resolvedCurrentIndex = resolveQueueIndex(playableQueue, currentSong, options.currentIndex);
    let insertIndex = playableQueue.length;
    let nextCurrentIndex = resolvedCurrentIndex;
    const baseQueue = [...playableQueue];

    if (operation === 'insert_next') {
        if (currentIsPlayable) {
            if (resolvedCurrentIndex < 0) {
                baseQueue.unshift(currentSong);
                nextCurrentIndex = 0;
                insertIndex = 1;
            } else {
                insertIndex = resolvedCurrentIndex + 1;
            }
        } else {
            insertIndex = 0;
            nextCurrentIndex = -1;
        }
    }

    const nextPlaylist = [
        ...baseQueue.slice(0, insertIndex),
        ...playableTargets,
        ...baseQueue.slice(insertIndex),
    ];
    return {
        action: 'update',
        playlist: nextPlaylist,
        currentIndex: nextCurrentIndex,
        affectedSongIds: playableTargets.map((song) => song.id),
    };
}

const sameQueue = (left, right) => (
    left.length === right.length && left.every((song, index) => song.id === right[index]?.id)
);

export function reorderQueue(playlist, fromIndex, toIndex) {
    if (!Array.isArray(playlist) || playlist.length < 2) return playlist;
    if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return playlist;
    if (fromIndex < 0 || fromIndex >= playlist.length) return playlist;
    const boundedTo = Math.max(0, Math.min(playlist.length - 1, toIndex));
    if (fromIndex === boundedTo) return playlist;

    const playableQueue = sanitizePlayableQueue(playlist);
    const boundedPlayableTo = Math.max(0, Math.min(playableQueue.length - 1, toIndex));
    if (fromIndex >= playableQueue.length || fromIndex === boundedPlayableTo) {
        return sameQueue(playlist, playableQueue) ? playlist : playableQueue;
    }

    const next = [...playableQueue];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(boundedPlayableTo, 0, moved);
    return next;
}
