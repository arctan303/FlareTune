import React from 'react';
import { t } from '../i18n/index.js';
import { hydrateSong } from '../utils';
import { usePlayStatsStore } from '../store/usePlayStatsStore.js';
import PageBackButton from './PageBackButton.jsx';
import TrackRow from './TrackRow.jsx';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';

export default function PlayStatsDetailView({ onBack, songsMap, likedSongIdSet = new Set(), ...trackActions }) {
    const ownerSubject = usePlayStatsStore((state) => state.ownerSubject);
    const identityReady = usePlayStatsStore((state) => state.identityReady);
    const topSongs = usePlayStatsStore((state) => state.topSongs);
    const [loadState, setLoadState] = React.useState({ subject: null, status: 'loading' });
    const requestVersion = React.useRef(0);
    const refresh = React.useCallback(async () => {
        const version = ++requestVersion.current;
        setLoadState(previous => ({ subject: ownerSubject, status: 'loading', hasLoaded: previous.subject === ownerSubject && previous.hasLoaded }));
        const result = await usePlayStatsStore.getState().refreshRemoteStats(50, { requireDetailView: true });
        if (version === requestVersion.current) {
            setLoadState(previous => ({ subject: ownerSubject, status: result.ok ? 'ready' : 'error', hasLoaded: result.ok || previous.subject === ownerSubject && previous.hasLoaded }));
        }
    }, [ownerSubject]);

    React.useEffect(() => {
        if (!ownerSubject || !identityReady) return undefined;
        usePlayStatsStore.getState().setDetailViewActive(true);
        void refresh();
        return () => {
            requestVersion.current += 1;
            usePlayStatsStore.getState().setDetailViewActive(false);
        };
    }, [ownerSubject, identityReady, refresh]);

    const songs = React.useMemo(() => topSongs.map((song) => {
        const mapped = songsMap instanceof Map
            ? songsMap.get(String(song.id)) || songsMap.get(Number(song.id)) || {}
            : songsMap?.[song.id] || {};
        return hydrateSong({ ...mapped, ...song });
    }).filter((song) => song?.title), [songsMap, topSongs]);
    // A persisted or locally accumulated partial ledger is not an authoritative first view.
    const status = identityReady && loadState.subject === ownerSubject ? loadState.status : 'loading';
    const hasLoaded = identityReady && loadState.subject === ownerSubject && loadState.hasLoaded;

    return <div className="app-page pb-24">
        <PageBackButton className="mb-5" onClick={onBack} />
        <header className="flex items-center justify-between gap-4 mb-8">
            <h1 className="text-3xl font-bold">{t('常听单曲')}</h1>
        </header>
        {status === 'error' && <div className="app-inline-notice mb-4">
            <span role="alert">{t('播放统计加载失败，请刷新重试。')}</span>
            <button type="button" className="app-section-link" onClick={refresh}>{t('重试')}</button>
        </div>}
        {status === 'loading' && !hasLoaded ? <CatalogSkeleton type="songs" overview={false} />
            : hasLoaded && (songs.length === 0 ? <p className="text-sm text-[var(--muted)]">{t('还没有常听单曲')}</p>
                    : <div className="home-track-grid">{songs.map((song) => <TrackRow key={song.id}
                        {...trackActions} song={song} songs={songs} showPlayCount
                        isLiked={likedSongIdSet.has(String(song.id))} />)}</div>)}
    </div>;
}
