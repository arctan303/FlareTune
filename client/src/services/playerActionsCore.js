import { t } from '../i18n/index.js';
export function createInsertNextWithFeedback({ getPlayerState, notify, emitBounce }) {
  return (song, event) => {
    event?.stopPropagation();
    const player = getPlayerState();
    // Keep toast aligned with insertAndPlay: playback starts only on an empty queue.
    const startsPlayback = !Array.isArray(player.playlist) || player.playlist.length === 0;
    if (!player.insertAndPlay(song, null)) return false;

    notify(startsPlayback
      ? t("已开始播放《{p0}》", { p0: (song.title) })
      : t("已将《{p0}》插播为下一首", { p0: (song.title) }));
    emitBounce();
    return true;
  };
}
