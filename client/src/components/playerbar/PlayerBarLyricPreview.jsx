import React from 'react';
import { getPlayerBarLyricLayout, resolvePlayerBarLineContent } from '../../utils/playerBarLyrics.js';
import QualityBadge from '../QualityBadge.jsx';
import ScrollingText from './ScrollingText.jsx';
import SyncedLyricText from '../lyrics/SyncedLyricText.jsx';
import { useLyricSurfacePresentation } from '../lyrics/lyricSurfacePresentation.js';

const WINDOW_BEFORE = 6;
const WINDOW_AFTER = 8;

export default function PlayerBarLyricPreview({
    currentSong,
    isHidden,
    isPlaying,
    showBuffering,
    lyrics,
    currentLyricIndex,
    translationEnabled,
    canTranslate,
    title,
    subtitle,
    fallbackMeta = '',
    queueSource,
    lyricSyncMode = 'line',
    surfaceVisible = true,
}) {
    const safeLyrics = Array.isArray(lyrics) ? lyrics : [];
    const lyricPresentation = useLyricSurfacePresentation({
        lyrics: safeLyrics,
        currentLyricIndex,
        lyricSyncMode,
        surfaceVisible: surfaceVisible && !isHidden && !queueSource,
    });
    const displayedLyricIndex = lyricPresentation.index >= 0
        ? lyricPresentation.index
        : currentLyricIndex;
    const hasLyricPresentation = safeLyrics.length > 1
        || (safeLyrics.length === 1 && (lyricSyncMode === 'line' || lyricSyncMode === 'word'));

    if (queueSource || isHidden || !hasLyricPresentation) {
        return (
            <div key={`${currentSong?.id}-meta`} className="player-console__lyric-content flex flex-col items-center justify-center text-center w-full max-w-xl animate-player-content-drift-in pointer-events-auto">
                <ScrollingText className="player-console__title w-full text-center text-[15px] sm:text-[16px] font-bold transition-colors">
                    {title}
                    {!showBuffering && (!isPlaying || safeLyrics.length <= 1) && <QualityBadge format={currentSong?.format} />}
                </ScrollingText>
                <ScrollingText className="transition-colors text-center w-full player-console__artist mt-0.5 text-[12px] sm:text-[12.5px] font-medium opacity-80">
                    {queueSource || subtitle}
                </ScrollingText>
            </div>
        );
    }

    const { isBilingual, offsets, translateY } = getPlayerBarLyricLayout({
        translationEnabled,
        canTranslate,
        lyrics: safeLyrics,
        currentLyricIndex: displayedLyricIndex,
    });
    const allowTranslation = Boolean(canTranslate && translationEnabled);
    const windowStart = Math.max(0, displayedLyricIndex - WINDOW_BEFORE);
    const windowEnd = Math.min(safeLyrics.length - 1, displayedLyricIndex + WINDOW_AFTER);
    const spacerHeight = offsets[windowStart] ?? 0;
    const trailingMetaText = fallbackMeta || [title, subtitle].filter(Boolean).join(' · ');
    const windowLines = [];
    let lastLineHasTranslation = false;

    for (let index = windowStart; index <= windowEnd; index += 1) {
        const line = safeLyrics[index];
        const isActive = index === displayedLyricIndex;
        const displayLine = line;
        const { primaryText, translationText, hasTranslation } = resolvePlayerBarLineContent(displayLine, allowTranslation);
        if (index === safeLyrics.length - 1) {
            lastLineHasTranslation = hasTranslation;
        }
        const primaryStateClass = isActive
            ? 'player-console__lyric--current scale-100 opacity-100'
            : 'player-console__lyric scale-[0.88] opacity-70';

        if (hasTranslation) {
            windowLines.push(
                <div key={index} className="h-[36px] flex flex-col justify-center text-center">
                    <div className={`player-console__lyric-row h-[18px] leading-[18px] truncate transition-all duration-300 origin-center text-center text-[15px] sm:text-[15.5px] font-bold ${primaryStateClass}`}>
                        <SyncedLyricText
                            line={displayLine}
                            text={primaryText}
                            active={isActive}
                            visible={surfaceVisible && !isHidden}
                            syncMode={lyricSyncMode}
                            surface="playerbar"
                        />
                    </div>
                    <div className={`player-console__lyric-row h-[18px] leading-[18px] truncate transition-all duration-300 origin-center text-center text-[12px] sm:text-[12.5px] font-medium player-console__lyric ${isActive ? 'opacity-85' : 'opacity-60'}`}>
                        {translationText}
                    </div>
                </div>,
            );
        } else {
            windowLines.push(
                <div
                    key={index}
                    className={`player-console__lyric-row h-[18px] leading-[18px] truncate transition-all duration-300 origin-center text-center text-[15px] sm:text-[16px] font-bold ${primaryStateClass}`}
                >
                    <SyncedLyricText
                        line={displayLine}
                        text={primaryText}
                        active={isActive}
                        visible={surfaceVisible && !isHidden}
                        syncMode={lyricSyncMode}
                        surface="playerbar"
                    />
                </div>,
            );
        }
    }

    if (windowEnd === safeLyrics.length - 1 && !lastLineHasTranslation && trailingMetaText) {
        windowLines.push(
            <div
                key="trailing-meta"
                className="player-console__lyric-row player-console__lyric-row--meta h-[18px] leading-[18px] truncate transition-all duration-300 origin-center text-center text-[12px] sm:text-[12.5px] font-medium player-console__lyric opacity-70"
            >
                {trailingMetaText}
            </div>,
        );
    }

    return (
        <div
            key={`${currentSong?.id}-lyrics`}
            data-bilingual={isBilingual ? 'true' : 'false'}
            className="player-console__lyric-content absolute top-0 left-0 w-full animate-player-content-drift-in pointer-events-none"
        >
            <div
                className="player-console__lyric-roller w-full transition-transform duration-300 ease-in-out flex flex-col pointer-events-auto text-center"
                style={{ transform: `translateY(-${translateY}px)` }}
            >
                {windowStart > 0 && spacerHeight > 0 && <div aria-hidden="true" style={{ height: spacerHeight }} />}
                {windowLines}
            </div>
        </div>
    );
}
