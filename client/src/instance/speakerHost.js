import { useMemo } from 'react';
import { instanceRequest } from './api.js';
import { useUIStore } from '../store/useUIStore.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { createOutputCapability } from '../plugins/outputCapability.js';

function currentSession() {
  return useUIStore.getState().authSession;
}

function subscribeSession(listener) {
  return useUIStore.subscribe((state, previous) => {
    if (state.authSession !== previous.authSession) listener(state.authSession);
  });
}

function createSpeakerHost(accountId, csrfToken, audioRef) {
  const isCurrent = () => {
    const current = currentSession();
    return current?.authenticated && !current.mustChangePassword
      && current.user?.accountId === accountId && current.csrfToken === csrfToken;
  };
  function assertCurrent() {
    if (!isCurrent()) throw new DOMException('Audio output session ended', 'AbortError');
  }
  return {
    isCurrent,
    session: { get: currentSession, subscribe: subscribeSession },
    request(path, options) {
      assertCurrent();
      return instanceRequest('speakers' + (path ? '/' + path : ''), {
        ...options, expectedAccountId: accountId, csrfToken,
      }).then(value => { assertCurrent(); return value; });
    },
    outputTargets: createOutputCapability({ pluginId: 'xiaomi-output', playerStore: usePlayerStore, audioRef, isCurrent, assertCurrent }),
    player: { getSnapshot() {
      const state = usePlayerStore.getState();
      return { currentSong: state.currentSong, currentTime: state.progress, duration: state.duration, isPlaying: state.isPlaying };
    } },
  };
}

export function useNativeSpeakerHost(audioRef) {
  const session = useUIStore(state => state.authSession);
  const accountId = session?.authenticated ? session.user?.accountId : null;
  const token = session?.csrfToken;
  return useMemo(() => accountId && token ? createSpeakerHost(accountId, token, audioRef) : null,
    [accountId, token, audioRef]);
}
