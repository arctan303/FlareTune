import { useEffect } from 'react';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { usePlayStatsStore } from '../store/usePlayStatsStore.js';
import { accountPlaylistsStore } from '../accountPlaylists.js';
import { personalLibraryStore } from '../personalLibrary.js';
import { resolveSongs } from '../resolveSongs.js';
import { CATALOG_REVISION_EVENT } from '../services/accountBrowseSync.js';
import { getApiBaseUrl } from '../services/apiBase.js';

const fields = ['title', 'artist', 'artists', 'artistId', 'album', 'albumId', 'albumSource', 'originalArtist', 'originalAlbum', 'language', 'cover_url', 'cataloged', 'availability'];

function patchActiveSongs(subject, songs) {
  const changes = new Map(songs.map(song => [song.id,
    Object.fromEntries(fields.filter(key => Object.hasOwn(song, key)).map(key => [key, song[key]]))]));
  const update = item => changes.has(item?.id) ? { ...item, ...changes.get(item.id) } : item;
  const updateList = list => list?.some(item => changes.has(item?.id)) ? list.map(update) : list;
  // Do not replace queue entries wholesale. Their playback and insertion context belongs to the player.
  usePlayerStore.setState(state => ({ currentSong: update(state.currentSong), playlist: updateList(state.playlist) }));
  useUIStore.setState(state => ({ playlistSongs: updateList(state.playlistSongs) }));
  accountPlaylistsStore.setState(state => {
    if (state.subject !== subject) return state;
    const details = { ...state.details };
    for (const [id, detail] of Object.entries(details)) {
      const updated = updateList(detail.songs);
      if (updated !== detail.songs) details[id] = { ...detail, songs: updated };
    }
    return { details };
  });
  usePlayStatsStore.getState().patchSongMetadata(songs);
}

export function useCatalogIdentitySync(subject, token) {
  useEffect(() => {
    if (!subject) return undefined;
    let controller;
    const current = () => {
      const session = useUIStore.getState().authSession;
      return session?.authenticated && session.user?.accountId === subject && session.csrfToken === token;
    };
    async function refresh() {
      const library = personalLibraryStore.getState();
      if (library.subject === subject && library.status !== 'idle') void library.refresh({ fresh: true }).catch(() => {});
      const player = usePlayerStore.getState();
      const ui = useUIStore.getState();
      const active = [player.currentSong, ...player.playlist || [], ...(ui.isViewingPlaylist ? ui.playlistSongs || [] : [])];
      const ids = [...new Set(active.map(song => song?.id).filter(id => /^trk_[\w-]{1,255}$/.test(id)))];
      const request = new AbortController();
      controller = request;
      for (let start = 0; start < ids.length; start += 200) {
        const { songs } = await resolveSongs(ids.slice(start, start + 200), {
          expectedAccountId: subject,
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
        });
        if (request.signal.aborted || !current()) return;
        if (songs.length) patchActiveSongs(subject, songs);
      }
    }
    const onChange = event => {
      if (!current()) return;
      const revision = event.type === CATALOG_REVISION_EVENT;
      const detail = event.detail;
      if (revision && (!detail?.changed || detail.subject !== subject || detail.base !== getApiBaseUrl())) return;
      controller?.abort();
      const playlists = accountPlaylistsStore.getState();
      if (playlists.subject === subject) playlists.invalidateCatalog(revision ? detail.revision : undefined);
      if (!revision && detail?.removedId) patchActiveSongs(subject, [{ id: detail.removedId, cataloged: false }]);
      if (!revision && detail?.id) patchActiveSongs(subject, [detail]);
      else if (revision || detail?.identityChanged) void refresh().catch(() => {
        // Keep the existing playable queue during a transient network or source failure.
      });
    };
    window.addEventListener('flaretune:catalog-song-updated', onChange);
    window.addEventListener(CATALOG_REVISION_EVENT, onChange);
    return () => {
      controller?.abort();
      window.removeEventListener('flaretune:catalog-song-updated', onChange);
      window.removeEventListener(CATALOG_REVISION_EVENT, onChange);
    };
  }, [subject, token]);
}
