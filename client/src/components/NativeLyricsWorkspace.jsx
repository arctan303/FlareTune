import React from 'react';
import LyricsPluginPage from '../../../shared/extensions/web/lyrics-workbench/client/LyricsPluginPage.jsx';
import { invalidateLyricsCacheForSong } from '../hooks/useLyricsFetcher.js';
import { createNativeLyricsWorkspaceApi } from '../instance/lyrics/workspaceApi.js';
import { registerNavigationLeaveGuard } from '../utils/navigationLeaveGuard.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { showToast, useUIStore } from '../store/useUIStore.js';
import { formatPath, parsePathname, returnFromSidebarWorkspace, syncBrowserHistory } from '../utils/navigation.js';

function createWorkspaceScope(session, songId) {
  const controller = new AbortController();
  const { signal } = controller;
  const isCurrent = () => {
    const active = useUIStore.getState().authSession;
    return !signal.aborted && active?.authenticated && !active.mustChangePassword
      && active.user?.accountId === session.user.accountId;
  };
  const host = {
    signal, isCurrent,
    session: { get: () => isCurrent() ? session : null },
    notify(message) { if (isCurrent()) showToast(message); },
    navigate(section, { songId: nextSongId } = {}) {
      if (isCurrent()) syncBrowserHistory(formatPath({ type: 'page', page: 'lyrics', section, songId: nextSongId || songId }));
    },
    returnToOrigin(path) { if (isCurrent()) returnFromSidebarWorkspace(path); },
    lyrics: {
      changed(id, detail = {}) {
        if (!isCurrent()) return;
        const player = usePlayerStore.getState();
        if (detail?.language && player.currentSong && String(player.currentSong.id) === String(id)) {
          player.patchSongMetadata(player.currentSong.id, { language: detail.language });
        }
        invalidateLyricsCacheForSong(id);
        player.requestLyricsRefresh(id);
      },
    },
    beforeLeave: {
      register(guard) {
        const guarded = () => !isCurrent() || guard() !== false;
        useUIStore.getState().setLyricsWorkspaceBeforeCloseGuard(guarded);
        const unregister = registerNavigationLeaveGuard(destination => {
          const route = parsePathname(destination);
          if (route.page === 'lyrics' && route.songId === songId) return true;
          return useUIStore.getState().lyricsWorkspaceExitApproved || guarded();
        });
        return () => {
          unregister();
          const state = useUIStore.getState();
          if (state.lyricsWorkspaceBeforeCloseGuard === guarded) state.setLyricsWorkspaceBeforeCloseGuard(null);
        };
      },
      approve: () => isCurrent() && useUIStore.getState().approveLyricsWorkspaceExit(),
    },
    player: {
      getSnapshot() {
        const { currentSong, progress, currentTime, duration } = usePlayerStore.getState();
        return { currentSong, currentTime: progress ?? currentTime, duration };
      },
      subscribe: listener => usePlayerStore.subscribe(listener),
    },
  };
  return { controller, host, api: createNativeLyricsWorkspaceApi({ session, signal, isCurrent }) };
}

function Workspace({ session, section, songId, playerPlacement }) {
  const selectedSong = useUIStore(state => state.lyricsWorkspaceSong);
  const [scope] = React.useState(() => createWorkspaceScope(session, songId));
  React.useEffect(() => () => scope.controller.abort(), [scope]);
  return <LyricsPluginPage
    host={scope.host}
    workspaceApi={scope.api}
    pageId={section}
    context={{ route: { songId }, song: selectedSong?.id === songId ? selectedSong : undefined, playerPlacement }}
  />;
}

export default function NativeLyricsWorkspace({ session, section = 'current', songId = null, playerPlacement = 'sidebar' }) {
  if (!session?.authenticated || !session.user?.accountId || session.mustChangePassword) return null;
  return <Workspace key={JSON.stringify([session.user.accountId, songId])}
    session={session} section={section} songId={songId} playerPlacement={playerPlacement} />;
}
