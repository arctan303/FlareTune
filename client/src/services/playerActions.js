import { t } from '../i18n/index.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { useListeningPreferences } from '../store/useListeningPreferences.js';
import { showToast } from '../store/useUIStore.js';
import { createInsertNextWithFeedback } from './playerActionsCore.js';

export { createInsertNextWithFeedback } from './playerActionsCore.js';

function emitQueueBounce() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('arc-insert-next-bounced'));
  }
}

export const insertNextWithFeedback = createInsertNextWithFeedback({
  getPlayerState: usePlayerStore.getState,
  notify: showToast,
  emitBounce: emitQueueBounce,
});

export function enqueueWithFeedback(songsOrSong, event, options) {
  event?.stopPropagation?.();
  const list = Array.isArray(songsOrSong) ? songsOrSong : (songsOrSong ? [songsOrSong] : []);
  if (!list.length) return false;
  const result = usePlayerStore.getState().enqueueSongs(list, options);
  if (result.action === 'reject') return false;
  if (result.action === 'noop') {
    showToast(t('歌曲已在播放队列中'));
    return false;
  }
  if (result.action === 'play') {
    showToast(list.length === 1
      ? t('已开始播放《{p0}》', { p0: list[0].title })
      : t('已开始播放 {p0} 首歌曲', { p0: result.count }));
  } else {
    showToast(list.length === 1
      ? t('已将《{p0}》加入播放队列', { p0: list[0].title })
      : t('已将 {p0} 首歌曲加入播放队列', { p0: result.count }));
  }
  emitQueueBounce();
  return true;
}

export function playSingleAsNextWithFeedback(song) {
  if (!song) return false;
  return usePlayerStore.getState().playSingleAsNext(song);
}

export function playFromDiscovery(song, songs) {
  if (!song) return false;
  const action = useListeningPreferences.getState().preferences.songClickAction;
  if (action === 'replace' && songs?.some((item) => item.id === song.id)) {
    return usePlayerStore.getState().playSong(song, songs);
  }
  return playSingleAsNextWithFeedback(song);
}

export function playShuffledWithFeedback(songs, event, options) {
  event?.stopPropagation?.();
  const ok = usePlayerStore.getState().playShuffled(songs, options);
  if (!ok) showToast(t('暂无可播放歌曲'));
  return ok;
}
