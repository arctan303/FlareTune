import { useCallback, useRef } from 'react';
import { usePlayerStore } from '../store/usePlayerStore.js';

// Restore values before mute. Shared by every control so a mute from the dock
// can be undone from fullscreen, lyrics or the keyboard even when that control
// mounted after the volume reached zero.
let rememberedVolume = 0.8;

export function usePlaybackVolume(localOverride = {}) {
  const localVolume = usePlayerStore(state => state.volume);
  const overrideRef = useRef(localOverride);
  overrideRef.current = localOverride;
  const volume = localOverride.volume ?? localVolume;
  if (Number.isFinite(volume) && volume > 0) rememberedVolume = volume;

  const readCurrent = () => {
    const player = usePlayerStore.getState();
    const local = overrideRef.current;
    return {
      volume: local.volume ?? player.volume,
      write(value) {
        (local.setVolume ?? player.setVolume)(value);
        const audio = (local.audioRef ?? player.audioRef)?.current;
        if (audio) audio.volume = value;
      },
    };
  };

  const write = (next) => {
    if (!Number.isFinite(next)) return;
    const value = Math.max(0, Math.min(1, next));
    if (value > 0) rememberedVolume = value;
    try { readCurrent().write(value); } catch { /* Audio element errors are non-fatal. */ }
  };

  const setVolume = useCallback(value => write(value), []);
  const toggleMute = useCallback(() => {
    const current = readCurrent();
    if (current.volume > 0) {
      rememberedVolume = current.volume;
      write(0);
    } else {
      write(rememberedVolume || 0.8);
    }
  }, []);

  return { volume, setVolume, toggleMute };
}
