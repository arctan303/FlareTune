import { useCallback, useEffect, useMemo, useState } from 'react';
import { hydratePlaylistIndex } from '../utils.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { refreshAccountBrowsing, useAccountPlaylists } from '../accountPlaylists.js';

const EMPTY_LIST = Object.freeze([]);
// Favorites carry refreshed metadata, but the queue entry owns the playback
// resource. Replacing `audio_url` here (for example with the quality-less
// favorite URL) reloads <audio> mid-play and leaves it stalled at 0:00.
// `availability` 不属于播放地址：单曲级状态（如服务端下架 deleted）必须同步进队列与当前曲。
const PLAYBACK_OWNED_FIELDS = ['audio_url', 'capabilities'];

export function mergeFavoriteSongMetadata(song, favoriteSong) {
    if (!song || !favoriteSong) return song;
    let merged = song;
    for (const [key, value] of Object.entries(favoriteSong)) {
        if (PLAYBACK_OWNED_FIELDS.includes(key) && Object.hasOwn(song, key)) continue;
        if (Object.is(merged[key], value)) continue;
        if (merged === song) merged = { ...song };
        merged[key] = value;
    }
    return merged;
}

export function useMusicData() {
    const accountId = useUIStore(state => state.authSession?.authenticated ? state.authSession.user?.accountId : null);
    const account = useAccountPlaylists();
    const matches = Boolean(accountId && account.subject === accountId);
    const playlists = matches ? account.playlists : EMPTY_LIST;
    const favorite = playlists.find(playlist => playlist.kind === 'favorite');
    const favoriteSongs = matches && favorite ? account.details[favorite.id]?.songs ?? EMPTY_LIST : EMPTY_LIST;
    const [patchState, setPatchState] = useState(null);
    const patches = patchState && patchState.accountId === accountId && patchState.baseline === favoriteSongs ? patchState.songs : null;
    const patchMusicSong = useCallback((songId, patch) => {
        if (!accountId) return;
        setPatchState(previous => {
            const songs = new Map(previous?.accountId === accountId && previous.baseline === favoriteSongs ? previous.songs : []);
            songs.set(songId, { ...songs.get(songId), ...patch });
            return { accountId, baseline: favoriteSongs, songs };
        });
    }, [accountId, favoriteSongs]);

    const myPlaylists = useMemo(() => playlists.map(playlist => hydratePlaylistIndex({
        ...playlist, source: 'member', cover_url: playlist.coverUrl, has_cover: playlist.coverUrl ? 1 : 0,
    })).filter(Boolean), [playlists]);
    const likedSongs = useMemo(() => favoriteSongs.map(song => patches?.has(song.id)
        ? { ...song, ...patches.get(song.id) } : song), [favoriteSongs, patches]);
    const songsMap = useMemo(() => new Map(likedSongs.map(song => [song.id, song])), [likedSongs]);

    useEffect(() => {
        setPatchState(previous => previous?.accountId === accountId ? previous : null);
    }, [accountId]);
    useEffect(() => {
        if (!matches || !songsMap.size) return;
        const player = usePlayerStore.getState();
        const next = {};
        const nextCurrent = mergeFavoriteSongMetadata(player.currentSong, songsMap.get(player.currentSong?.id));
        if (nextCurrent !== player.currentSong) next.currentSong = nextCurrent;
        if (player.playlist?.some(song => songsMap.has(song?.id))) {
            let changed = false;
            const nextPlaylist = player.playlist.map(song => {
                const merged = mergeFavoriteSongMetadata(song, songsMap.get(song?.id));
                if (merged !== song) changed = true;
                return merged;
            });
            if (changed) next.playlist = nextPlaylist;
        }
        if (Object.keys(next).length) usePlayerStore.setState(next);
    }, [matches, songsMap]);

    const retryMusicData = useCallback(() => { void refreshAccountBrowsing().catch(() => {}); }, []);
    return {
        myPlaylists, likedSongs, songsMap, retryMusicData, patchMusicSong,
        isLoading: matches && ['idle', 'loading'].includes(account.status),
        loadError: matches && account.status === 'error' ? '音乐库加载失败，请稍后重试' : null,
    };
}
