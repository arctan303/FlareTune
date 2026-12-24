import { canReferenceAccountSong } from '../utils/musicSource.js';
import { localizeUnknownArtist, localizeUnknownTitle, t } from '../i18n/index.js';
import React from 'react';
import { Play, Pause, Menu, Star } from 'lucide-react';
import { SolidRoundedSkipBack, SolidRoundedSkipForward } from './icons/SolidSkipIcons';
import { usePlayerStore } from '../store/usePlayerStore';
import { useSyncedPlaybackSourceLabel } from '../store/usePlaybackCheckpointStore.js';
import { useUIStore } from '../store/useUIStore';
import { usePlaybackButtonAnimations } from '../hooks/usePlaybackButtonAnimations.js';
import { usePlayerBarThemeColors } from '../hooks/useCoverAccent.js';

import ProgressBar from './playerbar/ProgressBar';
import VolumeControl from './playerbar/VolumeControl';
import PlayModeToggle from './playerbar/PlayModeToggle';
import CoinFlipCover from './playerbar/CoinFlipCover';
import PlayerBarLyricPreview from './playerbar/PlayerBarLyricPreview.jsx';
import { useShallow } from 'zustand/react/shallow';
import { useCompactPlayerPlacement } from '../hooks/useCompactPlayerPlacement.js';
import { useFavoriteSongAction } from '../hooks/useFavoriteSongAction.js';
import './fullscreen/player-interactions.css';

const formatTime = (time) => {
    if (!time || !Number.isFinite(time)) return '00:00';
    const m = Math.floor(time / 60);
    const s = Math.floor(time % 60);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
};

const PlayerBarTimeDisplay = React.memo(function PlayerBarTimeDisplay({ className = '' }) {
    const progress = usePlayerStore((state) => state.progress);
    const duration = usePlayerStore((state) => state.duration);
    return (
        <span className={className}>
            {formatTime(progress)} / {formatTime(duration)}
        </span>
    );
});

export default function PlayerBar({ motionProfile = 'full', activePage, activeRoute }) {
    const { placement, transition } = useCompactPlayerPlacement(activeRoute || activePage);
    const { isFavorite, toggleFavorite, pendingSongIds } = useFavoriteSongAction();
    const {
        currentSong,
        isPlaying,
        isBuffering,
        togglePlay,
        playPrev,
        playNext,
        lyrics,
        currentLyricIndex,
        lyricSyncMode,
        translationEnabled,
        translationSupported,
        switchDirection,
    } = usePlayerStore(useShallow((state) => ({
        currentSong: state.currentSong,
        isPlaying: state.isPlaying,
        isBuffering: state.isBuffering,
        togglePlay: state.togglePlay,
        playPrev: state.playPrev,
        playNext: state.playNext,
        lyrics: state.lyrics,
        currentLyricIndex: state.currentLyricIndex,
        lyricSyncMode: state.lyricSyncMode,
        translationEnabled: state.translationEnabled,
        translationSupported: state.translationSupported,
        switchDirection: state.switchDirection,
    })));

    const isInFavorite = isFavorite(currentSong);
    const isPendingFavorite = currentSong?.id ? pendingSongIds.has(String(currentSong.id)) : false;

    const {
        isFullScreen,
        isFullScreenClosing,
        setIsFullScreen,
        setIsPlaylistOpen,
    } = useUIStore(useShallow((state) => ({
        isFullScreen: state.isFullScreen,
        isFullScreenClosing: state.isFullScreenClosing,
        setIsFullScreen: state.setIsFullScreen,
        setIsPlaylistOpen: state.setIsPlaylistOpen,
    })));

    const {
        prevAnimNonce,
        nextAnimNonce,
        isPrevAnimating,
        isNextAnimating,
        handlePlayPrev,
        handlePlayNext,
    } = usePlaybackButtonAnimations({ playPrev, playNext });

    const [playlistBouncing, setPlaylistBouncing] = React.useState(false);
    const bounceTimerRef = React.useRef(null);

    React.useEffect(() => {
        const handleBounce = () => {
            if (bounceTimerRef.current) clearTimeout(bounceTimerRef.current);
            setPlaylistBouncing(true);
            bounceTimerRef.current = setTimeout(() => setPlaylistBouncing(false), 550);
        };
        window.addEventListener('arc-insert-next-bounced', handleBounce);
        return () => {
            if (bounceTimerRef.current) clearTimeout(bounceTimerRef.current);
            window.removeEventListener('arc-insert-next-bounced', handleBounce);
        };
    }, []);
    const playerColors = usePlayerBarThemeColors();
    const [showBuffering, setShowBuffering] = React.useState(false);
    const sourceLabel = useSyncedPlaybackSourceLabel();

    React.useEffect(() => {
        let timer;
        if (isBuffering && isPlaying) {
            timer = setTimeout(() => setShowBuffering(true), 250);
        } else {
            setShowBuffering(false);
        }
        return () => clearTimeout(timer);
    }, [isBuffering, isPlaying]);

    const activeFullScreen = isFullScreen && !isFullScreenClosing;
    // 全屏时由经典播放器内部的控制栏接管；侧栏和离场动画期间也隐藏底部播放器。
    const isSidebarPlayer = !activeFullScreen && placement === 'sidebar';
    const isPlacementExit = !activeFullScreen && transition?.from === 'dock' && transition.phase === 'exit';
    const isHidden = activeFullScreen || isSidebarPlayer || isPlacementExit;

    if (!currentSong) return null;

    let pillLine1 = currentSong?.title ? localizeUnknownTitle(currentSong.title) : t('听你想听');
    let pillLine2 = localizeUnknownArtist(currentSong?.artist);

    if (showBuffering) {
        pillLine1 = t('正在缓冲...');
        pillLine2 = localizeUnknownTitle(currentSong.title);
    }

    const transitionDuration = activeFullScreen ? undefined
        : transition?.phase === 'exit' ? '220ms' : transition?.phase === 'enter' ? '320ms' : undefined;

    return (
        <div
            aria-hidden={isHidden ? true : undefined}
            inert={isHidden ? '' : undefined}
            className={`player-dock fixed left-1/2 z-[60] flex -translate-x-1/2 justify-center transition-[transform,width,max-width] duration-500 ease-[cubic-bezier(0.25,1,0.5,1)] ${
                isHidden ? 'translate-y-12 scale-[0.96] pointer-events-none' : 'translate-y-0 scale-100'
            } w-[95%] md:w-[70%] max-w-3xl`}
            style={{ transitionDuration }}
        >
            <div
                onClick={() => currentSong && setIsFullScreen(true)}
                data-playing={isPlaying && !isBuffering ? 'true' : 'false'}
                style={{
                    '--player-lyric-current': playerColors.lyricCurrent,
                    '--player-lyric-unheard': playerColors.lyricUnheard,
                    '--player-icon-color': playerColors.iconColor,
                    '--player-icon-hover': playerColors.iconHover,
                    '--player-play-color': playerColors.playColor,
                    '--player-text-shadow': playerColors.textShadow,
                    transitionDuration,
                }}
                className={`relative z-10 w-full transition-[height,padding,border-radius,background-color,box-shadow,opacity] duration-500 ease-[cubic-bezier(0.25,1,0.5,1)] flex flex-col justify-center ${
                    isHidden ? 'opacity-0' : 'opacity-100'
                } group h-[74px] cursor-pointer p-2 pr-4 player-console`}
            >
                <button type="button"
                    aria-label={t("打开《{p0}》的全屏播放器", { p0: currentSong.title || t("当前歌曲") })}
                    onClick={event => { event.stopPropagation(); setIsFullScreen(true); }}
                    className="absolute inset-0 z-0 rounded-[inherit] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-[var(--accent)]" />
                <div className="player-console__progress pointer-events-none absolute inset-0 z-10 overflow-hidden rounded-[22px]">
                    <div className="pointer-events-auto w-full">
                        <ProgressBar />
                    </div>
                </div>

                <div className="relative flex items-center justify-between w-full">
                    {/* 左翼：封面 + 桌面端三大主控 */}
                    <div className="flex items-center flex-shrink-0 z-20 gap-1 sm:gap-2">
                        <CoinFlipCover
                            currentSong={currentSong}
                            switchDirection={switchDirection}
                        />
                        <div className="hidden sm:flex items-center gap-0.5 sm:gap-1" onClick={e => e.stopPropagation()}>
                            <button
                                aria-label={t("上一首")}
                                onClick={handlePlayPrev}
                                className={`skip-btn skip-btn--prev ${isPrevAnimating ? 'is-animating' : ''} p-1.5 transition-colors duration-200 player-console__icon player-console__icon--nav`}
                            >
                                <SolidRoundedSkipBack size={20} isAnimating={isPrevAnimating} animKey={prevAnimNonce} />
                            </button>
                            <button
                                aria-label={isPlaying ? t("暂停") : t("播放")}
                                onClick={togglePlay}
                                className="player-console__play relative flex items-center justify-center p-1.5 transition-all duration-300 active:scale-90 text-current"
                            >
                                {isPlaying ? (
                                    <Pause size={22} fill="currentColor" />
                                ) : (
                                    <Play size={22} fill="currentColor" className="ml-0.5" />
                                )}
                            </button>
                            <button
                                aria-label={t("下一首")}
                                onClick={handlePlayNext}
                                className={`skip-btn skip-btn--next ${isNextAnimating ? 'is-animating' : ''} p-1.5 transition-colors duration-200 player-console__icon player-console__icon--nav`}
                            >
                                <SolidRoundedSkipForward size={20} isAnimating={isNextAnimating} animKey={nextAnimNonce} />
                            </button>
                        </div>
                    </div>

                    {/* 中轴：50% 几何绝对居中、流式自适应充满的歌词/歌曲信息视窗 */}
                    <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-170px)] sm:w-[calc(100%-340px)] md:w-[calc(100%-360px)] max-w-[620px] h-[36px] flex flex-col items-center justify-center text-center overflow-hidden z-10 pointer-events-none">
                        <PlayerBarLyricPreview
                            currentSong={currentSong}
                            isHidden={isHidden}
                            isPlaying={isPlaying}
                            showBuffering={showBuffering}
                            lyrics={lyrics}
                            currentLyricIndex={currentLyricIndex}
                            lyricSyncMode={lyricSyncMode}
                            surfaceVisible={!isHidden}
                            translationEnabled={translationEnabled}
                            canTranslate={translationSupported}
                            title={pillLine1}
                            subtitle={pillLine2}
                            queueSource={sourceLabel && !showBuffering ? t('来自你的 {p0} 队列', { p0: sourceLabel }) : null}
                        />
                    </div>

                    {/* 右翼：移动端右置播放键 + 音量 + 模式 + 列表 */}
                    <div className="relative z-20 flex items-center flex-shrink-0 gap-0.5 sm:gap-1.5" onClick={e => e.stopPropagation()}>
                        {/* 移动端专属播放/暂停键（与播放列表紧挨着） */}
                        <button
                            aria-label={isPlaying ? t("暂停") : t("播放")}
                            onClick={togglePlay}
                            className="player-console__play relative flex sm:hidden items-center justify-center p-1.5 transition-all duration-300 active:scale-90 text-current"
                        >
                            {isPlaying ? (
                                <Pause size={22} fill="currentColor" />
                            ) : (
                                <Play size={22} fill="currentColor" className="ml-0.5" />
                            )}
                        </button>
                        <div className="hidden sm:flex items-center">
                            <VolumeControl isExpanded={false} />
                        </div>
                        <div className="hidden lg:flex items-center gap-0.5">
                            <PlayModeToggle isExpanded={false} />
                        </div>
                        <PlayerBarTimeDisplay className="hidden md:inline text-[11px] font-medium text-white/50 tracking-wider font-mono mr-1 whitespace-nowrap flex-shrink-0" />
                        {canReferenceAccountSong(currentSong) && <button
                            type="button"
                            aria-label={isInFavorite ? t("移出我的收藏") : t("加入我的收藏")}
                            title={isInFavorite ? t("移出我的收藏") : t("加入我的收藏")}
                            aria-busy={isPendingFavorite || undefined}
                            onClick={(event) => {
                                event.stopPropagation();
                                if (currentSong) void toggleFavorite(currentSong, event);
                            }}
                            className={`player-console__icon p-1.5 transition-all duration-300 active:scale-90 ${
                                isInFavorite ? 'text-rose-400 hover:text-rose-300' : ''
                            } ${isPendingFavorite ? 'animate-heart-pending' : ''}`}
                        >
                            <Star size={19} fill={isInFavorite && !isPendingFavorite ? 'currentColor' : 'none'} strokeWidth={1.75} />
                        </button>}
                        <button aria-label={t("打开播放列表")} onClick={() => setIsPlaylistOpen(true)} className={`player-console__icon p-1.5 transition-all duration-300 active:scale-90 ${playlistBouncing ? 'animate-playlist-bounce text-[var(--accent-strong)]' : ''}`}>
                            <Menu size={20} />
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
