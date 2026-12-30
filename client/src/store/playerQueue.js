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

    if (!isPlayableSong(currentSong)) {
        return {
            action: 'play',
            playlist: [targetSong, ...playableQueue],
            currentIndex: 0,
            insertIndex: 0,
        };
    }

    // A3 only inserts a copy after the active position: never dedupe, never move
    // existing entries, and never touch the currently playing item.
    const currentIndex = resolveQueueIndex(playableQueue, currentSong, options.currentIndex);
    if (currentIndex < 0) {
        return {
            action: 'queue',
            playlist: [currentSong, targetSong, ...playableQueue],
            currentIndex: 0,
            insertIndex: 1,
        };
    }

    const nextPlaylist = [
        ...playableQueue.slice(0, currentIndex + 1),
        targetSong,
        ...playableQueue.slice(currentIndex + 1),
    ];
    return {
        action: 'queue',
        playlist: nextPlaylist,
        currentIndex,
        insertIndex: currentIndex + 1,
    };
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
